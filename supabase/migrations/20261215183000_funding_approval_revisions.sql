-- Preserve existing approvals; append revisions to the same service-only table.
alter table public.funding_crm_approvals add column revision bigint not null default 1 check(revision > 0);
alter table public.funding_crm_approvals drop constraint funding_crm_approvals_pkey;
alter table public.funding_crm_approvals drop constraint funding_crm_approvals_notion_page_id_key;
alter table public.funding_crm_approvals add primary key(request_id,revision);
create index funding_crm_approvals_page_idx on public.funding_crm_approvals(notion_page_id);
-- Serialize reapproval for a request and protect the page from cross-request reuse.
create function public.record_funding_crm_approval(
 p_request_id text,p_organization_id uuid,p_notion_page_id uuid,p_classification text,
 p_evidence_hash text,p_approved_by uuid,p_expected_revision bigint
) returns text language plpgsql security invoker set search_path='' as $$
declare prior public.funding_crm_approvals%rowtype;
begin
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('funding-page:'||p_notion_page_id::text,0));
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('funding-request:'||p_request_id,0));
 if exists(select 1 from public.funding_crm_approvals a where a.notion_page_id=p_notion_page_id and a.request_id<>p_request_id) then return 'approval_conflict'; end if;
 select * into prior from public.funding_crm_approvals where request_id=p_request_id order by revision desc limit 1;
 if found then
  if prior.organization_id<>p_organization_id or prior.notion_page_id<>p_notion_page_id then return 'approval_conflict'; end if;
  if prior.revision<>p_expected_revision then return 'approval_changed'; end if;
  if prior.evidence_hash=p_evidence_hash and prior.classification=p_classification then return 'approved'; end if;
 elsif p_expected_revision<>0 then return 'approval_changed';
 end if;
 insert into public.funding_crm_approvals(request_id,revision,organization_id,notion_page_id,classification,evidence_hash,approved_by)
 values(p_request_id,coalesce(prior.revision,0)+1,p_organization_id,p_notion_page_id,p_classification,p_evidence_hash,p_approved_by);
 return 'approved';
end $$;
revoke all on function public.record_funding_crm_approval(text,uuid,uuid,text,text,uuid,bigint) from public,anon,authenticated;
grant execute on function public.record_funding_crm_approval(text,uuid,uuid,text,text,uuid,bigint) to service_role;
-- Reconciliation is deliberately limited to explicitly uncertain outcomes.
-- Do not reclaim an in-flight or abandoned creating attempt based on age alone.
create function public.reconcile_funding_crm_binding(p_request_id text,p_organization_id uuid,p_notion_page_id uuid,p_attempt_id uuid,p_deal_id text)
returns setof public.funding_crm_bindings language sql security invoker set search_path='' as $$
 update public.funding_crm_bindings set state='bound',hubspot_deal_id=p_deal_id,updated_at=now()
 where request_id=p_request_id and organization_id=p_organization_id and notion_page_id=p_notion_page_id
 and attempt_id=p_attempt_id and state='reconciliation_required' and hubspot_deal_id is null
 returning *;
$$;
revoke all on function public.reconcile_funding_crm_binding(text,uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.reconcile_funding_crm_binding(text,uuid,uuid,uuid,text) to service_role;
