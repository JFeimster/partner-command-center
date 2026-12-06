-- Run after the migration inside a transaction that is always rolled back.
do $$
declare
  u1 uuid := gen_random_uuid(); u2 uuid := gen_random_uuid();
  p1 uuid := gen_random_uuid(); p2 uuid := gen_random_uuid();
  org uuid; role_id uuid; dest text; v_slug text; repeat_slug text; n integer;
begin
  select id into org from public.organizations where slug='moonshine-capital';
  select id into role_id from public.roles where key='partner_portal' and organization_id is null limit 1;
  insert into auth.users(id,email) values (u1,u1::text||'@example.invalid'),(u2,u2::text||'@example.invalid');
  insert into public.partners(id,organization_id,partner_code,name,status) values
    (p1,org,'fixture-'||p1::text,'Synthetic partner 1','active'),(p2,org,'fixture-'||p2::text,'Synthetic partner 2','active');
  insert into public.memberships(organization_id,user_id,role_id,status) values
    (org,u1,role_id,'active'),(org,u2,role_id,'active');
  insert into public.partner_portal_accounts(organization_id,user_id,partner_id,status) values
    (org,u1,p1,'active'),(org,u2,p2,'active');
  perform set_config('request.jwt.claim.sub',u1::text,true);
  select destination_id into dest from public.partner_link_catalog() limit 1;
  if dest is null then raise exception 'No approved catalog destination'; end if;
  v_slug := public.create_studio_link(dest,'fixture','email');
  repeat_slug := public.create_studio_link(dest,'fixture','email');
  if v_slug <> repeat_slug then raise exception 'Generation is not idempotent'; end if;
  if public.resolve_studio_link(v_slug) is null then raise exception 'Active link did not resolve'; end if;
  if (select metadata->>'redirect_requests' from public.tracking_links where tracking_links.slug=v_slug) <> '1' then
    raise exception 'Redirect request was not attributed';
  end if;
  execute 'set local role authenticated';
  update public.tracking_links l set metadata = jsonb_set(l.metadata, '{destination_id}', '"unapproved"') where l.slug=v_slug;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'Partner can alter a studio destination'; end if;
  begin
    insert into public.tracking_links(organization_id,partner_id,slug,destination_url,created_by,metadata)
      values(org,p1,'p-00000000000000000000000000000000','https://example.com',u1,'{"studio":"1","destination_id":"unapproved","channel":"email"}');
    raise exception 'Partner can insert an unchecked studio link';
  exception when insufficient_privilege then null;
  end;
  execute 'reset role';
  perform set_config('request.jwt.claim.sub',u2::text,true);
  execute 'set local role authenticated';
  select count(*) into n from public.tracking_links l where l.slug=v_slug;
  if n <> 0 then raise exception 'Partner can read another partner link'; end if;
  update public.tracking_links l set is_active=false where l.slug=v_slug;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'Partner can modify another partner link'; end if;
  execute 'reset role';
  update public.tracking_links l set is_active=false where l.slug=v_slug;
  if public.resolve_studio_link(v_slug) is not null then raise exception 'Disabled link resolved'; end if;
  perform set_config('request.jwt.claim.sub',u1::text,true);
  begin
    perform public.create_studio_link(dest,'fixture','email');
    raise exception 'Disabled link was recreated';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.jwt.claim.sub',gen_random_uuid()::text,true);
  if exists(select 1 from public.partner_link_catalog()) then raise exception 'Unauthorized catalog access'; end if;
end $$;
