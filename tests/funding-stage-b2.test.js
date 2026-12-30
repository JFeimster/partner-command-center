'use strict';
const test=require('node:test'), a=require('node:assert/strict');
const {stage,advance}=require('../lib/funding-deal-stage');
test('map explicit events to the live funding pipeline',()=>{
 for(const s of ['not funded','unfunded','manual_review','pending','review','missing','approved','presentation scheduled','decision maker bought in','']) a.equal(stage(s),null);
 for(const s of ['Submission started','Submission received','Submitted','New Application']) a.equal(stage(s),'1524762150');
 a.equal(stage('Contact Attempted'),'appointmentscheduled'); a.equal(stage('Pre-Qualified'),'qualifiedtobuy');
 for(const s of ['Bank Connection Pending','Documents Requested','Application incomplete','Missing Info','Applicant Action Needed']) a.equal(stage(s),'1524762151');
 a.equal(stage('Submitted to Funder'),'1524762152'); a.equal(stage('Under review'),'1524762152');
 a.equal(stage('Offer Received'),'presentationscheduled'); a.equal(stage('Offer Presented'),'decisionmakerboughtin');
 a.equal(stage('Funded'),'closedwon'); a.equal(stage('not_qualified'),null); a.equal(stage('contract_sent'),'contractsent');
});
test('preserve terminal, later and foreign stages; allow newer explicit applicant-action notices',()=>{
 const deal=(dealstage,pipeline='default')=>({properties:{pipeline,dealstage}});
 a.ok(advance(deal('1524762150'),'qualifiedtobuy')); a.ok(advance(deal('qualifiedtobuy'),'contractsent'));
 a.ok(advance(deal('1524762152'),'1524762151')); a.ok(advance(deal('1524762151'),'1524762152'));
 a.ok(!advance(deal('closedwon'),'closedlost')); a.ok(!advance(deal('closedlost'),'1524762151'));
 a.ok(!advance(deal('contractsent'),'qualifiedtobuy')); a.ok(!advance(deal('qualifiedtobuy','other'),'closedwon'));
 a.ok(!advance(deal('qualifiedtobuy'),'invalid')); a.ok(!advance(deal('qualifiedtobuy'),'qualifiedtobuy'));
});

test('renamed HubSpot labels and existing labels resolve to the same native stage IDs',()=>{
 const pairs=[
  ['Contact & Qualification','Contact Attempted','appointmentscheduled'],
  ['Funding Route Identified','Pre-Qualified','qualifiedtobuy'],
  ['Submitted / In Review','Submitted to Funder','1524762152'],
  ['Applicant Reviewing Offer','Offer Presented','decisionmakerboughtin'],
  ['Closing / Funding Steps','Contracts Issued','contractsent']
 ];
 for (const [current,legacy,id] of pairs) {
  a.equal(stage(current),id); a.equal(stage(legacy),id);
  a.equal(stage(current.toUpperCase().replace(/\s*([/&])\s*/g,'$1')),id);
 }
});

test('provider-only outcomes never map to whole-case closed stages',()=>{
 for (const s of ['Declined','Declined - revenue too low','Not Qualified','No Quote','$0 / No Quote','Provider declined','Client file closed','Not funded','Unfunded','Withdrawn']) a.equal(stage(s),null,s);
 for (const s of ['Funded','Closed Won']) a.equal(stage(s),'closedwon');
 for (const s of ['Closed Lost','Funding request withdrawn','Applicant withdrew funding request']) a.equal(stage(s),'closedlost');
});
