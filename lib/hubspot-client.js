'use strict';

function clean(value) {
  return value === undefined || value === null ? '' : String(value).trim();
}

function token() {
  return clean(process.env.HUBSPOT_PRIVATE_APP_TOKEN || process.env.HUBSPOT_ACCESS_TOKEN);
}

function isConfigured() {
  return Boolean(token());
}

async function hubspotRequest(path, options) {
  if (!isConfigured()) {
    const error = new Error('HubSpot access token is not configured. Set HUBSPOT_PRIVATE_APP_TOKEN or HUBSPOT_ACCESS_TOKEN.');
    error.code = 'hubspot_not_configured';
    throw error;
  }

  const response = await fetch('https://api.hubapi.com' + path, {
    method: (options && options.method) || 'GET',
    headers: {
      Authorization: 'Bearer ' + token(),
      'Content-Type': 'application/json'
    },
    ...(options && options.body !== undefined ? { body: JSON.stringify(options.body) } : {})
  });

  const text = await response.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch (error) { data = { raw: text }; }

  if (!response.ok) {
    const error = new Error(data && data.message ? data.message : 'HubSpot request failed.');
    error.code = 'hubspot_error';
    error.status = response.status;
    error.details = data;
    throw error;
  }

  return data;
}

async function findContactByEmail(email) {
  const normalized = clean(email).toLowerCase();
  if (!normalized) return null;
  const result = await hubspotRequest('/crm/v3/objects/contacts/search', { method: 'POST', body: {
    filterGroups: [{filters: [{propertyName:'email', operator:'EQ', value:normalized}]}],
    properties: ['email','firstname','lastname','phone','company','city','state','partnercode','partnerstatus','referralsource'], limit:1
  }});
  return result?.results?.[0] || null;
}

async function findApplicantContactByEmail(email,extraProperties=[]) {
  const normalized = clean(email).toLowerCase();
  if (!normalized) return null;

  const result = await hubspotRequest('/crm/v3/objects/contacts/search', {
    method: 'POST',
    body: {
      filterGroups: [{
        filters: [{ propertyName: 'email', operator: 'EQ', value: normalized }]
      }, { filters: [{ propertyName: 'hs_additional_emails', operator: 'CONTAINS_TOKEN', value: normalized }] }],
      properties: ['email', 'firstname', 'lastname', 'phone', 'company', 'city', 'state', 'mobilephone', 'hs_additional_emails', 'partnercode', 'partnerstatus', 'referralsource',...extraProperties],
      limit: 100
    }
  });
  const matches = (result.results || []).filter(c => {
    const props = c.properties || {};
    return clean(props.email).toLowerCase() === normalized || clean(props.hs_additional_emails).toLowerCase().split(';').map(clean).includes(normalized);
  });
  if (matches.length > 1 || result.paging?.next) throw ambiguousApplicantIdentity();
  return matches[0] || null;
}

function ambiguousApplicantIdentity() {
  const err = new Error('Applicant identity needs review before creating or merging a contact.');
  err.code = 'hubspot_applicant_identity_ambiguous'; err.status = 409; return err;
}

async function guardApplicantAlternateIdentity(applicant) {
  const names = splitName(applicant.name);
  if (!names.firstname || !names.lastname) return;
  const result = await hubspotRequest('/crm/v3/objects/contacts/search', { method: 'POST', body: {
    filterGroups: [{ filters: [{ propertyName: 'firstname', operator: 'EQ', value: names.firstname }, { propertyName: 'lastname', operator: 'EQ', value: names.lastname }] }],
    properties: ['email', 'firstname', 'lastname', 'phone', 'mobilephone'], limit: 100
  } });
  // Names alone cannot prove identity. Hold for review rather than create or auto-merge.
  if (result.results?.length || result.paging?.next) throw ambiguousApplicantIdentity();
}

function splitName(name) {
  const parts = clean(name).split(/\s+/).filter(Boolean);
  return {
    firstname: parts.shift() || '',
    lastname: parts.join(' ')
  };
}

