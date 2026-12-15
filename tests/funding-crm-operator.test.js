'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {eligible,evidenceHash,matchesDeal,approveFunding,approvalState,reconcileFunding}=require('../lib/funding-crm-operator');
const r={request_id:'tally:w4R2Ad:sample',organization_id:'org',notion_page_id:'page',classification:'business',applicant:{name:'Test',email:'test@example.com'},consent:{status:'granted',granted:true,contact:'yes',privacy:'yes',version:'funding-2026-12-15-v1',recorded_at:'2026-12-15T10:00:00Z'}};
test('approval is bound to exact evidence and identity',()=>{assert.equal(eligible(r),true);assert.equal(eligible({...r,consent:{...r.consent,contact:'no'}}),false);assert.notEqual(evidenceHash(r),evidenceHash({...r,classification:'personal'}));assert.notEqual(evidenceHash(r),evidenceHash({...r,applicant:{...r.applicant,email:'other@example.com'}}));});
test('reconciliation accepts only exact request and email',()=>{const deal={id:'123',properties:{description:'External event ID: '+r.request_id+'\nApplicant email: test@example.com'}};assert.equal(matchesDeal(r,deal),true);assert.equal(matchesDeal({...r,request_id:r.request_id+'2'},deal),false);assert.equal(matchesDeal({...r,applicant:{email:'other@example.com'}},deal),false);});

test('changed evidence requires fresh revision and explicit approval',async()=>{
 const old={notion_page_id:r.notion_page_id,classification:'personal',evidence_hash:'old',revision:2};
 const q={select(){return q},eq(){return q},order(){return q},limit(){return q},async maybeSingle(){return {data:old,error:null}}};
 let args;
 const db={from(){return q},async rpc(name,p){assert.equal(name,'record_funding_crm_approval');args=p;return {data:'approved'}}};
 assert.deepEqual(await approvalState(db,r),{approval:null,revision:2,stale:true});
 assert.equal(await approveFunding(db,r,'user',2),'approved');
 assert.equal(args.p_expected_revision,2);assert.equal(args.p_evidence_hash,evidenceHash(r));
 assert.equal(await approveFunding(db,r,'user',NaN),'blocked');
});
test('creating attempt never reads or binds CRM deal; only uncertain attempt reconciles',async()=>{
 let binding={notion_page_id:'page',state:'creating',attempt_id:'a'},reads=0,writes=0;
 const q={select(){return q},eq(){return q},async maybeSingle(){return {data:binding,error:null}}};
 const db={from(){return q},async rpc(name,p){writes++;assert.equal(name,'reconcile_funding_crm_binding');assert.equal(p.p_attempt_id,'a');return {data:[{state:'bound'}]}}};
 const read=async()=>{reads++;return {id:'123',properties:{description:'External event ID: '+r.request_id+'\nApplicant email: test@example.com'}}};
 assert.equal(await reconcileFunding(db,r,'123',read),'creation_in_progress');assert.equal(reads,0);assert.equal(writes,0);
 binding={...binding,state:'reconciliation_required'};
 assert.equal(await reconcileFunding(db,r,'123',read),'bound');assert.equal(reads,1);assert.equal(writes,1);
 binding={...binding,state:'bound',hubspot_deal_id:'123'};
 assert.equal(await reconcileFunding(db,r,'123',read),'blocked');assert.equal(writes,1);
});
