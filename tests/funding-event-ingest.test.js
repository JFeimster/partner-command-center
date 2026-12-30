'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const ingest = require('../api/funding-event-ingest');
const { received } = require('../lib/funding-status-mapping');
const { resolve, reconcile } = require('../lib/funding-event-reconciliation');
const input = {form_id:'w4R2Ad',submission_id:'sample',channel:'portal',
  event_type:'funding.application.received',email:'Example@Example.invalid'};
const event = received(input);
const lead = {id:'a',email:event.email,organization_id:'org'};
test('identity and allowlist',()=>{
  assert.equal(event.id,'tally:w4R2Ad:sample');
  assert.equal(received({...input,form_id:'dWvEqN'}).id,'tally:dWvEqN:sample');
  for (const patch of [{form_id:'other'},{request_id:'fake'},{submission_id:'a:b'},
    {channel:'other'},{event_type:'funded'}]) assert.equal(received({...input,...patch}),null);
});
test('conflicting and weak evidence stays in review',()=>{
  const b = {...lead,id:'b'};
  assert.equal(resolve(event,null,[lead,b]),null);
  assert.equal(resolve(event,null,[{...lead,external_id:event.id},b]),'a');
  assert.equal(resolve(event,null,[{...lead,external_id:'tally:other'}]),null);
  assert.equal(resolve({...event,email:null},null,[lead]),null);
  const binding = {request_id:event.id,state:'bound',hubspot_deal_id:'123'};
  assert.equal(resolve(event,binding,[lead]),null);
  assert.equal(resolve(event,binding,[{...lead,metadata:{hubspot_deal_id:'123'}}]),'a');
  assert.equal(resolve(event,{...binding,state:'creating'},[lead]),null);
});
test('tenant scoped concurrent deliveries converge without CRM writes',async()=>{
  const tables = {organizations:[{id:'org',slug:'moonshine-capital',status:'active'}],
    leads:[lead,{...lead,id:'other',organization_id:'other'}],lead_events:[],funding_crm_bindings:[]};
  const db = {from(table){
    let rows = tables[table];
    return {
      eq(k,v){rows=rows.filter(r=>r[k]===v);return this},
      ilike(k,v){return this.eq(k,v)},
      select(){return this}, single(){return {data:rows[0]}},
      limit(n){return {data:rows.slice(0,n)}},
      insert(r){
        assert.equal(table,'lead_events');
        if(rows.some(x=>x.idempotency_key===r.idempotency_key)) return {error:{code:'23505'}};
        rows.push(r);return {};
      }
    };
  }};
  const result = await Promise.all(['portal','gmail','tally'].map(channel=>reconcile(db,{...event,channel})));
  assert.deepEqual(result.map(x=>x.outcome).sort(),['duplicate','duplicate','received']);
  assert.ok(result.every(x=>x.dispatch===false));
  assert.equal(tables.lead_events.length,1);
  assert.deepEqual(tables.lead_events[0].payload,{request_id:event.id});
  assert.equal((await reconcile(db,event)).outcome,'duplicate');
  assert.equal((await reconcile(db,{...event,email:'other@example.invalid'})).outcome,'review');
});
test('endpoint fails closed before database access',async()=>{
  const old = process.env.FUNDING_EVENT_INGEST_SECRET;
  const res = {setHeader(){},status(n){this.code=n;return this},json(x){assert.equal(x.dispatch,false);return this.code}};
  const req = {method:'POST',headers:{'content-type':'application/json'}};
  try {
    delete process.env.FUNDING_EVENT_INGEST_SECRET;
    assert.equal(await ingest(req,res),503);
    process.env.FUNDING_EVENT_INGEST_SECRET='x'.repeat(32);
    assert.equal(await ingest(req,res),401);
    req.headers.authorization='Bearer '+'x'.repeat(32);
    assert.equal(await ingest(req,res),400);
  } finally {
    if(old===undefined) delete process.env.FUNDING_EVENT_INGEST_SECRET;
    else process.env.FUNDING_EVENT_INGEST_SECRET=old;
  }
});

