'use strict';
const text=p=>(p?.rich_text||[]).map(x=>x.plain_text||x.text?.content||'').join('').trim();
const uuid=v=>String(v||'').replace(/-/g,'').toLowerCase();
const REQUEST=/^tally:(w4R2Ad|dWvEqN):([A-Za-z0-9_-]{1,128})$/;
function projectFundingReportPage(page,databaseId){
 const p=page?.properties||{};
 const requestId=text(p['External Lead ID']),m=REQUEST.exec(requestId);
 let a;try{a=JSON.parse(text(p['API Payload']));}catch{return null;}
 const c=a?.funding_context;
 if(!m||!page?.id||page.archived||page.in_trash||!databaseId||page.parent?.type!=='database_id'||
 uuid(page.parent.database_id)!==uuid(databaseId)||a?.source!=='tally'||a.form_id!==m[1]||a.submission_id!==m[2]||
 a.external_lead_id!==requestId||a.stage!==(m[1]==='w4R2Ad'?'funding_application':'funding_intake')||
 !a.webhook_event_id||text(p['Webhook Event ID'])!==a.webhook_event_id||c?.schema_version!==1||c.request_id!==requestId)return null;
 const v=c.attribution||{};
 const verified=v.verification==='verified_link'&&v.click_verified===false&&v.verified_partner_id&&v.tracking_link_id&&
 text(p['Partner ID'])===v.verified_partner_id&&text(p['Tracking Link ID'])===v.tracking_link_id;
 return {requestId,pageId:page.id,stage:a.stage,verified:!!verified,partnerId:verified?v.verified_partner_id:null,
 linkId:verified?v.tracking_link_id:null,claimedCampaign:typeof v.utm_campaign==='string'?v.utm_campaign:null,
 funded:p['Review Status']?.status?.name==='Funded'};
}
// The production resolve_studio_link RPC already maintains this counter.
const WIDGET_DESTINATION='internal:vercel:prj_KndXQTW6ZR6p3Tl1LX0xYwp8yPYR';
function summarizeWidgetRedirects(links){
 const groups=new Map();const seen=new Set();let registeredLinks=0,recordedLinks=0,recordedRequests=0;
 for(const l of links){
  if(!l?.id||seen.has(l.id)||l.metadata?.studio!=='1'||l.metadata?.destination_id!==WIDGET_DESTINATION)continue;
  seen.add(l.id);registeredLinks++;
  const key=JSON.stringify([l.partner_id||null,l.campaign||null]);
  const g=groups.get(key)||{partnerId:l.partner_id||null,campaign:l.campaign||null,registeredLinks:0,recordedLinks:0,recordedRequests:0};
  g.registeredLinks++;
  const n=String(l.metadata.redirect_requests??'');
  if(/^[0-9]{1,12}$/.test(n)){
   g.recordedLinks++;recordedLinks++;g.recordedRequests+=Number(n);recordedRequests+=Number(n);
  }
  groups.set(key,g);
 }
 return {registeredLinks,recordedLinks,recordedRequests:recordedLinks?recordedRequests:null,groups:[...groups.values()].map(g=>({...g,recordedRequests:g.recordedLinks?g.recordedRequests:null}))};
}
function summarizeFundingAttribution(pages,links,bindings,databaseId){
 const byId=new Map(),duplicates=new Set();let invalid=0;
 for(const page of pages){const r=projectFundingReportPage(page,databaseId);if(!r){invalid++;continue;}
 if(byId.has(r.requestId)){duplicates.add(r.requestId);continue;}byId.set(r.requestId,r);}
 const linksById=new Map(links.map(l=>[l.id,l]));
 const bindingById=new Map(bindings.map(b=>[b.request_id,b]));
 const totals={requests:0,quotes:0,applications:0,verified:0,unverified:0,unmatchedVerified:0,crmBound:0,funded:0,duplicateRequests:duplicates.size,invalidPages:invalid};
 const groups=new Map();
 for(const r of byId.values()){
  if(duplicates.has(r.requestId))continue;
  const link=r.verified?linksById.get(r.linkId):null;
  const matched=!!(link&&link.partner_id===r.partnerId);
  const category=matched?'verified':r.verified?'unmatched_verified':'unverified';
  const key=JSON.stringify([category,matched?r.partnerId:null,matched?link.campaign||null:null]);
  const group=groups.get(key)||{category,partnerId:matched?r.partnerId:null,campaign:matched?link.campaign||null:null,requests:0,quotes:0,applications:0,crmBound:0,funded:0};
  const b=bindingById.get(r.requestId);
  const bound=b?.state==='bound'&&uuid(b.notion_page_id)===uuid(r.pageId)&&/^[0-9]+$/.test(String(b.hubspot_deal_id||''));
  for(const obj of [totals,group]){obj.requests++;if(r.stage==='funding_intake')obj.quotes++;else obj.applications++;if(bound)obj.crmBound++;if(r.funded)obj.funded++;}
  if(matched)totals.verified++;else if(r.verified)totals.unmatchedVerified++;else totals.unverified++;
  groups.set(key,group);
 }
 return {totals,groups:[...groups.values()].sort((a,b)=>b.requests-a.requests),redirects:summarizeWidgetRedirects(links)};
}
module.exports={projectFundingReportPage,summarizeFundingAttribution,summarizeWidgetRedirects};
