'use strict';
const {createHash}=require('node:crypto');
const {loadCanonicalFundingRequest}=require('./notion/funding-leads');
const {getDealById}=require('./hubspot-client');
function evidenceHash(r){
 return createHash('sha256').update(JSON.stringify([r.request_id,r.organization_id,r.notion_page_id,r.classification,r.consent,r.applicant])).digest('hex');
}
function eligible(r){
 const c=r?.consent;
 return !!(r && ['business','personal','real_estate','other'].includes(r.classification) &&
 c?.status==='granted' && c.granted===true && c.contact==='yes' && c.privacy==='yes' &&
 c.version==='funding-2026-12-15-v1' && Number.isFinite(Date.parse(c.recorded_at)) &&
 r.applicant?.name && r.applicant?.email);
}
function matchesDeal(r,deal){
 const lines=String(deal?.properties?.description||'').split(/\r?\n/);
 const keys=lines.filter(x=>x.startsWith('External event ID: '));
 const emails=lines.filter(x=>x.startsWith('Applicant email: '));
 return !!(deal?.id && keys.length===1 && keys[0]==='External event ID: '+r.request_id &&
 emails.length===1 && emails[0].toLowerCase()==='applicant email: '+r.applicant.email.toLowerCase());
}
async function latestApproval(db,r){
 const {data,error}=await db.from('funding_crm_approvals').select('*').eq('request_id',r.request_id).eq('organization_id',r.organization_id).order('revision',{ascending:false}).limit(1).maybeSingle();
 if(error)throw error;
 return data;
}
function currentApproval(prior,r){
 return prior && prior.notion_page_id===r.notion_page_id && prior.classification===r.classification &&
 prior.evidence_hash===evidenceHash(r)?{...prior,approved:true}:null;
}
async function loadApproval(db,r){return currentApproval(await latestApproval(db,r),r);}
async function approvalState(db,r){
 const prior=await latestApproval(db,r);
 return {approval:currentApproval(prior,r),revision:prior?.revision||0,stale:!!prior&&!currentApproval(prior,r)};
}
async function approveFunding(db,r,userId,expectedRevision){
 if(!eligible(r)||!Number.isSafeInteger(expectedRevision)||expectedRevision<0)return 'blocked';
 const {data,error}=await db.rpc('record_funding_crm_approval',{p_request_id:r.request_id,p_organization_id:r.organization_id,p_notion_page_id:r.notion_page_id,p_classification:r.classification,p_evidence_hash:evidenceHash(r),p_approved_by:userId,p_expected_revision:expectedRevision});
 if(error)return 'approval_conflict';
 return data;
}
async function reconcileFunding(db,r,dealId,readDeal=getDealById){
 if(!/^[0-9]+$/.test(dealId)||!r.applicant?.email)return 'blocked';
 const {data:binding,error}=await db.from('funding_crm_bindings').select('*').eq('request_id',r.request_id).eq('organization_id',r.organization_id).maybeSingle();
 if(error)throw error;
 if(!binding || binding.notion_page_id!==r.notion_page_id || binding.hubspot_deal_id)return 'blocked';
 if(binding.state==='creating')return 'creation_in_progress';
 if(binding.state!=='reconciliation_required')return 'blocked';
 const deal=await readDeal(dealId);
 if(!matchesDeal(r,deal)||String(deal.id)!==dealId)return 'mismatch';
 const result=await db.rpc('reconcile_funding_crm_binding',{p_request_id:r.request_id,p_organization_id:r.organization_id,p_notion_page_id:r.notion_page_id,p_attempt_id:binding.attempt_id,p_deal_id:dealId});
 return result.error||!Array.isArray(result.data)||result.data.length!==1?'binding_conflict':'bound';
}
// No environment flag alone can authorize a live send. Activation is a separate release.
async function invokeApprovedDispatch(db,r,dependencies={}){
 const approval=await loadApproval(db,r);
 if(!approval || !eligible(r))return 'blocked';
 const dispatch=dependencies.dispatch || require('./funding-crm-dispatch').dispatchStoredFundingRequest;
 const result=await dispatch({requestId:r.request_id,client:db,enabled:false,loadApproval:async fresh=>{
   if(evidenceHash(fresh)!==evidenceHash(r))return null;
   return loadApproval(db,fresh);
 }});
 return result.status;
}
module.exports={approvalState,invokeApprovedDispatch,evidenceHash,eligible,matchesDeal,loadApproval,approveFunding,reconcileFunding,loadCanonicalFundingRequest};
