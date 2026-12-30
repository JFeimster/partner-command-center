'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const {
  stableApplicantRecordId,
  exactMoney,
  normalizedStatus,
  normalizedSubstage,
  normalizedFundingProduct,
  applicantValues,
  receiverSummary,
  safeApplicantUpdateValues,
  shouldApplyOperationalUpdate,
  selectApplicantCaseCandidate
} = require('../lib/google-sheets-sync');

test('stable applicant record IDs converge by normalized email', () => {
  assert.equal(
    stableApplicantRecordId(' Jane@Example.com '),
    stableApplicantRecordId('jane@example.com')
  );
  assert.match(stableApplicantRecordId('jane@example.com'), /^MAIL-[A-F0-9]{16}$/);
});

test('Google Sheets runtime summaries omit free-text error fields that may contain applicant data', () => {
  assert.deepEqual(receiverSummary({ action: 'error', row_number: 93, message: 'Jane Smith jane@example.com', error: 'raw provider detail' }), {
    action: 'error',
    row_number: 93
  });
});

test('exact money refuses to invent a number from a range', () => {
  assert.equal(exactMoney('$5,000'), 5000);
  assert.equal(exactMoney('$10,000 - $25,000'), '');
  assert.equal(exactMoney('$0 – $25,000'), '');
  assert.equal(exactMoney('Less than $3,000'), '');
  assert.equal(exactMoney('$50,000+'), '');
});

test('status normalization distinguishes provider outcomes from terminal funding states', () => {
  assert.equal(normalizedStatus('Declined - Time in business was too short'), 'New');
  assert.equal(normalizedStatus('Not funded'), 'New');
  assert.equal(normalizedStatus('No Quote'), 'New');
  assert.equal(normalizedStatus('Closed Lost'), 'Closed Lost');
  assert.equal(normalizedStatus('Funded'), 'Closed Won');
  assert.equal(normalizedStatus('Submission started'), 'Submission Started');
});

test('applicant row mapping targets the existing Master Applicants CRM schema', () => {
  const values = applicantValues({
    external_event_id: '<message@example.com>',
    name: 'Linda Johnson',
    email: 'northga70@gmail.com',
    phone: '(678) 978-0362',
    business_name: 'Admin Northn LLC',
    monthly_revenue: '3000',
    lowest_monthly_revenue: '3000',
    desired_funding_amount: '$0 - $25,000',
    city: 'Atlanta',
    state: 'GA',
    status: 'Submission started',
    route_detected: 'BankBreezy',
    routing_outcome: 'Advanced to Giggle Finance',
    email_subject: 'BankBreezy Submission Started for Linda Johnson',
    email_date: '2026-10-07T07:16:59.000Z'
  }, {
    hubspot_contact_id: '123',
    hubspot_deal_id: '456'
  }, { isNew: true });

  assert.equal(values.D, 'BankBreezy');
  assert.equal(values.E, 'Forwarded Email');
  assert.equal(values.I, 'Linda Johnson');
  assert.equal(values.J, 'Linda');
  assert.equal(values.K, 'Johnson');
  assert.equal(values.M, 'northga70@gmail.com');
  assert.equal(values.U, 'Giggle');
  assert.equal(values.V, undefined);
  assert.equal(values.W, 'Submission Started');
  assert.equal(values.X, 'Applicant Started');
  assert.equal(values.Y, 'Submission Started');
  assert.equal(values.AQ, '123');
  assert.equal(values.AS, '456');
  assert.equal(values.AT, 'northga70@gmail.com');
  assert.match(values.A, /^MAIL-/);
});


test('service account JSON can supply direct credentials without split env vars', () => {
  const previous = process.env.GOOGLE_SERVICE_ACCOUNT_KEY;
  const previousEmail = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  const previousKey = process.env.GOOGLE_PRIVATE_KEY;
  try {
    process.env.GOOGLE_SERVICE_ACCOUNT_KEY = JSON.stringify({
      client_email: 'partner-command-center@example.iam.gserviceaccount.com',
      private_key: '-----BEGIN PRIVATE KEY-----\\nabc\\n-----END PRIVATE KEY-----\\n'
    });
    delete process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    delete process.env.GOOGLE_PRIVATE_KEY;
    const mod = require('../lib/google-sheets-sync');
    const parsed = mod.serviceAccountJson();
    assert.equal(parsed.client_email, 'partner-command-center@example.iam.gserviceaccount.com');
    assert.match(parsed.private_key, /BEGIN PRIVATE KEY/);
  } finally {
    if (previous === undefined) delete process.env.GOOGLE_SERVICE_ACCOUNT_KEY;
    else process.env.GOOGLE_SERVICE_ACCOUNT_KEY = previous;
    if (previousEmail === undefined) delete process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    else process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL = previousEmail;
    if (previousKey === undefined) delete process.env.GOOGLE_PRIVATE_KEY;
    else process.env.GOOGLE_PRIVATE_KEY = previousKey;
  }
});


