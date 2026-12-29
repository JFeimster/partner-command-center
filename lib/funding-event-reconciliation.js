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
  if (trusted.some(l => l.id !== lead.id) ||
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
      : query.eq(key,value)).limit(2);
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
  const lead = resolve(event,bindings[0],leads);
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
