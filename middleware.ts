import { NextResponse, type NextRequest } from "next/server";

/**
 * Gives every visitor an anonymous random id (`sid` cookie) used as the PostHog distinct_id.
 * On the first visit the cookie isn't readable yet, so the id is also forwarded as a request header.
 */
export function middleware(req: NextRequest) {
  const existing = req.cookies.get("sid")?.value;
  const sid = existing && /^[0-9a-f-]{36}$/.test(existing) ? existing : crypto.randomUUID();

  const headers = new Headers(req.headers);
  headers.set("x-sid", sid);
  const res = NextResponse.next({ request: { headers } });
  if (sid !== existing) {
    res.cookies.set("sid", sid, { httpOnly: true, sameSite: "lax", secure: true, path: "/", maxAge: 60 * 60 * 24 * 365 });
  }
  return res;
}

export const config = { matcher: ["/", "/api/summarize"] };
