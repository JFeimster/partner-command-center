'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createReservedFundingDeal}=require('../lib/hubspot-client');
const {canonicalFundingPage}=require('../lib/notion/funding-leads');
const {dispatchStoredFundingRequest}=require('../lib/funding-crm-dispatch');
const requestId='tally:w4R2Ad:sample';
test('reserved adapter makes one standard deal POST and never retries uncertain results',async()=>{
 const old=global.fetch,token=process.env.HUBSPOT_PRIVATE_APP_TOKEN;
 process.env.HUBSPOT_PRIVATE_APP_TOKEN='fake';const calls=[];
 global.fetch=async(url,opts)=>{calls.push({url:String(url),method:opts.method,body:opts.body&&JSON.parse(opts.body)});
 if(String(url).endsWith('/contacts/search'))return new Response(JSON.stringify({results:[{id:'321',properties:{firstname:'Test',email:'test@example.com'}}]}),{status:200});
 if(String(url).endsWith('/deals'))throw Error('timeout');
 throw Error('unexpected request');};
 try {
 const applicant={status:'qualified',external_event_id:requestId,source:'tally_canonical',name:'Test',email:'test@example.com',route_detected:'business'};
 await assert.rejects(createReservedFundingDeal(applicant,{request_id:requestId,state:'bound',attempt_id:'a'}));
 await assert.rejects(createReservedFundingDeal({...applicant,status:'manual_review'},{request_id:requestId,state:'creating',attempt_id:'a'}));
 assert.equal(calls.length,0);
 await assert.rejects(createReservedFundingDeal(applicant,{request_id:requestId,state:'creating',attempt_id:'a'}),/timeout/);
 const posts=calls.filter(c=>c.url.endsWith('/deals'));assert.equal(posts.length,1);
 assert.match(posts[0].body.properties.description,/External event ID: tally:w4R2Ad:sample/);
 assert.equal(posts[0].body.properties.funding_request_id,undefined);
 assert.equal(posts[0].body.associations[0].to.id,'321');
 }finally{global.fetch=old;if(token===undefined)delete process.env.HUBSPOT_PRIVATE_APP_TOKEN;else process.env.HUBSPOT_PRIVATE_APP_TOKEN=token;}
});
test('loader accepts exact canonical receipt only and excludes raw PII fields',()=>{
 const rt=x=>({rich_text:[{plain_text:x}]});
 const ts='2026-12-15T10:00:00.000Z';
 const ctx={schema_version:1,request_id:requestId,funding_classification:'business',consent:{recorded_at:ts},request_amount:{original:'$10K'}};
 const audit={source:'tally',form_id:'w4R2Ad',submission_id:'sample',stage:'funding_application',external_lead_id:requestId,webhook_event_id:'evt',funding_context:ctx};
 const page={id:'page',parent:{type:'database_id',database_id:'db'},properties:{'External Lead ID':rt(requestId),'Webhook Event ID':rt('evt'),'API Payload':rt(JSON.stringify(audit)),'Consent Received':{checkbox:true},'Consent Timestamp':{date:{start:ts}},'Contact Name':rt('Test'),Email:{email:'test@example.com'},DOB:rt('excluded')}};
 const result=canonicalFundingPage(page,requestId,'org','db');assert.equal(result.request_id,requestId);assert.equal(result.applicant.desired_funding_amount,'$10K');assert.ok(!JSON.stringify(result).includes('excluded'));
 assert.equal(canonicalFundingPage(page,requestId,'org','other'),null);
 assert.equal(canonicalFundingPage({...page,archived:true},requestId,'org','db'),null);
 assert.equal(canonicalFundingPage(page,'tally:w4R2Ad:other','org','db'),null);
});
test('stored dispatch defaults disabled without touching dependencies',async()=>{assert.deepEqual(await dispatchStoredFundingRequest({}),{status:'disabled'});});
