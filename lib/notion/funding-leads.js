'use strict';

const crypto = require('crypto');
const {outcomeKind,isTerminalCaseStatus} = require('../funding-status-mapping');
const {safeIntakeEvidence} = require('../email-intake');

const NOTION_API_VERSION = '2022-06-28';
const NOTION_BASE_URL = 'https://api.notion.com/v1';

function clean(value) {
  return value === undefined || value === null ? '' : String(value).trim();
}

function configured() {
  return Boolean(process.env.NOTION_API_KEY && process.env.NOTION_FUNDING_LEADS_DB_ID);
}

function requiredConfig() {
  const apiKey = clean(process.env.NOTION_API_KEY);
  const databaseId = clean(process.env.NOTION_FUNDING_LEADS_DB_ID);
  if (!apiKey || !databaseId) {
    const error = new Error('Funding Leads Notion storage is not configured.');
    error.code = 'funding_leads_not_configured';
    error.status = 503;
    error.details = {
      missing: [
        ...(!apiKey ? ['NOTION_API_KEY'] : []),
        ...(!databaseId ? ['NOTION_FUNDING_LEADS_DB_ID'] : [])
      ]
    };
    throw error;
  }
  return { apiKey, databaseId };
}

async function notionRequest(path, options) {
  const config = requiredConfig();
  if (typeof fetch !== 'function') {
    const error = new Error('Global fetch is required.');
    error.code = 'runtime_not_supported';
    error.status = 500;
    throw error;
  }

  const response = await fetch(`${NOTION_BASE_URL}${path}`, {
    method: options && options.method ? options.method : 'GET',
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      'Notion-Version': NOTION_API_VERSION,
      'Content-Type': 'application/json'
    },
    ...(options && options.body !== undefined ? { body: JSON.stringify(options.body) } : {})
  });

  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch (error) {
      data = { raw: text };
    }
  }

  if (!response.ok) {
    const error = new Error(data && data.message ? data.message : 'Notion Funding Leads request failed.');
    error.code = data && data.code ? data.code : 'notion_error';
    error.status = response.status || 502;
    error.details = data;
    throw error;
  }
  return data;
}

function title(value) {
  return { title: [{ text: { content: clean(value).slice(0, 2000) || 'Untitled Funding Lead' } }] };
}

function richText(value) {
  const normalized = clean(value);
  return { rich_text: normalized ? [{ text: { content: normalized.slice(0, 2000) } }] : [] };
}

function email(value) {
  return { email: clean(value).toLowerCase() || null };
}

function phone(value) {
  return { phone_number: clean(value) || null };
}

function number(value) {
  const parsed = Number(value);
  return { number: Number.isFinite(parsed) ? parsed : null };
}

function checkbox(value) {
  return { checkbox: Boolean(value) };
}

function select(value) {
  const normalized = clean(value);
  return { select: normalized ? { name: normalized } : null };
}

function status(value) {
  const normalized = clean(value);
  return { status: normalized ? { name: normalized } : null };
}

function url(value) {
  return { url: clean(value) || null };
}

function date(value) {
  const normalized = clean(value);
  return { date: normalized ? { start: normalized } : null };
}

function extractRichText(property) {
  const values = property && Array.isArray(property.rich_text) ? property.rich_text : [];
  return values.map((item) => item && item.plain_text || '').join('').trim();
}

function extractEmail(property) {
  return clean(property && property.email).toLowerCase();
}

function extractTitle(property) {
  const values = property && Array.isArray(property.title) ? property.title : [];
  return values.map((item) => item && item.plain_text || '').join('').trim();
}

function extractPhone(property) {
  return clean(property && property.phone_number);
}

function extractNumber(property) {
  return property && Number.isFinite(property.number) ? property.number : null;
}

function extractSelect(property) {
  return clean(property && property.select && property.select.name);
}

function extractStatus(property) {
  return clean(property && property.status && property.status.name);
}

function extractDate(property) {
  return clean(property && property.date && property.date.start);
}

function parseJsonRichText(property) {
  const value = extractRichText(property);
  if (!value) return {};
  try { return JSON.parse(value); } catch (_) { return {}; }
}