const pageId = '12345678-1234-1234-1234-123456789abc';
const projected = received({...input,request_id:event.id,projection:{
  notion_page_id:pageId,first_name:'Mary Ann',last_name:'Example'
}});
function projectionDb(existing=[],bindings=[],failEvent=false) {
  const tables = {organizations:[{id:'org',slug:'moonshine-capital',status:'active'}],
    leads:[...existing],funding_crm_bindings:[...bindings],lead_events:[]};
  let next=0, fail=failEvent;
  const value = (row,k) => k.startsWith('metadata->>') ? row.metadata?.[k.slice(11)] : row[k];
  const db={from(table){
    let rows=tables[table];
    return {
      select(){return this},eq(k,v){rows=rows.filter(r=>value(r,k)===v);return this},
      ilike(k,v){rows=rows.filter(r=>String(value(r,k)).toLowerCase()===v);return this},
      single(){return {data:rows[0]}},limit(n){return {data:rows.slice(0,n)}},
      insert(r){
        assert.ok(['leads','lead_events'].includes(table));
        if(table==='lead_events' && fail){fail=false;return {error:{code:'temporary'}}}
        const key=table==='leads'?'external_id':'idempotency_key';
        if(tables[table].some(x=>x.organization_id===r.organization_id && x[key]===r[key])) return {error:{code:'23505'}};
        tables[table].push({...r,id:'generated-'+(++next)});return {};
      }
    };
  }};
  return {db,tables};
}
test('projection requires exact trusted Portal request and valid persisted Notion UUID',()=>{
  assert.equal(projected.projection.notion_page_id,pageId);
  for(const patch of [{request_id:undefined},{request_id:'wrong'},{channel:'gmail'},
    {projection:{notion_page_id:'bad'}},{projection:{notion_page_id:pageId,first_name:42}}])
    assert.equal(received({...input,request_id:event.id,projection:{notion_page_id:pageId},...patch}),null);
});
test('canonical projection creates exactly one internal lead and one receipt on parallel deliveries',async()=>{
  const {db,tables}=projectionDb();
  assert.equal((await reconcile(db,event)).outcome,'review');
  assert.equal(tables.leads.length,0);
  const outcomes=await Promise.all([1,2,3].map(()=>reconcile(db,projected)));
  assert.deepEqual(outcomes.map(x=>x.outcome).sort(),['duplicate','duplicate','received']);
  assert.ok(outcomes.every(x=>x.dispatch===false));
  assert.equal(tables.leads.length,1);assert.equal(tables.lead_events.length,1);
  assert.equal(tables.leads[0].external_id,event.id);
  assert.equal(tables.leads[0].first_name,'Mary Ann');
  assert.equal(tables.leads[0].metadata.notion_page_id,pageId);
  assert.equal((await reconcile(db,{...projected,email:'other@example.invalid'})).outcome,'review');
  assert.equal((await reconcile(db,{...projected,projection:{...projected.projection,notion_page_id:'00000000-1111-2222-3333-444444444444'}})).outcome,'review');
  assert.equal(tables.leads.length,1);
});
test('distinct canonical request may share email; ambiguous legacy or CRM binding cannot create',async()=>{
  const older={id:'older',organization_id:'org',email:event.email,external_id:'tally:w4R2Ad:older',
    metadata:{request_id:'tally:w4R2Ad:older',hubspot_deal_id:'old-deal'}};
  let f=projectionDb([older]);
  assert.equal((await reconcile(f.db,projected)).outcome,'received');assert.equal(f.tables.leads.length,2);
  f=projectionDb([{...lead,id:'legacy-a'},{...lead,id:'legacy-b'}]);
  assert.equal((await reconcile(f.db,projected)).outcome,'review');assert.equal(f.tables.leads.length,2);
  f=projectionDb([], [{organization_id:'org',request_id:event.id,state:'creating'}]);
  assert.equal((await reconcile(f.db,projected)).outcome,'review');assert.equal(f.tables.leads.length,0);
});
test('partial storage failure converges on retry without duplicated lead or event',async()=>{
  const {db,tables}=projectionDb([],[],true);
  await assert.rejects(reconcile(db,projected),/storage/);
  assert.equal(tables.leads.length,1);assert.equal(tables.lead_events.length,0);
  assert.equal((await reconcile(db,projected)).outcome,'received');
  assert.equal((await reconcile(db,projected)).outcome,'duplicate');
  assert.equal(tables.leads.length,1);assert.equal(tables.lead_events.length,1);
});