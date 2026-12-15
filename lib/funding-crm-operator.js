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
async function loadApproval(db,r){
 const {data,error}=await db.from('funding_crm_approvals').select('*').eq('request_id',r.request_id).eq('organization_id',r.organization_id).maybeSingle();
 if(error)throw error;
 return data && data.notion_page_id===r.notion_page_id && data.classification===r.classification &&
 data.evidence_hash===evidenceHash(r)?{...data,approved:true}:null;
}
async function approveFunding(db,r,userId){
 if(!eligible(r))return 'blocked';
 const prior=await loadApproval(db,r);
 if(prior)return 'approved';
 const {error}=await db.from('funding_crm_approvals').insert({request_id:r.request_id,organization_id:r.organization_id,notion_page_id:r.notion_page_id,classification:r.classification,evidence_hash:evidenceHash(r),approved_by:userId});
 if(error)return 'approval_conflict';
 return 'approved';
}
async function reconcileFunding(db,r,dealId){
 if(!/^[0-9]+$/.test(dealId))return 'blocked';
 const {data:binding,error}=await db.from('funding_crm_bindings').select('*').eq('request_id',r.request_id).eq('organization_id',r.organization_id).maybeSingle();
 if(error)throw error;
 if(!binding || binding.notion_page_id!==r.notion_page_id || !['creating','reconciliation_required'].includes(binding.state))return 'blocked';
 const deal=await getDealById(dealId);
 if(!matchesDeal(r,deal)||String(deal.id)!==dealId)return 'mismatch';
 const result=await db.from('funding_crm_bindings').update({state:'bound',hubspot_deal_id:dealId,updated_at:new Date().toISOString()}).eq('request_id',r.request_id).eq('organization_id',r.organization_id).eq('attempt_id',binding.attempt_id).eq('state',binding.state).select('request_id').maybeSingle();
 return result.error||!result.data?'binding_conflict':'bound';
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
module.exports={invokeApprovedDispatch,evidenceHash,eligible,matchesDeal,loadApproval,approveFunding,reconcileFunding,loadCanonicalFundingRequest};
