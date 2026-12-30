'use strict';
const {timingSafeEqual}=require('node:crypto');
const {hubspotRequest}=require('../lib/hubspot-client');
const ID=/^tally:w4R2Ad:[A-Za-z0-9_-]{1,128}$/;
const PILOTS=new Set(['983236','983238','983240']);
const PILOT_REQUESTS=new Set(['tally:w4R2Ad:vX7RGgl','tally:w4R2Ad:q5xl2xd','tally:w4R2Ad:J1ab44J']);
const CUTOVER=Date.parse('2026-12-30T13:20:00Z');
const clean=v=>String(v??'').trim();
// The provider activity often exposes the calendar day only. Do not invent an exact quote timestamp.
function resultTime(b,now=Date.now()){
 const exact=Date.parse(b.quoted_at);
 if(Number.isFinite(exact))return exact>=CUTOVER&&exact<=now&&now-exact<7*86400000?exact:NaN;
 const submitted=Date.parse(b.submitted_at),day=Date.parse(b.quoted_on);
 if(typeof b.quoted_on!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(b.quoted_on)||!Number.isFinite(day)||new Date(day).toISOString().slice(0,10)!==b.quoted_on||!Number.isFinite(submitted)||submitted<CUTOVER||submitted>now||day>now||now-day>=7*86400000||day+86400000<submitted)return NaN;
 // A conservative contact/reply check uses the actual confirmed submission time or reported result day.
 return Math.max(submitted,day);
}
const valid=(b,now=Date.now())=>ID.test(b.request_id)&&/^\d{3,15}$/.test(b.referral_id)&&!PILOTS.has(b.referral_id)&&!PILOT_REQUESTS.has(b.request_id)&&
 b.outcome==='no_quote'&&b.identity_verified===true&&Number.isFinite(resultTime(b,now));