function contactProperties(partner) {
  const names = splitName(partner.name);
  const props = {
    email: clean(partner.email).toLowerCase(),
    firstname: clean(partner.first_name || names.firstname),
    lastname: clean(partner.last_name || names.lastname),
    phone: clean(partner.phone),
    company: clean(partner.company),
    partnercode: clean(partner.partner_id || partner.referral_code),
    partnerstatus: clean(partner.status || 'Active'),
    referralsource: clean(partner.referral_source || partner.source || '')
  };

  Object.keys(props).forEach((key) => {
    if (!props[key]) delete props[key];
  });
  return props;
}

async function upsertContact(partner) {
  const email = clean(partner && partner.email).toLowerCase();
  if (!email) {
    return { configured: isConfigured(), status: 'skipped', reason: 'missing_email' };
  }
  if (!isConfigured()) return { configured: false, status: 'not_configured' };

  const existing = await findContactByEmail(email);
  const properties = contactProperties(partner);

  if (existing) {
    const updated = await hubspotRequest('/crm/v3/objects/contacts/' + existing.id, {
      method: 'PATCH',
      body: { properties }
    });
    return { configured: true, status: 'updated', contact_id: updated.id || existing.id };
  }

  try {
    const created = await hubspotRequest('/crm/v3/objects/contacts', {
      method: 'POST',
      body: { properties }
    });
    return { configured: true, status: 'created', contact_id: created.id };
  } catch (error) {
    if (error && error.code === 'hubspot_error' && error.status === 409) {
      const raced = await findContactByEmail(email);
      if (raced) {
        const safeProperties = safeApplicantContactUpdateProperties(raced, properties);
        if (Object.keys(safeProperties).length) {
          const updated = await hubspotRequest('/crm/v3/objects/contacts/' + raced.id, {
            method: 'PATCH',
            body: { properties: safeProperties }
          });
          return { configured: true, status: 'updated_after_conflict', contact_id: updated.id || raced.id, stale_safe: true };
        }
        return { configured: true, status: 'preserved_after_conflict', contact_id: raced.id, stale_safe: true };
      }
    }
    throw error;
  }
}

async function createTask(task, contactId) {
  if (!isConfigured()) return { configured: false, status: 'not_configured' };

  const due = clean(task.due_at) || new Date(Date.now() + 86400000).toISOString();
  const created = await hubspotRequest('/crm/v3/objects/tasks', {
    method: 'POST',
    body: {
      properties: {
        hs_task_subject: clean(task.subject || 'Partner follow-up'),
        hs_task_body: clean(task.body || task.notes || ''),
        hs_timestamp: due,
        hs_task_status: clean(task.status || 'NOT_STARTED'),
        hs_task_priority: clean(task.priority || 'MEDIUM'),
        hs_task_type: clean(task.type || 'TODO')
      }
    }
  });

  let association = 'not_requested';
  if (contactId && created && created.id) {
    try {
      await hubspotRequest('/crm/v3/objects/tasks/' + created.id + '/associations/contacts/' + contactId + '/task_to_contact', {
        method: 'PUT'
      });
      association = 'created';
    } catch (error) {
      association = 'failed';
    }
  }

  return {
    configured: true,
    status: 'created',
    task_id: created.id,
    contact_association: association
  };
}


function applicantContactProperties(applicant,tallyFields) {
  const names = splitName(applicant.name);
  const props = {
    email: clean(applicant.email).toLowerCase(),
    firstname: names.firstname,
    lastname: names.lastname,
    phone: clean(applicant.phone),
    company: clean(applicant.business_name),
    city: clean(applicant.city),
    state: clean(applicant.state)
  };
  if (applicant.route_detected==='Tally Funding Intake') {
    // No fallback guesses from raw body, provider signatures, or labels for
    // these application fields. Only the separately validated form projection.
    for (const key of ['phone','city','state','company']) delete props[key];
    if (tallyFields) for (const key of ['phone','city','state','address','zip','dob','funding_requested']) {
      if (clean(tallyFields[key])) props[key]=tallyFields[key];
    }
  }
  Object.keys(props).forEach((key) => { if (!props[key]) delete props[key]; });
  return props;
}

function safeApplicantContactUpdateProperties(existing, incoming, strictKeys=[]) {
  const current = existing && existing.properties ? existing.properties : {};
  const safe = {};
  Object.entries(incoming || {}).forEach(([key, value]) => {
    if (key === 'email') return;
    // In a sensitive Tally mapping, an omitted requested property is unknown;
    // require a returned blank/null, not an assumption that the field is empty.
    if (strictKeys.includes(key) && !Object.prototype.hasOwnProperty.call(current,key)) return;
    if (!clean(current[key]) && clean(value)) safe[key] = value;
  });
  return safe;
}

