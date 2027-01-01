'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {providerNotice,morning,zoneFor,emit}=require('../lib/funding-giggle-recovery');
const now=Date.parse('2027-01-02T20:00:00Z');
function fixture(overrides={}){
 const message_id='<forward@example.com>';return {source:'cloudflare_email_worker',from:'jasonfeimster@gmail.com',subject:'Fwd: Giggle Finance - Bank not connected',message_id,message_fingerprint:'b'.repeat(64),receipt_id:crypto.createHash('sha256').update('message-id:forward@example.com').digest('hex').slice(0,32),text:'---------- Forwarded message ---------\nFrom: Giggle <info@gigglefinance.com>\nDate: Sat, 2 Jan 2027 19:55:00 +0000\nSubject: Giggle Finance - Bank not connected\nTo: jasonfeimster@gmail.com\nOriginal Message-ID: <original@example.com>\nSource Gmail ID: abcdef0123456789\nSource Gmail Date: 2027-01-02T19:55:00.000Z\n\nFunding Request from Test Person did not connect their bank account via Plaid, please reach out.',...overrides};
}
test('only verified fresh provider forward with exact pending evidence qualifies',()=>{
 const b=fixture();assert.equal(providerNotice(b,now).pending,true);assert.equal(providerNotice(b,now).name,'Test Person');
 assert.equal(providerNotice({...b,from:'evil@example.com'},now),null);
 assert.equal(providerNotice({...b,receipt_id:'bad'},now),null);
 assert.equal(providerNotice({...b,text:b.text.replace('info@gigglefinance.com','anyone@example.com')},now),null);
 assert.equal(providerNotice(b,now+86400000),null);
 assert.equal(providerNotice({...b,text:b.text.replace('did not connect their bank account','connected their bank account')},now).pending,false);
 assert.equal(providerNotice({...b,subject:'Fwd: unrelated'},now),null);
});
test('recipient-local 7:35 follows daylight saving and does not guess split states',()=>{
 assert.equal(morning(Date.parse('2027-03-13T12:00:00Z'),'America/New_York',1),'2027-03-14T11:35:00.000Z');
 assert.equal(morning(now,'America/Los_Angeles',3),'2027-01-05T15:35:00.000Z');
 assert.equal(zoneFor({state:'VA'}),'America/New_York');assert.equal(zoneFor({state:'TX'}),null);assert.equal(morning(now,null,1),null);
});
test('emits only the exact native event, request ID and verified recipient with stable idempotency',async()=>{
 let calls=[];const fetcher=async(url,options)=>{calls.push({url,options});return {ok:true,json:async()=>({object:'event',event:JSON.parse(options.body).event})}};
 const row={step:0,request_id:'hubspot:123456'};await emit(row,{email:'test@example.com',name:'Test'},{env:{RESEND_GIGGLE_EVENTS_API_KEY:'fake-test'},fetcher});
 assert.equal(calls[0].url,'https://api.resend.com/events/send');assert.equal(calls[0].options.headers['Idempotency-Key'],'E02/hubspot:123456/0');
 assert.deepEqual(JSON.parse(calls[0].options.body),{event:'funding.giggle.bank_connection.pending',email:'test@example.com',payload:{request_id:'hubspot:123456',applicant_first_name:'Test'}});
 await emit({...row,step:1},{email:'test@example.com',name:'Test'},{env:{RESEND_GIGGLE_EVENTS_API_KEY:'fake-test'},fetcher});
 assert.deepEqual(JSON.parse(calls[1].options.body).payload,{request_id:'hubspot:123456'});
});
