'use strict';

const { parseApplicant, externalId, clean } = require('../lib/email-intake');
const crypto = require('crypto');
const { isAuthorized, parseBody } = require('../lib/action-auth');
const { upsertApplicantContact, upsertApplicantDeal } = require('../lib/hubspot-client');
const { syncApplicant, findApplicantSyncContext, findApplicantIdentityByName, isCaseStartEvent } = require('../lib/google-sheets-sync');
const { upsertEmailFundingLead } = require('../lib/notion/funding-leads');
const { validationError, unauthorized, methodNotAllowed, sendJson, created, success } = require('../lib/response');

function failureResult(error) {
  return {
    status: 'failed',
    code: error && error.code || 'unknown_error',
    http_status: error && error.status || null,
    message: error && error.message ? error.message : 'Unknown error'
  };
}

async function capture(work) {
  try {
    return await work();
  } catch (error) {
    return failureResult(error);
  }
}

function persistenceSummary(value) {
  if (!value) return { status: 'missing' };
  return {
    configured: value.configured === undefined ? null : Boolean(value.configured),
    status: value.status || 'unknown',
    code: value.code || null,
    http_status: value.http_status || null,
    contact_id: value.contact_id || null,
    deal_id: value.deal_id || null,
    notion_page_id: value.notion_page_id || null,
    external_lead_id: value.external_lead_id || null,
    contact_association: value.contact_association || null,
    receiver: value.receiver || null
  };
}

function logPersistence(externalEventId, persistence, failedSystems, unavailableSystems) {
  const result = failedSystems.length
    ? 'accepted_with_errors'
    : ((unavailableSystems || []).length ? 'accepted_with_gaps' : 'accepted');
  const summary = {
    event_id_hash: externalEventId
      ? crypto.createHash('sha256').update(String(externalEventId)).digest('hex').slice(0, 16)
      : null,
    result,
    destinations: {
      hubspot_contact: persistenceSummary(persistence.hubspot_contact),
      hubspot_deal: persistenceSummary(persistence.hubspot_deal),
      notion: persistenceSummary(persistence.notion),
      google_sheets: persistenceSummary(persistence.google_sheets)
    },
    failed_systems: failedSystems,
    unavailable_systems: unavailableSystems || []
  };
  console.log('[applicant-email-ingest]', JSON.stringify(summary));
  return summary;
}

