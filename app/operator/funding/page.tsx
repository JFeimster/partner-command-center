import type {Metadata} from "next";
import {WorkspaceShell} from "@/components/workspace-shell";
import {fundingOperatorContext} from "@/lib/funding-operator-context";
import {fundingOperatorAction} from "@/lib/funding-operator-actions";
import {loadCanonicalFundingRequest,eligible,approvalState,evidenceHash} from "@/lib/funding-crm-operator";
export const metadata:Metadata={title:"Funding CRM review",robots:{index:false,follow:false}};
export const dynamic="force-dynamic";
export default async function FundingOperatorPage({searchParams}:{searchParams:Promise<{request_id?:string;result?:string}>}){
 const {db,session}=await fundingOperatorContext();
 const q=await searchParams;
 const id=typeof q.request_id==="string"?q.request_id:"";
 const {data:bindings,error}=await db.from("funding_crm_bindings").select("request_id,state,hubspot_deal_id,updated_at").eq("organization_id",session.organizationId).order("updated_at",{ascending:false}).limit(50);
 const r=id?await loadCanonicalFundingRequest(id,session.organizationId):null;
 const state=r?await approvalState(db,r):null;
 const approval=state?.approval;
 const currentResult=r?await db.from("funding_crm_bindings").select("state,hubspot_deal_id").eq("organization_id",session.organizationId).eq("request_id",id).maybeSingle():null;
 const current=currentResult?.data;
 return <WorkspaceShell mode="operator"><div className="workspace-title-row"><div><span className="workspace-kicker">FUNDING / CRM</span><h1>Funding review</h1><p>Review canonical requests, record approval and reconcile existing HubSpot deals.</p></div><span className="status-label">Dispatch disabled</span></div>
 {q.result && <p role="status" className="form-notice">{q.result.replaceAll("_"," ")}</p>}
 <section className="workspace-section"><h2>Find funding request</h2><form method="get" className="detail-actions"><label htmlFor="request_id">Canonical request ID</label><input id="request_id" name="request_id" className="search-field" defaultValue={id} required placeholder="tally:w4R2Ad:submission-id"/><button className="table-action">Review request</button></form>
 {id&&!r&&<p>Request unavailable or missing matching consent receipt.</p>}
 {r&&<><dl className="detail-list"><div><dt>Applicant</dt><dd>{r.applicant.name}</dd></div><div><dt>Email</dt><dd>{r.applicant.email}</dd></div><div><dt>Funding</dt><dd>{r.classification} · {r.applicant.desired_funding_amount}</dd></div><div><dt>Consent</dt><dd>{r.consent.status}</dd></div><div><dt>Approval</dt><dd>{approval?"Recorded":state?.stale?"Changed evidence — reapproval required":"Not approved"}</dd></div></dl>
 {eligible(r)&&!approval&&<form action={fundingOperatorAction} className="detail-actions"><input type="hidden" name="request_id" value={id}/><input type="hidden" name="evidence_hash" value={evidenceHash(r)}/><input type="hidden" name="operation" value="approve"/><input type="hidden" name="approval_revision" value={state?.revision??0}/><label><input type="checkbox" name="confirm" required/> I reviewed the classification and consent for this request.</label><button className="table-action">{state?.stale?"Record new approval":"Record approval"}</button></form>}
 {approval&&!current&&!currentResult?.error&&<form action={fundingOperatorAction} className="detail-actions"><input type="hidden" name="request_id" value={id}/><input type="hidden" name="evidence_hash" value={evidenceHash(r)}/><input type="hidden" name="operation" value="dispatch"/><label><input type="checkbox" name="confirm" required/> Check approved dispatch readiness (no CRM writes).</label><button className="table-action">Check dispatch readiness</button></form>}
 {current?.state==="creating"&&<p className="workspace-note">Creation attempt unresolved. Reconciliation is blocked until the attempt is explicitly marked uncertain. Never retry creation.</p>}
 {current?.state==="reconciliation_required"&&!current.hubspot_deal_id&&<form action={fundingOperatorAction} className="detail-actions"><input type="hidden" name="request_id" value={id}/><input type="hidden" name="evidence_hash" value={evidenceHash(r)}/><input type="hidden" name="operation" value="reconcile"/><label>Existing HubSpot deal ID <input name="deal_id" className="search-field" required pattern="[0-9]+"/></label><label><input type="checkbox" name="confirm" required/> Confirm this is the existing deal; never create a replacement.</label><button className="table-action">Reconcile binding</button></form>}</>}
 </section><section className="workspace-section"><h2>Recent binding activity</h2>{error?<p>Binding list unavailable.</p>:bindings?.length?bindings.map(b=><div key={b.request_id} className="detail-actions"><a href={"/operator/funding?request_id="+encodeURIComponent(b.request_id)}>{b.request_id}</a><span>{b.state} {b.hubspot_deal_id||""}</span></div>):<p>No funding CRM bindings yet.</p>}</section><p className="workspace-note">Approval is internal only. Reconciliation reads an existing HubSpot deal and binds its native ID; it does not create or edit CRM records. No live dispatch is enabled.</p></WorkspaceShell>;
}