const TALLY_CONTACT_STATUS_DEFAULTS = {hs_lead_status:'NEW',lifecyclestage:'lead'};
const TALLY_CONTACT_ENGAGEMENT_FIELDS = ['notes_last_contacted','num_contacted_notes','num_associated_deals'];

function hasNoExistingApplicantEngagement(existing) {
  const p=existing?.properties || {};
  const returned=key=>Object.prototype.hasOwnProperty.call(p,key);
  // A missing observation is not evidence of a fresh lead. Contact/deal
  // history and partner roles prevent assigning NEW to an established contact.
  return [...Object.keys(TALLY_CONTACT_STATUS_DEFAULTS),...TALLY_CONTACT_ENGAGEMENT_FIELDS,'partnercode','partnerstatus'].every(returned) &&
    (!clean(p.hs_lead_status) || p.hs_lead_status==='NEW') &&
    (!clean(p.lifecyclestage) || p.lifecyclestage==='lead') &&
    !clean(p.notes_last_contacted) &&
    ['num_contacted_notes','num_associated_deals'].every(key=>!clean(p[key]) || clean(p[key])==='0') &&
    !clean(p.partnercode) && !clean(p.partnerstatus);
}

async function upsertApplicantContact(applicant,{tallyFields=null,initializeTallyStatus=false}={}) {
  const email = clean(applicant && applicant.email).toLowerCase();
  if (!email) return { configured: isConfigured(), status: 'skipped', reason: 'missing_email' };
  if (!isConfigured()) return { configured: false, status: 'not_configured' };

  const fields=applicant.route_detected==='Tally Funding Intake' && tallyFields ? tallyFields : null;
  const statusDefaults=fields && initializeTallyStatus===true;
  const strictKeys=fields?['phone','city','state','address','zip','dob','funding_requested',...Object.keys(TALLY_CONTACT_STATUS_DEFAULTS)]:[];
  const extra=fields?['address','zip','dob','funding_requested',...(statusDefaults?[...Object.keys(TALLY_CONTACT_STATUS_DEFAULTS),...TALLY_CONTACT_ENGAGEMENT_FIELDS]:[])]:[];
  const existing = await findApplicantContactByEmail(email,extra);
  const properties = applicantContactProperties(applicant,fields);
  if (statusDefaults) Object.assign(properties,TALLY_CONTACT_STATUS_DEFAULTS);
  const safeContactProperties = contact=> {
    const incoming={...properties};
    if (!statusDefaults || !hasNoExistingApplicantEngagement(contact)) {
      for (const key of Object.keys(TALLY_CONTACT_STATUS_DEFAULTS)) delete incoming[key];
    }
    return safeApplicantContactUpdateProperties(contact,incoming,strictKeys);
  };
  if (existing) {
    if (fields && clean(existing.properties?.email).toLowerCase()!==email) return {configured:true,status:'preserved',contact_id:existing.id,primary_email:clean(existing.properties?.email).toLowerCase(),stale_safe:true};
    const safeProperties = safeContactProperties(existing);
    if (!Object.keys(safeProperties).length) {
      return { configured: true, status: 'preserved', contact_id: existing.id, primary_email: clean(existing.properties?.email).toLowerCase(), stale_safe: true };
    }
    const updated = await hubspotRequest('/crm/v3/objects/contacts/' + existing.id, {
      method: 'PATCH',
      body: { properties: safeProperties }
    });
    return { configured: true, status: 'updated', contact_id: updated.id || existing.id, primary_email: clean(existing.properties?.email).toLowerCase(), stale_safe: true };
  }

  await guardApplicantAlternateIdentity(applicant);
  try {
    const created = await hubspotRequest('/crm/v3/objects/contacts', {
      method: 'POST',
      body: { properties }
    });
    return { configured: true, status: 'created', contact_id: created.id };
  } catch (error) {
    if (!error || error.code !== 'hubspot_error' || error.status !== 409) throw error;
    const raced = await findApplicantContactByEmail(email,extra);
    if (!raced) throw error;
    if (fields && clean(raced.properties?.email).toLowerCase()!==email) return {configured:true,status:'preserved_after_conflict',contact_id:raced.id,primary_email:clean(raced.properties?.email).toLowerCase(),stale_safe:true};
    const safeProperties = safeContactProperties(raced);
    if (!Object.keys(safeProperties).length) {
      return { configured: true, status: 'preserved_after_conflict', contact_id: raced.id, primary_email: clean(raced.properties?.email).toLowerCase(), stale_safe: true };
    }
    const updated = await hubspotRequest('/crm/v3/objects/contacts/' + raced.id, {
      method: 'PATCH',
      body: { properties: safeProperties }
    });
    return { configured: true, status: 'updated_after_conflict', contact_id: updated.id || raced.id, primary_email: clean(raced.properties?.email).toLowerCase(), stale_safe: true };
  }
}

