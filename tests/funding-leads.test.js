'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  buildProperties,
  stableEmailLeadId,
  numericMoney,
  normalizedAccountType,
  buildEmailFundingLeadProperties,
  pageEmailEventTimestamp,
  shouldApplyEmailLifecycle,
  selectEmailFundingLeadMatch,
  upsertEmailFundingLead
} = require('../lib/notion/funding-leads');

function request() {
  return {
    schema_version: '1.0.0',
    idempotency_key: 'lead_relation_test:create',
    source_system: 'embed_widget',
    source_event_id: null,
    lead: {
      lead_id: 'lead_relation_test',
      applicant: {
        first_name: 'Jane',
        last_name: 'Smith',
        business_name: 'Smith Logistics LLC',
        email: 'jane@example.com',
        phone: '2025550100',
        state: 'DC'
      },
      answers: { monthly_revenue: 42000 },
      score_result: { score: 82, tier: { id: 'highly_fundable' } },
      lead_priority: 'hot',
      manual_review_recommended: false,
      partner_id: null,
      tracking_link_id: null,
      campaign_id: null,
      widget_id: null,
      source_url: 'https://example.com',
      source_asset: 'embed_widget',
      utm_source: null,
      utm_medium: null,
      utm_campaign: null,
      utm_term: null,
      utm_content: null,
      consent: { contact: true, privacy: true, captured_at: '2026-08-25T00:00:00Z' }
    }
  };
}

test('writes both validated attribution relations', () => {
  const properties = buildProperties(request(), 'req_test', {
    partnerPageId: 'partner-a',
    trackingLinkPageId: 'tracking-a'
  });

  assert.deepEqual(properties.Partner, { relation: [{ id: 'partner-a' }] });
  assert.deepEqual(properties['Tracking Link'], { relation: [{ id: 'tracking-a' }] });
});

test('clears tracking relation when validated partner has no tracking link', () => {
  const properties = buildProperties(request(), 'req_test', {
    partnerPageId: 'partner-b',
    trackingLinkPageId: null
  });

  assert.deepEqual(properties.Partner, { relation: [{ id: 'partner-b' }] });
  assert.deepEqual(properties['Tracking Link'], { relation: [] });
});

test('leaves direct leads without attribution relations', () => {
  const properties = buildProperties(request(), 'req_test', null);

  assert.equal('Partner' in properties, false);
  assert.equal('Tracking Link' in properties, false);
});

test('clears both attribution relations on an existing direct lead update', () => {
  const properties = buildProperties(request(), 'req_test', {
    status: 'direct',
    partnerPageId: null,
    trackingLinkPageId: null
  }, { isUpdate: true });

  assert.deepEqual(properties.Partner, { relation: [] });
  assert.deepEqual(properties['Tracking Link'], { relation: [] });
});

test('forwarded-email lead IDs are stable by normalized email', () => {
  assert.equal(stableEmailLeadId(' Jane@Example.com '), stableEmailLeadId('jane@example.com'));
  assert.match(stableEmailLeadId('jane@example.com'), /^maillead_[a-f0-9]{24}$/);
});

test('money parser does not turn a funding range into a fake exact amount', () => {
  assert.equal(numericMoney('$5,000'), 5000);
  assert.equal(numericMoney('$10,000 - $25,000'), null);
  assert.equal(numericMoney(''), null);
  assert.equal(numericMoney('Less than $3,000'), null);
  assert.equal(numericMoney('$50,000+'), null);
});

test('email property mapper writes a tight create projection', () => {
  const props = buildEmailFundingLeadProperties({
    external_event_id: '<message-1@example.com>',
    name: 'Vincent Tellone',
    email: 'VTellone@AOL.com',
    phone: '(224) 389-1784',
    business_name: 'Tellone Services LLC',
    monthly_revenue: '7000',
    lowest_monthly_revenue: '$5,000',
    account_type: 'In Your Personal Name',
    state: 'IL',
    route_detected: 'BankBreezy',
    status: 'Submission started',
    email_subject: 'BankBreezy Submission Started for Vincent Tellone',
    email_from: 'alerts@bankbreezy.com'
  });

  assert.equal(props.Name.title[0].text.content, 'Vincent Tellone');
  assert.equal(props['Contact Name'].rich_text[0].text.content, 'Vincent Tellone');
  assert.equal(props.Email.email, 'vtellone@aol.com');
  assert.equal(props.Company.rich_text[0].text.content, 'Tellone Services LLC');
  assert.equal(props['Monthly Revenue'].number, 7000);
  assert.equal(props['Revenue (Lowest Monthly)'].number, 5000);
  assert.equal(props['Account Type'].select.name, 'personal');
  assert.equal(props['Intake Channel'].select.name, 'Email');
  assert.equal(props['Submission Method'].select.name, 'Imported Email');
  assert.equal(props['Lead Status'].status.name, 'New');
  assert.equal(props['Review Status'].status.name, 'Received');
});

