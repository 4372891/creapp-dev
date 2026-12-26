-- ═══════════════════════════════════════════════════════════════
-- Creapp visit counter — Supabase setup
-- Please run this once in: Supabase Dashboard → SQL Editor → New query
-- ═══════════════════════════════════════════════════════════════

create table if not exists site_visits (
  project_id text not null references projects(id) on delete cascade,
  day date not null default current_date,
  count integer not null default 0,
  primary key (project_id, day)
);

alter table site_visits enable row level security;

-- Owners read their own sites' numbers from the dashboard.
drop policy if exists "owners read their visits" on site_visits;
create policy "owners read their visits"
  on site_visits for select
  using (exists (select 1 from projects p where p.id = project_id and p.user_id = auth.uid()));

-- Atomic per-day increment, called by /api/hit via the service role.
create or replace function increment_site_visit(p_project_id text)
returns void
language sql
security definer
set search_path = public
as $$
  insert into site_visits (project_id, day, count)
  values (p_project_id, current_date, 1)
  on conflict (project_id, day)
  do update set count = site_visits.count + 1;
$$;


-- Only the server (service role) may run the counter. Without this, anyone
-- could call it through the public API and inflate a site's visit count.
revoke execute on function public.increment_site_visit(text) from public, anon, authenticated;
grant execute on function public.increment_site_visit(text) to service_role;
