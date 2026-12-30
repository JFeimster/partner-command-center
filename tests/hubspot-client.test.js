'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  safeApplicantContactUpdateProperties,
  parseDealEventTimestamp,
  upsertApplicantContact,
  upsertApplicantDeal
} = require('../lib/hubspot-client');

test('stale applicant emails only fill blank HubSpot contact fields', () => {
  const existing = {
    properties: {
      firstname: 'Amanda',
      lastname: 'Rhodes',
      phone: '9995550000',
      company: '',
      city: 'Mobile',
      state: 'AL'
    }
  };
  const safe = safeApplicantContactUpdateProperties(existing, {
    email: 'amanda@example.com',
    firstname: 'Amanda',
    lastname: 'Rhodes',
    phone: '2516101033',
    company: 'Rhodes LLC',
    city: 'Pensacola',
    state: 'FL'
  });

  assert.deepEqual(safe, { company: 'Rhodes LLC' });
});

test('HubSpot deal source dates are parseable for historical case matching', () => {
  const ts = parseDealEventTimestamp({
    properties: {
      description: [
        'Original email subject: BankBreezy Submission Started for Repeat Applicant',
        'Original email date: 2026-03-15T12:00:00.000Z',
        'Applicant email: repeat@example.com'
      ].join('\n')
    }
  });
  assert.equal(ts, Date.parse('2026-03-15T12:00:00.000Z'));
});


test('deal event timestamps support same-event stage correction', () => {
  const existing = {
    properties: {
      description: 'Original email date: Tue, 07 Mar 2023 21:23:29 +0000'
    }
  };
  assert.equal(
    parseDealEventTimestamp(existing),
    Date.parse('Tue, 07 Mar 2023 21:23:29 +0000')
  );
});

test('HubSpot contact create 409 re-queries and safely updates the raced contact', async () => {
  const previousToken = process.env.HUBSPOT_PRIVATE_APP_TOKEN;
  const previousFetch = global.fetch;
  process.env.HUBSPOT_PRIVATE_APP_TOKEN = 'test-token';
  const calls = [];
  const responses = [
    { status: 200, body: { results: [] } },
    { status: 200, body: { results: [] } },
    { status: 409, body: { message: 'Contact already exists' } },
    { status: 200, body: { results: [{ id: 'contact-1', properties: { email:'jane@example.com', firstname: 'Jane', company: '' } }] } },
    { status: 200, body: { id: 'contact-1' } }
  ];
  global.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || 'GET', body: options.body && JSON.parse(options.body) });
    const next = responses.shift();
    return new Response(JSON.stringify(next.body), { status: next.status });
  };
  try {
    const result = await upsertApplicantContact({ email: 'jane@example.com', name: 'Jane Smith', business_name: 'Smith LLC' });
    assert.equal(result.status, 'updated_after_conflict');
    assert.equal(result.contact_id, 'contact-1');
    assert.equal(calls.filter((call) => call.url.endsWith('/crm/v3/objects/contacts')).length, 1);
    assert.deepEqual(calls.at(-1).body.properties, { lastname: 'Smith', company: 'Smith LLC' });
  } finally {
    global.fetch = previousFetch;
    if (previousToken === undefined) delete process.env.HUBSPOT_PRIVATE_APP_TOKEN;
    else process.env.HUBSPOT_PRIVATE_APP_TOKEN = previousToken;
  }
});

test('HubSpot deal create 409 reuses the deal matching the source event', async () => {
  const previousToken = process.env.HUBSPOT_PRIVATE_APP_TOKEN;
  const previousFetch = global.fetch;
  process.env.HUBSPOT_PRIVATE_APP_TOKEN = 'test-token';
  const eventId = '<request-1@example.com>';
  const calls = [];
  const responses = [
    { status: 200, body: { results: [] } },
    { status: 409, body: { message: 'Conflict' } },
    { status: 200, body: { results: [{ id: 'deal-1', properties: { description: 'External event ID: ' + eventId } }] } },
    { status: 200, body: { id: 'deal-1' } }
  ];
  global.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || 'GET' });
    const next = responses.shift();
    return new Response(JSON.stringify(next.body), { status: next.status });
  };
  try {
    const result = await upsertApplicantDeal({ email: 'jane@example.com', name: 'Jane Smith', status: 'qualified', external_event_id: eventId }, null);
    assert.equal(result.status, 'preserved_after_conflict');
    assert.equal(result.deal_id, 'deal-1');
    assert.equal(calls.filter((call) => call.method === 'POST' && call.url.endsWith('/crm/v3/objects/deals')).length, 1);
  } finally {
    global.fetch = previousFetch;
    if (previousToken === undefined) delete process.env.HUBSPOT_PRIVATE_APP_TOKEN;
    else process.env.HUBSPOT_PRIVATE_APP_TOKEN = previousToken;
  }
});

