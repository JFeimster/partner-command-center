'use strict';

const crypto = require('crypto');
const {outcomeKind,isTerminalCaseStatus} = require('./funding-status-mapping');
const {intakeEvidenceLines,safeIntakeEvidence} = require('./email-intake');

const DEFAULT_APPLICANT_SHEET = 'Master Applicants';

function clean(value) {
  return value === undefined || value === null ? '' : String(value).trim();
}

function endpoint() {
  return clean(process.env.GOOGLE_SHEETS_SYNC_WEBHOOK_URL);
}

function serviceAccountJson() {
  const raw = clean(process.env.GOOGLE_SERVICE_ACCOUNT_KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (_) {
    return {};
  }
}

function directConfig() {
  const json = serviceAccountJson();
  return {
    service_account_email: clean(process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL || json.client_email),
    private_key: clean(process.env.GOOGLE_PRIVATE_KEY || json.private_key).replace(/\\n/g, '\n'),
    sheet_id: clean(process.env.GOOGLE_SHEET_ID || process.env.GOOGLE_SHEETS_SPREADSHEET_ID),
    sheet_name: clean(process.env.GOOGLE_SHEETS_APPLICANT_TAB) || DEFAULT_APPLICANT_SHEET
  };
}

function isDirectConfigured() {
  const config = directConfig();
  return Boolean(config.service_account_email && config.private_key && config.sheet_id);
}

function isConfigured() {
  return Boolean(endpoint()) || isDirectConfigured();
}

function configurationStatus() {
  const config = directConfig();
  return {
    configured: isConfigured(),
    mode: isDirectConfigured() ? 'direct_google_sheets_api' : (endpoint() ? 'webhook' : 'not_configured'),
    webhook: Boolean(endpoint()),
    direct: isDirectConfigured(),
    direct_requirements: {
      service_account_email: Boolean(config.service_account_email),
      private_key: Boolean(config.private_key),
      sheet_id: Boolean(config.sheet_id)
    },
    sheet_name: config.sheet_name
  };
}

function receiverSummary(data) {
  if (!data || typeof data !== 'object') return null;
  const summary = {};
  [
    'ok',
    'status',
    'action',
    'result',
    'record_id',
    'row',
    'row_number',
    'created',
    'updated'
  ].forEach((key) => {
    if (data[key] !== undefined && data[key] !== null && data[key] !== '') summary[key] = data[key];
  });
  return Object.keys(summary).length ? summary : null;
}

async function readResponse(response) {
  const text = await response.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch (_) { data = { raw: text }; }
  return data;
}

async function webhookSync(action, payload) {
  const response = await fetch(endpoint(), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(process.env.GOOGLE_SHEETS_SYNC_SECRET ? {
        'X-Sync-Secret': process.env.GOOGLE_SHEETS_SYNC_SECRET
      } : {})
    },
    body: JSON.stringify({ action, ...payload })
  });

  const data = await readResponse(response);
  const rejectedBody = data && (
    data.ok === false ||
    String(data.status || '').toLowerCase() === 'failed' ||
    /^(?:error|failed|rejected)$/i.test(clean(data.result))
  );
  if (!response.ok || rejectedBody) {
    return {
      configured: true,
      mode: 'webhook',
      status: 'failed',
      code: clean(data && data.code) || 'google_sheets_webhook_rejected',
      http_status: response.status,
      receiver: receiverSummary(data),
      response: data
    };
  }

  return {
    configured: true,
    mode: 'webhook',
    status: 'synced',
    http_status: response.status,
    receiver: receiverSummary(data),
    response: data
  };
}

function base64Url(value) {
  return Buffer.from(value)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

let cachedGoogleToken = null;
let cachedGoogleTokenExpiresAt = 0;

async function googleAccessToken() {
  if (cachedGoogleToken && Date.now() < cachedGoogleTokenExpiresAt - 60000) {
    return cachedGoogleToken;
  }

  const config = directConfig();
  if (!isDirectConfigured()) {
    const error = new Error('Google Sheets direct API credentials are not configured.');
    error.code = 'google_sheets_not_configured';
    throw error;
  }

  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = base64Url(JSON.stringify({
    iss: config.service_account_email,
    scope: 'https://www.googleapis.com/auth/spreadsheets',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600
  }));
  const unsigned = header + '.' + claims;
  const signature = crypto.sign('RSA-SHA256', Buffer.from(unsigned), config.private_key);
  const assertion = unsigned + '.' + base64Url(signature);

  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion
    }).toString()
  });

  const data = await readResponse(response);
  if (!response.ok || !data.access_token) {
    const error = new Error('Google service-account token exchange failed.');
    error.code = 'google_auth_failed';
    error.status = response.status;
    throw error;
  }

  cachedGoogleToken = data.access_token;
  cachedGoogleTokenExpiresAt = Date.now() + (Number(data.expires_in || 3600) * 1000);
  return cachedGoogleToken;
}