// Strict projection of the portal's canonical Tally receipt; not email reconciliation.
function canonicalFundingPage(page, requestId, organizationId, databaseId) {
 const props=page?.properties || {};
 const audit=parseJsonRichText(props['API Payload']);
 const ctx=audit.funding_context;
 const uuid=(v)=>clean(v).replace(/-/g,'').toLowerCase();
 const match=/^tally:(w4R2Ad|dWvEqN):([A-Za-z0-9_-]{1,128})$/.exec(requestId);
 if(!match || !page?.id || page.archived || page.in_trash || !databaseId ||
    page.parent?.type!=='database_id' || uuid(page.parent.database_id)!==uuid(databaseId) ||
    extractRichText(props['External Lead ID'])!==requestId || audit.source!=='tally' ||
    audit.form_id!==match[1] || audit.submission_id!==match[2] || audit.external_lead_id!==requestId ||
    audit.stage!==(match[1]==='w4R2Ad'?'funding_application':'funding_intake') ||
    !audit.webhook_event_id || extractRichText(props['Webhook Event ID'])!==audit.webhook_event_id ||
    ctx?.schema_version!==1 || ctx.request_id!==requestId ||
    props['Consent Received']?.checkbox!==true ||
    !ctx.consent?.recorded_at || extractDate(props['Consent Timestamp'])!==ctx.consent.recorded_at) return null;
 return {request_id:requestId,organization_id:organizationId,notion_page_id:page.id,
   classification:ctx.funding_classification,consent:ctx.consent,
   applicant:{name:extractRichText(props['Contact Name']),email:extractEmail(props.Email),
     phone:extractPhone(props.Phone),business_name:extractRichText(props.Company),
     desired_funding_amount:clean(ctx.request_amount?.original)}};
}
async function loadCanonicalFundingRequest(requestId, organizationId) {
 if(!/^tally:(w4R2Ad|dWvEqN):[A-Za-z0-9_-]{1,128}$/.test(requestId) || !organizationId) return null;
 const {databaseId}=requiredConfig();
 const result=await notionRequest('/databases/'+databaseId+'/query',{method:'POST',body:{
   filter:{property:'External Lead ID',rich_text:{equals:requestId}},page_size:2}});
 if(result?.has_more || result?.results?.length!==1) return null;
 return canonicalFundingPage(result.results[0],requestId,organizationId,databaseId);
}

function emailLeadPageToApplicant(page) {
  const properties = page && page.properties ? page.properties : {};
  const audit = parseJsonRichText(properties['API Payload']);
  const name = extractRichText(properties['Contact Name']) || extractTitle(properties.Name) || extractEmail(properties.Email);
  const lifecycle = extractStatus(properties['Review Status']) || extractStatus(properties['Lead Status']);
  return {
    notion_page_id: page && page.id || null,
    external_event_id: extractRichText(properties['Webhook Event ID']) || clean(audit.source_event_id),
    name,
    email: extractEmail(properties.Email),
    phone: extractPhone(properties.Phone),
    business_name: extractRichText(properties.Company) || extractRichText(properties['Business Name']),
    monthly_revenue: extractNumber(properties['Monthly Revenue']),
    lowest_monthly_revenue: extractNumber(properties['Revenue (Lowest Monthly)']),
    account_type: extractSelect(properties['Account Type']),
    state: extractRichText(properties.State),
    status: clean(audit.status) || lifecycle || 'Unknown',
    route_detected: clean(audit.route_detected) || 'Unknown',
    ...safeIntakeEvidence(audit),
    routing_outcome: clean(audit.routing_outcome),
    source: 'reconciliation_backfill',
    email_subject: clean(audit.email_subject),
    email_from: clean(audit.email_from),
    email_date: clean(audit.email_date),
    raw_body_preview: ''
  };
}

