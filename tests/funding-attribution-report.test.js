const test=require('node:test'),assert=require('node:assert/strict');
const {summarizeFundingAttribution}=require('../lib/funding-attribution-report');
function page(id='a',form='w4R2Ad',verified=true){
 const key='tally:'+form+':'+id,rt=x=>({rich_text:[{plain_text:x}]});
 const a={source:'tally',form_id:form,submission_id:id,external_lead_id:key,webhook_event_id:'evt'+id,stage:form==='w4R2Ad'?'funding_application':'funding_intake',funding_context:{schema_version:1,request_id:key,attribution:{verification:verified?'verified_link':'unverified',click_verified:false,verified_partner_id:'p',tracking_link_id:'l',utm_campaign:'untrusted'}}};
 return {id,parent:{type:'database_id',database_id:'db'},properties:{'External Lead ID':rt(key),'Webhook Event ID':rt('evt'+id),'API Payload':rt(JSON.stringify(a)),'Partner ID':rt('p'),'Tracking Link ID':rt('l'),'Review Status':{status:{name:'Funded'}},Email:{email:'secret@example.com'}}};
}
test('distinct requests, registered campaigns and bound identity',()=>{
 const r=summarizeFundingAttribution([page(),page('b','dWvEqN',false)],[{id:'l',partner_id:'p',campaign:'registered'}],[{request_id:'tally:w4R2Ad:a',notion_page_id:'a',state:'bound',hubspot_deal_id:'123'}],'db');
 assert.equal(r.totals.requests,2);assert.equal(r.totals.verified,1);assert.equal(r.totals.unverified,1);assert.equal(r.totals.quotes,1);assert.equal(r.totals.crmBound,1);assert.equal(r.totals.funded,2);assert.equal(r.redirectRequests,null);assert.equal(r.groups[0].campaign,'registered');assert.ok(!JSON.stringify(r).includes('secret@example.com'));
});
test('duplicate IDs excluded and missing ownership is not credited',()=>{
 const r=summarizeFundingAttribution([page(),page(),page('b')],[{id:'l',partner_id:'other'}],[],'db');
 assert.equal(r.totals.duplicateRequests,1);assert.equal(r.totals.requests,1);assert.equal(r.totals.verified,0);assert.equal(r.totals.unmatchedVerified,1);
});
