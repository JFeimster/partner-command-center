'use strict';
const test=require('node:test'), a=require('node:assert/strict');
const {stage,advance}=require('../lib/funding-deal-stage');
test('only exact outcomes map to stages',()=>{
 for(const s of ['not funded','unfunded','manual_review','pending','review','missing','']) a.equal(stage(s),null);
 a.equal(stage('Funded'),'closedwon'); a.equal(stage('not_qualified'),'closedlost');
 a.equal(stage('contract_sent'),'contractsent');
});
test('preserve terminal, later and foreign stages',()=>{
 const deal=(dealstage,pipeline='default')=>({properties:{pipeline,dealstage}});
 a.ok(advance(deal('qualifiedtobuy'),'contractsent'));
 a.ok(!advance(deal('closedwon'),'closedlost'));
 a.ok(!advance(deal('contractsent'),'qualifiedtobuy'));
 a.ok(!advance(deal('qualifiedtobuy','other'),'closedwon'));
});
