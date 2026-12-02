import { NextResponse } from "next/server";
import { z } from "zod";
import { db, TABLE, type Summary } from "@/lib/db";
import { extractArticle } from "@/lib/extract";
import { fetchPage, FetchError, parsePublicUrl } from "@/lib/safe-fetch";
import { summarize } from "@/lib/llm";

export const runtime = "nodejs"; // node:dns for the SSRF guard
export const maxDuration = 60;

const Body = z.object({ url: z.string().min(1).max(2048) });

export async function POST(req: Request) {
  const started = Date.now();
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return fail(400, "Send JSON like {\"url\": \"https://...\"}.");

  let url: URL;
  try {
    url = parsePublicUrl(parsed.data.url);
  } catch (e) {
    return fail(400, (e as Error).message);
  }

  const supabase = db();

  // 1. Cache: the same URL is summarized once.
  const cached = await findByUrl(url.toString());
  if (cached) return NextResponse.json({ summary: cached, cached: true });

  // 2. Cost guard: global cap on new summaries per rolling 24h (the endpoint is public).
  const limit = Number(process.env.DAILY_SUMMARY_LIMIT ?? 200);
  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const { count } = await supabase.from(TABLE).select("id", { count: "exact", head: true }).gte("created_at", since);
  if ((count ?? 0) >= limit) return fail(429, "Daily demo limit reached. Try again tomorrow.");

  // 3. Fetch + extract (server side, SSRF-guarded).
  let finalUrl: URL, html: string;
  try {
    ({ finalUrl, html } = await fetchPage(url));
  } catch (e) {
    if (e instanceof FetchError) return fail(e.status, e.message);
    throw e;
  }
  const { title, text } = extractArticle(html);
  if (text.length < 200) return fail(422, "Couldn't find enough readable text on that page (it may need JavaScript or a login).");

  // 4. LLM call (server side only).
  let result: { summary: string; model: string };
  try {
    result = await summarize(title, text);
  } catch (e) {
    console.error(JSON.stringify({ evt: "llm_error", host: url.hostname, err: (e as Error).message }));
    return fail(502, "The summarizer is unavailable right now. Please try again.");
  }

  // 5. Persist. Unique(url) makes a concurrent duplicate request harmless.
  const row = { url: url.toString(), title, summary: result.summary, model: result.model };
  const { data, error } = await supabase.from(TABLE).insert(row).select().single<Summary>();
  if (error) {
    if (error.code === "23505") {
      const existing = await findByUrl(url.toString());
      if (existing) return NextResponse.json({ summary: existing, cached: true });
    }
    console.error(JSON.stringify({ evt: "db_error", code: error.code, err: error.message }));
    return fail(500, "Saved the summary failed. Please try again.");
  }

  console.log(JSON.stringify({ evt: "summarized", host: url.hostname, redirected: finalUrl.href !== url.href, chars: text.length, ms: Date.now() - started }));
  return NextResponse.json({ summary: data, cached: false }, { status: 201 });
}

async function findByUrl(url: string): Promise<Summary | null> {
  const { data } = await db().from(TABLE).select("*").eq("url", url).maybeSingle<Summary>();
  return data ?? null;
}

function fail(status: number, error: string) {
  return NextResponse.json({ error }, { status });
}