test('existing applicant updates preserve lifecycle and notes from stale forwards', () => {
  const existing = new Array(46).fill('');
  const index = (column) => {
    let value = 0;
    for (const ch of column) value = value * 26 + (ch.charCodeAt(0) - 64);
    return value - 1;
  };
  existing[index('M')] = 'amanda@example.com';
  existing[index('Y')] = 'Under Review';
  existing[index('AM')] = 'Operator notes that must survive old email replay';

  const values = safeApplicantUpdateValues({
    external_event_id: '<old-message@example.com>',
    name: 'Amanda Rhodes',
    email: 'amanda@example.com',
    phone: '2025550101',
    status: 'Submission started',
    route_detected: 'BankBreezy',
    routing_outcome: 'Advanced to Giggle Finance',
    email_subject: 'Old BankBreezy notification'
  }, {
    hubspot_contact_id: '123',
    hubspot_deal_id: '456'
  }, existing);

  assert.equal('Y' in values, false);
  assert.equal('AM' in values, false);
  assert.equal('F' in values, false);
  assert.equal(values.AQ, '123');
  assert.equal(values.AS, '456');
  assert.equal(values.N, '2025550101');
});


test('case-aware sheet matching prefers the application closest to the original provider event', () => {
  const index = (column) => {
    let value = 0;
    for (const ch of column) value = value * 26 + (ch.charCodeAt(0) - 64);
    return value - 1;
  };
  const older = new Array(46).fill('');
  older[index('B')] = '2026-04-20T20:24:26.000Z';
  older[index('F')] = '<older@example.com>';
  older[index('AS')] = 'deal-old';

  const matching = new Array(46).fill('');
  matching[index('B')] = '2026-04-21T20:46:09.000Z';
  matching[index('F')] = '<matching@example.com>';
  matching[index('AS')] = 'deal-matching';

  const selected = selectApplicantCaseCandidate([
    { row_number: 152, row: older },
    { row_number: 155, row: matching }
  ], {
    email: 'clar80837@gmail.com',
    email_date: '2026-04-21T20:46:00.000Z',
    external_event_id: '<new-forward@example.com>'
  });

  assert.equal(selected.row_number, 155);
  assert.equal(selected.match_strategy, 'event_time');
});

test('case matching flags multiple same-email rows without a safe event match', () => {
  const first = new Array(46).fill('');
  const second = new Array(46).fill('');
  assert.equal(selectApplicantCaseCandidate([
    { row_number: 12, row: first },
    { row_number: 14, row: second }
  ], { email: 'same@example.com' }).ambiguous, true);
});


test('newer provider events can advance operational status while older replays cannot regress it', () => {
  const index = (column) => {
    let value = 0;
    for (const ch of column) value = value * 26 + (ch.charCodeAt(0) - 64);
    return value - 1;
  };
  const existing = new Array(46).fill('');
  existing[index('B')] = '2026-02-05T00:15:48.000Z';
  existing[index('W')] = 'Submission Started';
  existing[index('Y')] = 'Submission Started';
  existing[index('AM')] = 'Subject: start | Event date: 2026-02-05T00:15:48.000Z';

  assert.equal(shouldApplyOperationalUpdate({ email_date: '2026-02-05T01:16:46.000Z' }, existing), true);
  assert.equal(shouldApplyOperationalUpdate({ email_date: '2026-02-04T23:00:00.000Z' }, existing), false);

  const values = safeApplicantUpdateValues({
    external_event_id: '<bank-pending@example.com>',
    name: 'Nikita Chelsey',
    email: 'nikita@example.com',
    status: 'Bank Connection Pending',
    route_detected: 'Giggle Finance',
    email_subject: 'Giggle Finance - Bank not connected',
    email_date: '2026-02-05T01:16:46.000Z'
  }, {}, existing);

  assert.equal(values.W, 'Bank Connection Pending');
  assert.equal(values.Y, 'Bank Connection Pending');
  assert.equal(values.U, 'Giggle');
  assert.match(values.AM, /Event date:/);
});


test('status-map projection clears stale lost substages when a newer provider event requires action', () => {
  assert.equal(normalizedStatus('Bank Connection Pending'), 'Bank Connection Pending');
  assert.equal(normalizedSubstage('Bank Connection Pending'), 'Awaiting Bank Link');
  assert.equal(normalizedFundingProduct({
    route_detected: 'BankBreezy',
    routing_outcome: 'Advanced to Giggle Finance'
  }), 'Giggle');

  const values = applicantValues({
    name: 'Nikita Chelsey',
    email: 'nikita@example.com',
    status: 'Bank Connection Pending',
    route_detected: 'Giggle Finance',
    email_subject: 'Giggle Finance - Bank not connected',
    email_date: '2026-02-05T01:16:46.000Z'
  }, {}, { isNew: false });

  assert.equal(values.U, 'Giggle');
  assert.equal(values.W, 'Bank Connection Pending');
  assert.equal(values.X, 'Awaiting Bank Link');
  assert.equal(values.Y, 'Bank Connection Pending');
});