async function listImportedEmailFundingLeads(options) {
  const config = requiredConfig();
  const limit = Math.max(1, Math.min(Number(options && options.limit) || 250, 500));
  let cursor = clean(options && options.start_cursor) || undefined;
  const pages = [];

  while (pages.length < limit) {
    const pageSize = Math.min(100, limit - pages.length);
    const body = {
      filter: {
        property: 'Submission Method',
        select: { equals: 'Imported Email' }
      },
      sorts: [{ timestamp: 'created_time', direction: 'ascending' }],
      page_size: pageSize
    };
    if (cursor) body.start_cursor = cursor;
    const result = await notionRequest(`/databases/${config.databaseId}/query`, { method: 'POST', body });
    const batch = result && Array.isArray(result.results) ? result.results : [];
    pages.push(...batch);
    if (!result || !result.has_more || !result.next_cursor || !batch.length) {
      cursor = null;
      break;
    }
    cursor = result.next_cursor;
  }

  return {
    pages,
    has_more: Boolean(cursor),
    next_cursor: cursor || null
  };
}

async function updateEmailFundingLeadReconciliation(pageId, summary) {
  if (!configured() || !clean(pageId)) return { configured: configured(), status: 'skipped' };
  const failures = summary && Array.isArray(summary.failures) ? summary.failures : [];
  const text = failures.length
    ? failures.map((item) => `${item.system}: ${item.message || item.code || 'failed'}`).join(' | ').slice(0, 1900)
    : '';
  const page = await notionRequest(`/pages/${pageId}`, {
    method: 'PATCH',
    body: {
      properties: {
        'Last Sync Time': date(new Date().toISOString()),
        'Sync Error': richText(text)
      }
    }
  });
  return { configured: true, status: 'updated', notion_page_id: page && page.id || pageId };
}

function fundingTier(value) {
  const map = {
    highly_fundable: 'Strong',
    fundable_review: 'Review Ready',
    selective_programs: 'Needs Prep',
    not_ready_fixable: 'Not Ready'
  };
  return map[clean(value)] || 'Unknown';
}

function leadPriority(value) {
  const map = {
    hot: 'Hot',
    warm: 'Warm',
    nurture: 'Nurture',
    education: 'Low',
    manual_review: 'Low'
  };
  return map[clean(value)] || 'Low';
}

function safeAuditEnvelope(request, requestId) {
  return JSON.stringify({
    schema_version: request.schema_version,
    idempotency_key: request.idempotency_key,
    source_system: request.source_system,
    source_event_id: request.source_event_id || null,
    lead_id: request.lead.lead_id,
    request_id: requestId
  });
}

function buildProperties(request, requestId, attribution, options) {
  const lead = request.lead;
  const applicant = lead.applicant;
  const properties = {
    Name: title(`${applicant.business_name} — ${lead.lead_id}`),
    'External Lead ID': richText(lead.lead_id),
    'Business Name': richText(applicant.business_name),
    'Contact Name': richText(`${applicant.first_name} ${applicant.last_name}`),
    Email: email(applicant.email),
    Phone: phone(applicant.phone),
    State: richText(applicant.state),
    'Monthly Revenue': number(lead.answers.monthly_revenue),
    'Funding Readiness Score': number(lead.score_result.score),
    'Funding Readiness Tier': select(fundingTier(lead.score_result.tier && lead.score_result.tier.id)),
    'Lead Priority': select(leadPriority(lead.lead_priority)),
    'Manual Review Recommended': checkbox(lead.manual_review_recommended),
    'Lead Status': status('New'),
    'Partner ID': richText(lead.partner_id),
    'Tracking Link ID': richText(lead.tracking_link_id),
    'Campaign ID': richText(lead.campaign_id),
    'Widget ID': richText(lead.widget_id),
    'Source URL': url(lead.source_url),
    'UTM Source': richText(lead.utm_source),
    'UTM Medium': richText(lead.utm_medium),
    'UTM Campaign': richText(lead.utm_campaign),
    'UTM Term': richText(lead.utm_term),
    'UTM Content': richText(lead.utm_content),
    'Consent Received': checkbox(lead.consent && lead.consent.contact && lead.consent.privacy),
    'Consent Timestamp': date(lead.consent && lead.consent.captured_at),
    'API Payload': richText(safeAuditEnvelope(request, requestId))
  };

  if (attribution && attribution.partnerPageId) {
    properties.Partner = { relation: [{ id: attribution.partnerPageId }] };
    properties['Tracking Link'] = {
      relation: attribution.trackingLinkPageId
        ? [{ id: attribution.trackingLinkPageId }]
        : []
    };
  } else if (options && options.isUpdate && attribution && attribution.status === 'direct') {
    properties.Partner = { relation: [] };
    properties['Tracking Link'] = { relation: [] };
  }

  return properties;
}

