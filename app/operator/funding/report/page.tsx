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
 try{
  const [source,links,bindings]=await Promise.all([
   listCanonicalFundingReportPages(),
   db.from("tracking_links").select("id,partner_id,campaign",{count:"exact"}).eq("organization_id",session.organizationId).limit(1000),
   db.from("funding_crm_bindings").select("request_id,notion_page_id,state,hubspot_deal_id",{count:"exact"}).eq("organization_id",session.organizationId).limit(1000)
  ]);
  if(source.complete&&!links.error&&!bindings.error&&links.count===links.data?.length&&bindings.count===bindings.data?.length)
   report=summarizeFundingAttribution(source.pages,links.data||[],bindings.data||[],source.databaseId);
 }catch{/* Report unavailable, not zero. */}
 return <WorkspaceShell mode="operator"><div className="workspace-title-row"><div><span className="workspace-kicker">FUNDING / REPORTING</span><h1>Funding attribution</h1><p>Canonical requests, current operational outcomes and registered partner links. All-time records.</p></div><Link href="/operator/funding" className="table-action">Funding review</Link></div>
 {!report?<p className="form-notice form-notice--error">Report unavailable or source coverage incomplete. No zero counts inferred.</p>:<>
 <div className="metric-strip metric-strip--four">{[["Requests",report.totals.requests],["Quote requests",report.totals.quotes],["Full applications",report.totals.applications],["Funded status",report.totals.funded],["Verified link ownership",report.totals.verified],["Unverified",report.totals.unverified],["Unmatched verified",report.totals.unmatchedVerified],["CRM bound",report.totals.crmBound]].map(([label,value])=><div className="metric-strip__item" key={label}><span className="metric-strip__label">{label}</span><strong className="metric-strip__value">{value}</strong></div>)}</div>
 <section className="workspace-section"><h2>Partner and registered campaign</h2><div style={{overflowX:"auto"}}><table><thead><tr>{["Attribution","Partner ID","Registered campaign","Requests","Quotes","Applications","CRM bound","Funded"].map(h=><th key={h} scope="col">{h}</th>)}</tr></thead><tbody>{report.groups.map((g,i)=><tr key={i}><td>{g.category.replaceAll("_"," ")}</td><td>{g.partnerId||"—"}</td><td>{g.campaign||"—"}</td><td>{g.requests}</td><td>{g.quotes}</td><td>{g.applications}</td><td>{g.crmBound}</td><td>{g.funded}</td></tr>)}</tbody></table></div><p className="workspace-note">Excluded: {report.totals.duplicateRequests} ambiguous request IDs and {report.totals.invalidPages} invalid receipt pages. Funded is current Notion Review Status, not independently verified disbursement. Separate quote and full application IDs count separately.</p></section></>}
 <section className="workspace-section"><h2>Redirect traffic</h2><p>Unavailable — no durable production redirect measurement has been connected. Verified link ownership is not a click or unique visitor. No conversion rate calculated.</p></section></WorkspaceShell>;
}