async function archiveCrmObject(objectType, objectId) {
  const type = clean(objectType);
  const id = clean(objectId);
  if (!type || !id || !isConfigured()) return { configured: isConfigured(), status: 'skipped' };
  await hubspotRequest('/crm/v3/objects/' + encodeURIComponent(type) + '/' + encodeURIComponent(id), {
    method: 'DELETE'
  });
  return { configured: true, status: 'archived', object_type: type, object_id: id };
}

async function getDealById(dealId) {
  const id = clean(dealId);
  if (!id || !isConfigured()) return null;
  try {
    return await hubspotRequest('/crm/v3/objects/deals/' + encodeURIComponent(id) + '?properties=dealname,dealstage,pipeline,description,hs_next_step,hs_priority');
  } catch (error) {
    if (error && error.code === 'hubspot_error' && error.status === 404) return null;
    throw error;
  }
}

function parseDealEventTimestamp(deal) {
  const description = clean(deal && deal.properties && deal.properties.description);
  const match = [...description.matchAll(/Original email date:\s*([^\n]+)/gi)].at(-1);
  if (!match || !match[1]) return null;
  const parsed = Date.parse(match[1].replace(/\s+at\s+/i, ' '));
  return Number.isFinite(parsed) ? parsed : null;
}

async function findApplicantDeals(applicant) {
  if (!isConfigured()) return [];
  const email = clean(applicant.email).toLowerCase();
  const name = clean(applicant.name);
  const filters = [];
  if (email) filters.push({ filters: [{ propertyName: 'description', operator: 'CONTAINS_TOKEN', value: email }] });
  if (!email && name) filters.push({ filters: [{ propertyName: 'dealname', operator: 'CONTAINS_TOKEN', value: name }] });
  if (!filters.length) return [];

  const result = await hubspotRequest('/crm/v3/objects/deals/search', {
    method: 'POST',
    body: {
      filterGroups: filters,
      properties: ['dealname', 'dealstage', 'pipeline', 'description', 'hs_next_step', 'hs_priority'],
      limit: 100
    }
  });
  return result && Array.isArray(result.results) ? result.results : [];
}

function canonicalBindingError() {
  const error = new Error('Canonical funding request requires a previously bound deal with matching request and applicant identity.');
  error.code = 'hubspot_funding_binding_required';
  error.status = 409;
  return error;
}

/** Existing bound deals only. New creates use the application-owned durable reservation. */
async function findCanonicalFundingDeal(applicant, options) {
  const requestId = clean(applicant.external_event_id);
  const email = clean(applicant.email).toLowerCase();
  const id = clean(options && options.preferred_deal_id);
  if (!/^tally:(w4R2Ad|dWvEqN):[A-Za-z0-9_-]+$/.test(requestId) || !email || !id) throw canonicalBindingError();
  const deal = await getDealById(id);
  const description = clean(deal && deal.properties && deal.properties.description);
  const lines = description.split(/\r?\n/);
  const events = lines.filter(line => line.startsWith('External event ID: '));
  const emails = lines.filter(line => line.startsWith('Applicant email: '));
  if (!deal || events.length !== 1 || events[0] !== 'External event ID: ' + requestId ||
      emails.length !== 1 || emails[0].toLowerCase() !== 'applicant email: ' + email) throw canonicalBindingError();
  return {...deal, _match_strategy: 'canonical_request_binding'};
}

