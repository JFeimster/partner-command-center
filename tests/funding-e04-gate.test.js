'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const {valid}=require('../api/funding-e04-gate');
const now=Date.parse('2026-12-30T13:25:00Z');
const good={request_id:'tally:w4R2Ad:synthetic',referral_id:'999999',outcome:'no_quote',identity_verified:true,quoted_at:'2026-12-30T13:24:00Z'};
test('verified post-cutover no quote only',()=>{assert.ok(valid(good,now));for(const patch of [{identity_verified:false},{outcome:'offer_ready'},{quoted_at:'2026-12-29T13:24:00Z'},{request_id:'tally:mOe658:synthetic'},{referral_id:'983236'},{referral_id:'983238'},{referral_id:'983240'},{request_id:'tally:w4R2Ad:vX7RGgl'},{request_id:'tally:w4R2Ad:q5xl2xd'},{request_id:'tally:w4R2Ad:J1ab44J'}])assert.ok(!valid({...good,...patch},now))});
