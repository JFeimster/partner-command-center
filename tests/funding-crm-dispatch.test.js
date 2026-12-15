'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {dispatchFundingRequest}=require('../lib/funding-crm-dispatch');
const request={request_id:'tally:w4R2Ad:sample',organization_id:'org',notion_page_id:'page',classification:'business',consent:{status:'granted',granted:true,contact:'yes',privacy:'yes',version:'funding-2026-12-15-v1',recorded_at:'2026-12-15T10:00:00Z'},applicant:{email:'test@example.com',name:'Test',dob:'excluded'}};
const approval={request_id:request.request_id,approved:true,classification:'business'};
function fixture(fail=false){
 let row=null,calls=0;
 const store={async get(){return row;},async reserve(r){if(row)return null;row={request_id:r.request_id,organization_id:r.organization_id,notion_page_id:r.notion_page_id,state:'creating',attempt_id:'attempt'};return row;},async finish(r,id){row={...r,state:id?'bound':'reconciliation_required',hubspot_deal_id:id};return row;}};
 const crm={async createReservedDeal(a){calls++;assert.equal(a.dob,undefined);if(fail)throw Error('timeout');return {deal_id:'123'};}};
 return {store,crm,calls:()=>calls};
}
test('disabled and denied requests do not create',async()=>{const f=fixture();assert.equal((await dispatchFundingRequest({request,approval,...f})).status,'disabled');assert.equal((await dispatchFundingRequest({request,approval:{...approval,approved:false},enabled:true,...f})).status,'blocked');assert.equal(f.calls(),0);});
test('concurrent deliveries and replay permit one create',async()=>{const f=fixture(),args={request,approval,enabled:true,...f};await Promise.all([dispatchFundingRequest(args),dispatchFundingRequest(args)]);assert.equal((await dispatchFundingRequest(args)).deal_id,'123');assert.equal(f.calls(),1);});
test('uncertain creation is never automatically retried',async()=>{const f=fixture(true),args={request,approval,enabled:true,...f};assert.equal((await dispatchFundingRequest(args)).status,'reconciliation_required');assert.equal((await dispatchFundingRequest(args)).status,'reconciliation_required');assert.equal(f.calls(),1);});