async function findApplicantDeal(applicant, options) {
  if (applicant && (applicant.source === 'tally_canonical' || clean(applicant.external_event_id).startsWith('tally:') || options?.canonical_funding === true)) {
    return findCanonicalFundingDeal(applicant, options);
  }
  if (!isConfigured()) return null;
  const email = clean(applicant && applicant.email).toLowerCase();

  const preferredDealId = clean(options && options.preferred_deal_id);
  if (preferredDealId) {
    const preferred = await getDealById(preferredDealId);
    if (preferred) return { ...preferred, _match_strategy: 'preferred_deal_id' };
  }

  const candidates = await findApplicantDeals(applicant);
  if (!candidates.length) return null;

  const eventId = clean(applicant.external_event_id);
  if (eventId) {
    const exact = candidates.filter((deal) => clean(deal.properties && deal.properties.description).split(/\r?\n/).includes('External event ID: ' + eventId));
    if (exact.length === 1) return { ...exact[0], _match_strategy: 'external_event_id' };
    if (exact.length > 1) {
      const error = new Error('Multiple HubSpot deals match the same source email event.');
      error.code = 'hubspot_applicant_deal_ambiguous';
      error.status = 409;
      throw error;
    }
  }

  const eventTime = Date.parse(clean(applicant && applicant.email_date).replace(/\s+at\s+/i, ' '));
  if (options && options.case_start && Number.isFinite(eventTime)) {
    const mergeWindow = 36 * 60 * 60 * 1000;
    const sameCase = candidates
      .map((deal) => ({ deal, ts: parseDealEventTimestamp(deal) }))
      .filter((item) => item.ts !== null && Math.abs(item.ts - eventTime) <= mergeWindow)
      .sort((a, b) => Math.abs(a.ts - eventTime) - Math.abs(b.ts - eventTime));
    if (sameCase.length === 1) return { ...sameCase[0].deal, _match_strategy: 'case_start_window' };
    if (sameCase.length > 1) {
      const error = new Error('Multiple HubSpot deals match the applicant case start; an exact event match is required before updating.');
      error.code = 'hubspot_applicant_deal_ambiguous';
      error.status = 409;
      throw error;
    }
    return null;
  }

  if (candidates.length === 1) return { ...candidates[0], _match_strategy: email ? 'unique_applicant_email' : 'unique_applicant_name' };
  const error = new Error('Multiple HubSpot deals match this applicant; an exact source event match is required before updating.');
  error.code = 'hubspot_applicant_deal_ambiguous';
  error.status = 409;
  throw error;
}

const {stage: applicantDealStage, advance} = require('./funding-deal-stage');
const {outcomeKind} = require('./funding-status-mapping');
const {intakeEvidenceLines,safeIntakeEvidence,validatedFundingType} = require('./email-intake');
const {createHash} = require('node:crypto');