module.exports = async function applicantEmailIngest(req, res) {
  if (!req || req.method !== 'POST') return sendJson(res, methodNotAllowed(req && req.method, ['POST']));
  if (!isAuthorized(req)) return sendJson(res, unauthorized('Trusted API key is required.'));

  let body;
  try { body = parseBody(req); }
  catch (_) { return sendJson(res, validationError('Invalid JSON request body.')); }

  const parsed = parseApplicant(body || {});
  let resolvedIdentity = null;
  if (!parsed.email && parsed.name) {
    resolvedIdentity = await capture(() => findApplicantIdentityByName(
      parsed.name,
      clean(parsed.originalEmailDate || body.date)
    ));
  }

  const resolvedEmail = parsed.email || (
    resolvedIdentity &&
    resolvedIdentity.status === 'resolved' &&
    resolvedIdentity.email
  ) || '';

  if (!resolvedEmail) {
    return sendJson(res, success({
      action: 'ingestApplicantEmail',
      result: 'review_required',
      reason: resolvedIdentity && resolvedIdentity.status === 'ambiguous'
        ? 'applicant_identity_ambiguous'
        : 'applicant_email_not_found',
      external_event_id: externalId(body || {}),
      parsed: {
        name: parsed.name || null,
        business_name: parsed.businessName || null,
        status: parsed.status,
        route_detected: parsed.routeDetected
      },
      identity_resolution: resolvedIdentity || null
    }));
  }

  const applicant = {
    external_event_id: externalId(body || {}),
    receipt_id: clean(body.receipt_id) || '',
    name: parsed.name || (resolvedIdentity && resolvedIdentity.name) || resolvedEmail,
    email: resolvedEmail.toLowerCase(),
    phone: parsed.phone || (resolvedIdentity && resolvedIdentity.phone) || '',
    business_name: parsed.businessName || (resolvedIdentity && resolvedIdentity.business_name) || '',
    monthly_revenue: parsed.monthlyRevenue || parsed.revenue,
    lowest_monthly_revenue: parsed.lowestMonthlyRevenue,
    desired_funding_amount: parsed.desiredFunding,
    account_type: parsed.bankAccountType,
    city: parsed.city,
    state: parsed.state,
    status: parsed.status,
    route_detected: parsed.routeDetected,
    acquisition: parsed.acquisition,
    email_provenance: parsed.email_provenance,
    routing_outcome: parsed.routingOutcome,
    source: 'forwarded_email',
    email_subject: clean(body.subject),
    email_from: clean(body.from),
    email_date: clean(parsed.originalEmailDate || body.date),
    raw_body_preview: parsed.raw_text.slice(0, 1200)
  };

  const hubspotContact = await capture(() => upsertApplicantContact(applicant));
  const alternate = hubspotContact.primary_email && hubspotContact.primary_email !== applicant.email;
  // Do not write independent sinks under a conflicting identity. The verified
  // alternate still uses the same HubSpot contact, but needs an explicit case binding.
  if (hubspotContact.code === 'hubspot_applicant_identity_ambiguous' || alternate) {
    return sendJson(res, success({ action: 'ingestApplicantEmail', result: 'review_required',
      reason: alternate ? 'verified_alternate_email_case_binding_required' : 'applicant_identity_ambiguous',
      external_event_id: applicant.external_event_id,
      persistence: { hubspot_contact: hubspotContact } }));
  }
  const [notion, existingSheetContext] = await Promise.all([
    capture(() => upsertEmailFundingLead(applicant)),
    capture(() => findApplicantSyncContext(applicant))
  ]);

  const preferredDealId = existingSheetContext && existingSheetContext.status !== 'failed' && !existingSheetContext.ambiguous
    ? existingSheetContext.hubspot_deal_id
    : null;

  const hubspotDeal = hubspotContact && hubspotContact.status !== 'failed'
    ? await capture(() => upsertApplicantDeal(
        applicant,
        hubspotContact && hubspotContact.contact_id,
        {
          preferred_deal_id: preferredDealId,
          case_start: isCaseStartEvent(applicant),
          historical_replay: applicant.route_detected === 'Tally Funding Intake' &&
            Number.isFinite(Date.parse(clean(applicant.email_date).replace(/\s+at\s+/i, ' '))) &&
            Date.now() - Date.parse(clean(applicant.email_date).replace(/\s+at\s+/i, ' ')) > 30 * 86400000
        }
      ))
    : { status: 'skipped', reason: 'hubspot_contact_failed' };

  const sheets = await capture(() => syncApplicant(applicant, {
    hubspot_contact_id: hubspotContact && hubspotContact.contact_id || null,
    hubspot_deal_id: hubspotDeal && hubspotDeal.deal_id || null,
    notion_page_id: notion && notion.notion_page_id || null,
    notion_external_lead_id: notion && notion.external_lead_id || null
  }));

  const persistence = {
    hubspot_contact: hubspotContact,
    hubspot_deal: hubspotDeal,
    notion,
    google_sheets: sheets
  };
  const failedSystems = Object.entries(persistence)
    .filter(([, value]) => value && value.status === 'failed')
    .map(([key]) => key);

  const unavailableSystems = Object.entries(persistence)
    .filter(([, value]) => value && value.status === 'not_configured')
    .map(([key]) => key);

  const retryableSystems = Object.entries(persistence)
    .filter(([, value]) => {
      if (!value || value.status !== 'failed') return false;
      const status = Number(value.http_status);
      return !status || status === 408 || status === 425 || status === 429 || status >= 500;
    })
    .map(([key]) => key);

  const persistenceStatus = logPersistence(
    applicant.external_event_id,
    persistence,
    failedSystems,
    unavailableSystems
  );

  const result = failedSystems.length
    ? 'accepted_with_errors'
    : (unavailableSystems.length ? 'accepted_with_gaps' : 'accepted');

  return sendJson(res, created({
    action: 'ingestApplicantEmail',
    result,
    applicant: {
      name: applicant.name,
      email: applicant.email,
      business_name: applicant.business_name || null,
      desired_funding_amount: applicant.desired_funding_amount || null,
      city: applicant.city || null,
      state: applicant.state || null,
      status: applicant.status,
      route_detected: applicant.route_detected
    },
    persistence,
    persistence_status: persistenceStatus,
    failed_systems: failedSystems,
    unavailable_systems: unavailableSystems,
    retryable_systems: retryableSystems,
    receipt_id: applicant.receipt_id || null,
    external_event_id: applicant.external_event_id,
    reconciliation: {
      identity_resolution: resolvedIdentity || null,
      sheet_row: existingSheetContext && existingSheetContext.row_number || null,
      preferred_hubspot_deal_id: preferredDealId || null,
      deal_match_strategy: hubspotDeal && hubspotDeal.match_strategy || null
    }
  }));
};

module.exports._private = { failureResult, capture, persistenceSummary, logPersistence };