async function resolve(db,b,request=hubspotRequest) {
 if(!valid(b))return {outcome:'review'};
 const org=await db.from('organizations').select('id').eq('slug','moonshine-capital').eq('status','active').single();
 if(org.error||!org.data?.id)throw Error('organization');
 const tenant=org.data.id;
 const lead=await db.from('leads').select('id,email,first_name,external_id,metadata,status').eq('organization_id',tenant).eq('external_id',b.request_id).limit(2);
 if(lead.error)throw Error('lead');
 if(lead.data?.length!==1)return {outcome:'review'};
 const l=lead.data[0], email=clean(l.email).toLowerCase(), notion=l.metadata?.notion_page_id;
 if(!email||email!==clean(b.email).toLowerCase()||!/^[-a-f0-9]{36}$/i.test(notion||'')||['closed','withdrawn','funded','cancelled'].includes(clean(l.status).toLowerCase()))return {outcome:'review'};
 const key='funding.e04.dispatch:'+b.referral_id;
 const any=await db.from('lead_events').select('id,lead_id,payload').eq('organization_id',tenant).or('idempotency_key.eq.'+key+',idempotency_key.eq.funding.e04.request:'+b.request_id).limit(3);
 if(any.error)throw Error('ledger');
 if(any.data?.length)return {outcome:'duplicate'};
 const contacts=await request('/crm/v3/objects/contacts/search',{method:'POST',body:{filterGroups:[{filters:[{propertyName:'email',operator:'EQ',value:email}]}],properties:['email','hs_email_optout','hs_email_last_reply_date'],limit:2}});
 if(contacts.total!==1||clean(contacts.results?.[0]?.properties?.email).toLowerCase()!==email)return {outcome:'review'};
 const c=contacts.results[0];
 if(c.properties.hs_email_optout==='true'||Date.parse(c.properties.hs_email_last_reply_date)>=resultTime(b))return {outcome:'skip'};
 const messages=await request('/crm/v3/objects/emails/search',{method:'POST',body:{filterGroups:[{filters:[{propertyName:'associations.contact',operator:'EQ',value:String(c.id)},{propertyName:'hs_timestamp',operator:'GTE',value:String(resultTime(b)-30*86400000)}]}],properties:['hs_email_subject','hs_email_direction','hs_email_status','hs_timestamp'],limit:100}});
 if(messages.paging?.next)return {outcome:'review'};
 if((messages.results||[]).some(e=>{const p=e.properties||{};return p.hs_email_status==='SENT'&&p.hs_email_direction!=='INCOMING_EMAIL'&&/update on your funding request/i.test(p.hs_email_subject||'') || p.hs_email_direction==='INCOMING_EMAIL'&&Date.parse(p.hs_timestamp)>=resultTime(b)}))return {outcome:'skip'};
 return {outcome:'allow',tenant,lead:l,key,notion,email,firstName:clean(l.first_name)};
}
async function handler(req,res){
 res.setHeader('Cache-Control','no-store');
 const reply=(s,p)=>res.status(s).json(p);
 if(req.method!=='POST')return reply(405,{outcome:'method'});
 const secret=process.env.FUNDING_EVENT_INGEST_SECRET;
 const a=Buffer.from(clean(req.headers?.authorization)),e=Buffer.from('Bearer '+secret);
 if(!secret||secret.length<32||a.length!==e.length||!timingSafeEqual(a,e))return reply(401,{outcome:'unauthorized'});
 try {
  const db=require('@supabase/supabase-js').createClient(process.env.SUPABASE_URL||process.env.NEXT_PUBLIC_SUPABASE_URL,process.env.SUPABASE_SERVICE_ROLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
  const b=req.body||{};
  if(b.action==='finish') {
   if(!valid(b)||!/^[a-f0-9-]{36}$/i.test(b.message_id||''))return reply(400,{outcome:'invalid'});
   const org=await db.from('organizations').select('id').eq('slug','moonshine-capital').eq('status','active').single();
   if(org.error||!org.data?.id)throw Error('organization');
   const c=await db.from('lead_events').select('id,lead_id,payload').eq('organization_id',org.data.id).eq('idempotency_key','funding.e04.dispatch:'+b.referral_id).single();
   if(c.error||c.data?.payload?.request_id!==b.request_id)return reply(409,{outcome:'review'});
   const result=await db.from('lead_events').update({payload:{...c.data.payload,resend_message_id:b.message_id,delivery_status:'accepted'}}).eq('organization_id',org.data.id).eq('id',c.data.id);
   if(result.error)throw Error('finish');
   return reply(200,{outcome:'recorded'});
  }
  const r=await resolve(db,b);
  if(r.outcome!=='allow')return reply(200,{outcome:r.outcome});
  if(b.action==='preview')return reply(200,{outcome:'allow',notion_id:r.notion,email:r.email,first_name:r.firstName});
  if(b.action!=='claim')return reply(400,{outcome:'invalid'});
  const entries=[{organization_id:r.tenant,lead_id:r.lead.id,event_type:'funding.e04.dispatch.claimed',idempotency_key:r.key,source:'provider_portal_verified',payload:{request_id:b.request_id,referral_id:b.referral_id,quoted_at:b.quoted_at||null,quoted_on:b.quoted_on||null,submitted_at:b.submitted_at||null,delivery_status:'claimed'}},{organization_id:r.tenant,lead_id:r.lead.id,event_type:'funding.e04.dispatch.claimed',idempotency_key:'funding.e04.request:'+b.request_id,source:'provider_portal_verified',payload:{request_id:b.request_id,referral_id:b.referral_id}}];
  const ins=await db.from('lead_events').insert(entries);
  if(ins.error?.code==='23505')return reply(200,{outcome:'duplicate'});
  if(ins.error)throw Error('claim');
  return reply(200,{outcome:'claimed',notion_id:r.notion,email:r.email,first_name:r.firstName});
 }catch{return reply(503,{outcome:'unavailable'});}
}
module.exports=handler;
module.exports.valid=valid;