// A provenance note is evidence of intake, NOT applicant correspondence.
// Caller requires a verified worker receipt and a fresh durable direct-sheet
// event marker before authorizing the sole note POST. HubSpot search can lag.
function contactProvenanceIdentity(applicant) {
  const evidence=safeIntakeEvidence(applicant), p=evidence.email_provenance;
  if (applicant?.route_detected!=='Tally Funding Intake' || !p.source_gmail_id ||
      !p.original_message_id || p.original_message_id!==clean(applicant.external_event_id)) return null;
  const marker='intakeprovenance'+createHash('sha256').update(p.source_gmail_id+'|'+p.original_message_id).digest('hex');
  return {evidence,marker};
}
function hasExactProvenanceNote(body,identity) {
  const p=identity.evidence.email_provenance;
  const text=clean(body).replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&');
  if (new RegExp('\\b'+identity.marker+'\\b','i').test(text)) return true;
  if (text.includes(p.original_message_id)) return true;
  return new RegExp('(?:^|[^a-f0-9])'+p.source_gmail_id+'(?![a-f0-9])','i').test(text);
}
function escapeNote(value) {
  return clean(value).replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
}
async function createApplicantProvenanceNote(applicant,contactId,{trustedWorker=false,canCreate=false,replay=false,terminal=false}={},request=hubspotRequest) {
  const identity=contactProvenanceIdentity(applicant);
  const id=clean(contactId);
  if (!trustedWorker || !identity || !/^\d+$/.test(id)) return {status:'skipped',reason:'missing_verified_original_identity'};
  if (terminal) return {status:'skipped',reason:'terminal_history_preserved'};
  const {evidence,marker}=identity, p=evidence.email_provenance;
  const terms=[marker,'*'+p.source_gmail_id+'*'];
  const bare=p.original_message_id.slice(1,-1);
  if (/^[a-z0-9._+@-]{1,190}$/i.test(bare)) terms.push('*'+bare+'*');
  let found;
  try {
    found=await request('/crm/v3/objects/notes/search',{method:'POST',body:{
      filterGroups:terms.map(value=>({filters:[{propertyName:'associations.contact',operator:'EQ',value:id},{propertyName:'hs_note_body',operator:'CONTAINS_TOKEN',value}]})),
      properties:['hs_note_body'],limit:10
    }});
  } catch(_) {return {configured:true,status:'review_required',reason:'provenance_note_lookup_unavailable'};}
  if (!Array.isArray(found?.results) || !Number.isInteger(found.total) || found.total!==found.results.length || found.paging?.next) {
    return {configured:true,status:'review_required',reason:'provenance_note_lookup_unconfirmed'};
  }
  const exact=found.results.filter(note=>hasExactProvenanceNote(note.properties?.hs_note_body,identity));
  if (exact.length===1 && /^\d+$/.test(clean(exact[0].id))) return {configured:true,status:'preserved',reason:'provenance_note_already_attached',note_id:clean(exact[0].id)};
  if (exact.length>0 || found.total>0) return {configured:true,status:'review_required',reason:'provenance_note_match_uncertain'};
  // Search has an eventual-consistency window. A prior durable source receipt,
  // even when search returns nothing, never authorizes a second create attempt.
  if (replay) return {configured:true,status:'review_required',reason:'prior_source_event_no_visible_note'};
  if (!canCreate || !p.original_notification_at || Date.parse(p.original_notification_at)>Date.now()) return {configured:true,status:'review_required',reason:'durable_source_or_exact_timestamp_unconfirmed'};
  const lines=['Verified funding intake provenance',
    'Intake route: Tally Funding Intake',
    ...(validatedFundingType(applicant.requested_funding_type)?['Requested funding type: '+validatedFundingType(applicant.requested_funding_type)]:[]),
    ...intakeEvidenceLines(evidence),
    ...(!evidence.acquisition.source ? ['Acquisition source: not supplied in the notification']:[]),
    'Source notification time: '+p.original_notification_at,
    'Intake evidence marker: '+marker];
  try {
    const note=await request('/crm/v3/objects/notes',{method:'POST',body:{
      properties:{hs_timestamp:p.original_notification_at,hs_note_body:lines.map(line=>'<p>'+escapeNote(line)+'</p>').join('')},
      associations:[{to:{id},types:[{associationCategory:'HUBSPOT_DEFINED',associationTypeId:202}]}]
    }});
    if (!/^\d+$/.test(clean(note?.id))) throw Error('unconfirmed_note');
    return {configured:true,status:'created',note_id:clean(note.id)};
  } catch(_) {
    // Never retry a possibly accepted create, even if another CRM sink is retried.
    return {configured:true,status:'failed',code:'hubspot_contact_provenance_create_uncertain',http_status:409};
  }
}
async function upsertApplicantDeal(applicant, contactId, options) {
  if (!isConfigured()) return { configured: false, status: 'not_configured' };
  const existing = await findApplicantDeal(applicant, options || {});
  if (applicant.source === 'tally_canonical' || clean(applicant.external_event_id).startsWith('tally:') || options?.canonical_funding === true) {
    // A replay must not overwrite stage, description or operator notes.
    // Binding is verified before any association write; never create or fall back.
    if (!existing) throw canonicalBindingError();
    if (contactId) await hubspotRequest('/crm/v3/objects/deals/' + existing.id + '/associations/contacts/' + contactId + '/deal_to_contact', {method:'PUT'});
    return {configured:true,status:'preserved',deal_id:existing.id,contact_association:contactId?'created':'not_requested',match_strategy:'canonical_request_binding'};
  }
  if (existing && (applicant.source === 'reconciliation_backfill' ||
      existing._match_strategy === 'external_event_id' ||
      (parseDealEventTimestamp(existing) !== null &&
       Date.parse(clean(applicant.email_date).replace(/\s+at\s+/i, ' ')) <= parseDealEventTimestamp(existing)))) {
    if (contactId) await hubspotRequest('/crm/v3/objects/deals/' + existing.id + '/associations/contacts/' + contactId + '/deal_to_contact', { method: 'PUT' });
    return { configured: true, status: 'preserved', deal_id: existing.id, contact_association: contactId ? 'created' : 'not_requested', match_strategy: existing._match_strategy };
  }
  if (options?.historical_replay || applicant.source === 'reconciliation_backfill' &&
      Number.isFinite(Date.parse(clean(applicant.email_date))) &&
      Date.now() - Date.parse(clean(applicant.email_date)) > 30 * 86400000) {
    if (!existing) return { configured: true, status: 'skipped', reason: 'historical_record_only', deal_id: null };
    if (contactId) await hubspotRequest('/crm/v3/objects/deals/' + existing.id + '/associations/contacts/' + contactId + '/deal_to_contact', {method:'PUT'});
    return { configured: true, status: 'preserved', deal_id: existing.id, match_strategy: existing._match_strategy };
  }
  const providerResult = outcomeKind(applicant.status) === 'provider_result';
  // An unmatched provider result may establish an open intake record; it never closes an opportunity.
  // For a matched case, retain its stage and next action while recording the provider outcome.
  const nextStage = applicantDealStage(applicant.status) || (providerResult ? applicantDealStage('New Application') : null);
  if (!nextStage) return {configured:true,status:'manual_review',reason:'unmapped_stage',deal_id:existing?.id || null};
  const dealName = (clean(applicant.name) || clean(applicant.email)) + ' | Funding Applicant | ' + clean(applicant.route_detected || 'Unknown');
  const description = [
    'Source: ' + clean(applicant.source || 'forwarded_email'),
    'Original email subject: ' + clean(applicant.email_subject),
    'Original email date: ' + clean(applicant.email_date),
    'Applicant email: ' + clean(applicant.email),
    'Phone: ' + clean(applicant.phone),
    'Business name: ' + clean(applicant.business_name || 'Not yet confirmed'),
    'Route detected: ' + clean(applicant.route_detected || 'Unknown'),
    ...intakeEvidenceLines(applicant),
    'Monthly revenue: ' + clean(applicant.monthly_revenue || 'Unknown'),
    'Desired funding: ' + clean(applicant.desired_funding_amount || 'Unknown'),
    ...(validatedFundingType(applicant.requested_funding_type)?['Requested funding type: '+validatedFundingType(applicant.requested_funding_type)]:[]),
    'City/State: ' + [clean(applicant.city), clean(applicant.state)].filter(Boolean).join(', '),
    'Current status: ' + clean(applicant.status || 'Unknown'),
    ...(providerResult ? ['Provider result (not whole-case closure): ' + clean(applicant.routing_outcome || applicant.status)] : []),
    'External event ID: ' + clean(applicant.external_event_id)
  ].join('\n');

  const properties = {
    dealname: dealName,
    dealstage: nextStage,
    pipeline: 'default',
    dealtype: 'newbusiness',
    description,
    hs_next_step: ['closedwon','closedlost'].includes(nextStage) ? 'None' : 'Review latest applicant notification'
  };
  let updateProperties = properties;
  if (existing) {
    const incomingEventTime = Date.parse(clean(applicant.email_date).replace(/\s+at\s+/i, ' '));
    const existingEventTime = parseDealEventTimestamp(existing);
    const canAdvanceStage = !providerResult && advance(existing,nextStage) && Number.isFinite(incomingEventTime) &&
      (existingEventTime === null || incomingEventTime >= existingEventTime);
    updateProperties = {
      description: [clean(existing.properties?.description), properties.description].filter(Boolean).join('\n\n'),
      hs_next_step: clean(existing.properties?.hs_next_step) || properties.hs_next_step,
      ...(canAdvanceStage ? { dealstage: properties.dealstage } : {})
    };
  }

  let deal;
  let status;
  let writeMode = 'full';
  try {
    if (existing) {
      deal = await hubspotRequest('/crm/v3/objects/deals/' + existing.id, {
        method: 'PATCH',
        body: { properties: updateProperties }
      });
      status = 'updated';
    } else {
      deal = await hubspotRequest('/crm/v3/objects/deals', {
        method: 'POST',
        body: { properties }
      });
      status = 'created';
    }
  } catch (error) {
    if (error && error.code === 'hubspot_error' && error.status === 409 && !existing) {
      const raced = await findApplicantDeal(applicant, options || {});
      if (!raced) throw error;
      deal = raced;
      status = 'preserved_after_conflict';
    } else if (error && error.code === 'hubspot_error' && error.status === 400) {
      const minimalProperties = existing
        ? {
            description: updateProperties.description,
            ...(updateProperties.dealstage ? { dealstage: updateProperties.dealstage } : {})
          }
        : {
            dealname: properties.dealname,
            dealstage: properties.dealstage,
            pipeline: properties.pipeline,
            description: properties.description
          };
      writeMode = 'minimal_fallback';
      if (existing) {
        deal = await hubspotRequest('/crm/v3/objects/deals/' + existing.id, {
          method: 'PATCH',
          body: { properties: minimalProperties }
        });
        status = 'updated';
      } else {
        deal = await hubspotRequest('/crm/v3/objects/deals', {
          method: 'POST',
          body: { properties: minimalProperties }
        });
        status = 'created';
      }
    } else {
      throw error;
    }
  }

  let association = 'not_requested';
  if (contactId && deal && deal.id) {
    try {
      await hubspotRequest('/crm/v3/objects/deals/' + deal.id + '/associations/contacts/' + contactId + '/deal_to_contact', {
        method: 'PUT'
      });
      association = 'created';
    } catch (error) {
      throw error;
    }
  }

  return {
    configured: true,
    status,
    deal_id: deal.id || (existing && existing.id),
    contact_association: association,
    write_mode: writeMode,
    match_strategy: existing && existing._match_strategy ? existing._match_strategy : 'created_new'
  };
}