test('HubSpot does not create or guess a deal when applicant email matches multiple cases', async () => {
  const previousToken = process.env.HUBSPOT_PRIVATE_APP_TOKEN;
  const previousFetch = global.fetch;
  process.env.HUBSPOT_PRIVATE_APP_TOKEN = 'test-token';
  let createCalled = false;
  global.fetch = async (url, options = {}) => {
    if (options.method === 'POST' && String(url).endsWith('/crm/v3/objects/deals')) createCalled = true;
    return new Response(JSON.stringify({ results: [
      { id: 'deal-a', properties: { description: 'Applicant email: jane@example.com\nExternal event ID: old-a' } },
      { id: 'deal-b', properties: { description: 'Applicant email: jane@example.com\nExternal event ID: old-b' } }
    ] }), { status: 200 });
  };
  try {
    await assert.rejects(
      upsertApplicantDeal({ email: 'jane@example.com', name: 'Jane Smith', external_event_id: 'new-event' }, null),
      { code: 'hubspot_applicant_deal_ambiguous', status: 409 }
    );
    assert.equal(createCalled, false);
  } finally {
    global.fetch = previousFetch;
    if (previousToken === undefined) delete process.env.HUBSPOT_PRIVATE_APP_TOKEN;
    else process.env.HUBSPOT_PRIVATE_APP_TOKEN = previousToken;
  }
});

test('verified alternate email reuses primary contact without changing populated profile', async () => {
  const previousToken=process.env.HUBSPOT_PRIVATE_APP_TOKEN, previousFetch=global.fetch;
  process.env.HUBSPOT_PRIVATE_APP_TOKEN='test-token';
  const calls=[];
  global.fetch=async(url,options={}) => {
    calls.push(options.method);
    return new Response(JSON.stringify({results:[{id:'alias',properties:{
      email:'primary@example.com',hs_additional_emails:'other@example.com;alias@example.com',
      firstname:'Jane',lastname:'Smith',city:'Austin',state:'TX'
    }}]}),{status:200});
  };
  try {
    const result=await upsertApplicantContact({email:'alias@example.com',name:'Jane Smith',city:'Dallas',state:'TX'});
    assert.equal(result.primary_email,'primary@example.com');assert.equal(result.contact_id,'alias');
    assert.deepEqual(calls,['POST']);
  } finally {global.fetch=previousFetch; if(previousToken===undefined)delete process.env.HUBSPOT_PRIVATE_APP_TOKEN;else process.env.HUBSPOT_PRIVATE_APP_TOKEN=previousToken;}
});
test('same-name different address cannot silently create a contact', async () => {
  const previousToken=process.env.HUBSPOT_PRIVATE_APP_TOKEN,previousFetch=global.fetch;
  process.env.HUBSPOT_PRIVATE_APP_TOKEN='test-token';let count=0;
  global.fetch=async()=>new Response(JSON.stringify({results:++count===1?[]:[{id:'existing',properties:{email:'other@example.com'}}]}),{status:200});
  try {await assert.rejects(upsertApplicantContact({email:'new@example.com',name:'Jane Smith'}),{code:'hubspot_applicant_identity_ambiguous'});assert.equal(count,2);}
  finally {global.fetch=previousFetch;if(previousToken===undefined)delete process.env.HUBSPOT_PRIVATE_APP_TOKEN;else process.env.HUBSPOT_PRIVATE_APP_TOKEN=previousToken;}
});

