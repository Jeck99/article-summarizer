import "server-only";
import { after } from "next/server";
import { PostHog } from "posthog-node";

/**
 * Server-side product analytics (PostHog).
 * All events are captured on the server: no PostHog key in the browser bundle, and ad blockers can't drop them.
 * Identity is an anonymous random id from the `sid` cookie (see middleware.ts). No IP, no URLs with paths, no content.
 * If POSTHOG_KEY is not set, every call is a no-op.
 */
export type AnalyticsEvent =
  | "page_viewed"
  | "summary_requested"
  | "summary_succeeded"
  | "summary_failed";

let client: PostHog | null = null;

function getClient(): PostHog | null {
  const key = process.env.POSTHOG_KEY;
  if (!key) return null;
  client ??= new PostHog(key, {
    host: process.env.POSTHOG_HOST || "https://eu.i.posthog.com",
    flushAt: 1,
    flushInterval: 0,
    disableGeoip: true,
  });
  return client;
}

export function track(event: AnalyticsEvent, distinctId: string | null, properties: Record<string, unknown> = {}) {
  const ph = getClient();
  if (!ph || !distinctId) return;
  ph.capture({
    distinctId,
    event,
    properties: { ...properties, app: "article-summarizer", $process_person_profile: false },
  });
  // Send after the response is returned, so analytics never slows down or breaks a request.
  after(async () => {
    try {
      await ph.flush();
    } catch (e) {
      console.error(JSON.stringify({ evt: "analytics_error", err: (e as Error).message }));
    }
  });
}
