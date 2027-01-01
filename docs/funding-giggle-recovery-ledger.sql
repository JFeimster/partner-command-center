create table if not exists public.funding_giggle_recovery (
 request_id text primary key check (request_id ~ '^hubspot:[0-9]{5,20}$'),
 organization_id uuid not null references public.organizations(id),
 contact_id text not null check (contact_id ~ '^[0-9]{5,20}$'),
 email_hash text not null check (email_hash ~ '^[a-f0-9]{64}$'),
 source_gmail_id text not null unique check (source_gmail_id ~ '^[a-f0-9]{12,40}$'),
 source_at timestamptz not null,
 zone text,
 followup_at timestamptz,
 final_at timestamptz,
 due_at timestamptz,
 step smallint not null default 0 check (step between 0 and 3),
 verified_step smallint not null default 0 check (verified_step between 0 and 2),
 verified_at timestamptz,
 state text not null default 'pending' check (state in ('pending','stopped','review','complete')),
 claimed_at timestamptz,
 last_event_accepted_at timestamptz,
 reason text,
 updated_at timestamptz not null default now()
);
alter table public.funding_giggle_recovery enable row level security;
revoke all on public.funding_giggle_recovery from public, anon, authenticated;
grant select,insert,update on public.funding_giggle_recovery to service_role;
create index if not exists funding_giggle_recovery_due_idx on public.funding_giggle_recovery (due_at) where state='pending';