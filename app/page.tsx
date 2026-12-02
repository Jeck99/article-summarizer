import { headers } from "next/headers";
import { track } from "@/lib/analytics";
import { listSummaries } from "@/lib/db";
import { SummarizeForm } from "./summarize-form";

// Always read fresh from Supabase so saved summaries show after a refresh.
export const dynamic = "force-dynamic";

export default async function Home() {
  const summaries = await listSummaries();
  track("page_viewed", (await headers()).get("x-sid"), { saved_count: summaries.length });

  return (
    <main>
      <h1>Article Summarizer</h1>
      <p>Paste an article URL. The server fetches it, summarizes it with Claude and saves it to Supabase.</p>
      <SummarizeForm />

      <h2>Saved summaries ({summaries.length})</h2>
      {summaries.length === 0 && <p>No summaries yet.</p>}
      <ul style={{ listStyle: "none", padding: 0 }}>
        {summaries.map((s) => (
          <li key={s.id} style={{ borderTop: "1px solid #ddd", padding: "12px 0" }}>
            <a href={s.url} target="_blank" rel="noopener noreferrer nofollow">
              <strong>{s.title ?? s.url}</strong>
            </a>
            <div style={{ fontSize: 12, color: "#666" }}>
              {new Date(s.created_at).toISOString().slice(0, 16).replace("T", " ")} UTC · {s.model}
            </div>
            <p dir="auto" style={{ margin: "6px 0 0" }}>{s.summary}</p>
          </li>
        ))}
      </ul>
    </main>
  );
}
