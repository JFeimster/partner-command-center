-- Catalog projection intentionally excludes URLs and commercial evidence.
-- Distribution is limited to destinations whose current owner policy permits
-- public distribution and whose registry verification remains current.
create or replace function public.partner_link_catalog()
returns table(destination_id text, destination_name text, link_type text)
language sql stable security definer set search_path = '' as $$
  with account as (
    select a.organization_id, a.partner_id
      from public.partner_portal_accounts a
      join public.organizations o on o.id = a.organization_id
     where o.slug = 'moonshine-capital' and o.status = 'active'
       and a.user_id = (select auth.uid()) and a.status = 'active'
       and (select app_private.owns_portal_partner(a.organization_id, a.partner_id))
  ), latest as (
    select r.registry, r.import_summary
      from public.offer_registry_revisions r join account a on a.organization_id = r.organization_id
     order by r.created_at desc limit 1
  )
  select d->>'id', d->>'name', p->>'link_type'
    from latest r
    cross join lateral jsonb_array_elements(r.registry->'destinations') d
    cross join lateral jsonb_array_elements(r.import_summary->'catalog_access_policy'->'owned') p
   where p->>'destination_id' = d->>'id'
     and p->>'audience' = 'public' and p->>'requires_authentication' = 'false'
     and p->>'owner_approved' = 'true' and p->>'current_distribution_enabled' = 'true'
     and d->>'status' = 'active' and d->>'visibility' = 'public'
     and d->>'approved' = 'true' and d->>'verification_status' = 'verified'
     and d->>'referral_candidate' = 'false' and d->>'url' like 'https://%'
     and (d->>'expires_at' is null or (d->>'expires_at')::timestamptz > now());
$$;
revoke all on function public.partner_link_catalog() from public, anon;
grant execute on function public.partner_link_catalog() to authenticated;

-- Partners create studio rows only through the checked function below.
drop policy if exists tracking_links_portal_insert on public.tracking_links;
drop policy if exists tracking_links_portal_update on public.tracking_links;
drop policy if exists tracking_links_portal_delete on public.tracking_links;
create unique index if not exists tracking_links_studio_identity_idx
  on public.tracking_links (organization_id, partner_id, (metadata->>'destination_id'),
    (metadata->>'channel'), (coalesce(campaign, '')))
  where metadata->>'studio' = '1';

create or replace function public.create_studio_link(p_destination_id text, p_campaign text, p_channel text)
returns text language plpgsql security definer set search_path = '' as $$
declare a public.partner_portal_accounts%rowtype; result text; new_slug text;
begin
  if p_campaign is null or length(p_campaign) > 80 or p_campaign ~ '[[:cntrl:]]'
     or p_channel not in ('email','social','website','other') then
    raise exception 'Invalid campaign or channel' using errcode = '22023';
  end if;
  select x.* into a from public.partner_portal_accounts x
    join public.organizations o on o.id = x.organization_id
   where o.slug = 'moonshine-capital' and o.status = 'active'
     and x.user_id = (select auth.uid()) and x.status = 'active'
     and (select app_private.owns_portal_partner(x.organization_id, x.partner_id))
   limit 1;
  if not found or not exists (select 1 from public.partner_link_catalog() c where c.destination_id = p_destination_id) then
    raise exception 'Not authorized or destination unavailable' using errcode = '42501';
  end if;
  new_slug := 'p-' || replace(gen_random_uuid()::text,'-','');
  insert into public.tracking_links(organization_id,partner_id,slug,destination_url,campaign,is_active,created_by,metadata)
  values(a.organization_id,a.partner_id,new_slug,
    'https://distilled-go.vercel.app/' || new_slug,trim(p_campaign),true,(select auth.uid()),
    jsonb_build_object('studio','1','destination_id',p_destination_id,'channel',p_channel))
  on conflict (organization_id,partner_id,(metadata->>'destination_id'),(metadata->>'channel'),(coalesce(campaign, '')))
    where metadata->>'studio' = '1'
  do update set updated_at = public.tracking_links.updated_at where public.tracking_links.is_active
  returning slug into result;
  if result is null then raise exception 'Existing link is disabled' using errcode = '42501'; end if;
  return result;
end $$;
revoke all on function public.create_studio_link(text,text,text) from public, anon;
grant execute on function public.create_studio_link(text,text,text) to authenticated;

create or replace function public.resolve_studio_link(p_slug text)
returns text language sql volatile security definer set search_path = '' as $$
  with target as (
    select l.id, l.organization_id, l.metadata->>'destination_id' as destination_id
      from public.tracking_links l
      join public.organizations o on o.id=l.organization_id and o.slug='moonshine-capital' and o.status='active'
      join public.partners p on p.id=l.partner_id and p.organization_id=l.organization_id and p.status='active'
     where l.slug=p_slug and p_slug ~ '^p-[0-9a-f]{32}$' and l.is_active and l.metadata->>'studio'='1'
       and exists (select 1 from public.partner_portal_accounts a
         join public.memberships m on m.organization_id=a.organization_id and m.user_id=a.user_id and m.status='active'
         join public.roles r on r.id=m.role_id and r.key='partner_portal'
         where a.organization_id=l.organization_id and a.partner_id=l.partner_id and a.status='active')
  ), latest as (
    select r.registry,r.import_summary,t.destination_id,t.id
      from target t join public.offer_registry_revisions r on r.organization_id=t.organization_id
     order by r.created_at desc limit 1
  ), approved as (
  select r.id, d->>'url' as url from latest r
    cross join lateral jsonb_array_elements(r.registry->'destinations') d
    cross join lateral jsonb_array_elements(r.import_summary->'catalog_access_policy'->'owned') p
   where d->>'id'=r.destination_id and p->>'destination_id'=r.destination_id
     and p->>'audience'='public' and p->>'requires_authentication'='false'
     and p->>'owner_approved'='true' and p->>'current_distribution_enabled'='true'
     and d->>'status'='active' and d->>'visibility'='public' and d->>'approved'='true'
     and d->>'verification_status'='verified' and d->>'referral_candidate'='false'
     and d->>'url' like 'https://%'
     and (d->>'expires_at' is null or (d->>'expires_at')::timestamptz > now())
   limit 1
  ), recorded as (
    update public.tracking_links l
       set metadata = jsonb_set(l.metadata, '{redirect_requests}',
         to_jsonb(case when l.metadata->>'redirect_requests' ~ '^[0-9]{1,12}$'
           then (l.metadata->>'redirect_requests')::bigint + 1 else 1 end), true)
      from approved a where l.id=a.id and l.is_active
      returning a.url
  ) select url from recorded;
$$;
revoke all on function public.resolve_studio_link(text) from public;
grant execute on function public.resolve_studio_link(text) to anon, authenticated;
