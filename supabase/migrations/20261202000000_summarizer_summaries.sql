-- Article summarizer demo (Option B). Isolated, prefixed table in a shared project.
-- Applied with the Supabase MCP `apply_migration` (name: summarizer_summaries).
create table public.summarizer_summaries (
  id uuid primary key default gen_random_uuid(),
  url text not null unique check (char_length(url) between 8 and 2048 and url ~ '^https?://'),
  title text check (char_length(title) <= 500),
  summary text not null check (char_length(summary) between 1 and 4000),
  model text not null check (char_length(model) <= 100),
  created_at timestamptz not null default now()
);

create index summarizer_summaries_created_at_idx on public.summarizer_summaries (created_at desc);

alter table public.summarizer_summaries enable row level security;

-- The app server uses the publishable (anon) key, so access is limited to this one table.
-- No update/delete policies: rows are append-only.
create policy summarizer_read on public.summarizer_summaries
  for select to anon, authenticated using (true);

create policy summarizer_insert on public.summarizer_summaries
  for insert to anon, authenticated with check (true);

grant select, insert on public.summarizer_summaries to anon, authenticated;
