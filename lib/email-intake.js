'use strict';

const crypto = require('crypto');

function clean(value) {
  return value === undefined || value === null ? '' : String(value).trim();
}

function normalizeWhitespace(value) {
  return String(value || '')
    .replace(/\r/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

function stripHtml(value) {
  return String(value || '')
    .replace(/<br\s*\/?\s*>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|td|table|section|article|blockquote|h[1-6])\s*>/gi, '\n')
    .replace(/<(?:p|div|li|tr|td|table|section|article|blockquote|h[1-6])(?:\s[^>]*)?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&#39;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/\r/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

function messageText(input) {
  return [
    clean(input.text),
    clean(input.body_text),
    clean(input.body),
    stripHtml(input.html),
    clean(input.raw_text)
  ].filter(Boolean).join('\n');
}

function allEmails(text) {
  return Array.from(new Set(
    (String(text || '').match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/ig) || [])
      .map((value) => value.toLowerCase())
  ));
}

const PROVIDER_EMAIL_DOMAINS = [
  'bankbreezy.com',
  'gigglefinance.com',
  'davidallencapital.com',
  'hubspot.com',
  'notifications.hubspot.com',
  'tally.so',
  'postmarkapp.com',
  'cloudflare.com',
  'distilledfunding.com',
  'myfunding.site'
];

const SYSTEM_EMAIL_ADDRESSES = new Set([
  'jasonfeimster@gmail.com',
  'jasonfeimster+cc@gmail.com',
  'jason@distilledfunding.com',
  'intake@myfunding.site'
]);

function isSystemEmail(value) {
  return SYSTEM_EMAIL_ADDRESSES.has(clean(value).toLowerCase());
}

function isProviderEmail(value) {
  const normalized = clean(value).toLowerCase();
  const domain = normalized.split('@')[1] || '';
  return PROVIDER_EMAIL_DOMAINS.some((item) => domain === item || domain.endsWith('.' + item));
}

function firstEmail(text) {
  return allEmails(text).find((value) =>
    !isSystemEmail(value) &&
    !isProviderEmail(value)
  ) || '';
}

function firstPhone(text) {
  const match = String(text || '').match(/(?:\+?1[\s.-]?)?(?:\(?\d{3}\)?[\s.-]?)\d{3}[\s.-]?\d{4}/);
  return match ? match[0].trim() : '';
}

function escapeRegex(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractLabeled(text, labels) {
  const lines = String(text || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  for (const line of lines) {
    for (const label of labels || []) {
      const re = new RegExp('^' + escapeRegex(label) + '\\s*[:\\-]\\s*(.+)', 'i');
      const match = line.match(re);
      if (match && match[1]) return match[1].trim();
    }
  }
  return '';
}

function extractNextLineValue(text, labels) {
  const lines = String(text || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const normalizedLabels = (labels || []).map((label) => String(label || '').trim().toLowerCase().replace(/[?:]+$/, ''));
  for (let i = 0; i < lines.length - 1; i += 1) {
    const key = lines[i].toLowerCase().replace(/[?:]+$/, '').trim();
    if (!normalizedLabels.includes(key)) continue;
    const value = lines[i + 1];
    if (value && !looksLikeQuestion(value) && !looksLikeStructuralLine(value)) return value.trim();
  }
  return '';
}

function looksLikeQuestion(line) {
  const value = normalizeWhitespace(line);
  const normalized = value
    .replace(/^[*_#\s]+|[*_#\s]+$/g, '')
    .replace(/[?:]+$/g, '')
    .trim();
  return Boolean(value && (
    /[?](?::)?$/.test(value) ||
    /^(?:desired amount of funding|funding requested|requested amount|funding amount|phone number|phone|mobile|primary email|email|email address|birth date|address|city|state|state\/region|zip code|first name|last name|contact)$/i.test(normalized)
  ));
}

function looksLikeStructuralLine(line) {
  const normalized = normalizeWhitespace(line)
    .replace(/^[*_#\s]+|[*_#\s]+$/g, '')
    .replace(/:$/g, '')
    .trim();
  return /^(?:details|client information|submission summary|if sent to\b.*|if they received\b.*|thank you|based on their answers\b.*)$/i.test(normalized);
}

function extractQuestionAnswerPairs(text) {
  const lines = String(text || '').split(/\r?\n/).map(normalizeWhitespace).filter(Boolean);
  const pairs = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (!looksLikeQuestion(lines[i])) continue;
    const answer = lines[i + 1] && !looksLikeQuestion(lines[i + 1]) ? lines[i + 1] : '';
    if (!answer) continue;
    pairs.push({ question: lines[i], answer });
    i += 1;
  }
  return pairs;
}

function answerFor(pairs, patterns) {
  for (const pair of pairs || []) {
    const q = normalizeWhitespace(pair.question).toLowerCase();
    if ((patterns || []).some((pattern) => pattern.test(q))) return normalizeWhitespace(pair.answer);
  }
  return '';
}

function cleanLinkedAnswer(value) {
  const text = normalizeWhitespace(value);
  const markdown = text.match(/^\[([^\]]+)\]\(/);
  return markdown ? markdown[1].trim() : text;
}

function extractForwardedDate(text) {
  const source = String(text || '');
  const matches = [];
  const re = /(?:^|\n)(?:Date|Sent):\s*(.+)$/gim;
  let match;
  while ((match = re.exec(source))) {
    if (match[1]) matches.push(normalizeWhitespace(match[1]));
  }
  return matches.length ? matches[matches.length - 1] : '';
}

function classify(input) {
  const recipient = clean(input.to || input.recipient || input.envelope_to).toLowerCase();
  const haystack = [recipient, input.from, input.subject, messageText(input)].join(' ').toLowerCase();

  if (/applicant|funding@|funding applicant|application incomplete|submission started|client file closed|bankbreezy|giggle finance|funded|under review|funding for any reason|desired amount of funding|primary email|hubspot form|you've got a new submission|funding requested|pre-qualification form|funding pre-qualification|site visitor just submitted your form/.test(haystack)) {
    return { type: 'applicant', confidence: 'high', reason: 'applicant_signal' };
  }

  if (/partner|affiliate|broker|agent enrollment|enrolled a dac broker|david allen capital|referral partner|partner signup/.test(haystack)) {
    return { type: 'partner', confidence: 'high', reason: 'partner_signal' };
  }

  return { type: 'unknown', confidence: 'low', reason: 'no_confident_signal' };
}

// Keep the original authenticated-forward identity boundary: only the operator's
// Tally forward, exact subject and forwarded header can supply provenance IDs.
function isTallyReceiptSubject(value) {
  return /^(?:(?:fwd?|re):\s*)*New Tally Form Submission for Funding for ANY Reason(?:\s+\u{1F4B5})?$/iu.test(clean(value));
}

function trustedTallyReceipt(input) {
  if (input.source !== 'cloudflare_email_worker' || !isTallyReceiptSubject(input.subject)) return null;
  const from = clean(input.from).toLowerCase();
  const raw = clean(input.text) || stripHtml(input.html);
  if (from === 'notifications@tally.so') return { body:raw, direct:true, metadata:'' };
  if (!['jasonfeimster@gmail.com','jasonfeimster+cc@gmail.com'].includes(from)) return null;
  // Native Gmail forwards can place operator-added IDs above blank signature
  // lines; the thread-linked connector places them in the forwarded header.
  const lines = raw.split(/\r?\n/);
  const bounded = raw.slice(0,4096).split(/\r?\n/).slice(0,50);
  const marker = bounded.findIndex(line => /^-+ Forwarded message -+\s*$/i.test(line.trim()));
  if (marker < 0 || marker >= 35) return null;
  const forwarded = bounded.slice(marker+1,marker+16);
  const blank = forwarded.findIndex(line => !line.trim());
  const header = blank < 0 ? forwarded : forwarded.slice(0,blank);
  const tallySender = header.some(line => /^From:[ \t]*(?:[^<>\r\n]*<)?notifications@tally\.so>?[ \t]*$/i.test(line.trim()));
  const forwardedSubject = header.find(line => /^Subject:/i.test(line));
  if (!tallySender || (forwardedSubject && !isTallyReceiptSubject(forwardedSubject.replace(/^Subject:/i,'')))) return null;
  const metadata = [...bounded.slice(0,marker),...header].join('\n');
  // A missing header/body separator is not safe for extracting form fields.
  const body = blank < 0 ? '' : lines.slice(marker+blank+2).join('\n').split(/(?:^|\n)-+ Forwarded message -+\s*(?:\n|$)/i)[0];
  return { body, direct:false, metadata, header };
}

function originalForwardIdentity(input) {
  // Preserve existing external identity behavior exactly: the ID source must be
  // the plain-text operator-supplied Message-ID/Gmail-ID pair, not the HTML body.
  if (!clean(input.text)) return null;
  const receipt = trustedTallyReceipt(input);
  if (!receipt || receipt.direct) return null;
  const original = [...receipt.metadata.matchAll(/^Original Message-ID:[ \t]*(<[^<>\s]+@[^<>\s]+>)[ \t]*$/gim)];
  const gmail = [...receipt.metadata.matchAll(/^Source Gmail ID:[ \t]*([a-f0-9]{12,40})[ \t]*$/gim)];
  if (original.length !== 1 || gmail.length !== 1) return null;
  return { original_message_id:original[0][1].slice(0,200), source_gmail_id:gmail[0][1].toLowerCase(), metadata:receipt.metadata,
    original_notification_at: verifiedOriginalNotificationTime(receipt) };
}

// A forwarded display date without an explicit zone is not an exact timestamp.
// Use only the trusted header or an explicit operator preamble timestamp.
function verifiedOriginalNotificationTime(receipt) {
  const exact=value=>{
    if (!/(?:[+-]\d{2}:?\d{2}|\b(?:GMT|UTC)|\dZ)(?:\s*\([^)]*\))?\s*$/i.test(clean(value))) return null;
    const n=Date.parse(clean(value).replace(/\s+at\s+/i,' '));
    return Number.isFinite(n) ? new Date(n).toISOString() : null;
  };
  const header=receipt.header.filter(line=>/^Date:/i.test(line));
  const supplied=[...receipt.metadata.matchAll(/^Source Gmail Date:[ \t]*(.+)$/gim)];
  if (header.length>1 || supplied.length>1) return null;
  const actual=header.length===1?exact(header[0].replace(/^Date:/i,'')):null;
  const explicit=supplied.length===1?exact(supplied[0][1]):null;
  // Source Gmail Date is the actual receipt time; RFC Date is the message's
  // declared send time. They can legitimately differ, so prefer receipt time.
  return explicit || actual;
}
function externalId(input) {
  const identity = originalForwardIdentity(input);
  if (identity) return identity.original_message_id;
  const supplied = clean(input.external_event_id || input.internet_message_id || input.message_id);
  if (supplied) return supplied.slice(0, 200);
  const receipt = clean(input.receipt_id);
  if (receipt) return 'receipt_' + receipt.slice(0, 120);
  const fingerprint = clean(input.message_fingerprint);
  if (fingerprint) return 'mail_sha256_' + fingerprint.slice(0, 64);
  return 'mail_' + crypto.createHash('sha256')
    .update([clean(input.from), clean(input.to), clean(input.subject), clean(input.date), messageText(input)].join('|'))
    .digest('hex').slice(0, 24);
}

const ATTRIBUTION_FIELDS = ['source','utm_source','utm_medium','utm_campaign','utm_content','utm_term'];
const validAttributionValue = value => /^[a-z0-9][a-z0-9 _.~-]{0,119}$/i.test(clean(value)) &&
  !ATTRIBUTION_FIELDS.includes(clean(value).toLowerCase()) && !looksLikeQuestion(value) && !looksLikeStructuralLine(value);
const validGmailId = value => /^[a-f0-9]{12,40}$/i.test(clean(value));
const validMessageId = value => /^<[^<>\s]+@[^<>\s]+>$/.test(clean(value)) && clean(value).length <= 200;
const gmailLink = value => 'https://mail.google.com/mail/u/0/#all/' + clean(value).toLowerCase();

// Read only the explicit form labels from a trusted Tally notification. A
// duplicate/conflicting field or absent value is not attributed; never infer
// acquisition source from a route, provider, subject, header or arbitrary URL.
function parseTallyAttribution(body) {
  const lines = String(body || '').split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
  const out = {};
  for (const key of ATTRIBUTION_FIELDS) {
    const values = [];
    for (let i=0;i<lines.length;i++) {
      const pair = new RegExp('^'+escapeRegex(key)+'\\s*:\\s*(.*)$','i').exec(lines[i]);
      if (pair) values.push(pair[1] || lines[i+1] || '');
      else if (lines[i].toLowerCase()===key) values.push(lines[i+1] || '');
    }
    const distinct = [...new Set(values.map(clean))];
    if (distinct.length===1 && validAttributionValue(distinct[0])) out[key]=distinct[0];
  }
  return out;
}

// Only canonical Gmail links built from explicitly supplied, validated IDs
// are included. A transport RFC Message-ID is NOT a Gmail message ID.
function safeIntakeEvidence(applicant) {
  const acquisition = {};
  for (const key of ATTRIBUTION_FIELDS) {
    const value=applicant?.acquisition?.[key];
    if (validAttributionValue(value)) acquisition[key]=clean(value);
  }
  const provenance = {};
  const input=applicant?.email_provenance || {};
  for (const key of ['original_message_id','forward_message_id']) {
    if (validMessageId(input[key])) provenance[key]=clean(input[key]);
  }
  for (const key of ['source_gmail_id','forward_gmail_id']) {
    if (validGmailId(input[key])) provenance[key]=clean(input[key]).toLowerCase();
  }
  if (provenance.forward_gmail_id===provenance.source_gmail_id) delete provenance.forward_gmail_id;
  if (provenance.source_gmail_id) provenance.source_gmail_url=gmailLink(provenance.source_gmail_id);
  const originalDate=clean(input.original_notification_at);
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(originalDate) && Number.isFinite(Date.parse(originalDate)) &&
      new Date(Date.parse(originalDate)).toISOString()===originalDate) provenance.original_notification_at=originalDate;
  if (provenance.forward_gmail_id) provenance.forward_gmail_url=gmailLink(provenance.forward_gmail_id);
  return { acquisition, email_provenance:provenance };
}

function parseIntakeEvidence(input) {
  const receipt=trustedTallyReceipt(input);
  if (!receipt) return safeIntakeEvidence({});
  const provenance={};
  const transport=clean(input.message_id || input.internet_message_id);
  if (receipt.direct) {
    if (validMessageId(transport)) provenance.original_message_id=transport;
  } else {
    if (validMessageId(transport)) provenance.forward_message_id=transport;
    const identity=originalForwardIdentity(input);
    if (identity) {
      provenance.original_message_id=identity.original_message_id;
      provenance.source_gmail_id=identity.source_gmail_id;
      if (identity.original_notification_at) provenance.original_notification_at=identity.original_notification_at;
      // The SMTP worker normally cannot know the assigned ID in Gmail Sent.
      // Accept a distinct ID only if the trusted operator supplies it in the
      // same preamble as the independently validated original identity pair.
      const forward=[...identity.metadata.matchAll(/^Forward Gmail ID:[ \t]*([a-f0-9]{12,40})[ \t]*$/gim)];
      if (forward.length===1) provenance.forward_gmail_id=forward[0][1];
    }
  }
  return safeIntakeEvidence({acquisition:parseTallyAttribution(receipt.body),email_provenance:provenance});
}

function intakeEvidenceLines(applicant) {
  const {acquisition,email_provenance:p}=safeIntakeEvidence(applicant);
  return [
    ...(acquisition.source?['Acquisition source: '+acquisition.source]:[]),
    ...ATTRIBUTION_FIELDS.slice(1).filter(k=>acquisition[k]).map(k=>k+': '+acquisition[k]),
    ...(p.source_gmail_url?['Original Gmail notification: '+p.source_gmail_url]:[]),
    ...(p.forward_gmail_url?['Forwarded Gmail notification: '+p.forward_gmail_url]:[]),
    ...(p.original_message_id?['Original Internet Message-ID: '+p.original_message_id]:[]),
    ...(p.forward_message_id?['Forward Internet Message-ID: '+p.forward_message_id]:[])
  ];
}

// The native contact mapping is deliberately separate from the general email
// projection: sensitive original Tally answers never enter CRM notes, other
// applicant sinks, or application responses.
const TALLY_CONTACT_LABELS=['birth date','address','city','state','zip code','phone number','primary email',
  'what is your first name','what is your last name','desired amount of funding','what type of funding are you seeking'];
const tallyFormLabel=value=>clean(value).toLowerCase().replace(/[?:]+$/,'').trim();
function exactTallyValue(body,key) {
  const labels=new Set([...TALLY_CONTACT_LABELS,...ATTRIBUTION_FIELDS]);
  const lines=String(body||'').split(/\r?\n/).map(clean).filter(Boolean);
  const values=[];
  const normalized=tallyFormLabel(key);
  for(let i=0;i<lines.length;i++) {
    const pair=new RegExp('^'+escapeRegex(normalized)+'[?]?\\s*:\\s*(.*)$','i').exec(lines[i]);
    if (pair) values.push(pair[1] || lines[i+1] || '');
    else if (tallyFormLabel(lines[i])===normalized) values.push(lines[i+1] || '');
  }
  const distinct=[...new Set(values.map(clean))];
  if(distinct.length!==1 || !distinct[0] || labels.has(tallyFormLabel(distinct[0])) ||
      looksLikeQuestion(distinct[0]) || looksLikeStructuralLine(distinct[0])) return '';
  return cleanLinkedAnswer(distinct[0]);
}
const MONTHS=['january','february','march','april','may','june','july','august','september','october','november','december'];
function normalizedBirthDate(value,earliestEvent=Date.now()) {
  const input=clean(value);
  let y,m,d,match;
  if((match=/^(\d{4})-(\d{2})-(\d{2})$/.exec(input))) [,y,m,d]=match;
  else if((match=/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(input))) [,m,d,y]=match;
  else if((match=/^([A-Za-z]{3,9})\s+(\d{1,2}),\s*(\d{4})$/.exec(input))) {
    const month=match[1].toLowerCase();m=MONTHS.findIndex(x=>x===month || x.slice(0,3)===month)+1;
    d=match[2];y=match[3];
  } else return '';
  if(!Number(m)||!Number(d)) return '';
  const iso=String(y).padStart(4,'0')+'-'+String(m).padStart(2,'0')+'-'+String(d).padStart(2,'0');
  const t=Date.parse(iso+'T00:00:00.000Z');
  if (!Number.isFinite(t)||new Date(t).toISOString().slice(0,10)!==iso||t>Math.min(Date.now(),earliestEvent)) return '';
  return iso;
}
const USPS_STATES={
 AL:'Alabama',AK:'Alaska',AZ:'Arizona',AR:'Arkansas',CA:'California',CO:'Colorado',CT:'Connecticut',DE:'Delaware',DC:'District of Columbia',
 FL:'Florida',GA:'Georgia',HI:'Hawaii',ID:'Idaho',IL:'Illinois',IN:'Indiana',IA:'Iowa',KS:'Kansas',KY:'Kentucky',LA:'Louisiana',ME:'Maine',
 MD:'Maryland',MA:'Massachusetts',MI:'Michigan',MN:'Minnesota',MS:'Mississippi',MO:'Missouri',MT:'Montana',NE:'Nebraska',NV:'Nevada',
 NH:'New Hampshire',NJ:'New Jersey',NM:'New Mexico',NY:'New York',NC:'North Carolina',ND:'North Dakota',OH:'Ohio',OK:'Oklahoma',OR:'Oregon',
 PA:'Pennsylvania',RI:'Rhode Island',SC:'South Carolina',SD:'South Dakota',TN:'Tennessee',TX:'Texas',UT:'Utah',VT:'Vermont',VA:'Virginia',
 WA:'Washington',WV:'West Virginia',WI:'Wisconsin',WY:'Wyoming',PR:'Puerto Rico',VI:'Virgin Islands',GU:'Guam',AS:'American Samoa',MP:'Northern Mariana Islands'
};
function normalizedState(value) {
  const s=clean(value), upper=s.toUpperCase();
  if(USPS_STATES[upper]) return upper;
  return Object.values(USPS_STATES).find(x=>x.toLowerCase()===s.toLowerCase()) || '';
}
function validCity(value,names=[]) {
  const s=clean(value);
  return /^[\p{L}][\p{L}\p{M} .’'-]{1,99}$/u.test(s) &&
    !/^(?:unknown|not sure|none|n\/a|na|null|same as above|city|test)$/i.test(s) &&
    !names.some(name=>name && clean(name).toLowerCase()===s.toLowerCase()) ? s : '';
}
function validStreetAddress(value) {
  const s=clean(value);
  return s.length<=250 && /^(?:\d+[a-z]?\s+|P\.?\s*O\.?\s+Box\s+\d+|(?:RR|HC)\s+\d+\s+Box\s+\d+)/i.test(s) &&
    /[\p{L}]/u.test(s) && /^[\p{L}\p{N}\p{M} .,#/'’&()-]+$/u.test(s) ? s : '';
}
function validZip(value) {
  const s=clean(value);return /^\d{5}(?:-\d{4})?$/.test(s) && !/^000/.test(s) ? s : '';
}
function validTallyPhone(value) {
  const s=clean(value), digits=s.replace(/\D/g,'');
  return /^[+\d() .-]{10,24}$/.test(s) && (digits.length===10 || digits.length===11 && digits.startsWith('1')) ? s : '';
}
function dollarValue(value) {
  const match=/^\$?\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\s*([km]))?$/i.exec(clean(value));
  if(!match) return null;
  const n=Number(match[1].replace(/,/g,''))*(match[2]?.toLowerCase()==='k'?1000:match[2]?.toLowerCase()==='m'?1000000:1);
  return Number.isSafeInteger(n)?n:null;
}
const FUNDING_BANDS=[
 [0,25000,'Less than $25,000'],[25000,50000,'$25,000 - $50,000'],[50000,100000,'$50,000 - $100,000'],
 [100000,150000,'$100,000 - $150,000'],[150000,200000,'$150,000 - $200,000'],[200000,300000,'$200,000 - $300,000'],
 [300000,600000,'$300,000 - $600,000'],[600000,1000000,'$600,000 - $1,000,000'],[1000000,5000000,'$1,000,000 - $5,000,000']
];
function exactFundingBand(value) {
  const input=clean(value); let match;
  if((match=/^(?:less than|under|below)\s+(.+)$/i.exec(input))) return dollarValue(match[1])===25000?FUNDING_BANDS[0][2]:'';
  if((match=/^(.+?)\s*\+$/.exec(input))) return dollarValue(match[1])===5000000?'$5M+':'';
  match=/^(.+?)\s*[-\u2013\u2014]\s*(.+)$/.exec(input);
  if(!match) return '';
  const lo=dollarValue(match[1]), hi=dollarValue(match[2]);
  if(lo===null||hi===null||lo>=hi) return '';
  // Adjacent whole-dollar Tally buckets can use +1/-1 endpoints.
  // Do not round, approximate, or map an incompatible range.
  return FUNDING_BANDS.find(([a,b])=>(lo===a||a>0&&lo===a+1)&&(hi===b||hi===b-1))?.[2] || '';
}
function validatedFundingType(value) {
  const s=clean(value);
  return /^[\p{L}\p{N}][\p{L}\p{N}\p{M} .,'’&/()-]{0,119}$/u.test(s) ? s : '';
}
function parseTrustedTallyContactFields(input,expectedEmail) {
  const receipt=trustedTallyReceipt(input), identity=originalForwardIdentity(input);
  // Existing workflow is native Gmail forward; require its validated source
  // identity pair before adding sensitive fields, and match the explicit form email.
  if(!receipt || receipt.direct || !identity) return null;
  const get=label=>exactTallyValue(receipt.body,label);
  const email=get('primary email').toLowerCase();
  if(!email || email!==clean(expectedEmail).toLowerCase() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  const originalTime=identity.original_notification_at ? Date.parse(identity.original_notification_at) : Date.now();
  const rawFunding=get('desired amount of funding');
  const sourceFunding=rawFunding.length<=100 && /^(?:\$|less than|under|below|\d)/i.test(rawFunding) &&
    /^[\p{L}\d$,. +\u2013\u2014-]+$/u.test(rawFunding)?rawFunding:'';
  const contact={
    dob:normalizedBirthDate(get('birth date'),originalTime),
    address:validStreetAddress(get('address')),
    city:validCity(get('city'),[get('what is your first name'),get('what is your last name')]),
    state:normalizedState(get('state')),
    zip:validZip(get('zip code')),
    phone:validTallyPhone(get('phone number')),
    funding_requested:exactFundingBand(sourceFunding)
  };
  // Original desired range is retained for deal audit, not approximated into
  // an enum; do not mistake requested funding type for eligibility or purpose.
  return {contact:Object.fromEntries(Object.entries(contact).filter(([,v])=>v)),
    desiredFunding:sourceFunding,
    requestedType:validatedFundingType(get('what type of funding are you seeking'))};
}

function subjectApplicantName(subject) {
  const text = clean(subject).replace(/^(?:(?:fwd?|re):\s*)+/i, '').trim();
  const match = text.match(/(?:submission started|application incomplete|application started|funding application|funding request)\s+for\s+(.+?)\s*$/i);
  return match && match[1] ? match[1].trim() : '';
}

function providerBodyApplicantName(text) {
  const source = normalizeWhitespace(text);
  const patterns = [
    /Funding Request from\s+(.+?)\s+did not connect their bank account/i,
    /New Funding Request from\s+(.+?)\s+has been received/i,
    /Funding Request from\s+(.+?)\s+has been received/i,
    /Funding Request from\s+(.+?)(?:\.|,|\n|$)/i
  ];
  for (const pattern of patterns) {
    const match = source.match(pattern);
    if (match && match[1]) return normalizeWhitespace(match[1]).replace(/[,:;.-]+$/, '').trim();
  }
  return '';
}

function parseApplicant(input) {
  const text = messageText(input);
  const lower = [input.subject, text].join(' ').toLowerCase();
  const qa = extractQuestionAnswerPairs(text);

  let status = 'Unknown';
  const subjectLower = clean(input.subject).toLowerCase();
  const explicitDecline = /based on their answers they were declined\b/i.test(text) ||
    /\bwe declined them\b/i.test(text) ||
    /advanced their application for completion with none/i.test(text) ||
    /revenue did not meet the minimum required to apply/i.test(text) ||
    /\bhas been declined\b/i.test(text) ||
    /\bwas declined\b/i.test(text);
  // A word like "funded" in a status-question, negative result or future promise is not confirmation.
  const fundingSubject = subjectLower.replace(/^(?:(?:fwd?|re):\s*)+/i,'').trim();
  const confirmedFunding = /^(?:funded|funding completed)[.!]?$/i.test(fundingSubject) ||
    /\b(?:client|applicant|funding request|deal)\b[^\n.?!]{0,50}\b(?:has been|was|is) funded\b/i.test(fundingSubject) ||
    /\bfunding (?:has been|was) completed\b/i.test(fundingSubject);
  const negativeFunding = /\b(?:not|never|wasn't|isn't|hasn't been) funded\b|\b(?:unfunded|no quote|no offer)\b|\bfunding (?:has not been|was not) completed\b/i;
  const questionableFunding = /\?|\b(?:if|whether|once|when|pending|expected|will|may|might|could|should)\b/i;
  const confirmedBody = text.split(/\r?\n/).some(line =>
    !negativeFunding.test(line) && !questionableFunding.test(line) &&
    (/\b(?:client|applicant|funding request|deal)\b[^\n.?!]{0,50}\b(?:has been|was|is) funded\b/i.test(line) ||
     /\bfunding (?:has been|was) completed\b/i.test(line)));
  const explicitFunded = !negativeFunding.test(fundingSubject) &&
    ((confirmedFunding && !questionableFunding.test(fundingSubject)) || confirmedBody);
  const explicitNoQuote = /\bno (?:quote|offer)\b/i.test(fundingSubject) ||
    /(?:^|\n)\s*(?:(?:quote(?: amount)?|funding offer|result|outcome)\s*:\s*)?(?:\$?0(?:\.00)?\s*(?:\/\s*)?)?no (?:quote|offer)\s*[.!]?(?:\n|$)/i.test(text);
  const explicitNotFunded = negativeFunding.test(fundingSubject) ||
    text.split(/\r?\n/).some(line => !questionableFunding.test(line) &&
      (/\b(?:client|applicant|funding request|deal)\b[^\n.?!]{0,50}\b(?:has not been|was not|is not|hasn't been|wasn't|isn't) funded\b/i.test(line) ||
       /^\s*(?:(?:funding )?status\s*:\s*)?(?:not funded|unfunded)\s*[.!]?\s*$/i.test(line)));
  const explicitApproved = /\bapproved\b/.test(subjectLower) ||
    /\b(?:client|applicant|funding request|deal)\b[^\n.]{0,50}\b(?:has been|was|is) approved\b/i.test(text) ||
    /\bapproved for\b/i.test(text);

  if (explicitDecline) status = 'Declined';
  else if (explicitNoQuote) status = 'No Quote';
  else if (explicitNotFunded) status = 'Not Funded';
  else if (explicitFunded) status = 'Funded';
  else if (explicitApproved) status = 'Approved';
  else if (/client file closed/.test(lower)) status = 'Client file closed';
  else if (/under review|in review|underwriting/.test(lower)) status = 'Under review';
  else if (/bank not connected|did not connect their bank account|bank connection pending/.test(lower)) status = 'Bank Connection Pending';
  else if (/documents requested|bank statements requested|additional documents/.test(lower)) status = 'Documents Requested';
  else if (/funding request created|new funding request .* has been received/.test(lower)) status = 'Submitted';
  else if (/application incomplete|incomplete application/.test(lower)) status = 'Application incomplete';
  else if (/submission started/.test(lower)) status = 'Submission started';
  else if (/new tally form submission for funding for any reason/.test(subjectLower)) status = 'Submission received';
  else if (/you've got a new submission on the hubspot form|submitted a form on the page|funding pre-qualification got a new submission|site visitor just submitted your form/.test(lower)) status = 'Submission received';

  let routeDetected = 'Unknown';
  if (trustedTallyReceipt(input)) routeDetected = 'Tally Funding Intake';
  else if (/bankbreezy/.test(lower)) routeDetected = 'BankBreezy';
  else if (/giggle/.test(lower)) routeDetected = 'Giggle Finance';
  else if (/tally\.so|new tally form submission/.test(lower)) routeDetected = 'Tally Funding Intake';
  else if (/hubspot form|notifications\.hubspot\.com|submitted a form on the page/.test(lower)) routeDetected = 'HubSpot Form';
  else if (/funding pre-qualification got a new submission|site visitor just submitted your form funding pre-qualification|admin@distilledfunding\.com/.test(lower)) routeDetected = 'Moonshine Pre-Qualification';

  const firstName = cleanLinkedAnswer(answerFor(qa, [/what is your first name/])) || cleanLinkedAnswer(extractNextLineValue(text, ['first name']));
  const lastName = cleanLinkedAnswer(answerFor(qa, [/what is your last name/])) || cleanLinkedAnswer(extractNextLineValue(text, ['last name']));
  const qaName = [firstName, lastName].filter(Boolean).join(' ');
  const hubspotContactName = cleanLinkedAnswer(extractNextLineValue(text, ['contact']));
  const providerName = providerBodyApplicantName(text);
  const legacyCustomer = text.match(/Customer Information:\s*([^\n]+?)(?:\s+of\s+([^\n.]*))?\.?\s*(?:\n|$)/i);
  const legacyName = legacyCustomer && legacyCustomer[1] ? normalizeWhitespace(legacyCustomer[1]) : '';
  const legacyCompany = legacyCustomer && legacyCustomer[2] ? normalizeWhitespace(legacyCustomer[2]).replace(/^\.$/, '') : '';
  const name = providerName || extractLabeled(text, ['name', 'applicant', 'customer', 'full name']) || legacyName || qaName || hubspotContactName || subjectApplicantName(input.subject);

  const qaEmail = cleanLinkedAnswer(answerFor(qa, [/primary email/, /^email$/, /email address/]));
  const nextLineEmail = cleanLinkedAnswer(extractNextLineValue(text, ['primary email', 'email', 'email address']));
  const labeledApplicantEmail = extractLabeled(text, ['owner email', 'email', 'email address']) || qaEmail || nextLineEmail;
  const emailCandidate = labeledApplicantEmail || firstEmail(text);
  // Provider greeting names often coexist with the forwarder's From/To header.
  // Never promote that transport address to applicant identity without an
  // applicant-labeled field.
  const email = isProviderEmail(emailCandidate) || isSystemEmail(emailCandidate) || (providerName && !labeledApplicantEmail)
    ? ''
    : emailCandidate;
  const providerOnlyEvent = Boolean(providerName && !email);

  const qaPhone = cleanLinkedAnswer(answerFor(qa, [/phone number/, /^phone$/, /mobile/]));
  const nextLinePhone = cleanLinkedAnswer(extractNextLineValue(text, ['phone number', 'phone', 'mobile']));
  const explicitPhone = extractLabeled(text, ['owner phone', 'phone', 'phone number', 'mobile']) || qaPhone || nextLinePhone;
  const phone = explicitPhone || (providerOnlyEvent ? '' : firstPhone(text));

  const businessName = extractLabeled(text, ['company', 'business name', 'business']) || cleanLinkedAnswer(extractNextLineValue(text, ['company', 'business name'])) || legacyCompany;

  const lowestRevenueLine = text.match(/lowest monthly revenue[^\n]*?was:\s*([^\n]+)/i);
  let lowestMonthlyRevenue = '';
  if (lowestRevenueLine && lowestRevenueLine[1]) {
    const rawRevenue = normalizeWhitespace(lowestRevenueLine[1]).replace(/[.;]$/, '');
    if (/less than|under|below|more than|over|\+|[-–—]\s*\$?\s*[\d,]+/i.test(rawRevenue)) {
      lowestMonthlyRevenue = rawRevenue;
    } else {
      const exactRevenue = rawRevenue.match(/\$?\s*([\d,]+(?:\.\d{1,2})?)/);
      lowestMonthlyRevenue = exactRevenue ? exactRevenue[1].replace(/,/g, '') : rawRevenue;
    }
  }

  const monthlyRevenue = extractLabeled(text, ['average monthly revenue', 'monthly revenue', 'revenue']);
  const revenue = monthlyRevenue || lowestMonthlyRevenue;

  const desiredFunding = cleanLinkedAnswer(answerFor(qa, [/desired amount of funding/, /funding amount/])) || cleanLinkedAnswer(extractNextLineValue(text, ['desired amount of funding', 'funding requested', 'requested amount', 'funding amount']));
  const city = cleanLinkedAnswer(answerFor(qa, [/^city$/])) || cleanLinkedAnswer(extractNextLineValue(text, ['city']));
  const state = cleanLinkedAnswer(answerFor(qa, [/^state$/])) || cleanLinkedAnswer(extractNextLineValue(text, ['state', 'state/region']));

  const bankMatch = text.match(/bank account type was:\s*"([^"]+)"/i);
  let bankAccountType = bankMatch ? bankMatch[1].trim() : '';
  if (!bankAccountType && /in your personal name|personal bank account|account type\s*[:\-]\s*personal/i.test(text)) {
    bankAccountType = 'personal';
  } else if (!bankAccountType && /business bank account|account type\s*[:\-]\s*business/i.test(text)) {
    bankAccountType = 'business';
  }

  let routingOutcome = status === 'No Quote' ? 'No Quote' : status === 'Not Funded' ? 'Not Funded' : '';
  if (/declined\s*-\s*revenue was too low/i.test(text) ||
      /advanced their application for completion with none/i.test(text) ||
      /revenue did not meet the minimum required to apply/i.test(text)) {
    routingOutcome = 'Declined - revenue too low';
  } else if (/based on their answers they were declined\s*-\s*([^\n\r]+)/i.test(text)) {
    routingOutcome = 'Declined - ' + text.match(/based on their answers they were declined\s*-\s*([^\n\r]+)/i)[1].trim();
  } else if (/advanced their application for completion with giggle finance/i.test(text)) {
    routingOutcome = 'Advanced to Giggle Finance';
  } else if (/advanced their application for completion with bankbreezy bigger funding/i.test(text)) {
    routingOutcome = 'Advanced to BankBreezy Bigger Funding';
  }

  return {
    name,
    email,
    phone,
    businessName,
    revenue: revenue ? String(revenue).replace(/,/g, '') : '',
    monthlyRevenue: monthlyRevenue ? String(monthlyRevenue).replace(/[$,]/g, '') : '',
    lowestMonthlyRevenue,
    desiredFunding,
    city,
    state,
    bankAccountType,
    routingOutcome,
    status,
    routeDetected,
    providerOnlyEvent,
    ...parseIntakeEvidence(input),
    originalEmailDate: extractForwardedDate(text),
    question_answers: qa,
    raw_text: text
  };
}

module.exports = {
  clean,
  normalizeWhitespace,
  stripHtml,
  messageText,
  allEmails,
  isSystemEmail,
  isProviderEmail,
  firstEmail,
  firstPhone,
  escapeRegex,
  extractLabeled,
  extractNextLineValue,
  looksLikeQuestion,
  looksLikeStructuralLine,
  extractQuestionAnswerPairs,
  answerFor,
  cleanLinkedAnswer,
  extractForwardedDate,
  classify,
  externalId,
  safeIntakeEvidence,
  intakeEvidenceLines,
  parseTrustedTallyContactFields,
  validatedFundingType,
  subjectApplicantName,
  providerBodyApplicantName,
  parseApplicant
};
