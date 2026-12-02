// Smoke test: start the server over stdio with the official MCP client, list tools, and call the read tools.
// Needs SUMMARIZER_SUPABASE_URL and SUMMARIZER_SUPABASE_KEY in the environment.
// Pass --write to also call summarize_url (uses the live app; an already-saved URL is served from cache).
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";

const serverPath = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const transport = new StdioClientTransport({ command: process.execPath, args: [serverPath], env: { ...process.env }, stderr: "inherit" });
const client = new Client({ name: "smoke-test", version: "0.0.1" });
await client.connect(transport);

let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " - " + detail : ""}`);
  if (!ok) failures++;
};
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  const text = r.content?.[0]?.text ?? "";
  let data = null;
  try { data = JSON.parse(text); } catch {}
  return { isError: !!r.isError, text, data };
};

const { tools } = await client.listTools();
const names = tools.map((t) => t.name).sort();
check("lists 5 tools", names.length === 5, names.join(", "));

const list = await call("list_summaries", { limit: 5 });
check("list_summaries", !list.isError && Array.isArray(list.data?.summaries) && list.data.summaries.length > 0, `total=${list.data?.total}`);

const byHost = await call("list_summaries", { limit: 5, host: "en.wikipedia.org" });
check("list_summaries by host", !byHost.isError && byHost.data?.summaries.every((s) => s.url.includes("en.wikipedia.org")), `returned=${byHost.data?.returned}`);

const search = await call("search_summaries", { query: "Lovelace" });
check("search_summaries", !search.isError && search.data?.returned >= 1, `returned=${search.data?.returned}`);

const injection = await call("search_summaries", { query: "a),url.ilike.*" });
check("search input is sanitized", !injection.isError, injection.isError ? injection.text : `pattern=${injection.data?.query}`);

const got = await call("get_summary", { url: "https://en.wikipedia.org/wiki/Ada_Lovelace" });
check("get_summary (saved url)", !got.isError && got.data?.url?.endsWith("Ada_Lovelace"));

const missing = await call("get_summary", { url: "https://example.com/not-summarized-yet" });
check("get_summary (unknown url)", !missing.isError && missing.data?.found === false);

const usage = await call("usage_today");
check("usage_today", !usage.isError && typeof usage.data?.last_24h === "number", usage.text.replace(/\s+/g, " "));

const badUrl = await client.callTool({ name: "get_summary", arguments: { url: "not a url" } }).then(
  (r) => r.isError === true,
  () => true,
);
check("rejects invalid input", badUrl);

if (process.argv.includes("--write")) {
  const s = await call("summarize_url", { url: "https://en.wikipedia.org/wiki/Ada_Lovelace" });
  check("summarize_url (cached)", !s.isError && s.data?.cached === true);
  const blocked = await call("summarize_url", { url: "http://169.254.169.254/" });
  check("summarize_url blocks internal address", blocked.isError && blocked.text.includes("400"), blocked.text);
}

await client.close();
console.log(failures ? `${failures} check(s) failed` : "all checks passed");
process.exit(failures ? 1 : 0);