test('historical replay may retain CRM profile but never creates an active deal', async()=>{
 const oldFetch=global.fetch,oldToken=process.env.HUBSPOT_PRIVATE_APP_TOKEN;
 process.env.HUBSPOT_PRIVATE_APP_TOKEN='test-token';const calls=[];
 global.fetch=async(url,opts)=>{calls.push(String(url));return new Response(JSON.stringify({results:[]}),{status:200})};
 try {
   const r=await upsertApplicantDeal({email:'old@example.com',name:'Old Applicant'},'contact-1',{historical_replay:true});
   assert.equal(r.reason,'historical_record_only');assert.equal(r.deal_id,null);
   assert.ok(calls.every(url=>url.endsWith('/search')));
 }finally{global.fetch=oldFetch;if(oldToken===undefined)delete process.env.HUBSPOT_PRIVATE_APP_TOKEN;else process.env.HUBSPOT_PRIVATE_APP_TOKEN=oldToken;}
});

test('new provider decline is open; matched provider decline appends evidence without changing stage',async()=>{
 const prev=process.env.HUBSPOT_PRIVATE_APP_TOKEN,oldFetch=global.fetch;
 process.env.HUBSPOT_PRIVATE_APP_TOKEN='test-token';
 try {
   for(const id of [null,'existing']){
     const calls=[];
     global.fetch=async(url,options={})=>{
       calls.push({url:String(url),method:options.method,body:options.body && JSON.parse(options.body)});
       if(String(url).endsWith('/search')) return new Response(JSON.stringify({results:id?[{id,properties:{pipeline:'default',dealstage:'1524762152',description:'Applicant email: sample@example.test\nExternal event ID: old\nOriginal email date: 2026-12-20T00:00:00Z',hs_next_step:'Review available options'}}]:[]}),{status:200});
       return new Response(JSON.stringify({id:id||'created'}),{status:200});
     };
     await upsertApplicantDeal({name:'Sample Applicant',email:'sample@example.test',external_event_id:'new',status:'Declined',routing_outcome:'Declined - revenue too low',route_detected:'BankBreezy',email_date:'2026-12-21T00:00:00Z'},null);
     const write=calls.at(-1);
     assert.match(write.body.properties.description,/Provider result \(not whole-case closure\): Declined - revenue too low/);
     if(id){assert.equal(write.method,'PATCH');assert.equal('dealstage' in write.body.properties,false);assert.equal(write.body.properties.hs_next_step,'Review available options');}
     else {assert.equal(write.method,'POST');assert.equal(write.body.properties.dealstage,'1524762150');}
   }
 }finally{global.fetch=oldFetch;if(prev===undefined)delete process.env.HUBSPOT_PRIVATE_APP_TOKEN;else process.env.HUBSPOT_PRIVATE_APP_TOKEN=prev;}
});