test('separated BankBreezy application starts create distinct cases', () => {
  const index = (column) => {
    let value = 0;
    for (const ch of column) value = value * 26 + (ch.charCodeAt(0) - 64);
    return value - 1;
  };
  const prior = new Array(46).fill('');
  prior[index('B')] = '2026-01-01T12:00:00.000Z';
  prior[index('AM')] = 'Event date: 2026-01-01T12:00:00.000Z';

  const selected = selectApplicantCaseCandidate([
    { row_number: 10, row: prior }
  ], {
    email: 'repeat@example.com',
    email_date: '2026-03-15T12:00:00.000Z',
    status: 'Submission started',
    route_detected: 'BankBreezy'
  });

  assert.equal(selected, null);
  assert.notEqual(
    stableApplicantRecordId('repeat@example.com', '2026-01-01T12:00:00Z', 'BankBreezy'),
    stableApplicantRecordId('repeat@example.com', '2026-03-15T12:00:00Z', 'BankBreezy')
  );
});

test('positional append writes records and phone as typed literal cells from A to AT', () => {
 const cells=require('../lib/google-sheets-sync').positionalApplicantCells({A:'id',M:'a@example.com',N:'+15550101010',AT:'a@example.com'});
 assert.equal(cells.length,46);assert.equal(cells[0].userEnteredValue.stringValue,'id');
 assert.equal(cells[12].userEnteredValue.stringValue,'a@example.com');assert.equal(cells[13].userEnteredValue.stringValue,'+15550101010');
 assert.equal(cells[45].userEnteredValue.stringValue,'a@example.com');
 assert.equal(normalizedStatus('Submission received'),'Submitted');assert.equal(normalizedSubstage('Submission received'),'Intake Received');
});

test('provider outcome records an audit note without changing existing stage, active route or terminal disposition',()=>{
 const index=column=>[...column].reduce((n,c)=>n*26+c.charCodeAt(0)-64,0)-1;
 for (const old of ['Under Review','Closed Won','Closed Lost']) {
   const row=new Array(46).fill('');
   row[index('W')]=row[index('Y')]=old; row[index('X')]='Operator substage'; row[index('AM')]='Event date: 2026-12-20T12:00:00Z';
   const event={name:'Sample Applicant',email:'sample@example.test',external_event_id:'decline-1',email_date:'2026-12-21T12:00:00Z',status:'Declined',routing_outcome:'Declined - revenue too low',route_detected:'BankBreezy'};
   const change=safeApplicantUpdateValues(event,{},row);
   for(const col of ['U','W','X','Y']) assert.equal(col in change,false,col);
   assert.match(change.AM,/Provider result \(not whole-case closure\): Declined/);
   const next=safeApplicantUpdateValues({...event,status:'Bank Connection Pending'}, {}, row);
   if(old!=='Under Review') assert.equal('Y' in next,false);
   else assert.equal(next.Y,'Bank Connection Pending');
   const initial=applicantValues(event,{}, {isNew:true});
   assert.equal(initial.Y,'New');
   assert.match(initial.AM,/Declined/);
 }
});

test('observed source attribution and Gmail notification provenance are recorded without changing route or identity columns',()=>{
 const a={name:'Example Applicant',email:'example@example.test',status:'Submission received',route_detected:'Tally Funding Intake',external_event_id:'<tally@example.test>',acquisition:{source:'wix_smart_chat',utm_content:'business_funding'},email_provenance:{source_gmail_id:'abcdef1234567890',source_gmail_url:'https://untrusted.example/'},email_date:'2026-12-20T00:00:00Z'};
 const values=applicantValues(a,{}, {isNew:true});
 assert.equal(values.D,'Tally Funding Intake'); assert.equal(values.F,'<tally@example.test>');
 assert.match(values.AM,/Acquisition source: wix_smart_chat/);assert.match(values.AM,/utm_content: business_funding/);
 assert.match(values.AM,/Original Gmail notification: https:\/\/mail\.google\.com\/mail\/u\/0\/#all\/abcdef1234567890/);
 assert.ok(!values.AM.includes('untrusted.example'));assert.ok(!values.AM.includes('Forwarded Gmail notification'));
});

test('existing source provenance in direct sheet notes is an exact durable replay marker',()=>{
 const {rowHasSourceGmailEvidence}=require('../lib/google-sheets-sync');
 const a={email_provenance:{source_gmail_id:'abcdef1234567890'}}, index=[...'AM'].reduce((n,c)=>n*26+c.charCodeAt(0)-64,0)-1, row=new Array(46).fill('');
 for (const link of ['https://mail.google.com/mail/u/0/#all/abcdef1234567890','https://mail.google.com/mail/u/?authuser=jasonfeimster%40gmail.com#all/abcdef1234567890','Source Gmail ID: abcdef1234567890']) {
  row[index]='Prior notes | Original Gmail notification: '+link+' | more notes';
  assert.equal(rowHasSourceGmailEvidence(row,a),true);
 }
 for (const link of ['https://untrusted.example/#all/abcdef1234567890','https://mail.google.com/mail/u/0/#all/abcdef12345678901','https://mail.google.com/mail/u/0/#all/fedcba9876543210']) {
  row[index]=link;assert.equal(rowHasSourceGmailEvidence(row,a),false);
 }
 assert.equal(rowHasSourceGmailEvidence(row,{}),false);
});
