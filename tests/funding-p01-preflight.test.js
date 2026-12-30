'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {hasOutreach,preflight}=require('../api/funding-p01-preflight');
test('P01 preflight skips actual outreach, replies and recent previous introduction',()=>{
 const at=Date.now()-60000;
 assert.equal(hasOutreach({properties:{}},[],at),false);
 assert.equal(hasOutreach({properties:{notes_last_contacted:new Date(at+1).toISOString()}},[],at),true);
 assert.equal(hasOutreach({properties:{hs_email_optout:'true'}},[],at),true);
 assert.equal(hasOutreach({properties:{}},[{properties:{hs_email_status:'SENT',hs_email_subject:"Example, what's the bigger plan?",hs_timestamp:new Date(at-86400000).toISOString()}}],at),true);
 assert.equal(hasOutreach({properties:{}},[{properties:{hs_email_status:'SENT',hs_email_subject:'Something unrelated',hs_timestamp:new Date(at-86400000).toISOString()}}],at),false);
 assert.equal(hasOutreach({properties:{}},[{properties:{hs_email_direction:'INCOMING_EMAIL',hs_timestamp:new Date(at+1).toISOString()}}],at),true);
});
test('canonical identity must be matched, new contact is valid, alternate is reviewed',async()=>{
 const fake=(email)=>({from(table){return{select(){return this},eq(){return this},single:async()=>({data:{id:'org'}}),limit:async()=>({data:table==='leads'?[{id:'lead',email}]:[]})}}});
 const body={request_id:'tally:w4R2Ad:synthetic',email:'test@example.invalid',submitted_at:new Date(Date.now()-1000).toISOString()};
 assert.equal(await preflight(fake(body.email),body,async()=>({results:[]})),'allow');
 assert.equal(await preflight(fake('different@example.invalid'),body,async()=>{throw Error('not called')}),'review');
 assert.equal(await preflight(fake(body.email),body,async()=>({results:[{id:'1',properties:{email:'different@example.invalid',hs_additional_emails:body.email}}]})),'review');
});
