-- Service-only funding CRM bindings. No applicant PII or raw payloads.
create table public.funding_crm_bindings (
 request_id text primary key check (request_id ~ '^tally:(w4R2Ad|dWvEqN):[A-Za-z0-9_-]{1,128}$'),
 organization_id uuid not null references public.organizations(id) on delete restrict,
 notion_page_id uuid not null unique,
 state text not null default 'creating' check (state in ('creating','bound','reconciliation_required')),
 attempt_id uuid not null default gen_random_uuid(),
 hubspot_deal_id text unique check (hubspot_deal_id ~ '^[0-9]+$'),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 check ((state='bound') = (hubspot_deal_id is not null))
);
alter table public.funding_crm_bindings enable row level security;
revoke all on public.funding_crm_bindings from public, anon, authenticated;
grant select, insert, update on public.funding_crm_bindings to service_role;
-- Atomic first-writer reservation. A crashed worker's reservation is NEVER
-- automatically reclaimed for another POST. Reconcile uncertain outcomes.
create function public.reserve_funding_crm_binding(p_request_id text,p_organization_id uuid,p_notion_page_id uuid)
returns setof public.funding_crm_bindings
language sql security invoker set search_path = '' as $$
 insert into public.funding_crm_bindings(request_id,organization_id,notion_page_id)
 values(p_request_id,p_organization_id,p_notion_page_id)
 on conflict(request_id) do nothing
 returning *;
$$;
revoke all on function public.reserve_funding_crm_binding(text,uuid,uuid) from public,anon,authenticated;
grant execute on function public.reserve_funding_crm_binding(text,uuid,uuid) to service_role;
create function public.finish_funding_crm_binding(p_request_id text,p_attempt_id uuid,p_organization_id uuid,p_deal_id text)
returns setof public.funding_crm_bindings
language sql security invoker set search_path = '' as $$
 update public.funding_crm_bindings
 set state=case when p_deal_id is null then 'reconciliation_required' else 'bound' end,
 hubspot_deal_id=p_deal_id,updated_at=now()
 where request_id=p_request_id and attempt_id=p_attempt_id and organization_id=p_organization_id and state='creating'
 returning *;
$$;
revoke all on function public.finish_funding_crm_binding(text,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.finish_funding_crm_binding(text,uuid,uuid,text) to service_role;