async function findByExternalLeadId(leadId) {
  const config = requiredConfig();
  const result = await notionRequest(`/databases/${config.databaseId}/query`, {
    method: 'POST',
    body: {
      filter: {
        property: 'External Lead ID',
        rich_text: { equals: leadId }
      },
      page_size: 1
    }
  });
  return result && result.results && result.results[0] ? result.results[0] : null;
}

function assertNoIdentityConflict(existing, request) {
  if (!existing || !existing.properties) return;
  const existingEmail = extractEmail(existing.properties.Email);
  const existingBusiness = extractRichText(existing.properties['Business Name']).toLowerCase();
  const incomingEmail = clean(request.lead.applicant.email).toLowerCase();
  const incomingBusiness = clean(request.lead.applicant.business_name).toLowerCase();

  if ((existingEmail && existingEmail !== incomingEmail) || (existingBusiness && existingBusiness !== incomingBusiness)) {
    const error = new Error('The lead_id is already associated with a different applicant identity.');
    error.code = 'lead_conflict';
    error.status = 409;
    throw error;
  }
}

function isReplay(existing, request) {
  if (!existing || !existing.properties) return false;
  const audit = extractRichText(existing.properties['API Payload']);
  if (!audit) return false;
  try {
    const parsed = JSON.parse(audit);
    return parsed.idempotency_key === request.idempotency_key;
  } catch (error) {
    return false;
  }
}

async function upsertFundingLead(request, requestId, attribution) {
  if (clean(process.env.LEAD_ROUTER_STORAGE_MODE).toLowerCase() === 'prepare') {
    return {
      result: 'prepared',
      page: null,
      prepared_properties: buildProperties(request, requestId, attribution)
    };
  }

  const config = requiredConfig();
  const existing = await findByExternalLeadId(request.lead.lead_id);
  assertNoIdentityConflict(existing, request);

  if (isReplay(existing, request)) {
    return { result: 'duplicate_replayed', page: existing };
  }

  if (existing && existing.id) {
    const properties = buildProperties(request, requestId, attribution, { isUpdate: true });
    const page = await notionRequest(`/pages/${existing.id}`, {
      method: 'PATCH',
      body: { properties }
    });
    return { result: 'updated', page };
  }

  const properties = buildProperties(request, requestId, attribution);
  const page = await notionRequest('/pages', {
    method: 'POST',
    body: {
      parent: { database_id: config.databaseId },
      properties
    }
  });
  return { result: 'created', page };
}

function stableEmailLeadId(emailAddress, eventDate, route) {
  const normalized = clean(emailAddress).toLowerCase();
  if (!normalized) return '';
  const parsed = parseEmailEventTimestamp(eventDate);
  const day = parsed === null ? '' : new Date(parsed).toISOString().slice(0, 10);
  const key = [normalized, day, clean(route).toLowerCase()].filter(Boolean).join('|');
  return 'maillead_' + crypto.createHash('sha256').update(key || normalized).digest('hex').slice(0, 24);
}

function isEmailCaseStartEvent(applicant) {
  const statusValue = clean(applicant && applicant.status).toLowerCase();
  const route = clean(applicant && applicant.route_detected).toLowerCase();
  return /submission started|submission received|application started/.test(statusValue) &&
    /bankbreezy|tally funding intake|hubspot form|moonshine pre-qualification/.test(route);
}

function numericMoney(value) {
  const raw = clean(value);
  if (!raw) return null;
  if (/less than|under|below|more than|over|up to|\+|[-–—]\s*\$?\s*[\d,.]+/i.test(raw)) return null;
  const match = raw.match(/\$?\s*([\d,]+(?:\.\d{1,2})?)/);
  if (!match) return null;
  const parsed = Number(match[1].replace(/,/g, ''));
  return Number.isFinite(parsed) ? parsed : null;
}