test('email update projection preserves lifecycle fields and keeps identity fields tight', () => {
  const props = buildEmailFundingLeadProperties({
    external_event_id: 'event-2',
    name: 'BankBreezy Submission Started for Vincent Tellone',
    email: 'vtellone@aol.com',
    phone: '2243891784',
    account_type: 'business'
  }, { isUpdate: true });

  assert.equal('Lead Status' in props, false);
  assert.equal('Review Status' in props, false);
  assert.equal('External Lead ID' in props, false);
  assert.equal('Name' in props, false);
  assert.equal(props['Account Type'].select.name, 'business');
  assert.equal(normalizedAccountType('business account'), 'business');
});


test('provider decline starts a nonterminal Notion case and preserves existing lifecycle', () => {
  const props = buildEmailFundingLeadProperties({
    external_event_id: 'declined-1',
    name: 'Earl Woodman',
    email: 'earl@example.com',
    status: 'Declined',
    route_detected: 'BankBreezy'
  });

  assert.equal(props['Lead Status'].status.name, 'New');
  assert.equal(props['Review Status'].status.name, 'Received');

  const update = buildEmailFundingLeadProperties({
    external_event_id: 'declined-2',
    name: 'Earl Woodman',
    email: 'earl@example.com',
    status: 'Declined'
  }, { isUpdate: true, applyLifecycle: true });
  assert.equal('Lead Status' in update, false);
  assert.equal('Review Status' in update, false);
  assert.match(update['API Payload'].rich_text[0].text.content,/provider_only/);
});


test('duplicate applicant emails resolve to the case closest to the original provider event', () => {
  const selected = selectEmailFundingLeadMatch([
    { id: 'older-case', created_time: '2026-04-20T20:24:31.000Z', properties: {} },
    { id: 'matching-case', created_time: '2026-04-21T20:46:14.000Z', properties: {} }
  ], {
    email: 'clar80837@gmail.com',
    email_date: '2026-04-21T20:46:00.000Z',
    external_event_id: '<new-message@example.com>'
  });

  assert.equal(selected.id, 'matching-case');
});


test('provider action statuses map to applicant-action lifecycle when applied', () => {
  const props = buildEmailFundingLeadProperties({
    external_event_id: 'bank-pending',
    name: 'Nikita Chelsey',
    email: 'nikita@example.com',
    status: 'Bank Connection Pending'
  }, { isUpdate: true, applyLifecycle: true });

  assert.equal(props['Lead Status'].status.name, 'Needs Applicant Action');
  assert.equal(props['Review Status'].status.name, 'Missing Info');
});

test('Notion case matching uses source email date from audit payload before page creation time', () => {
  const oldPage = {
    id: 'old',
    created_time: '2026-10-11T08:00:00.000Z',
    properties: {
      'API Payload': { rich_text: [{ plain_text: JSON.stringify({ email_date: '2026-04-20T20:24:31.000Z' }) }] }
    }
  };
  const matching = {
    id: 'matching',
    created_time: '2026-10-11T08:00:01.000Z',
    properties: {
      'API Payload': { rich_text: [{ plain_text: JSON.stringify({ email_date: '2026-04-21T20:46:14.000Z' }) }] }
    }
  };
  assert.equal(pageEmailEventTimestamp(matching), Date.parse('2026-04-21T20:46:14.000Z'));
  const selected = selectEmailFundingLeadMatch([oldPage, matching], {
    email: 'clar80837@gmail.com',
    email_date: '2026-04-21T20:46:00.000Z'
  });
  assert.equal(selected.id, 'matching');
  assert.equal(shouldApplyEmailLifecycle(matching, { email_date: '2026-04-21T21:00:00.000Z' }), true);
});

test('separated BankBreezy starts create a new Funding Lead case instead of overwriting an old one', () => {
  const prior = {
    id: 'prior',
    created_time: '2026-10-11T08:00:00.000Z',
    properties: {
      'API Payload': { rich_text: [{ plain_text: JSON.stringify({ email_date: '2026-01-01T12:00:00.000Z' }) }] }
    }
  };
  const selected = selectEmailFundingLeadMatch([prior], {
    email: 'repeat@example.com',
    email_date: '2026-03-15T12:00:00.000Z',
    status: 'Submission started',
    route_detected: 'BankBreezy'
  });
  assert.equal(selected, null);
  assert.notEqual(
    stableEmailLeadId('repeat@example.com', '2026-01-01T12:00:00Z', 'BankBreezy'),
    stableEmailLeadId('repeat@example.com', '2026-03-15T12:00:00Z', 'BankBreezy')
  );
});

