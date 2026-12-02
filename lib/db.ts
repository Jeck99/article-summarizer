import "server-only";
import { createClient } from "@supabase/supabase-js";

export type Summary = {
  id: string;
  url: string;
  title: string | null;
  summary: string;
  model: string;
  created_at: string;
};

export const TABLE = "summarizer_summaries";

/**
 * Server-only Supabase client. Uses the publishable key: RLS allows select + insert on this one table only,
 * so even if this key leaked it could not read or change anything else in the project.
 */
export function db() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) throw new Error("SUPABASE_URL / SUPABASE_PUBLISHABLE_KEY are not set");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

export async function listSummaries(limit = 100): Promise<Summary[]> {
  const { data, error } = await db()
    .from(TABLE)
    .select("id,url,title,summary,model,created_at")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error(`list failed: ${error.message}`);
  return data ?? [];
}