function quoteSheetName(name) {
  return "'" + clean(name).replace(/'/g, "''") + "'";
}

async function sheetsRequest(path, options) {
  const token = await googleAccessToken();
  const response = await fetch('https://sheets.googleapis.com/v4/' + path, {
    method: options && options.method || 'GET',
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json'
    },
    ...(options && options.body !== undefined ? { body: JSON.stringify(options.body) } : {})
  });
  const data = await readResponse(response);
  if (!response.ok) {
    const error = new Error('Google Sheets API request failed.');
    error.code = 'google_sheets_api_error';
    error.status = response.status;
    error.details = data && data.error && data.error.status ? { status: data.error.status } : null;
    throw error;
  }
  return data;
}

function splitName(name) {
  const parts = clean(name).split(/\s+/).filter(Boolean);
  return {
    first_name: parts.shift() || '',
    last_name: parts.join(' ')
  };
}

function stableApplicantRecordId(email, eventDate, route) {
  const normalized = clean(email).toLowerCase();
  if (!normalized) return '';
  const parsed = parseSheetEventTimestamp(eventDate);
  const day = parsed === null ? '' : new Date(parsed).toISOString().slice(0, 10);
  const key = [normalized, day, clean(route).toLowerCase()].filter(Boolean).join('|');
  return 'MAIL-' + crypto.createHash('sha256').update(key || normalized).digest('hex').slice(0, 16).toUpperCase();
}

function isCaseStartEvent(applicant) {
  const status = clean(applicant && applicant.status).toLowerCase();
  const route = clean(applicant && applicant.route_detected).toLowerCase();
  return /submission started|submission received|application started/.test(status) &&
    /bankbreezy|tally funding intake|hubspot form|moonshine pre-qualification/.test(route);
}

function exactMoney(value) {
  const raw = clean(value);
  if (!raw || /less than|under|below|more than|over|up to|\+|[-–—]\s*\$?\s*[\d,]+/i.test(raw)) return '';
  const match = raw.match(/\$?\s*([\d,]+(?:\.\d{1,2})?)/);
  if (!match) return '';
  const parsed = Number(match[1].replace(/,/g, ''));
  return Number.isFinite(parsed) ? parsed : '';
}

function normalizedStatus(value) {
  const status = clean(value);
  const lower = status.toLowerCase();
  const outcome = outcomeKind(status);
  if (outcome === 'funded') return 'Closed Won';
  if (outcome === 'closed_lost') return 'Closed Lost';
  if (outcome === 'provider_result') return 'New';
  if (/review|underwriting/.test(lower)) return 'Under Review';
  if (/bank connection pending|bank not connected/.test(lower)) return 'Bank Connection Pending';
  if (/documents requested/.test(lower)) return 'Documents Requested';
  if (/submitted|submission received|funding request created/.test(lower)) return 'Submitted';
  if (/submission started|application started/.test(lower)) return 'Submission Started';
  if (/incomplete|missing|waiting/.test(lower)) return 'Incomplete';
  return status || 'New';
}

function normalizedSubstage(value) {
  if (/submission received/i.test(clean(value))) return 'Intake Received';
  const stage = normalizedStatus(value);
  const map = {
    'New': 'Intake Received',
    'Submission Started': 'Applicant Started',
    'Incomplete': 'Applicant Incomplete',
    'Submitted': 'Submitted to Provider',
    'Bank Connection Pending': 'Awaiting Bank Link',
    'Documents Requested': 'Awaiting Documents',
    'Under Review': 'Provider Review',
    'Closed Lost': 'Lost',
    'Closed Won': 'Won'
  };
  return map[stage] || stage;
}