function validPersonName(value) {
  const normalized = clean(value);
  return Boolean(
    normalized &&
    normalized.length <= 120 &&
    !/@/.test(normalized) &&
    !/(bankbreezy|giggle|submission|subject:|application|funding request|notification)/i.test(normalized)
  );
}

function normalizedAccountType(value) {
  const normalized = clean(value).toLowerCase();
  if (/personal|in your personal name/.test(normalized)) return 'personal';
  if (/business/.test(normalized)) return 'business';
  return '';
}

function initialEmailLifecycle(value) {
  const normalized = clean(value).toLowerCase();
  const outcome = outcomeKind(value);
  if (outcome === 'funded') return { lead: 'Won', review: 'Funded' };
  if (outcome === 'closed_lost') return { lead: 'Lost', review: 'Declined' };
  if (outcome === 'provider_result') return { lead: 'New', review: 'Received' };
  if (/bank connection pending|bank not connected|application incomplete|missing|waiting|documents requested/.test(normalized)) {
    return { lead: 'Needs Applicant Action', review: 'Missing Info' };
  }
  if (/submitted|funding request created/.test(normalized)) return { lead: 'In Progress', review: 'Submitted' };
  if (/under review|in review|underwriting/.test(normalized)) return { lead: 'In Progress', review: 'In Underwriting' };
  return { lead: 'New', review: 'Received' };
}

function safeEmailAuditEnvelope(applicant, existingAudit) {
  const prior=safeIntakeEvidence(existingAudit);
  const incoming=safeIntakeEvidence(applicant);
  // Preserve the original first-touch evidence when later provider updates
  // replace the latest email audit envelope. Do not overwrite known attribution.
  const acquisition={...incoming.acquisition,...prior.acquisition};
  const provenance=Object.keys(prior.email_provenance).length ? prior.email_provenance : incoming.email_provenance;
  return JSON.stringify({
    source_system: 'cloudflare_forwarded_email',
    source_event_id: clean(applicant.external_event_id) || null,
    email: clean(applicant.email).toLowerCase(),
    email_subject: clean(applicant.email_subject) || null,
    email_from: clean(applicant.email_from) || null,
    email_date: clean(applicant.email_date) || null,
    route_detected: clean(applicant.route_detected) || null,
    status: clean(applicant.status) || null,
    ...(Object.keys(acquisition).length ? { acquisition } : {}),
    ...(Object.keys(provenance).length ? { email_provenance:provenance } : {}),
    ...(outcomeKind(applicant.status) === 'provider_result' ? {
      outcome_scope: 'provider_only', routing_outcome: clean(applicant.routing_outcome).slice(0,500) || null
    } : {})
  });
}

