import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { isBlockedIp } from "./ip";

export class FetchError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const TIMEOUT_MS = 8_000;

/** Parse and validate a user-supplied URL: http(s) only, no credentials, no odd ports. */
export function parsePublicUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new FetchError("That doesn't look like a valid URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new FetchError("Only http and https URLs are supported.");
  if (url.username || url.password) throw new FetchError("URLs with credentials are not allowed.");
  if (url.port && !["80", "443"].includes(url.port)) throw new FetchError("Only standard ports (80/443) are allowed.");
  url.hash = "";
  return url;
}

/** Resolve the host and refuse private / internal addresses (SSRF guard). */
async function assertPublicHost(url: URL): Promise<void> {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal")) {
    throw new FetchError("Internal hosts are not allowed.");
  }
  const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => []);
  if (addrs.length === 0) throw new FetchError("Could not resolve that host.");
  if (addrs.some((a) => isBlockedIp(a.address))) throw new FetchError("Internal addresses are not allowed.");
}

/**
 * Fetch an HTML page from the public internet with: SSRF guard on every hop, manual redirects,
 * a total timeout and a hard size cap.
 * Note: DNS is checked before connecting; a determined DNS-rebinding attacker could still race it.
 * At scale this fetch would move to an isolated egress worker.
 */
export async function fetchPage(start: URL): Promise<{ finalUrl: URL; html: string }> {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  let url = start;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertPublicHost(url);
    let res: Response;
    try {
      res = await fetch(url, {
        redirect: "manual",
        signal,
        headers: { "user-agent": "ArticleSummarizerDemo/1.0 (+https://github.com)", accept: "text/html,*/*;q=0.5" },
      });
    } catch (e) {
      const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
      throw new FetchError(timedOut ? "The page took too long to respond." : "Could not reach that page.", 502);
    }
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc) throw new FetchError("Redirect without a location.", 502);
      url = parsePublicUrl(new URL(loc, url).toString());
      continue;
    }
    if (!res.ok) throw new FetchError(`The page returned HTTP ${res.status}.`, 502);
    const type = res.headers.get("content-type") ?? "";
    if (!/text\/html|application\/xhtml|text\/plain/i.test(type)) {
      throw new FetchError("That URL is not an HTML page.", 415);
    }
    return { finalUrl: url, html: await readCapped(res) };
  }
  throw new FetchError("Too many redirects.", 502);
}

async function readCapped(res: Response): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel();
      break; // keep what we have; 2 MB of HTML is plenty for a summary
    }
    chunks.push(value);
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(Buffer.concat(chunks));
}