function normalizedFundingProduct(applicant) {
  const route = clean(applicant && applicant.route_detected);
  const outcome = clean(applicant && applicant.routing_outcome);
  if (/giggle/i.test(route) || /giggle/i.test(outcome)) return 'Giggle';
  if (/bankbreezy/i.test(route)) return 'BankBreezy';
  if (/david allen capital|\bdac\b/i.test(route)) return 'DAC';
  return route || 'Email Intake';
}

function applicantValues(applicant, context, options) {
  const names = splitName(applicant.name);
  const now = new Date().toISOString();
  const provider = clean(applicant.route_detected) && !/^unknown$/i.test(clean(applicant.route_detected))
    ? clean(applicant.route_detected)
    : 'Email Intake';
  const fundingProduct = normalizedFundingProduct(applicant);
  const status = normalizedStatus(applicant.status);
  const substage = normalizedSubstage(applicant.status);
  const notes = [
    clean(applicant.email_subject) ? 'Subject: ' + clean(applicant.email_subject) : '',
    clean(applicant.route_detected) ? 'Route: ' + clean(applicant.route_detected) : '',
    ...intakeEvidenceLines(applicant),
    clean(applicant.routing_outcome) ? 'Routing outcome: ' + clean(applicant.routing_outcome) : '',
    outcomeKind(applicant.status) === 'provider_result' ? 'Provider result (not whole-case closure): ' + clean(applicant.status) : '',
    clean(applicant.email_date) ? 'Event date: ' + clean(applicant.email_date) : ''
  ].filter(Boolean).join(' | ');

  const values = {
    C: now,
    D: provider,
    E: 'Forwarded Email',
    F: clean(applicant.external_event_id),
    I: clean(applicant.name),
    J: names.first_name,
    K: names.last_name,
    L: clean(applicant.business_name),
    M: clean(applicant.email).toLowerCase(),
    N: clean(applicant.phone),
    O: clean(applicant.city),
    P: clean(applicant.state),
    U: fundingProduct,
    V: exactMoney(applicant.desired_funding_amount),
    W: status,
    X: substage,
    Y: status,
    AM: notes,
    AQ: clean(context && context.hubspot_contact_id),
    AS: clean(context && context.hubspot_deal_id),
    AT: clean(applicant.email).toLowerCase()
  };

  if (/submission started|application started/i.test(clean(applicant.status))) {
    values.AA = clean(applicant.email_date) || now;
  }

  if (options && options.isNew) {
    values.A = stableApplicantRecordId(applicant.email, applicant.email_date, applicant.route_detected);
    values.B = clean(applicant.email_date) || now;
  }

  Object.keys(values).forEach((key) => {
    if (values[key] === '' || values[key] === null || values[key] === undefined) delete values[key];
  });
  return values;
}

async function getColumnValues(column, sheetName) {
  const config = directConfig();
  const range = quoteSheetName(sheetName) + '!' + column + '2:' + column;
  const path = 'spreadsheets/' + encodeURIComponent(config.sheet_id) + '/values/' + encodeURIComponent(range);
  const data = await sheetsRequest(path);
  return Array.isArray(data.values) ? data.values : [];
}

function normalizeApplicantName(value) {
  return clean(value).toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
}

