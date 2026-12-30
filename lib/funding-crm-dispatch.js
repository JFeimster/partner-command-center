'use strict';
// Internal orchestration primitive; not a public route or enabled worker.
// Call only with server-loaded canonical evidence and operator approval.
// Inject the durable store and existing CRM adapter to allow offline tests.
const REQUEST = /^tally:(w4R2Ad|dWvEqN):[A-Za-z0-9_-]{1,128}$/;
async function dispatchFundingRequest({request, approval, enabled=false, store, crm}) {
 if (!enabled) return {status:'disabled'};
 const consent=request?.consent;
 if (!REQUEST.test(request?.request_id || '') || !request.organization_id || !request.notion_page_id ||
     approval?.request_id !== request.request_id || approval?.approved !== true ||
     approval?.classification !== request.classification ||
     !['business','personal','real_estate','other'].includes(request.classification) ||
     consent?.status !== 'granted' || consent.granted !== true || consent.contact !== 'yes' ||
     consent.privacy !== 'yes' || consent.version !== 'funding-2026-12-15-v1' ||
     !consent.recorded_at || !Number.isFinite(Date.parse(consent.recorded_at)) ||
     !request.applicant?.email || !request.applicant?.name) return {status:'blocked'};
 const existing=await store.get(request.request_id);
 if (existing) {
   if(existing.organization_id!==request.organization_id || existing.notion_page_id!==request.notion_page_id) return {status:'binding_conflict'};
   return {status:existing.state,deal_id:existing.hubspot_deal_id || null};
 }
 const reservation=await store.reserve(request);
 if (!reservation) return {status:'reserved_elsewhere'};
 try {
   const applicant={name:request.applicant.name,email:request.applicant.email,phone:request.applicant.phone,
     business_name:request.classification==='business'?request.applicant.business_name:undefined,
     desired_funding_amount:request.applicant.desired_funding_amount,route_detected:request.classification,
     source:'tally_canonical',external_event_id:request.request_id,status:'manual_review'};
   const result=await crm.createReservedDeal(applicant,reservation);
   if (!/^[0-9]+$/.test(String(result?.deal_id || ''))) throw new Error('invalid_deal_id');
   const bound=await store.finish(reservation,String(result.deal_id));
   if(!bound) return {status:'reconciliation_required'};
   return {status:'bound',deal_id:String(result.deal_id)};
 } catch (_) {
   // Never issue another create even after a timeout or failed binding write.
   try {await store.finish(reservation,null);} catch (_) {}
   return {status:'reconciliation_required'};
 }
}
function createFundingBindingStore(client) {
 const one=({data,error})=>{if(error)throw error;return Array.isArray(data)?data[0]||null:data||null;};
 return {
   async get(id){return one(await client.from('funding_crm_bindings').select('*').eq('request_id',id).maybeSingle());},
   async reserve(r){return one(await client.rpc('reserve_funding_crm_binding',{p_request_id:r.request_id,p_organization_id:r.organization_id,p_notion_page_id:r.notion_page_id}));},
   async finish(r,id){return one(await client.rpc('finish_funding_crm_binding',{p_request_id:r.request_id,p_attempt_id:r.attempt_id,p_organization_id:r.organization_id,p_deal_id:id}));}
 };
}
// Private worker entrypoint. Authentication/authorization of the operator and
// durable approval loading must be implemented at the caller, not in request JSON.
async function dispatchStoredFundingRequest({requestId,client,loadApproval,enabled=false}) {
 if (!enabled) return {status:'disabled'};
 if (typeof loadApproval!=='function') return {status:'blocked'};
 const {data:org,error}=await client.from('organizations').select('id').eq('slug','moonshine-capital').eq('status','active').maybeSingle();
 if(error)throw error;
 if(!org?.id)return {status:'blocked'};
 const {loadCanonicalFundingRequest}=require('./notion/funding-leads');
 const request=await loadCanonicalFundingRequest(requestId,org.id);
 if(!request)return {status:'blocked'};
 const approval=await loadApproval(request);
 if(approval?.organization_id!==org.id || approval?.notion_page_id!==request.notion_page_id) return {status:'blocked'};
 const {createReservedFundingDeal}=require('./hubspot-client');
 if (!require('./funding-deal-stage').stage('manual_review')) return {status:'blocked',reason:'intake_stage_unmapped'};
 return dispatchFundingRequest({request,approval,enabled,store:createFundingBindingStore(client),crm:{createReservedDeal:createReservedFundingDeal}});
}
module.exports={dispatchFundingRequest,createFundingBindingStore,dispatchStoredFundingRequest};
