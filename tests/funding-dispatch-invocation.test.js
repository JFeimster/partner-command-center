'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {invokeApprovedDispatch,evidenceHash}=require('../lib/funding-crm-operator');
const r={request_id:'tally:w4R2Ad:sample',organization_id:'org',notion_page_id:'page',classification:'business',applicant:{name:'Test',email:'test@example.com'},consent:{status:'granted',granted:true,contact:'yes',privacy:'yes',version:'funding-2026-12-15-v1',recorded_at:'2026-12-15T10:00:00Z'}};
function db(row){const q={select(){return q},eq(){return q},order(){return q},limit(){return q},async maybeSingle(){return {data:row,error:null}}};return {from(){return q}}}
test('persisted approval is required and invocation cannot send',async()=>{
 const receipt={request_id:r.request_id,organization_id:r.organization_id,notion_page_id:r.notion_page_id,classification:r.classification,evidence_hash:evidenceHash(r)};
 let calls=0;
 const dispatch=async opts=>{calls++;assert.equal(opts.enabled,false);assert.equal((await opts.loadApproval(r)).approved,true);assert.equal(await opts.loadApproval({...r,classification:'personal'}),null);return {status:'disabled'}};
 assert.equal(await invokeApprovedDispatch(db(null),r,{dispatch}),'blocked');
 assert.equal(await invokeApprovedDispatch(db({...receipt,evidence_hash:'stale'}),r,{dispatch}),'blocked');
 assert.equal(await invokeApprovedDispatch(db(receipt),r,{dispatch}),'disabled');
 assert.equal(calls,1);
});
