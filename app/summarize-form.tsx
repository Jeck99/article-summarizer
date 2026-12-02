"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";

export function SummarizeForm() {
  const router = useRouter();
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      // The browser only talks to our own route. No API keys ever reach the client.
      const res = await fetch("/api/summarize", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMessage(body.error ?? `Request failed (${res.status}).`);
        return;
      }
      setMessage(body.cached ? "Already summarized: showing the saved one." : "Saved.");
      setUrl("");
      startTransition(() => router.refresh()); // re-render the server list from Supabase
    } catch {
      setMessage("Network error. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} style={{ display: "flex", gap: 8, flexWrap: "wrap", margin: "16px 0" }}>
      <input
        id="url"
        type="url"
        required
        placeholder="https://example.com/article"
        value={url}
        onChange={(e) => setUrl(e.target.value)}
        style={{ flex: "1 1 320px", padding: 8 }}
        aria-label="Article URL"
      />
      <button type="submit" disabled={busy} style={{ padding: "8px 16px" }}>
        {busy ? "Summarizing…" : "Summarize"}
      </button>
      {message && <p role="status" style={{ flexBasis: "100%", margin: 0 }}>{message}</p>}
    </form>
  );
}
