'use strict';

// The existing authenticated email intake is the only enrollment source.
// A queue row is one provider-specific sequence for an existing HubSpot case.
const crypto=require('node:crypto');
const {hubspotRequest}=require('./hubspot-client');
const TABLE='funding_giggle_recovery';
const CUTOVER=Date.parse('2027-01-01T17:00:00Z');
const AUTOMATION='01a2d221-ce8d-7761-9bd9-13be171f796b';
const EVENT_NAMES=['funding.giggle.bank_connection.pending','funding.giggle.bank_connection.followup_due','funding.giggle.bank_connection.final_due'];
const clean=x=>String(x??'').trim();
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const iso=t=>new Date(t).toISOString();
const id=x=>/^\d{5,20}$/.test(clean(x));
const stripSubject=s=>clean(s).replace(/^(?:(?:fwd?|re):\s*)+/i,'').trim();
const validEmail=s=>/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)&&!/@(?:distilledfunding\.com|hubspot\.com|gigglefinance\.com|bankbreezy\.com)$/i.test(s);
function providerNotice(b,now=Date.now()){
 if(b?.source!=='cloudflare_email_worker'||!['jasonfeimster@gmail.com','jasonfeimster+cc@gmail.com'].includes(clean(b.from).toLowerCase())||
  !/^[a-f0-9]{64}$/.test(clean(b.message_fingerprint))||!/^<[^<>\s]+@[^<>\s]+>$/.test(clean(b.message_id)))return null;
 if(clean(b.receipt_id)!==hash('message-id:'+clean(b.message_id).slice(1,-1).toLowerCase()).slice(0,32))return null;
 const raw=clean(b.text), lines=raw.split(/\r?\n/), marker=lines.slice(0,35).findIndex(l=>/^-+ Forwarded message -+$/i.test(l.trim()));
 if(marker<0)return null;
 const rest=lines.slice(marker+1),blank=rest.findIndex(l=>!l.trim());if(blank<1||blank>15)return null;
 const header=rest.slice(0,blank),body=rest.slice(blank+1).join('\n').split(/(?:^|\n)-+ Forwarded message -+\s*(?:\n|$)/i)[0];
 const field=k=>{const matches=header.filter(l=>new RegExp('^'+k+':','i').test(l));return matches.length===1?clean(matches[0].slice(k.length+1)):''};
 if(!/^(?:[^<>\r\n]*<)?info@gigglefinance\.com>?$/i.test(field('From')))return null;
 const subject=field('Subject');if(!/^Giggle Finance\s*-/i.test(subject)||stripSubject(b.subject)!==stripSubject(subject))return null;
 const gmailId=field('Source Gmail ID').toLowerCase(),original=field('Original Message-ID'),date=field('Source Gmail Date');
 const at=Date.parse(date);
 if(!/^[a-f0-9]{12,40}$/.test(gmailId)||!/^<[^<>\s]+@[^<>\s]+>$/.test(original)||!Number.isFinite(at)||at<CUTOVER||at>now||now-at>20*3600000)return null;
 const name=body.match(/Funding Request from\s+(.+?)\s+did not connect their bank account/i)?.[1];
 const pending=/^Giggle Finance\s*-\s*Bank not connected$/i.test(subject)&&!!name&&/via Plaid/i.test(body);
 return {gmailId,at,pending,name:clean(name),subject};
}
const ZONES=Object.fromEntries([['America/New_York','CT DE DC GA ME MD MA NH NJ NY NC OH PA RI SC VA VT WV'],['America/Chicago','AR IL IA LA MN MS MO OK WI'],['America/Denver','CO MT NM UT WY'],['America/Phoenix','AZ'],['America/Los_Angeles','CA WA'],['Pacific/Honolulu','HI']].flatMap(([z,s])=>s.split(' ').map(v=>[v,z])));
function zoneFor(p={}){
 const z=clean(p.hs_timezone);if(/^[A-Za-z_]+\/[A-Za-z_]+(?:\/[A-Za-z_]+)?$/.test(z)){try{new Intl.DateTimeFormat('en-US',{timeZone:z}).format();return z}catch{}}
 return ZONES[clean(p.state).toUpperCase()]||null;
}
function parts(t,zone){return Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(t).map(x=>[x.type,Number(x.value)]));}
function morning(t,zone,days){
 if(!zone)return null;const p=parts(t,zone),target=Date.UTC(p.year,p.month-1,p.day+days,7,35);let utc=target;
 for(let i=0;i<3;i++){const q=parts(utc,zone);utc+=target-Date.UTC(q.year,q.month-1,q.day,q.hour,q.minute,q.second)}
 return iso(utc);
}
function dbClient(){return require('@supabase/supabase-js').createClient(process.env.SUPABASE_URL||process.env.NEXT_PUBLIC_SUPABASE_URL,process.env.SUPABASE_SERVICE_ROLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});}
async function orgId(db){
 const r=await db.from('organizations').select('id').eq('slug','moonshine-capital').eq('status','active').single();
 if(r.error||!r.data?.id)throw Error('organization_unavailable');return r.data.id;
}
function enabled(env=process.env){return env.VERCEL_ENV==='production'&&!!env.RESEND_GIGGLE_EVENTS_API_KEY&&!!env.SUPABASE_SERVICE_ROLE_KEY&&!!(env.SUPABASE_URL||env.NEXT_PUBLIC_SUPABASE_URL);}
async function readCase(row,request=hubspotRequest){
 const dealId=row.request_id.slice(8);
 const [c,d]=await Promise.all([
 request('/crm/v3/objects/contacts/'+row.contact_id+'?properties=email,firstname,state,hs_timezone,hs_email_optout'),
 request('/crm/v3/objects/deals/'+dealId+'?properties=description,dealstage,pipeline&associations=contacts')]);
 const p=c.properties||{},dp=d.properties||{},email=clean(p.email).toLowerCase();
 if(c.archived||d.archived||c.id!==row.contact_id||d.id!==dealId||!validEmail(email)||hash(email)!==row.email_hash||
  dp.pipeline!=='default'||['closedwon','closedlost'].includes(dp.dealstage)||p.hs_email_optout===true||p.hs_email_optout==='true'||
  !(d.associations?.contacts?.results||[]).some(a=>clean(a.id)===row.contact_id))return null;
 const statuses=[...clean(dp.description).matchAll(/^Current status:\s*([^\r\n]+)$/gim)];
 const subjects=[...clean(dp.description).matchAll(/^Original email subject:\s*([^\r\n]+)$/gim)];
 if(clean(statuses.at(-1)?.[1]).toLowerCase()!=='bank connection pending'||!/^Giggle Finance\s*-\s*Bank not connected$/i.test(stripSubject(subjects.at(-1)?.[1])))return null;
 return {email,name:/^[\p{L}\p{M} .'-]{1,60}$/u.test(clean(p.firstname))?clean(p.firstname):'there',zone:zoneFor(p)};
}
async function observeIntake({body,applicant,parsed,context,contact,deal,sheets},options={}){
 const now=options.now??Date.now();if(!enabled(options.env))return {status:'skipped',reason:'disabled'};
 const notice=providerNotice(body,now);if(!notice)return {status:'skipped',reason:'not_fresh_verified_giggle_notice'};
 const email=clean(applicant.email).toLowerCase(),contactId=clean(contact?.contact_id),dealId=clean(deal?.deal_id);
 // Never enroll an unmatched/provider-only new record or an ambiguous case.
 if(!validEmail(email)||!id(contactId)||!id(dealId)||context?.ambiguous||!context?.record_id||
  clean(context?.hubspot_contact_id)!==contactId||clean(context?.hubspot_deal_id)!==dealId||
  sheets?.status!=='synced'||sheets?.mode!=='direct_google_sheets_api'||sheets?.record_id!==context.record_id||
  !['updated','preserved'].includes(deal?.status))return {status:'review',reason:'exact_existing_case_required'};
 const db=options.db||dbClient(),org=await orgId(db),requestId='hubspot:'+dealId;
 const existing=await db.from(TABLE).select('*').eq('organization_id',org).eq('request_id',requestId).maybeSingle();
 if(existing.error)throw Error('ledger_read');
 if(existing.data){
  if(!notice.pending&&notice.at>Date.parse(existing.data.source_at)&&existing.data.state==='pending'){
   const r=await db.from(TABLE).update({state:'stopped',reason:'newer_giggle_provider_notice',updated_at:iso(now)}).eq('organization_id',org).eq('request_id',requestId).eq('state','pending');
   if(r.error)throw Error('ledger_stop');
   return {status:'stopped',request_id:requestId};
  }
  return {status:'preserved',request_id:requestId,reason:'case_already_recorded'};
 }
 if(!notice.pending||parsed.status!=='Bank Connection Pending'||clean(parsed.name).toLowerCase()!==notice.name.toLowerCase())return {status:'skipped',reason:'not_pending'};
 const row={request_id:requestId,organization_id:org,contact_id:contactId,email_hash:hash(email),source_gmail_id:notice.gmailId,source_at:iso(notice.at),due_at:iso(now),verified_at:iso(now)};
 const verified=await readCase(row,options.request||hubspotRequest);
 if(!verified)return {status:'review',reason:'current_case_not_pending'};
 row.zone=verified.zone;row.followup_at=morning(notice.at,row.zone,1);row.final_at=morning(notice.at,row.zone,3);
 const ins=await db.from(TABLE).insert(row);
 if(ins.error?.code==='23505')return {status:'preserved',request_id:requestId,reason:'duplicate_case'};
 if(ins.error)throw Error('ledger_insert');
 return {status:'queued',request_id:requestId,followup_at:row.followup_at,final_at:row.final_at};
}
async function emit(row,recipient,{env=process.env,fetcher=fetch}={}){
 const event=EVENT_NAMES[row.step],payload={request_id:row.request_id};
 if(row.step===0)payload.applicant_first_name=recipient.name;
 const response=await fetcher('https://api.resend.com/events/send',{method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),headers:{Authorization:'Bearer '+env.RESEND_GIGGLE_EVENTS_API_KEY,'Content-Type':'application/json','Idempotency-Key':'E02/'+row.request_id+'/'+row.step},body:JSON.stringify({event,email:recipient.email,payload})});
 const data=await response.json().catch(()=>null);
 if(!response.ok||data?.event!==event||data?.object!=='event')throw Error('resend_event_unconfirmed');
}
async function runDue(options={}){
 const now=options.now??Date.now(),env=options.env||process.env;if(!enabled(env))return {enabled:false,processed:0};
 const db=options.db||dbClient(),org=await orgId(db);
 const due=await db.from(TABLE).select('*').eq('organization_id',org).eq('state','pending').lte('due_at',iso(now)).order('due_at',{ascending:true}).limit(20);
 if(due.error)throw Error('ledger_due_read');
 const counts={enabled:true,processed:0,accepted:0,review:0,stopped:0,awaiting_verification:0};
 async function patch(row,values){const r=await db.from(TABLE).update({...values,updated_at:iso(now)}).eq('organization_id',org).eq('request_id',row.request_id).eq('step',row.step).eq('state','pending');if(r.error)throw Error('ledger_update')}
 for(const row of due.data||[]){
  const deadline=Date.parse(row.due_at)+(row.step===0?20*3600000:10*60000);
  if(row.claimed_at){if(now-Date.parse(row.claimed_at)>120000){await patch(row,{state:'review',reason:'unconfirmed_claim_no_retry'});counts.review++}continue}
  if(now>deadline){await patch(row,{state:'review',reason:'send_window_elapsed'});counts.review++;continue}
  // Later events require targeted current-case review by the existing operator automation.
  if(row.step>0&&(row.verified_step!==row.step||!row.verified_at||now-Date.parse(row.verified_at)>20*60000)){counts.awaiting_verification++;continue}
  const recipient=await readCase(row,options.request||hubspotRequest);
  if(!recipient){await patch(row,{state:'stopped',reason:'case_no_longer_verified_pending'});counts.stopped++;continue}
  const claim=await db.from(TABLE).update({claimed_at:iso(now),updated_at:iso(now)}).eq('organization_id',org).eq('request_id',row.request_id).eq('state','pending').eq('step',row.step).is('claimed_at',null).select('request_id');
  if(claim.error)throw Error('ledger_claim');if(claim.data?.length!==1)continue;
  counts.processed++;
  try{await emit(row,recipient,{env,fetcher:options.fetcher||fetch});}
  catch{await patch(row,{state:'review',reason:'resend_event_unconfirmed_no_automatic_retry'});counts.review++;continue}
  const step=row.step+1,dueAt=step===1?row.followup_at:step===2?row.final_at:null;
  await patch(row,{step,claimed_at:null,last_event_accepted_at:iso(now),due_at:dueAt,state:step===3?'complete':dueAt?'pending':'review',reason:step!==3&&!dueAt?'recipient_timezone_unconfirmed':null});
  counts.accepted++;
  // Log acceptance, never claim delivery. Resend's native run remains authoritative.
  try{await (options.request||hubspotRequest)('/crm/v3/objects/notes',{method:'POST',body:{properties:{hs_timestamp:iso(now),hs_note_body:'E02'+['A','B','C'][row.step]+' native recovery event accepted by Resend. Delivery status: see Resend automation run. Case '+row.request_id+'.'},associations:[{to:{id:row.contact_id},types:[{associationCategory:'HUBSPOT_DEFINED',associationTypeId:202}]},{to:{id:row.request_id.slice(8)},types:[{associationCategory:'HUBSPOT_DEFINED',associationTypeId:214}]}]}})}catch{console.warn('[giggle-recovery] CRM acceptance-note failed')}
 }
 return counts;
}
module.exports={observeIntake,runDue,providerNotice,zoneFor,morning,emit,readCase,enabled,AUTOMATION};
