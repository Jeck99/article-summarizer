# Article Summarizer

Paste a URL → a server route fetches the page, summarizes it with Claude, and saves URL + summary to Supabase Postgres. The page lists every saved summary, read from Supabase on each request.

**Live:** https://article-summarizer-jacobinggi-1310.vercel.app

## Architecture

```mermaid
flowchart LR
  B[Browser form<br/>client component] -->|POST /api/summarize {url}| R[Route handler<br/>Vercel Function, Node]
  R -->|1. cache lookup by url| DB[(Supabase Postgres<br/>summarizer_summaries)]
  R -->|2. daily cap: count last 24h| DB
  R -->|3. SSRF-guarded fetch<br/>8s timeout, 2MB cap| WEB[(Article page)]
  R -->|4. extract title + text| R
  R -->|5. generateText<br/>OIDC auth, no key| GW[Vercel AI Gateway<br/>anthropic/claude-haiku-5.5]
  R -->|6. insert| DB
  P[Server component page<br/>force-dynamic] -->|select order by created_at desc| DB
```

| Piece | Runs on | Holds |
|---|---|---|
| `app/summarize-form.tsx` | browser | only the typed URL; calls our own route |
| `app/api/summarize/route.ts` | Vercel Function (Node runtime) | all I/O: fetch, LLM, DB write |
| `app/page.tsx` | server (rendered per request) | reads the list from Supabase |
| `summarizer_summaries` | Supabase Postgres | the state: url (unique), title, summary, model, created_at |

**State lives only in Postgres.** The client holds nothing but form input. After a save it calls `router.refresh()`, which re-renders the server list from the DB.

## Keys and secrets: none in the client

- No `NEXT_PUBLIC_` variables. Every key is read only in server code (`import "server-only"`).
- **LLM:** by default the app calls Vercel AI Gateway, which authenticates with the deployment's OIDC token, so no LLM API key is stored. The model is the `LLM_MODEL` env var. The gateway's free tier doesn't include Claude, so to stay within "free tiers only" the live demo runs `nvidia/nemotron-3.5-lightning-free`. Switching to Claude is one env change (`LLM_MODEL=anthropic/claude-haiku-5.5`, about $0.0005 per summary) once gateway credit is bought. If a server-side `ANTHROPIC_API_KEY` is set, the app calls Anthropic directly instead.
- **Supabase:** the server uses the *publishable* key, not the service-role key. RLS on `summarizer_summaries` allows `select` + `insert` only, with no update/delete. The Supabase project is shared with another app, so this least-privilege setup means a leaked key couldn't touch anything else.

## Safety and cost guards

- **SSRF:** http/https only, ports 80/443, no credentials in URL; DNS is resolved and private, loopback, link-local (cloud metadata), and CGNAT ranges are refused on **every redirect hop** (redirects followed manually, max 3).
- **Fetch limits:** 8s total timeout, 2 MB body cap, HTML/text content types only.
- **Prompt injection:** article text is wrapped and the system prompt treats it as untrusted data; output capped at 400 tokens.
- **Cache:** `url` is unique, so the same article is summarized once. A concurrent duplicate hits the unique constraint and returns the saved row.
- **Cost cap:** a global limit of `DAILY_SUMMARY_LIMIT` new summaries per rolling 24h, because the endpoint is public.
- **Logs:** one JSON line per event (host, timing, error code), with no page content.

## Product analytics (PostHog)

All events are captured **on the server** with `posthog-node` (`lib/analytics.ts`):
- no PostHog key in the browser bundle,
- ad blockers can't drop events, and
- the route doesn't wait on analytics, because events are flushed in `after()` once the response is sent.

Identity is an anonymous random id in an httpOnly `sid` cookie (`middleware.ts`). There is no IP or GeoIP, no person profiles, and only the URL's **host** is sent, never the full URL or any content.

| Event | Where | Properties |
|---|---|---|
| `page_viewed` | `app/page.tsx` | `saved_count` |
| `summary_requested` | route, after the URL passes validation | `host` |
| `summary_succeeded` | route | `host`, `cached`, `model`, `ms` |
| `summary_failed` | route | `stage` (`input` / `rate_limit` / `fetch` / `extract` / `llm` / `db`), `status`, `host`, `ms` |

**Funnel:** `page_viewed` → `summary_requested` → `summary_succeeded`. A breakdown of `summary_failed` by `stage` shows where the drop-off between steps 2 and 3 happens.

Both are saved insights ("Summarize funnel" and "Summary failures by stage"), created from Claude Code with the PostHog MCP `insight-create`.

## How I built it with Claude Code + MCP

Everything was set up from Claude Code, without clicking through dashboards:

| Step | Tool call |
|---|---|
| Find the Supabase project | Supabase MCP `list_projects` |
| Create the table + RLS | Supabase MCP `apply_migration` (`summarizer_summaries`); the same SQL is in `supabase/migrations/` |
| Get URL + publishable key | Supabase MCP `get_project_url`, `get_publishable_keys` |
| Pick the model | Vercel MCP `list_ai_gateway_models` (compared Haiku 4.5 vs 5.5 pricing) |
| Create the Vercel project from GitHub | Vercel MCP `create_git_project` |
| Set env vars | Vercel MCP `create_project_env` |
| Deploy | Vercel MCP `create_deployment` (gitSource + sha) |
| Check build + runtime | Vercel MCP `list_deployment_events`, `get_runtime_logs` |
| Security check on the DB | Supabase MCP `get_advisors` |
| Save the funnel + failures-by-stage insights | PostHog MCP `insight-create` |

## My own MCP server

[`mcp-server/`](mcp-server/README.md) is an MCP server I wrote for this app, `summarizer-mcp` (TypeScript, official SDK, stdio). It gives an agent five tools: `list_summaries`, `search_summaries`, `get_summary`, `usage_today` and `summarize_url`.
- The read tools use the publishable key with RLS.
- The one write tool goes through the app's public API, so the URL guard, cache and cost cap still apply.

It's registered in my Claude Code, and a smoke test drives it through the official MCP client.

## What I'd change at 100x traffic

1. **Make it async.** The route inserts a `pending` row and returns at once. A queue worker (Supabase Queues / pgmq, or a small GCP worker) fetches and summarizes, and the page updates through Supabase Realtime. No request waits 5–10s on an LLM.
2. **Cache harder.** Normalize URLs (strip tracking params, trailing slashes) before the unique check. Popular articles are summarized once.
3. **Rate limit per client** (IP / session) in a shared store such as Upstash or a Postgres counter, on top of the global cap. Bound LLM concurrency and back off on 429s.
4. **Paginate the list** and cache the page (revalidate on insert) instead of selecting 100 rows per view.
5. **Isolate egress.** Move page fetching to a dedicated worker with its own network policy, and pin resolved IPs to close the DNS-rebinding gap.
6. **Observe it:** PostHog funnel (submit → fetched → summarized → viewed), error-rate alerts, and per-day LLM spend.

## Run locally

```bash
npm install
cp .env.example .env.local   # fill SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY and one LLM key
npm run dev                  # http://localhost:3200
npm test                     # SSRF IP guard + HTML extraction
npm run typecheck
```
