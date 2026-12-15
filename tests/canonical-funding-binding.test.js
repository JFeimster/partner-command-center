'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {upsertApplicantDeal} = require('../lib/hubspot-client');
test('canonical funding never falls back to email, creates deals, or overwrites reviewed stages', async () => {
 const oldFetch=global.fetch, oldToken=process.env.HUBSPOT_PRIVATE_APP_TOKEN;
 process.env.HUBSPOT_PRIVATE_APP_TOKEN='fake';
 const applicant={source:'tally_canonical',external_event_id:'tally:w4R2Ad:sample',email:'test@example.com'};
 let description='Applicant email: test@example.com\nExternal event ID: tally:w4R2Ad:sample-other';
 const calls=[];
 global.fetch=async(url,options={})=>{calls.push({url:String(url),method:options.method});return new Response(JSON.stringify({id:'123',properties:{description}}),{status:200})};
 try {
  await assert.rejects(upsertApplicantDeal(applicant,null),{code:'hubspot_funding_binding_required'});
  assert.equal(calls.length,0);
  await assert.rejects(upsertApplicantDeal(applicant,null,{preferred_deal_id:'123'}),{code:'hubspot_funding_binding_required'});
  description='Applicant email: other@example.com\nExternal event ID: tally:w4R2Ad:sample';
  await assert.rejects(upsertApplicantDeal(applicant,null,{preferred_deal_id:'123'}),{code:'hubspot_funding_binding_required'});
  description='Applicant email: test@example.com\nExternal event ID: tally:w4R2Ad:sample';
  const result=await upsertApplicantDeal(applicant,null,{preferred_deal_id:'123'});
  assert.equal(result.status,'preserved');
  assert.equal(result.deal_id,'123');
  assert.ok(calls.every(c=>c.method==='GET'));
 } finally {global.fetch=oldFetch;if(oldToken===undefined)delete process.env.HUBSPOT_PRIVATE_APP_TOKEN;else process.env.HUBSPOT_PRIVATE_APP_TOKEN=oldToken;}
});