test('new intake deal description preserves explicit acquisition fields and trusted Gmail link, not native traffic-source properties',async()=>{
 const prev=process.env.HUBSPOT_PRIVATE_APP_TOKEN,oldFetch=global.fetch;process.env.HUBSPOT_PRIVATE_APP_TOKEN='test-token';
 const calls=[];
 global.fetch=async(url,options={})=>{
  calls.push({url:String(url),method:options.method,body:options.body && JSON.parse(options.body)});
  return new Response(JSON.stringify(String(url).endsWith('/search')?{results:[]}:{id:'new-deal'}),{status:200});
 };
 try {
  await upsertApplicantDeal({name:'Example Applicant',email:'example@example.test',external_event_id:'<tally@example.test>',status:'Submission received',route_detected:'Tally Funding Intake',email_date:'2026-12-20T00:00:00Z',acquisition:{source:'wix_smart_chat',utm_content:'business_funding'},email_provenance:{source_gmail_id:'abcdef1234567890',original_message_id:'<tally@example.test>',forward_message_id:'<forward@example.test>'}},null);
  const p=calls.at(-1).body.properties;
  assert.equal(p.dealstage,'1524762150');assert.match(p.description,/Route detected: Tally Funding Intake/);
  assert.match(p.description,/Acquisition source: wix_smart_chat/);assert.match(p.description,/utm_content: business_funding/);
  assert.match(p.description,/Original Gmail notification: https:\/\/mail\.google\.com\/mail\/u\/0\/#all\/abcdef1234567890/);
  assert.match(p.description,/Forward Internet Message-ID: <forward@example.test>/);
  assert.ok(!p.description.includes('Forwarded Gmail notification'));assert.equal('hs_analytics_source' in p,false);
 }finally{global.fetch=oldFetch;if(prev===undefined)delete process.env.HUBSPOT_PRIVATE_APP_TOKEN;else process.env.HUBSPOT_PRIVATE_APP_TOKEN=prev;}
});

test('verified contact intake note uses exact original timestamp, source links and only contact association',async()=>{
 const {createApplicantProvenanceNote}=require('../lib/hubspot-client');
 const applicant={name:'Synthetic Applicant',email:'sensitive@example.test',birth_date:'2000-01-01',raw_body_preview:'financial details',route_detected:'Tally Funding Intake',external_event_id:'<tally@example.test>',
 requested_funding_type:'Business Funding',acquisition:{source:'wix_smart_chat',utm_content:'business_funding'},email_provenance:{source_gmail_id:'abcdef1234567890',original_message_id:'<tally@example.test>',forward_message_id:'<forward@example.test>',original_notification_at:'2026-12-17T04:48:15.000Z'}};
 const calls=[];
 const request=async(path,options)=>{calls.push({path,...options});return path.endsWith('/search')?{total:0,results:[]}:{id:'12345'}};
 const result=await createApplicantProvenanceNote(applicant,'456',{trustedWorker:true,canCreate:true},request);
 assert.equal(result.status,'created');assert.equal(calls.length,2);
 assert.equal(calls[0].body.limit,10);assert.ok(calls[0].body.filterGroups.every(g=>g.filters.some(f=>f.propertyName==='associations.contact'&&f.value==='456')));
 const body=calls[1].body;assert.equal(body.properties.hs_timestamp,'2026-12-17T04:48:15.000Z');
 assert.deepEqual(body.associations,[{to:{id:'456'},types:[{associationCategory:'HUBSPOT_DEFINED',associationTypeId:202}]}]);
 assert.match(body.properties.hs_note_body,/Verified funding intake provenance/);
 assert.match(body.properties.hs_note_body,/wix_smart_chat/);assert.match(body.properties.hs_note_body,/business_funding/);assert.match(body.properties.hs_note_body,/Requested funding type: Business Funding/);
 assert.match(body.properties.hs_note_body,/https:\/\/mail\.google\.com\/mail\/u\/0\/#all\/abcdef1234567890/);
 assert.match(body.properties.hs_note_body,/intakeprovenance[a-f0-9]{64}/);
 for(const privateValue of ['Synthetic Applicant','sensitive@example.test','2000-01-01','financial details']) assert.ok(!body.properties.hs_note_body.includes(privateValue));
});
test('legacy contact note with exact source ID or verified hash is preserved, while replay/uncertain write never creates twice',async()=>{
 const {createApplicantProvenanceNote,contactProvenanceIdentity}=require('../lib/hubspot-client');
 const applicant={route_detected:'Tally Funding Intake',external_event_id:'<tally@example.test>',email_provenance:{source_gmail_id:'abcdef1234567890',original_message_id:'<tally@example.test>',original_notification_at:'2026-12-17T04:48:15.000Z'}};
 let posts=0; const lookup=text=>async(path)=>{if(path.endsWith('/search'))return {total:text?1:0,results:text?[{id:'789',properties:{hs_note_body:text}}]:[]};posts++;throw Error('timeout after possible create');};
 for (const text of ['Verified funding intake provenance https://mail.google.com/mail/u/?authuser=jasonfeimster%40gmail.com#all/abcdef1234567890','Source Gmail ID: abcdef1234567890','Original Internet Message-ID: &lt;tally@example.test&gt;',contactProvenanceIdentity(applicant).marker]) {
  const result=await createApplicantProvenanceNote(applicant,'456',{trustedWorker:true,canCreate:true},lookup(text));assert.equal(result.status,'preserved');
 }
 assert.equal(posts,0);
 assert.equal((await createApplicantProvenanceNote(applicant,'456',{trustedWorker:true,replay:true},lookup(''))).status,'review_required');
 assert.equal((await createApplicantProvenanceNote(applicant,'456',{trustedWorker:true,canCreate:true,terminal:true},lookup(''))).status,'skipped');
 assert.equal((await createApplicantProvenanceNote(applicant,'456',{trustedWorker:false,canCreate:true},lookup(''))).status,'skipped');
 assert.equal((await createApplicantProvenanceNote({...applicant,email_provenance:{}},'456',{trustedWorker:true,canCreate:true},lookup(''))).status,'skipped');
 assert.equal((await createApplicantProvenanceNote({...applicant,email_provenance:{...applicant.email_provenance,original_notification_at:undefined}},'456',{trustedWorker:true,canCreate:true},lookup(''))).status,'review_required');
 assert.equal(posts,0);
 const uncertain=await createApplicantProvenanceNote(applicant,'456',{trustedWorker:true,canCreate:true},lookup(''));
 assert.equal(uncertain.code,'hubspot_contact_provenance_create_uncertain');assert.equal(posts,1);
 const retry=await createApplicantProvenanceNote(applicant,'456',{trustedWorker:true,replay:true,canCreate:true},lookup(''));
 assert.equal(retry.status,'review_required');assert.equal(posts,1);
});
test('contact note worker receipt identity must derive from actual forward Message-ID',()=>{
 const {workerProvenanceReceipt}=require('../api/applicant-email-ingest')._private;
 const {createHash}=require('crypto');
 const a={route_detected:'Tally Funding Intake',external_event_id:'<tally@example.test>',email_provenance:{source_gmail_id:'abcdef1234567890',original_message_id:'<tally@example.test>',forward_message_id:'<Forward@example.test>'}};
 const b={source:'cloudflare_email_worker',message_fingerprint:'a'.repeat(64),receipt_id:createHash('sha256').update('message-id:forward@example.test').digest('hex').slice(0,32)};
 assert.equal(workerProvenanceReceipt(b,a),true);
 assert.equal(workerProvenanceReceipt({...b,source:'manual'},a),false);
 assert.equal(workerProvenanceReceipt({...b,receipt_id:'0'.repeat(32)},a),false);
 assert.equal(workerProvenanceReceipt(b,{...a,external_event_id:'<other@example.test>'}),false);
});

test('trusted Tally contact mapping fills only returned blank native fields, preserving manual and social-sync properties',async()=>{
 const prev=process.env.HUBSPOT_PRIVATE_APP_TOKEN,oldFetch=global.fetch;process.env.HUBSPOT_PRIVATE_APP_TOKEN='test-token';
 const applicant={name:'Example Person',email:'sample@example.test',route_detected:'Tally Funding Intake',phone:'unverified',city:'Unverified',business_name:'Unverified Co'};
 const tallyFields={dob:'2000-02-29',address:'123 Example Street',zip:'01234',phone:'2125550100',city:'New York',state:'New York',funding_requested:'$25,000 - $50,000',date_of_birth:'not permitted',purpose:'not permitted'};
 const calls=[];
 try {
  global.fetch=async(url,options={})=>{
   calls.push({url:String(url),method:options.method,body:options.body && JSON.parse(options.body)});
   if(String(url).endsWith('/search'))return new Response(JSON.stringify({results:[{id:'123',properties:{email:'sample@example.test',firstname:'Example',lastname:'Person',address:'Manual Street',dob:'1999-01-01',zip:'00011',city:'',state:null,phone:'Manual Phone',funding_requested:null}}]}),{status:200});
   return new Response(JSON.stringify({id:'123'}),{status:200});
  };
  const result=await upsertApplicantContact(applicant,{tallyFields});assert.equal(result.status,'updated');
  assert.ok(calls[0].body.properties.includes('dob'));assert.ok(calls[0].body.properties.includes('funding_requested'));
  assert.deepEqual(calls.at(-1).body.properties,{city:'New York',state:'New York',funding_requested:'$25,000 - $50,000'});
  calls.length=0;
  global.fetch=async(url,options={})=>{calls.push({url:String(url),method:options.method,body:options.body && JSON.parse(options.body)});return new Response(JSON.stringify({results:[{id:'456',properties:{email:'primary@example.test',hs_additional_emails:'sample@example.test',firstname:'Example',lastname:'Person',dob:null,address:null,zip:null}}]}),{status:200});};
  assert.equal((await upsertApplicantContact(applicant,{tallyFields})).status,'preserved');assert.equal(calls.length,1);
  calls.length=0;
  global.fetch=async(url,options={})=>{calls.push({url:String(url),method:options.method,body:options.body && JSON.parse(options.body)});return new Response(JSON.stringify(String(url).endsWith('/search')?{results:[]}:{id:'789'}),{status:200});};
  assert.equal((await upsertApplicantContact(applicant,{tallyFields})).status,'created');
  const p=calls.at(-1).body.properties;
  assert.equal(p.dob,'2000-02-29');assert.equal(p.zip,'01234');assert.equal(p.funding_requested,'$25,000 - $50,000');
  assert.equal(p.address,'123 Example Street');assert.ok(!('date_of_birth' in p));assert.ok(!('purpose'in p));assert.ok(!('company'in p));
 }finally{global.fetch=oldFetch;if(prev===undefined)delete process.env.HUBSPOT_PRIVATE_APP_TOKEN;else process.env.HUBSPOT_PRIVATE_APP_TOKEN=prev;}
});


test('fresh trusted Tally initializes lead status and lifecycle only where no established relationship exists',async()=>{
 const prev=process.env.HUBSPOT_PRIVATE_APP_TOKEN,oldFetch=global.fetch;process.env.HUBSPOT_PRIVATE_APP_TOKEN='test-token';
 const base={email:'sample@example.test',firstname:'Example',lastname:'Person',hs_lead_status:null,lifecyclestage:null,
   notes_last_contacted:null,num_contacted_notes:'0',num_associated_deals:'0',partnercode:null,partnerstatus:null};
 const applicant={name:'Example Person',email:base.email,route_detected:'Tally Funding Intake'};
 try {
  for(const [record,initialize,expected] of [
    [null,true,{hs_lead_status:'NEW',lifecyclestage:'lead'}],
    [null,false,{}],
    [base,true,{hs_lead_status:'NEW',lifecyclestage:'lead'}],
    [{...base,lifecyclestage:'lead'},true,{hs_lead_status:'NEW'}],
    [{...base,hs_lead_status:'NEW'},true,{lifecyclestage:'lead'}],
    [{...base,lifecyclestage:'opportunity'},true,{}],
    [{...base,lifecyclestage:'customer'},true,{}],
    [{...base,hs_lead_status:'CONNECTED'},true,{}],
    [{...base,notes_last_contacted:'2026-12-30T14:00:00Z'},true,{}],
    [{...base,num_contacted_notes:'1'},true,{}],
    [{...base,num_associated_deals:'1'},true,{}],
    [{...base,partnerstatus:'Active'},true,{}],
    [{email:base.email,firstname:base.firstname,lastname:base.lastname},true,{}],
    [base,false,{}]
  ]) {
   const calls=[];
   global.fetch=async(url,options={})=>{
    calls.push({url:String(url),method:options.method,body:options.body && JSON.parse(options.body)});
    return new Response(JSON.stringify(String(url).endsWith('/search')?{results:record?[{id:'123',properties:record}]:[]}:{id:'123'}),{status:200});
   };
   await upsertApplicantContact(applicant,{tallyFields:{},initializeTallyStatus:initialize});
   const write=calls.find(c=>!c.url.endsWith('/search'))?.body?.properties||{};
   const status=Object.fromEntries(Object.entries(write).filter(([k])=>['hs_lead_status','lifecyclestage'].includes(k)));
   assert.deepEqual(status,expected);
   assert.equal('hs_content_membership_status' in write,false);
   assert.ok(calls.every(c=>!c.body?.properties?.includes?.('hs_content_membership_status')));
  }
  const calls=[];global.fetch=async(url,options={})=>{calls.push({url:String(url),method:options.method,body:options.body&&JSON.parse(options.body)});return new Response(JSON.stringify(String(url).endsWith('/search')?{results:[]}:{id:'123'}),{status:200});};
  await upsertApplicantContact({...applicant,route_detected:'BankBreezy'},{tallyFields:{},initializeTallyStatus:true});
  assert.ok(!('hs_lead_status'in calls.at(-1).body.properties));assert.ok(!('lifecyclestage'in calls.at(-1).body.properties));
 }finally{global.fetch=oldFetch;if(prev===undefined)delete process.env.HUBSPOT_PRIVATE_APP_TOKEN;else process.env.HUBSPOT_PRIVATE_APP_TOKEN=prev;}
});