// Called only by the internal dispatch worker after acquiring a durable reservation.
async function createReservedFundingDeal(applicant, reservation) {
  const id=clean(applicant?.external_event_id);
  const line=(v)=>clean(v).replace(/[\r\n]+/g,' ').slice(0,500);
  const email=line(applicant?.email).toLowerCase();
  if (!isConfigured() || !/^tally:(w4R2Ad|dWvEqN):[A-Za-z0-9_-]{1,128}$/.test(id)
      || applicant.source!=='tally_canonical' || reservation?.request_id!==id
      || reservation.state!=='creating' || !reservation.attempt_id || reservation.hubspot_deal_id
      || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !line(applicant.name)) throw canonicalBindingError();
  const stage=applicantDealStage(applicant.status);
  if (!stage) throw canonicalBindingError();
  const contact=await upsertApplicantContact({...applicant,email});
  if (!/^\d+$/.test(clean(contact.contact_id))) throw canonicalBindingError();
  const properties={
    dealname:line(applicant.name)+' | Funding Applicant | '+line(applicant.route_detected),
    pipeline:'default',dealstage:stage,dealtype:'newbusiness',
    description:['Source: tally_canonical','Applicant email: '+email,'External event ID: '+id,
      'Funding classification: '+line(applicant.route_detected),'Requested funding: '+line(applicant.desired_funding_amount),
      'Current status: '+line(applicant.status)].join('\n'),
    hs_next_step:'Review funding request'
  };
  // Single POST, including association; no fallback or retry after uncertain response.
  const deal=await hubspotRequest('/crm/v3/objects/deals',{method:'POST',body:{properties,
    associations:[{to:{id:clean(contact.contact_id)},types:[{associationCategory:'HUBSPOT_DEFINED',associationTypeId:3}]}]}});
  if (!/^\d+$/.test(clean(deal?.id))) throw canonicalBindingError();
  return {deal_id:clean(deal.id)};
}

module.exports = {
  createReservedFundingDeal,
  contactProvenanceIdentity,
  createApplicantProvenanceNote,
  isConfigured,
  hubspotRequest,
  findContactByEmail,
  upsertContact,
  createTask,
  safeApplicantContactUpdateProperties,
  upsertApplicantContact,
  archiveCrmObject,
  getDealById,
  parseDealEventTimestamp,
  findApplicantDeals,
  findApplicantDeal,
  upsertApplicantDeal
};
