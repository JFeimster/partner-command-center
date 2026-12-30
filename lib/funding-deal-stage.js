'use strict';
// HubSpot Sales Pipeline (default): verified native stage IDs, 2026-12-30.
// Receipt/started is intake, not qualification. Existing closed-stage IDs remain unchanged.
const { outcomeKind } = require('./funding-status-mapping');
const ids = Object.freeze({
  newApplication:'1524762150', contactAttempted:'appointmentscheduled', preQualified:'qualifiedtobuy',
  applicantAction:'1524762151', submittedToFunder:'1524762152', offerReceived:'presentationscheduled',
  offerPresented:'decisionmakerboughtin', contractsIssued:'contractsent', funded:'closedwon', closedLost:'closedlost'
});
const order = Object.values(ids);
const stages = new Map([
  ['new application',ids.newApplication], ['submission started',ids.newApplication], ['submission received',ids.newApplication],
  ['submitted',ids.newApplication], // intake parser uses this for a request created/received, not verified underwriting
  ['contact & qualification',ids.contactAttempted], ['contact attempted',ids.contactAttempted], ['appointment scheduled',ids.contactAttempted],
  ['funding route identified',ids.preQualified], ['pre qualified',ids.preQualified], ['qualified',ids.preQualified], ['qualified to buy',ids.preQualified],
  ['applicant action needed',ids.applicantAction], ['bank connection pending',ids.applicantAction],
  ['documents requested',ids.applicantAction], ['application incomplete',ids.applicantAction], ['missing info',ids.applicantAction],
  ['submitted / in review',ids.submittedToFunder], ['submitted to funder',ids.submittedToFunder], ['under review',ids.submittedToFunder], ['underwriting',ids.submittedToFunder],
  ['offer received',ids.offerReceived], ['applicant reviewing offer',ids.offerPresented], ['offer presented',ids.offerPresented],
  ['closing / funding steps',ids.contractsIssued], ['contracts issued',ids.contractsIssued], ['contract sent',ids.contractsIssued],
  ['funded',ids.funded], ['closed won',ids.funded], ['closed lost',ids.closedLost]
]);
function stage(status) {
  const outcome = outcomeKind(status);
  if (outcome === 'funded') return ids.funded;
  if (outcome === 'closed_lost') return ids.closedLost;
  if (outcome === 'provider_result') return null;
  return stages.get(String(status || '').trim().toLowerCase().replace(/[_\s-]+/g,' ').replace(/\s*([/&])\s*/g,' $1 ').trim()) || null;
}
function advance(record,next) {
  const p=record?.properties;
  if (p?.pipeline!=='default' || !order.includes(p.dealstage) || !order.includes(next) ||
      [ids.funded,ids.closedLost].includes(p.dealstage) || p.dealstage===next) return false;
  // A newer, explicit applicant-action notice can occur during underwriting or after an offer.
  // The caller still enforces event timestamp and existing-deal identity guards.
  return next===ids.applicantAction || order.indexOf(next)>order.indexOf(p.dealstage);
}
module.exports={stage,advance};
