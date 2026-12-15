-- Service-only operator approval receipt; no applicant PII.
create table public.funding_crm_approvals (
 request_id text primary key check(request_id ~ '^tally:(w4R2Ad|dWvEqN):[A-Za-z0-9_-]{1,128}$'),
 organization_id uuid not null references public.organizations(id) on delete restrict,
 notion_page_id uuid not null unique,
 classification text not null check(classification in ('business','personal','real_estate','other')),
 evidence_hash text not null check(evidence_hash ~ '^[0-9a-f]{64}$'),
 approved_by uuid not null,
 approved_at timestamptz not null default now()
);
alter table public.funding_crm_approvals enable row level security;
revoke all on public.funding_crm_approvals from public,anon,authenticated;
grant select,insert on public.funding_crm_approvals to service_role;