async function findApplicantIdentityByName(name, eventDate) {
  if (!isDirectConfigured()) return null;
  const normalizedName = normalizeApplicantName(name);
  if (!normalizedName) return null;
  const config = directConfig();
  const names = await getColumnValues('I', config.sheet_name);
  const rowNumbers = [];
  for (let i = 0; i < names.length; i += 1) {
    if (normalizeApplicantName(names[i] && names[i][0]) === normalizedName) rowNumbers.push(i + 2);
  }
  if (!rowNumbers.length) return null;

  const candidates = [];
  for (const rowNumber of rowNumbers) {
    const row = await getApplicantRowValues(rowNumber);
    const email = (rowValue(row, 'M') || rowValue(row, 'AT')).toLowerCase();
    if (email) candidates.push({ row_number: rowNumber, row, email });
  }
  const uniqueEmails = Array.from(new Set(candidates.map((item) => item.email)));
  if (uniqueEmails.length !== 1) {
    return {
      status: 'ambiguous',
      name: clean(name),
      candidate_rows: candidates.map((item) => item.row_number),
      candidate_emails: uniqueEmails
    };
  }

  let chosen = candidates[candidates.length - 1];
  const eventTime = parseSheetEventTimestamp(eventDate);
  if (eventTime !== null && candidates.length > 1) {
    const preceding = candidates
      .map((candidate) => ({ candidate, ts: rowSourceEventTimestamp(candidate.row) }))
      .filter((item) => item.ts !== null && item.ts <= eventTime)
      .sort((a, b) => b.ts - a.ts);
    if (preceding.length) chosen = preceding[0].candidate;
  }
  return {
    status: 'resolved',
    match_strategy: candidates.length > 1 ? 'exact_name_case_date' : 'exact_name_unique_email',
    row_number: chosen.row_number,
    email: uniqueEmails[0],
    name: rowValue(chosen.row, 'I') || clean(name),
    business_name: rowValue(chosen.row, 'L'),
    phone: rowValue(chosen.row, 'N'),
    hubspot_contact_id: rowValue(chosen.row, 'AQ') || null,
    hubspot_deal_id: rowValue(chosen.row, 'AS') || null
  };
}

async function findApplicantRow(emailAddress) {
  const normalized = clean(emailAddress).toLowerCase();
  if (!normalized) return null;
  const config = directConfig();

  const dedupeValues = await getColumnValues('AT', config.sheet_name);
  for (let i = 0; i < dedupeValues.length; i += 1) {
    if (clean(dedupeValues[i] && dedupeValues[i][0]).toLowerCase() === normalized) return i + 2;
  }

  const emailValues = await getColumnValues('M', config.sheet_name);
  for (let i = 0; i < emailValues.length; i += 1) {
    if (clean(emailValues[i] && emailValues[i][0]).toLowerCase() === normalized) return i + 2;
  }
  return null;
}

async function updateApplicantRow(rowNumber, values) {
  const config = directConfig();
  const data = Object.entries(values).map(([column, value]) => ({
    range: quoteSheetName(config.sheet_name) + '!' + column + rowNumber,
    values: [[value]]
  }));

  if (!data.length) return { updatedCells: 0 };

  return sheetsRequest('spreadsheets/' + encodeURIComponent(config.sheet_id) + '/values:batchUpdate', {
    method: 'POST',
    body: {
      valueInputOption: 'RAW',
      data
    }
  });
}

async function getApplicantRowValues(rowNumber) {
  const config = directConfig();
  const range = quoteSheetName(config.sheet_name) + '!A' + rowNumber + ':AT' + rowNumber;
  const path = 'spreadsheets/' + encodeURIComponent(config.sheet_id) + '/values/' + encodeURIComponent(range);
  const data = await sheetsRequest(path);
  return Array.isArray(data.values) && Array.isArray(data.values[0]) ? data.values[0] : [];
}

function columnIndex(letter) {
  let value = 0;
  for (const ch of letter) value = value * 26 + (ch.charCodeAt(0) - 64);
  return value - 1;
}

function rowValue(row, column) {
  return clean(row && row[columnIndex(column)]);
}