function buildEmailFundingLeadProperties(applicant, options) {
  const isUpdate = Boolean(options && options.isUpdate);
  const personName = validPersonName(applicant.name) ? clean(applicant.name) : '';
  const monthlyRevenue = numericMoney(applicant.monthly_revenue);
  const lowestMonthlyRevenue = numericMoney(applicant.lowest_monthly_revenue);
  const accountType = normalizedAccountType(applicant.account_type);
  const properties = {};

  if (!isUpdate) {
    const lifecycle = initialEmailLifecycle(applicant.status);
    properties.Name = title(personName || clean(applicant.email));
    properties['External Lead ID'] = richText(stableEmailLeadId(applicant.email, applicant.email_date, applicant.route_detected));
    properties['Lead Status'] = status(lifecycle.lead);
    properties['Review Status'] = status(lifecycle.review);
    properties['Intake Channel'] = select('Email');
    properties['Submission Method'] = select('Imported Email');
  } else {
    if (personName) properties.Name = title(personName);
    if (options && options.applyLifecycle && outcomeKind(applicant.status) !== 'provider_result') {
      const lifecycle = initialEmailLifecycle(applicant.status);
      properties['Lead Status'] = status(lifecycle.lead);
      properties['Review Status'] = status(lifecycle.review);
    }
  }

  if (personName) properties['Contact Name'] = richText(personName);
  if (clean(applicant.email)) properties.Email = email(applicant.email);
  if (clean(applicant.phone)) properties.Phone = phone(applicant.phone);
  if (clean(applicant.business_name)) properties.Company = richText(applicant.business_name);
  if (clean(applicant.state)) properties.State = richText(applicant.state);
  if (monthlyRevenue !== null) properties['Monthly Revenue'] = number(monthlyRevenue);
  if (lowestMonthlyRevenue !== null) properties['Revenue (Lowest Monthly)'] = number(lowestMonthlyRevenue);
  if (accountType) properties['Account Type'] = select(accountType);
  if (clean(applicant.external_event_id)) properties['Webhook Event ID'] = richText(applicant.external_event_id);

  // These are existing UTM properties, not native CRM traffic-source labels.
  // Only populate blank properties using explicit observed UTM fields.
  const utmProperties={utm_source:'UTM Source',utm_medium:'UTM Medium',utm_campaign:'UTM Campaign',utm_term:'UTM Term',utm_content:'UTM Content'};
  const evidence=safeIntakeEvidence(applicant);
  for (const [key,label] of Object.entries(utmProperties)) {
    if (evidence.acquisition[key] && (!isUpdate || options?.existing && !extractRichText(options.existing.properties?.[label]))) {
      properties[label]=richText(evidence.acquisition[key]);
    }
  }
  properties['Last Sync Time'] = date(new Date().toISOString());
  const audit=safeEmailAuditEnvelope(applicant,options?.existing ? pageEmailAudit(options.existing) : null);
  // Notion limits each rich-text item to 2,000 characters. Preserve valid JSON
  // rather than silently truncating the acquisition/provenance at the end.
  const chars=Array.from(audit);
  properties['API Payload']={rich_text:Array.from({length:Math.ceil(chars.length/1000)},(_,i)=>({text:{content:chars.slice(i*1000,(i+1)*1000).join('')}}))};
  return properties;
}

