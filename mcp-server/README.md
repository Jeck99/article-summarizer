# summarizer-mcp

An MCP server (stdio, TypeScript, official `@modelcontextprotocol/sdk`) that lets an agent such as Claude Code work with the Article Summarizer: read and search saved summaries, check usage against the daily cap, and summarize new articles.

## Tools

| Tool | What it does | Annotations |
|---|---|---|
| `list_summaries` | Newest summaries; optional `host` filter (e.g. `en.wikipedia.org`), `limit` 1–50 | read-only |
| `search_summaries` | Case-insensitive search in titles and summary text | read-only |
| `get_summary` | The saved summary for an exact URL, or `found: false` | read-only |
| `usage_today` | New summaries in the last 24h vs the daily limit, plus the all-time total | read-only |
| `summarize_url` | Asks the live app to summarize and save a URL | write, idempotent, open-world |

## Design

```mermaid
flowchart LR
  CC[Claude Code / any MCP client] -->|stdio, JSON-RPC| S[summarizer-mcp]
  S -->|read tools: PostgREST, publishable key| DB[(Supabase<br/>summarizer_summaries, RLS)]
  S -->|summarize_url: POST /api/summarize| APP[Live app on Vercel]
  APP --> DB
```

- **Least privilege.** Reads use the publishable key, which RLS limits to `select` (and `insert`) on this one table. The server holds no service-role key and no LLM key.
- **Writes go through the app, not around it.** `summarize_url` calls the public API, so it gets the same SSRF guard, cache and daily cost cap as a browser user. An agent can't bypass them.
- **Tool annotations** (`readOnlyHint`, `idempotentHint`, `openWorldHint`) tell the client which calls are safe to auto-approve. Only `summarize_url` changes anything.
- **Input safety.** Inputs are validated with zod. Search text is reduced to letters, digits and spaces before it goes into a PostgREST `ilike` filter, so it can't inject extra filter clauses.
- **stdio hygiene.** stdout is the protocol channel, so all logging goes to stderr.

## Run and test

```bash
cd mcp-server
npm install
npm run build
SUMMARIZER_SUPABASE_URL=https://<ref>.supabase.co SUMMARIZER_SUPABASE_KEY=sb_publishable_... npm test            # read tools
SUMMARIZER_SUPABASE_URL=... SUMMARIZER_SUPABASE_KEY=... node test/smoke.mjs --write                          # + summarize_url
```

`test/smoke.mjs` starts the server through the official MCP client (`StdioClientTransport`). It lists the tools, then calls each one, including an attempted filter injection, invalid input, and a blocked internal URL.

## Add to Claude Code

```bash
claude mcp add summarizer -s user \
  -e SUMMARIZER_SUPABASE_URL=https://<ref>.supabase.co \
  -e SUMMARIZER_SUPABASE_KEY=sb_publishable_... \
  -- node /absolute/path/to/mcp-server/dist/index.js
```

Optional env: `SUMMARIZER_APP_URL` (default: the live Vercel URL) and `SUMMARIZER_DAILY_LIMIT` (default 200).