function parseSheetEventTimestamp(value) {
  const normalized = clean(value).replace(/\s+at\s+/i, ' ');
  if (!normalized) return null;
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

function selectApplicantCaseCandidate(candidates, applicant) {
  const rows = Array.isArray(candidates) ? candidates : [];
  if (!rows.length) return null;

  const eventId = clean(applicant && applicant.external_event_id);
  if (eventId) {
    const exact = rows.filter((candidate) => rowValue(candidate.row, 'F') === eventId);
    if (exact.length === 1) return { ...exact[0], match_strategy: 'external_event_id' };
    if (exact.length > 1) return { ...exact[0], ambiguous: true };
  }

  const eventTime = parseSheetEventTimestamp(applicant && applicant.email_date);
  if (eventTime !== null) {
    const scored = rows
      .map((candidate) => {
        const parsed = rowSourceEventTimestamp(candidate.row);
        return parsed === null ? null : {
          candidate,
          ts: parsed,
          diff: Math.abs(parsed - eventTime)
        };
      })
      .filter(Boolean)
      .sort((a, b) => a.diff - b.diff);

    const closest = scored[0];
    const mergeWindow = 36 * 60 * 60 * 1000;
    if (isCaseStartEvent(applicant)) {
      if (closest && closest.diff <= mergeWindow) {
        return { ...closest.candidate, match_strategy: 'case_start_window' };
      }
      return null;
    }

    if (closest && closest.diff <= mergeWindow) {
      return { ...closest.candidate, match_strategy: 'event_time' };
    }
    const preceding = scored
      .filter((item) => item.ts <= eventTime)
      .sort((a, b) => b.ts - a.ts);
    const followupWindow = 180 * 24 * 60 * 60 * 1000;
    if (preceding.length && (eventTime - preceding[0].ts) <= followupWindow) {
      return { ...preceding[0].candidate, match_strategy: 'nearest_preceding_case' };
    }
  }

  if (rows.length === 1 && !isCaseStartEvent(applicant)) {
    return { ...rows[0], match_strategy: 'single_email_case' };
  }
  return isCaseStartEvent(applicant)
    ? null
    : { ...rows[0], match_strategy: 'email_fallback', ambiguous: true };
}

async function findApplicantCase(applicant) {
  const normalized = clean(applicant && applicant.email).toLowerCase();
  if (!normalized) return null;
  const config = directConfig();

  const rowNumbers = [];
  const dedupeValues = await getColumnValues('AT', config.sheet_name);
  for (let i = 0; i < dedupeValues.length; i += 1) {
    if (clean(dedupeValues[i] && dedupeValues[i][0]).toLowerCase() === normalized) rowNumbers.push(i + 2);
  }

  if (!rowNumbers.length) {
    const emailValues = await getColumnValues('M', config.sheet_name);
    for (let i = 0; i < emailValues.length; i += 1) {
      if (clean(emailValues[i] && emailValues[i][0]).toLowerCase() === normalized) rowNumbers.push(i + 2);
    }
  }

  if (!rowNumbers.length) return null;

  const candidates = [];
  for (const rowNumber of Array.from(new Set(rowNumbers))) {
    candidates.push({ row_number: rowNumber, row: await getApplicantRowValues(rowNumber) });
  }

  const selected = selectApplicantCaseCandidate(candidates, applicant);
  if (!selected) return null;
  return {
    ...selected,
    match_strategy: selected.match_strategy || (candidates.length === 1 ? 'email_unique' : 'email_fallback')
  };
}

function rowSourceEventTimestamp(existingRow) {
  const notes = rowValue(existingRow, 'AM');
  const noteMatch = [...notes.matchAll(/Event date:\s*([^|]+)/gi)].at(-1);
  const fromNotes = noteMatch ? parseSheetEventTimestamp(noteMatch[1]) : null;
  if (fromNotes !== null) return fromNotes;
  const started = parseSheetEventTimestamp(rowValue(existingRow, 'AA'));
  if (started !== null) return started;
  return parseSheetEventTimestamp(rowValue(existingRow, 'B'));
}

function shouldApplyOperationalUpdate(applicant, existingRow) {
  const incoming = parseSheetEventTimestamp(applicant && applicant.email_date);
  const existing = rowSourceEventTimestamp(existingRow);
  if (incoming === null) return false;
  if (existing === null) return true;
  return incoming >= existing;
}

function safeApplicantUpdateValues(applicant, context, existingRow) {
  const candidate = applicantValues(applicant, context, { isNew: false });
  const always = new Set(['C']);
  const fillIfBlank = new Set(['E', 'I', 'J', 'K', 'L', 'M', 'N', 'O', 'P', 'V', 'AQ', 'AS', 'AT']);
  const operational = new Set(['U', 'W', 'X', 'Y', 'AM']);
  const safe = {};
  const sourceEvent = clean(applicant.external_event_id);
  const preserveLifecycle = outcomeKind(applicant.status) === 'provider_result' ||
    isTerminalCaseStatus(rowValue(existingRow,'W')) || isTerminalCaseStatus(rowValue(existingRow,'Y'));
  const applyOperational = applicant.source !== 'reconciliation_backfill' &&
    (!sourceEvent || rowValue(existingRow, 'F') !== sourceEvent) && shouldApplyOperationalUpdate(applicant, existingRow);

  Object.entries(candidate).forEach(([column, value]) => {
    if (always.has(column)) {
      safe[column] = value;
      return;
    }
    if (fillIfBlank.has(column) && !rowValue(existingRow, column)) {
      safe[column] = value;
      return;
    }
    if (applyOperational && operational.has(column)) {
      if (preserveLifecycle && column !== 'AM') return;
      if (column === 'AM' && rowValue(existingRow, column)) { safe[column] = rowValue(existingRow, column) + ' | ' + value; return; }
      if ((column === 'W' || column === 'Y') && /^unknown$/i.test(clean(value))) return;
      safe[column] = value;
    }
  });

  return safe;
}

// AppendCells always begins at column A, unlike values.append logical-table inference.
function positionalApplicantCells(values) {
  const cells = Array.from({ length: 46 }, () => ({}));
  for (const [column, value] of Object.entries(values)) {
    if (value === '' || value == null) continue;
    cells[columnIndex(column)] = { userEnteredValue:
      typeof value === 'number' ? { numberValue: value } :
      typeof value === 'boolean' ? { boolValue: value } : { stringValue: String(value) }
    };
  }
  return cells;
}

async function appendApplicantRow(values) {
  const config = directConfig();
  const path = 'spreadsheets/' + encodeURIComponent(config.sheet_id);
  const metadata = await sheetsRequest(path + '?fields=sheets(properties(sheetId,title))');
  const tab = (metadata.sheets || []).find(sheet => sheet.properties?.title === config.sheet_name);
  if (!tab || !Number.isInteger(tab.properties.sheetId)) throw new Error('Applicant sheet not found.');
  // Resolve a previously written stable ID before appending, including a timed-out write.
  const locate = async () => {
    const keys = await getColumnValues('A', config.sheet_name);
    return keys.flatMap((row, index) => clean(row?.[0]) === clean(values.A) ? [index + 2] : []);
  };
  let matches = await locate();
  if (matches.length === 0) {
    await sheetsRequest(path + ':batchUpdate', {
      method: 'POST',
      body: { requests: [{ appendCells: {
        sheetId: tab.properties.sheetId, rows: [{ values: positionalApplicantCells(values) }],
        fields: 'userEnteredValue'
      } }] }
    });
    matches = await locate();
  }
  if (matches.length !== 1) {
    const error = new Error('Applicant row could not be verified uniquely after positional append.');
    error.code = 'google_sheets_append_unconfirmed'; error.status = 409; throw error;
  }
  const row = await getApplicantRowValues(matches[0]);
  if (rowValue(row, 'A') !== clean(values.A) || rowValue(row, 'M').toLowerCase() !== clean(values.M).toLowerCase()
      || rowValue(row, 'AT').toLowerCase() !== clean(values.AT).toLowerCase()) {
    const error = new Error('Applicant row verification failed in A, M or AT.');
    error.code = 'google_sheets_append_unconfirmed'; error.status = 409; throw error;
  }
  return { row_number: matches[0] };
}

// Original Gmail ID is a stable event marker in the existing notes column.
// This is a direct, row-bound replay guard; do not change the sheet schema.
function rowHasSourceGmailEvidence(row, applicant) {
  const id=safeIntakeEvidence(applicant).email_provenance.source_gmail_id;
  if(!id) return false;
  const notes=rowValue(row,'AM');
  return new RegExp('(?:https://mail\\.google\\.com/mail/u/(?:0/|\\?authuser=jasonfeimster%40gmail\\.com)#all/|(?:^|[ |])Source Gmail ID:\\s*)'+id+'(?![a-f0-9])','i').test(notes);
}
async function verifyApplicantSourceEvidence(applicant,sheets,contactId) {
  if (sheets?.mode!=='direct_google_sheets_api' || sheets.status!=='synced' ||
      !Number.isInteger(sheets.row_number) || sheets.row_number<2 || !clean(sheets.record_id)) return false;
  const row=await getApplicantRowValues(sheets.row_number);
  return rowValue(row,'A')===clean(sheets.record_id) &&
    rowValue(row,'M').toLowerCase()===clean(applicant.email).toLowerCase() &&
    rowValue(row,'AQ')===clean(contactId) && rowHasSourceGmailEvidence(row,applicant);
}
async function findApplicantSyncContext(applicantOrEmail) {
  if (!isDirectConfigured()) return null;
  const applicant = applicantOrEmail && typeof applicantOrEmail === 'object'
    ? applicantOrEmail
    : { email: applicantOrEmail };
  const match = await findApplicantCase(applicant);
  if (!match) return null;

  const row = match.row;
  return {
    row_number: match.row_number,
    record_id: rowValue(row, 'A') || stableApplicantRecordId(applicant.email, applicant.email_date, applicant.route_detected),
    hubspot_contact_id: rowValue(row, 'AQ') || null,
    hubspot_company_id: rowValue(row, 'AR') || null,
    hubspot_deal_id: rowValue(row, 'AS') || null,
    source_provider: rowValue(row, 'D') || null,
    source_gmail_evidence: rowHasSourceGmailEvidence(row,applicant),
    status: rowValue(row, 'Y') || rowValue(row, 'W') || null,
    match_strategy: match.match_strategy || null,
    ambiguous: Boolean(match.ambiguous)
  };
}

async function directSyncApplicant(applicant, context) {
  if (!isDirectConfigured()) return { configured: false, status: 'not_configured' };
  const match = await findApplicantCase(applicant);
  if (match && match.ambiguous) {
    const error = new Error('Multiple Master Applicants rows match this email and no event-safe row can be selected.');
    error.code = 'google_sheets_applicant_case_ambiguous';
    error.status = 409;
    throw error;
  }
  const rowNumber = match && match.row_number;

  if (rowNumber) {
    const existingRow = match.row;
    const values = safeApplicantUpdateValues(applicant, context, existingRow);
    const response = await updateApplicantRow(rowNumber, values);
    return {
      configured: true,
      mode: 'direct_google_sheets_api',
      status: 'synced',
      action: 'updated',
      row_number: rowNumber,
      record_id: rowValue(existingRow, 'A') || stableApplicantRecordId(applicant.email, applicant.email_date, applicant.route_detected),
      receiver: {
        action: 'updated',
        row_number: rowNumber,
        updated: true,
        updated_cells: response && response.totalUpdatedCells || null,
        stale_safe: true
      }
    };
  }

  const values = applicantValues(applicant, context, { isNew: true });
  const response = await appendApplicantRow(values);
  const createdRow = response.row_number;
  if (!createdRow) {
    const error = new Error('Google Sheets did not return the appended Master Applicants row number.');
    error.code = 'google_sheets_append_unconfirmed';
    error.status = 502;
    throw error;
  }
  return {
    configured: true,
    mode: 'direct_google_sheets_api',
    status: 'synced',
    action: 'created',
    row_number: createdRow,
    record_id: values.A,
    receiver: {
      action: 'created',
      row_number: createdRow,
      created: true,
      updated_cells: response && response.updates && response.updates.updatedCells || null
    }
  };
}

async function syncPartner(partner, context) {
  if (endpoint()) return webhookSync('upsert_partner', { partner, context: context || {} });
  return {
    configured: false,
    status: 'not_configured',
    reason: isDirectConfigured() ? 'direct_google_sheets_mode_is_applicant_only' : 'google_sheets_not_configured'
  };
}

async function syncApplicant(applicant, context) {
  if (isDirectConfigured()) return directSyncApplicant(applicant, context || {});
  if (endpoint()) return webhookSync('upsert_applicant_notification', { applicant, context: context || {} });
  return { configured: false, status: 'not_configured' };
}

module.exports = {
  isConfigured,
  isDirectConfigured,
  serviceAccountJson,
  configurationStatus,
  receiverSummary,
  stableApplicantRecordId,
  isCaseStartEvent,
  exactMoney,
  normalizedStatus,
  normalizedSubstage,
  normalizedFundingProduct,
  applicantValues,
  getApplicantRowValues,
  positionalApplicantCells,
  safeApplicantUpdateValues,
  normalizeApplicantName,
  findApplicantIdentityByName,
  findApplicantRow,
  parseSheetEventTimestamp,
  rowSourceEventTimestamp,
  shouldApplyOperationalUpdate,
  selectApplicantCaseCandidate,
  findApplicantCase,
  findApplicantSyncContext,
  rowHasSourceGmailEvidence,
  verifyApplicantSourceEvidence,
  syncPartner,
  syncApplicant
};
