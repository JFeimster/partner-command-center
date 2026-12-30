'use strict';
const review = { outcome: 'review', dispatch: false };

function resolve(event, binding, leads) {
  if (binding && (binding.state !== 'bound' || binding.request_id !== event.id)) return null;
  const deal = binding?.hubspot_deal_id;
  const exact = leads.filter(l => l.external_id === event.id || l.metadata?.request_id === event.id);
  const trusted = leads.filter(l => deal && l.metadata?.hubspot_deal_id === deal);
  const emails = leads.filter(l => event.email && l.email?.trim().toLowerCase() === event.email);
  const candidates = exact.length ? exact : trusted.length ? trusted : emails;
  if (candidates.length !== 1) return null;
  const lead = candidates[0];
  if ((event.projection && lead.metadata?.notion_page_id && String(lead.metadata.notion_page_id).toLowerCase() !== event.projection.notion_page_id) ||
      trusted.some(l => l.id !== lead.id) ||
      (event.email && lead.email && !emails.includes(lead)) ||
      (lead.metadata?.request_id && lead.metadata.request_id !== event.id) ||
      (lead.external_id?.startsWith('tally:') && lead.external_id !== event.id) ||
      (deal && lead.metadata?.hubspot_deal_id && lead.metadata.hubspot_deal_id !== deal) ||
      (!exact.length && !trusted.length && (binding || lead.metadata?.hubspot_deal_id))) return null;
  return lead.id;
}

async function reconcile(db, event) {
  const org = await db.from('organizations').select('id').eq('slug','moonshine-capital')
    .eq('status','active').single();
  if (org.error || !org.data?.id) throw Error('organization');
  const tenant = org.data.id;
  const read = async (table, columns, key, value) => {
    if (!value) return [];
    const query = db.from(table).select(columns).eq('organization_id', tenant);
    const result = await (key === 'email'
      ? query.ilike(key,value.replace(/[\\%_]/g,'\\$&'))
      : query.eq(key,value)).limit(key === 'email' ? 100 : 2);
    if (result.error || !Array.isArray(result.data)) throw Error('lookup');
    return result.data;
  };
  const bindings = await read('funding_crm_bindings','request_id,state,hubspot_deal_id','request_id',event.id);
  if (bindings.length > 1) return review;
  const key = event.event_type + ':' + event.id;
  const prior = () => read('lead_events','lead_id,event_type','idempotency_key',key);
  const previous = await prior();
  if (event.email?.includes('*')) return review;
  const columns = 'id,external_id,email,metadata';
  const groups = await Promise.all([
    read('leads',columns,'external_id',event.id),
    read('leads',columns,'metadata->>request_id',event.id),
    read('leads',columns,'metadata->>hubspot_deal_id',bindings[0]?.hubspot_deal_id),
    read('leads',columns,'email',event.email),
    read('leads',columns,'id',previous[0]?.lead_id)
  ]);
  const leads = [...new Map(groups.flat().map(l => [l.id,l])).values()];
  let lead = resolve(event,bindings[0],leads);
  // A canonical persisted Portal request is a distinct application, not a new CRM contact.
  // Never create around a binding, ambiguous legacy identity, prior event or conflicting exact record.
  const distinctRequest = l => {
    const ids = [l.external_id,l.metadata?.request_id].filter(v => typeof v === 'string' && v.startsWith('tally:'));
    return ids.length > 0 && ids.every(v => v !== event.id) &&
      new Set(ids).size === 1;
  };
  if (!lead && event.projection && !bindings.length && !previous.length &&
      groups[3].length < 100 && leads.every(distinctRequest)) {
    const {error} = await db.from('leads').insert({
      organization_id:tenant, external_id:event.id, source:'tally', status:'new',
      email:event.email, first_name:event.projection.first_name, last_name:event.projection.last_name,
      metadata:{request_id:event.id,notion_page_id:event.projection.notion_page_id,
        projection_source:'portal_funding_receipt'}
    });
    if (error && error.code !== '23505') throw Error('lead storage');
    // Unique organization/request identity converges concurrent inserts and retries.
    const exact = await read('leads',columns,'external_id',event.id);
    if (exact.length !== 1) return review;
    lead = resolve(event,undefined,[...new Map([...leads,...exact].map(l=>[l.id,l])).values()]);
  }
  const replay = rows => rows.length === 1 && rows[0].lead_id === lead &&
    rows[0].event_type === event.event_type ? { outcome:'duplicate', dispatch:false } : review;
  if (!lead) return review;
  if (previous.length) return replay(previous);
  const { error } = await db.from('lead_events').insert({
    organization_id:tenant, lead_id:lead, event_type:event.event_type,
    idempotency_key:key, source:event.channel, payload:{request_id:event.id}
  });
  if (error?.code === '23505') return replay(await prior());
  if (error) throw Error('storage');
  return { outcome:'received', dispatch:false };
}
module.exports = { resolve, reconcile };
