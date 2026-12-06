import type { Metadata } from "next";
import { requirePartnerSession } from "@/lib/auth";
import { getPartnerLinks } from "@/lib/dashboard-data";
import { FilterTable } from "@/components/filter-table";
import { WorkspaceShell } from "@/components/workspace-shell";
import { TrackingLinkForm } from "@/components/tracking-link-form";
import { LinkAssets } from "@/components/link-assets";
import { getProgram } from "@/lib/program-catalog";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Tracking links", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default async function TrackingLinksPage({ searchParams }: { searchParams: Promise<{ created?: string; error?: string; program?: string }> }) {
  const params = await searchParams;
  const programId = params.program && /^[0-9a-f-]{32,36}$/i.test(params.program) ? params.program : null;
  const returnTo = programId ? `/dashboard/links?program=${encodeURIComponent(programId)}` : "/dashboard/links";
  await requirePartnerSession(returnTo);
  const program = programId ? await getProgram(programId).catch(() => null) : null;
  const supabase = await createServerSupabaseClient();
  const { data: destinations, error: catalogError } = await supabase.rpc("partner_link_catalog");
  if (catalogError) throw new Error("Could not load the destination catalog");
  const { items } = await getPartnerLinks();
  const rows = items.map((item) => ({ id: item.id, label: item.label, destinationUrl: item.destinationUrl, clicks: item.clicks, createdAt: item.createdAt?.slice(0, 10) }));
  const initialCampaign = program ? `Program: ${program.name}`.slice(0, 80) : undefined;
  return <WorkspaceShell mode="partner"><div className="workspace-title-row"><div><span className="workspace-kicker">ATTRIBUTION</span><h1>Tracking links</h1><p>Create a personalized link for an approved destination and campaign.</p></div></div>{params.created && <p className="form-notice" role="status">Attributed link saved.</p>}{params.error && <p className="form-notice form-notice--error" role="alert">Link could not be saved. Confirm the destination is available and your partner access is active.</p>}{program && <p className="form-notice" role="status">Preparing an attributed link for <strong>{program.name}</strong>. The campaign label is prefilled; choose an approved Moonshine page as the destination.</p>}<section className="portal-form-section"><div><span className="workspace-kicker">NEW LINK</span><h2>{program ? "Build a program-attributed link" : "Build an attributed destination"}</h2><p>Choose an approved destination. Direct provider referrals require additional verification.</p></div><TrackingLinkForm initialCampaign={initialCampaign} destinations={destinations ?? []} /></section><FilterTable columns={[{ key: "label", label: "Link" }, { key: "destinationUrl", label: "Destination", kind: "url" }, { key: "clicks", label: "Redirect requests" }, { key: "createdAt", label: "Created" }]} rows={rows} searchLabel="Search tracking links" emptyTitle="No tracking links yet" emptyBody="Create a link above or ask an operator to assign one." /><LinkAssets links={items} /><p className="workspace-note">Redirect requests are attributed to the link and campaign; they do not establish conversions or commissions.</p></WorkspaceShell>;
}
