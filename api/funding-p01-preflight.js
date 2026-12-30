'use strict';
const {timingSafeEqual}=require('node:crypto');
const {hubspotRequest}=require('../lib/hubspot-client');

const ID=/^tally:w4R2Ad:[A-Za-z0-9_-]{1,128}$/;
const EMAIL=/^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DAY=86400000;
const clean=v=>String(v??'').trim();
function hasOutreach(contact,emails,submittedAt) {
  const p=contact?.properties||{};
  // A call, email or response since this application supersedes the introduction.
  if(p.hs_email_optout==='true'||[p.notes_last_contacted,p.hs_email_last_reply_date].some(t=>Date.parse(t)>=submittedAt))return true;
  return emails.some(e=>{
    const p=e.properties||{};
    const time=Date.parse(p.hs_timestamp);
    if(!Number.isFinite(time))return false;
    const subject=clean(p.hs_email_subject).toLowerCase();
    if(p.hs_email_direction==='INCOMING_EMAIL'&&time>=submittedAt)return true;
    if(p.hs_email_status!=='SENT'||p.hs_email_direction==='INCOMING_EMAIL')return false;
    return time>=submittedAt || (time>=submittedAt-30*DAY && /what.s the bigger plan|funding request made it to a human|let.s talk about what you.re building/.test(subject));
  });
}
async function preflight(db,req,request=hubspotRequest) {
  const {request_id,email,submitted_at}=req;
  const original=Date.parse(submitted_at);
  if(!ID.test(request_id)||!EMAIL.test(email)||!Number.isFinite(original)||original>Date.now()||Date.now()-original>20*3600000)return 'review';
  const org=await db.from('organizations').select('id').eq('slug','moonshine-capital').eq('status','active').single();
  if(org.error||!org.data?.id)throw Error('organization');
  const lead=await db.from('leads').select('id,email,external_id').eq('organization_id',org.data.id).eq('external_id',request_id).limit(2);
  if(lead.error)throw Error('lead lookup');
  if(lead.data?.length!==1||clean(lead.data[0].email).toLowerCase()!==email)return 'review';
  const contacts=await request('/crm/v3/objects/contacts/search',{method:'POST',body:{
    filterGroups:[{filters:[{propertyName:'email',operator:'EQ',value:email}]},{filters:[{propertyName:'hs_additional_emails',operator:'CONTAINS_TOKEN',value:email}]}],
    properties:['email','hs_additional_emails','notes_last_contacted','hs_email_last_reply_date','hs_email_optout'],limit:100}});
  const matches=(contacts.results||[]).filter(c=>clean(c.properties?.email).toLowerCase()===email||clean(c.properties?.hs_additional_emails).toLowerCase().split(';').map(clean).includes(email));
  if(contacts.paging?.next||matches.length>1)return 'review';
  if(!matches.length)return 'allow'; // canonical new application; intake may not have reached HubSpot yet.
  if(clean(matches[0].properties?.email).toLowerCase()!==email)return 'review';
  const result=await request('/crm/v3/objects/emails/search',{method:'POST',body:{
    filterGroups:[{filters:[{propertyName:'associations.contact',operator:'EQ',value:String(matches[0].id)},{propertyName:'hs_timestamp',operator:'GTE',value:String(original-30*DAY)}]}],
    limit:100,properties:['hs_timestamp','hs_email_subject','hs_email_status','hs_email_direction']}});
  if(result.paging?.next)return 'review';
  return hasOutreach(matches[0],result.results||[],original)?'skip':'allow';
}
module.exports=async function handler(req,res) {
  res.setHeader('Cache-Control','no-store');
  const reply=(status,outcome)=>res.status(status).json({outcome});
  if(req.method!=='POST')return reply(405,'method');
  const secret=process.env.FUNDING_EVENT_INGEST_SECRET;
  if(!secret||secret.length<32)return reply(503,'not_configured');
  const expected=Buffer.from('Bearer '+secret),actual=Buffer.from(clean(req.headers?.authorization));
  if(expected.length!==actual.length||!timingSafeEqual(expected,actual))return reply(401,'unauthorized');
  if(!/^application\/json(?:;|$)/i.test(req.headers?.['content-type']||''))return reply(415,'format');
  try{
    const db=require('@supabase/supabase-js').createClient(process.env.SUPABASE_URL||process.env.NEXT_PUBLIC_SUPABASE_URL,process.env.SUPABASE_SERVICE_ROLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
    const result=await preflight(db,req.body||{});
    return reply(result==='review'?409:200,result);
  }catch{return reply(503,'unavailable');}
};
module.exports.hasOutreach=hasOutreach;
module.exports.preflight=preflight;
