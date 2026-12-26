-- ═══════════════════════════════════════════════════════════════
-- Creapp working contact forms — Supabase setup
-- Please run this once in: Supabase Dashboard → SQL Editor → New query
-- NOTE: project_id is TEXT because Creapp uses short string project IDs.
-- ═══════════════════════════════════════════════════════════════

create table if not exists form_submissions (
  id uuid primary key default gen_random_uuid(),
  project_id text not null references projects(id) on delete cascade,
  user_id uuid not null,
  form_name text default 'contact',
  sender_name text,
  sender_email text,
  data jsonb not null default '{}'::jsonb,
  read boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists form_submissions_project_created_idx
  on form_submissions (project_id, created_at desc);
create index if not exists form_submissions_user_created_idx
  on form_submissions (user_id, created_at desc);

-- Owners read, mark-as-read, and delete their own messages from the
-- dashboard. INSERTS happen only through /api/form-submit using the
-- service role key, which bypasses RLS — so no insert policy exists,
-- and nobody can write rows directly from a browser.
alter table form_submissions enable row level security;

drop policy if exists "owners read their submissions" on form_submissions;
create policy "owners read their submissions"
  on form_submissions for select
  using (auth.uid() = user_id);

drop policy if exists "owners update their submissions" on form_submissions;
create policy "owners update their submissions"
  on form_submissions for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "owners delete their submissions" on form_submissions;
create policy "owners delete their submissions"
  on form_submissions for delete
  using (auth.uid() = user_id);
