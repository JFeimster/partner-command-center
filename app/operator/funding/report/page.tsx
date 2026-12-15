import type {Metadata} from "next";
import Link from "next/link";
import {WorkspaceShell} from "@/components/workspace-shell";
import {fundingOperatorContext} from "@/lib/funding-operator-context";
import {listCanonicalFundingReportPages} from "@/lib/notion/funding-leads";
import {summarizeFundingAttribution,type FundingReport} from "@/lib/funding-attribution-report";
export const metadata:Metadata={title:"Funding attribution report",robots:{index:false,follow:false}};
export const dynamic="force-dynamic";
export default async function FundingReportPage(){
 const {db,session}=await fundingOperatorContext();
 let report:FundingReport|null=null;
 const partnerNames=new Map<string,string>();
 try{
  const [source,links,bindings]=await Promise.all([
   listCanonicalFundingReportPages(),
   db.from("tracking_links").select("id,partner_id,campaign,metadata",{count:"exact"}).eq("organization_id",session.organizationId).limit(1000),
   db.from("funding_crm_bindings").select("request_id,notion_page_id,state,hubspot_deal_id",{count:"exact"}).eq("organization_id",session.organizationId).limit(1000)
  ]);
  if(source.complete&&!links.error&&!bindings.error&&links.count===links.data?.length&&bindings.count===bindings.data?.length)
   report=summarizeFundingAttribution(source.pages,links.data||[],bindings.data||[],source.databaseId);
  if(report){
   const ids=[...new Set([...report.groups,...report.redirects.groups].map(g=>g.partnerId).filter((id):id is string=>Boolean(id)))];
   for(let i=0;i<ids.length;i+=100){
    const names=await db.from("partners").select("id,name").eq("organization_id",session.organizationId).in("id",ids.slice(i,i+100));
    if(!names.error)for(const p of names.data||[])if(p.name)partnerNames.set(p.id,p.name);
   }
  }
 }catch{/* Report unavailable, not zero. Names are optional. */}
 const partnerLabel=(id:string|null)=>id?<>{partnerNames.get(id)||"Name unavailable"}<small style={{display:"block",overflowWrap:"anywhere"}}>{id}</small></>:"—";
 return <WorkspaceShell mode="operator"><div className="workspace-title-row"><div><span className="workspace-kicker">FUNDING / REPORTING</span><h1>Funding attribution</h1><p>Canonical requests, current operational outcomes and registered partner links. All-time records.</p></div><Link href="/operator/funding" className="table-action">Funding review</Link></div>
 {!report?<p className="form-notice form-notice--error">Report unavailable or source coverage incomplete. No zero counts inferred.</p>:<>
 <div className="metric-strip metric-strip--four">{[["Requests",report.totals.requests],["Quote requests",report.totals.quotes],["Full applications",report.totals.applications],["Funded status",report.totals.funded],["Verified link ownership",report.totals.verified],["Unverified",report.totals.unverified],["Unmatched verified",report.totals.unmatchedVerified],["CRM bound",report.totals.crmBound]].map(([label,value])=><div className="metric-strip__item" key={label}><span className="metric-strip__label">{label}</span><strong className="metric-strip__value">{value}</strong></div>)}</div>
 <section className="workspace-section"><h2>Partner and registered campaign</h2><div style={{overflowX:"auto"}}><table><thead><tr>{["Attribution","Partner / ID","Registered campaign","Requests","Quotes","Applications","CRM bound","Funded"].map(h=><th key={h} scope="col">{h}</th>)}</tr></thead><tbody>{report.groups.map((g,i)=><tr key={i}><td>{g.category.replaceAll("_"," ")}</td><td>{partnerLabel(g.partnerId)}</td><td>{g.campaign||"—"}</td><td>{g.requests}</td><td>{g.quotes}</td><td>{g.applications}</td><td>{g.crmBound}</td><td>{g.funded}</td></tr>)}</tbody></table></div><p className="workspace-note">Excluded: {report.totals.duplicateRequests} ambiguous request IDs and {report.totals.invalidPages} invalid receipt pages. Funded is current Notion Review Status, not independently verified disbursement. Separate quote and full application IDs count separately.</p></section></>}
 <section className="workspace-section"><h2>Funding widget redirect requests</h2>{report?<><p><strong>{report.redirects.recordedRequests??"Unavailable"}</strong> recorded resolver requests across {report.redirects.recordedLinks} of {report.redirects.registeredLinks} registered widget links.</p><div style={{overflowX:"auto"}}><table><thead><tr><th scope="col">Partner / ID</th><th scope="col">Registered campaign</th><th scope="col">Links with counters</th><th scope="col">Recorded requests</th></tr></thead><tbody>{report.redirects.groups.map((g,i)=><tr key={i}><td>{partnerLabel(g.partnerId)}</td><td>{g.campaign||"—"}</td><td>{g.recordedLinks} / {g.registeredLinks}</td><td>{g.recordedRequests??"Unavailable"}</td></tr>)}</tbody></table></div></>:<p>Unavailable — source coverage incomplete.</p>}<p className="workspace-note">Existing studio resolver counters are cumulative for registered funding-widget links, including inactive links. Counts may include bots, repeated requests and tests; they are not unique visitors or proof of a completed redirect. Missing or malformed counters are not counted as zero. Direct widget visits are outside this metric. No conversion rate calculated.</p></section></WorkspaceShell>;
}