function parseEmailEventTimestamp(value) {
  const normalized = clean(value).replace(/\s+at\s+/i, ' ');
  if (!normalized) return null;
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

function pageEmailAudit(page) {
  return parseJsonRichText(page && page.properties && page.properties['API Payload']);
}

function pageEmailEventTimestamp(page) {
  const audit = pageEmailAudit(page);
  const fromAudit = parseEmailEventTimestamp(audit && (audit.email_date || audit.created_at || audit.submitted_at || audit.funding_context?.consent?.recorded_at));
  if (fromAudit !== null) return fromAudit;
  return parseEmailEventTimestamp(page && page.created_time);
}

function shouldApplyEmailLifecycle(existing, applicant) {
  if (outcomeKind(applicant?.status) === 'provider_result' ||
      isTerminalCaseStatus(extractStatus(existing?.properties?.['Lead Status']))) return false;
  const incoming = parseEmailEventTimestamp(applicant && applicant.email_date);
  const current = pageEmailEventTimestamp(existing);
  if (incoming === null) return false;
  if (current === null) return true;
  return incoming >= current;
}

function selectEmailFundingLeadMatch(matches, applicant) {
  const pages = Array.isArray(matches) ? matches : [];
  if (!pages.length) return null;

  const incomingEventId = clean(applicant && applicant.external_event_id);
  if (incomingEventId) {
    const exact = pages.filter((page) =>
      extractRichText(page && page.properties && page.properties['Webhook Event ID']) === incomingEventId
    );
    if (exact.length === 1) return exact[0];
    if (exact.length > 1) throw Object.assign(new Error('Multiple Notion pages match source event.'), { code: 'email_identity_conflict', status: 409 });
  }

  const eventTime = parseEmailEventTimestamp(applicant && applicant.email_date);
  if (eventTime !== null) {
    const scored = pages
      .map((page) => {
        const ts = pageEmailEventTimestamp(page);
        return ts === null ? null : { page, ts, diff: Math.abs(ts - eventTime) };
      })
      .filter(Boolean)
      .sort((a, b) => a.diff - b.diff);

    const closest = scored[0];
    const mergeWindow = 36 * 60 * 60 * 1000;
    if (isEmailCaseStartEvent(applicant)) {
      const possible = scored.filter(item => item.diff <= mergeWindow);
      if (possible.length > 1) throw Object.assign(new Error('Multiple Notion pages share the same event window.'), {code:'email_identity_conflict',status:409});
      if (closest && closest.diff <= mergeWindow) return closest.page;
      return null;
    }

    if (closest && closest.diff <= mergeWindow) return closest.page;
    const preceding = scored
      .filter((item) => item.ts <= eventTime)
      .sort((a, b) => b.ts - a.ts);
    const followupWindow = 180 * 24 * 60 * 60 * 1000;
    if (preceding.length && (eventTime - preceding[0].ts) <= followupWindow) return preceding[0].page;
  }

  if (pages.length === 1 && !isEmailCaseStartEvent(applicant)) return pages[0];
  if (isEmailCaseStartEvent(applicant)) return null;

  const error = new Error('Multiple Funding Leads records share the same applicant email and no case-safe match was found.');
  error.code = 'email_identity_conflict';
  error.status = 409;
  error.details = {
    email: clean(applicant && applicant.email).toLowerCase(),
    page_ids: pages.map((page) => page.id)
  };
  throw error;
}

async function findEmailFundingLeadByEmail(emailAddress, applicant) {
  const config = requiredConfig();
  const normalized = clean(emailAddress).toLowerCase();
  if (!normalized) return null;

  const result = await notionRequest(`/databases/${config.databaseId}/query`, {
    method: 'POST',
    body: {
      filter: {
        property: 'Email',
        email: { equals: normalized }
      },
      page_size: 100
    }
  });

  const matches = result && Array.isArray(result.results) ? result.results : [];
  return selectEmailFundingLeadMatch(matches, {
    ...(applicant || {}),
    email: normalized
  });
}

function isEmailEventReplay(existing, applicant) {
  if (!existing || !existing.properties) return false;
  const incomingEventId = clean(applicant.external_event_id);
  if (!incomingEventId) return false;
  return extractRichText(existing.properties['Webhook Event ID']) === incomingEventId;
}

async function archiveFundingLeadPage(pageId) {
  if (!configured() || !clean(pageId)) return { configured: configured(), status: 'skipped' };
  const page = await notionRequest(`/pages/${clean(pageId)}`, {
    method: 'PATCH',
    body: { archived: true }
  });
  return { configured: true, status: 'archived', notion_page_id: page && page.id || clean(pageId) };
}

async function upsertEmailFundingLead(applicant) {
  if (!clean(applicant && applicant.email)) {
    return { configured: configured(), status: 'skipped', reason: 'missing_email' };
  }
  if (!configured()) return { configured: false, status: 'not_configured' };

  const config = requiredConfig();
  const existing = await findEmailFundingLeadByEmail(applicant.email, applicant);

  const canonicalTally = existing && /^tally:w4R2Ad:/.test(extractRichText(existing.properties?.['External Lead ID']));
  if (canonicalTally) {
    const saved = pageEmailEventTimestamp(existing);
    const incoming = parseEmailEventTimestamp(applicant.email_date);
    if (applicant.route_detected !== 'Tally Funding Intake' || saved === null || incoming === null || Math.abs(saved - incoming) > 120000) {
      throw Object.assign(new Error('Canonical Tally lead needs explicit matching before email projection.'), { code: 'email_identity_conflict', status: 409 });
    }
    return { configured: true, status: 'preserved', notion_page_id: existing.id,
      external_lead_id: extractRichText(existing.properties['External Lead ID']) };
  }
  if (existing && isEmailEventReplay(existing, applicant)) {
    return {
      configured: true,
      status: 'duplicate_replayed',
      notion_page_id: existing.id,
      external_lead_id: extractRichText(existing.properties['External Lead ID']) || stableEmailLeadId(applicant.email, applicant.email_date, applicant.route_detected)
    };
  }

  if (existing && existing.id) {
    const page = await notionRequest(`/pages/${existing.id}`, {
      method: 'PATCH',
      body: {
        properties: buildEmailFundingLeadProperties(applicant, {
          isUpdate: true,
          existing,
          applyLifecycle: shouldApplyEmailLifecycle(existing, applicant)
        })
      }
    });
    return {
      configured: true,
      status: 'updated',
      notion_page_id: page.id || existing.id,
      external_lead_id: extractRichText(existing.properties['External Lead ID']) || stableEmailLeadId(applicant.email, applicant.email_date, applicant.route_detected)
    };
  }

  const page = await notionRequest('/pages', {
    method: 'POST',
    body: {
      parent: { database_id: config.databaseId },
      properties: buildEmailFundingLeadProperties(applicant, { isUpdate: false })
    }
  });

  const result = await notionRequest(`/databases/${config.databaseId}/query`, {
    method: 'POST',
    body: {
      filter: { property: 'Email', email: { equals: clean(applicant.email).toLowerCase() } },
      page_size: 100
    }
  });
  const matches = result && Array.isArray(result.results) ? result.results : [];
  const createdAt = Date.parse(clean(page && page.created_time)) || Date.now();
  const eventAt = parseEmailEventTimestamp(applicant.email_date);
  const concurrent = matches.filter((candidate) => {
    if (!candidate || !candidate.id || candidate.archived) return false;
    const candidateCreated = Date.parse(clean(candidate.created_time)) || 0;
    const candidateEvent = pageEmailEventTimestamp(candidate);
    const createdClose = Math.abs(candidateCreated - createdAt) <= 15000;
    const eventClose = eventAt !== null && candidateEvent !== null
      ? Math.abs(candidateEvent - eventAt) <= (2 * 60 * 60 * 1000)
      : true;
    return createdClose && eventClose;
  }).sort((a, b) => (Date.parse(clean(a.created_time)) || 0) - (Date.parse(clean(b.created_time)) || 0));

  if (concurrent.length > 1) {
    throw Object.assign(new Error('Concurrent email intake created ambiguous pages; reconcile before further writes.'), { code: 'email_identity_conflict', status: 409 });
  }

  return {
    configured: true,
    status: 'created',
    notion_page_id: page.id,
    external_lead_id: stableEmailLeadId(applicant.email, applicant.email_date, applicant.route_detected)
  };
}

// Reporting reads the canonical receipt independently of consent eligibility.
async function listCanonicalFundingReportPages() {
 const {databaseId}=requiredConfig();
 const pages=[]; let cursor;
 do {
  const result=await notionRequest('/databases/'+databaseId+'/query',{method:'POST',body:{
    filter:{property:'External Lead ID',rich_text:{starts_with:'tally:'}},page_size:100,
    ...(cursor?{start_cursor:cursor}:{})
  }});
  if(!Array.isArray(result?.results))throw new Error('invalid_report_response');
  pages.push(...result.results);
  if(result.has_more && (!result.next_cursor||result.next_cursor===cursor))throw new Error('invalid_report_cursor');
  cursor=result.has_more?result.next_cursor:null;
 }while(cursor && pages.length<5000);
 return {pages,complete:!cursor,databaseId};
}
module.exports = {
  listCanonicalFundingReportPages,
  canonicalFundingPage,
  loadCanonicalFundingRequest,
  configured,
  buildProperties,
  findByExternalLeadId,
  upsertFundingLead,
  stableEmailLeadId,
  isEmailCaseStartEvent,
  numericMoney,
  validPersonName,
  normalizedAccountType,
  initialEmailLifecycle,
  buildEmailFundingLeadProperties,
  parseEmailEventTimestamp,
  pageEmailAudit,
  pageEmailEventTimestamp,
  shouldApplyEmailLifecycle,
  selectEmailFundingLeadMatch,
  findEmailFundingLeadByEmail,
  archiveFundingLeadPage,
  upsertEmailFundingLead,
  emailLeadPageToApplicant,
  listImportedEmailFundingLeads,
  updateEmailFundingLeadReconciliation
};