test('Notion exact email event replay reuses the existing page without creating a duplicate', async () => {
  const previousKey = process.env.NOTION_API_KEY;
  const previousDatabase = process.env.NOTION_FUNDING_LEADS_DB_ID;
  const previousFetch = global.fetch;
  process.env.NOTION_API_KEY = 'test-key';
  process.env.NOTION_FUNDING_LEADS_DB_ID = 'funding-leads-db';
  let pageCreateCalled = false;
  const eventId = '<same-message@example.com>';
  const existing = {
    id: 'existing-page',
    properties: {
      'Email': { email: 'jane@example.com' },
      'Webhook Event ID': { rich_text: [{ plain_text: eventId }] },
      'External Lead ID': { rich_text: [{ plain_text: 'maillead_existing' }] }
    }
  };
  global.fetch = async (url, options = {}) => {
    if (String(url).endsWith('/databases/funding-leads-db/query')) {
      return new Response(JSON.stringify({ results: [existing], has_more: false }), { status: 200 });
    }
    if (String(url).endsWith('/pages') && options.method === 'POST') pageCreateCalled = true;
    return new Response(JSON.stringify({}), { status: 200 });
  };
  try {
    const result = await upsertEmailFundingLead({
      external_event_id: eventId,
      name: 'Jane Smith',
      email: 'jane@example.com'
    });
    assert.equal(result.status, 'duplicate_replayed');
    assert.equal(result.notion_page_id, 'existing-page');
    assert.equal(pageCreateCalled, false);
  } finally {
    global.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.NOTION_API_KEY;
    else process.env.NOTION_API_KEY = previousKey;
    if (previousDatabase === undefined) delete process.env.NOTION_FUNDING_LEADS_DB_ID;
    else process.env.NOTION_FUNDING_LEADS_DB_ID = previousDatabase;
  }
});

test('explicit whole-case closure and confirmed funding map correctly without reopening historic terminal case',()=>{
 for (const [input,lead,review] of [['Closed Lost','Lost','Declined'],['Funded','Won','Funded'],['Not Funded','New','Received'],['No Quote','New','Received']]) {
   const props=buildEmailFundingLeadProperties({name:'Sample Applicant',email:'sample@example.test',status:input});
   assert.equal(props['Lead Status'].status.name,lead); assert.equal(props['Review Status'].status.name,review);
 }
 for(const state of ['Won','Lost','Closed']) {
   const existing={created_time:'2026-12-20T00:00:00Z',properties:{'Lead Status':{status:{name:state}}}};
   assert.equal(shouldApplyEmailLifecycle(existing,{status:'Bank Connection Pending',email_date:'2026-12-21T00:00:00Z'}),false);
 }
 assert.equal(shouldApplyEmailLifecycle({created_time:'2026-12-20T00:00:00Z',properties:{}},{status:'Declined',email_date:'2026-12-21T00:00:00Z'}),false);
});

test('email attribution uses explicit existing UTM fields; later updates preserve original source and Gmail provenance',()=>{
 const a={name:'Example Applicant',email:'example@example.test',status:'Submission received',route_detected:'Tally Funding Intake',external_event_id:'<tally@example.test>',acquisition:{source:'wix_smart_chat',utm_content:'business_funding'},email_provenance:{source_gmail_id:'abcdef1234567890'}};
 const props=buildEmailFundingLeadProperties(a);
 const readAudit=p=>JSON.parse(p['API Payload'].rich_text.map(x=>x.text.content).join(''));
 const audit=readAudit(props);
 assert.equal(audit.route_detected,'Tally Funding Intake');assert.equal(audit.acquisition.source,'wix_smart_chat');
 assert.equal(props['UTM Content'].rich_text[0].text.content,'business_funding');assert.equal('UTM Source' in props,false);
 assert.equal(audit.email_provenance.source_gmail_url,'https://mail.google.com/mail/u/0/#all/abcdef1234567890');
 const existing={properties:{'API Payload':{rich_text:[{plain_text:JSON.stringify(audit)}]},'UTM Content':{rich_text:[{plain_text:'operator_value'}]}}};
 const next=buildEmailFundingLeadProperties({...a,external_event_id:'<later@example.test>',status:'Bank Connection Pending',route_detected:'Giggle Finance',acquisition:{utm_content:'later_value'},email_provenance:{}},{isUpdate:true,existing});
 assert.equal('UTM Content' in next,false);assert.equal(readAudit(next).acquisition.utm_content,'business_funding');
 assert.equal(readAudit(next).source_event_id,'<later@example.test>');assert.equal(readAudit(next).email_provenance.source_gmail_id,'abcdef1234567890');
 const long=buildEmailFundingLeadProperties({...a,email_subject:'x'.repeat(1800)});
 assert.equal(readAudit(long).acquisition.source,'wix_smart_chat');
 assert.ok(long['API Payload'].rich_text.every(p=>p.text.content.length<=2000));
});
