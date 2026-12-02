#!/usr/bin/env node
/**
 * summarizer-mcp: an MCP server (stdio) that lets an agent such as Claude Code work with the Article Summarizer.
 *
 * Read tools query Supabase's REST API directly with the publishable key (RLS allows select on this one table only).
 * The one write tool, summarize_url, goes through the app's public API, so it gets the same SSRF guard,
 * cache and daily cost cap as a browser user, and never holds an LLM key.
 *
 * stdout is the MCP channel: all logging goes to stderr.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const SUPABASE_URL = process.env.SUMMARIZER_SUPABASE_URL ?? "";
const SUPABASE_KEY = process.env.SUMMARIZER_SUPABASE_KEY ?? "";
const APP_URL = (process.env.SUMMARIZER_APP_URL ?? "https://article-summarizer-jacobinggi-1310.vercel.app").replace(/\/$/, "");
const DAILY_LIMIT = Number(process.env.SUMMARIZER_DAILY_LIMIT ?? 200);
const TABLE = "summarizer_summaries";
const COLUMNS = "id,url,title,summary,model,created_at";

type Row = { id: string; url: string; title: string | null; summary: string; model: string; created_at: string };

const log = (msg: string, extra: Record<string, unknown> = {}) =>
  process.stderr.write(JSON.stringify({ msg, ...extra }) + "\n");

/** GET from Supabase PostgREST. Returns rows and, when asked, the exact total count. */
async function rest(query: string, opts: { count?: boolean } = {}): Promise<{ rows: Row[]; total: number | null }> {
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    throw new Error("Set SUMMARIZER_SUPABASE_URL and SUMMARIZER_SUPABASE_KEY (the project's publishable key).");
  }
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${TABLE}?${query}`, {
    headers: {
      apikey: SUPABASE_KEY,
      authorization: `Bearer ${SUPABASE_KEY}`,
      ...(opts.count ? { prefer: "count=exact" } : {}),
    },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Supabase returned HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const range = res.headers.get("content-range"); // e.g. "0-9/42" or "*/42"
  const total = range && range.includes("/") ? Number(range.split("/")[1]) : null;
  return { rows: (await res.json()) as Row[], total: Number.isFinite(total) ? total : null };
}

/** Keep only characters that are safe inside a PostgREST ilike pattern (letters in any script, digits, spaces, - . ') */
function safePattern(q: string): string {
  return q.replace(/[^\p{L}\p{N}\s.'-]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 80);
}

const json = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] });
const fail = (message: string) => ({ content: [{ type: "text" as const, text: message }], isError: true });

const server = new McpServer({ name: "summarizer-mcp", version: "0.1.0" });

server.registerTool(
  "list_summaries",
  {
    title: "List saved summaries",
    description: "Newest saved article summaries, optionally only from one website (host, e.g. en.wikipedia.org).",
    inputSchema: {
      limit: z.number().int().min(1).max(50).default(10).describe("How many to return (1-50)"),
      host: z.string().max(253).optional().describe("Only summaries whose URL is on this host"),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  async ({ limit, host }) => {
    try {
      let q = `select=${COLUMNS}&order=created_at.desc&limit=${limit}`;
      if (host) {
        const h = host.toLowerCase().replace(/[^a-z0-9.-]/g, "");
        q += `&or=(url.ilike.http://${h}/*,url.ilike.https://${h}/*)`;
      }
      const { rows, total } = await rest(q, { count: true });
      return json({ total, returned: rows.length, summaries: rows });
    } catch (e) {
      return fail((e as Error).message);
    }
  },
);

server.registerTool(
  "search_summaries",
  {
    title: "Search summaries",
    description: "Case-insensitive search in saved summaries' titles and text.",
    inputSchema: {
      query: z.string().min(2).max(80).describe("Words to look for"),
      limit: z.number().int().min(1).max(50).default(10),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  async ({ query, limit }) => {
    const p = safePattern(query);
    if (p.length < 2) return fail("The query needs at least 2 letters or digits.");
    try {
      const pat = encodeURIComponent(`*${p}*`);
      const { rows } = await rest(`select=${COLUMNS}&or=(title.ilike.${pat},summary.ilike.${pat})&order=created_at.desc&limit=${limit}`);
      return json({ query: p, returned: rows.length, summaries: rows });
    } catch (e) {
      return fail((e as Error).message);
    }
  },
);

server.registerTool(
  "get_summary",
  {
    title: "Get the summary of a URL",
    description: "Return the saved summary for an exact article URL, or say that it hasn't been summarized.",
    inputSchema: { url: z.string().url().max(2048) },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  async ({ url }) => {
    try {
      const { rows } = await rest(`select=${COLUMNS}&url=eq.${encodeURIComponent(url)}&limit=1`);
      return rows[0] ? json(rows[0]) : json({ found: false, url, hint: "Use summarize_url to create it." });
    } catch (e) {
      return fail((e as Error).message);
    }
  },
);

server.registerTool(
  "usage_today",
  {
    title: "Usage in the last 24 hours",
    description: "How many new summaries were created in the last 24 hours, against the app's daily cost cap.",
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  async () => {
    try {
      const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
      const [day, all] = await Promise.all([
        rest(`select=id&created_at=gte.${encodeURIComponent(since)}&limit=1`, { count: true }),
        rest(`select=id&limit=1`, { count: true }),
      ]);
      const used = day.total ?? 0;
      return json({ last_24h: used, daily_limit: DAILY_LIMIT, remaining: Math.max(0, DAILY_LIMIT - used), all_time: all.total });
    } catch (e) {
      return fail((e as Error).message);
    }
  },
);

server.registerTool(
  "summarize_url",
  {
    title: "Summarize a new article",
    description:
      "Ask the live app to fetch and summarize an article URL and save it. Returns the saved summary. " +
      "Uses the app's public API, so the same URL guard, cache and daily limit apply. Each new URL uses one LLM call.",
    inputSchema: { url: z.string().url().max(2048) },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  async ({ url }) => {
    try {
      const res = await fetch(`${APP_URL}/api/summarize`, {
        method: "POST",
        headers: { "content-type": "application/json", "user-agent": "summarizer-mcp/0.1" },
        body: JSON.stringify({ url }),
        signal: AbortSignal.timeout(90_000),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; summary?: Row; cached?: boolean };
      if (!res.ok) return fail(`The app refused (HTTP ${res.status}): ${body.error ?? "unknown error"}`);
      return json({ cached: body.cached ?? false, summary: body.summary });
    } catch (e) {
      return fail(`Could not reach the app: ${(e as Error).message}`);
    }
  },
);

await server.connect(new StdioServerTransport());
log("summarizer-mcp ready", { app: APP_URL, supabase: SUPABASE_URL ? "configured" : "missing" });
