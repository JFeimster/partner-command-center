'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const {valid,resolve}=require('../api/funding-e04-gate');
const now=Date.parse('2026-12-30T13:25:00Z');
const good={request_id:'tally:w4R2Ad:synthetic',referral_id:'999999',outcome:'no_quote',identity_verified:true,quoted_at:'2026-12-30T13:24:00Z'};
test('verified post-cutover no quote only',()=>{assert.ok(valid(good,now));for(const patch of [{identity_verified:false},{outcome:'offer_ready'},{quoted_at:'2026-12-29T13:24:00Z'},{request_id:'tally:mOe658:synthetic'},{referral_id:'983236'},{referral_id:'983238'},{referral_id:'983240'},{request_id:'tally:w4R2Ad:vX7RGgl'},{request_id:'tally:w4R2Ad:q5xl2xd'},{request_id:'tally:w4R2Ad:J1ab44J'}])assert.ok(!valid({...good,...patch},now))});

test('date-only actual provider result uses a confirmed post-cutover referral',()=>{const b={...good,quoted_at:undefined,quoted_on:'2026-12-30',submitted_at:'2026-12-30T13:21:00Z'};assert.ok(valid(b,now));assert.ok(!valid({...b,submitted_at:'2026-12-29T13:21:00Z'},now));assert.ok(!valid({...b,quoted_on:'2026-12-31'},now));});

function fixture({duplicate=false,optout=false,status='new'}= {}){
 const db={from(table){const q={select(){return q},eq(){return q},or(){return q},limit(){return Promise.resolve(table==='leads'?{data:[{id:'synthetic-lead',email:'applicant@example.invalid',first_name:'Example',external_id:good.request_id,metadata:{notion_page_id:'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'},status}]}:{data:duplicate?[{id:'existing'}]:[]})},single(){return Promise.resolve({data:{id:'org'}})}};return q}};
 const paths=[];const request=async(path)=>{paths.push(path);if(path!=='/crm/v3/objects/contacts/search')throw Error('Unexpected global email history query');return {total:1,results:[{id:'synthetic-contact',properties:{email:'applicant@example.invalid',hs_email_optout:optout?'true':'false',hs_email_last_reply_date:'2026-12-30T13:24:30Z'}}]}};
 return {db,request,paths};
}
test('routine prior email replies and unknown business purpose do not suppress verified E04',async()=>{const {db,request,paths}=fixture();assert.equal((await resolve(db,{...good,email:'applicant@example.invalid'},request,now)).outcome,'allow');assert.equal(paths.length,1)});
test('exact claimed result and explicit opt-out still suppress E04',async()=>{for(const [opts,expected] of [[{duplicate:true},'duplicate'],[{optout:true},'skip']]){const {db,request}=fixture(opts);assert.equal((await resolve(db,{...good,email:'applicant@example.invalid'},request,now)).outcome,expected)}});

test('generic closed/funded lead labels do not replace explicit withdrawal',async()=>{for(const [status,expected] of [['closed','allow'],['funded','allow'],['withdrawn','review'],['cancelled','review']]){const {db,request}=fixture({status});assert.equal((await resolve(db,{...good,email:'applicant@example.invalid'},request,now)).outcome,expected)}});
test('a verified post-cutover result does not expire while waiting for review',()=>{assert.ok(valid(good,now+8*86400000))});
