import "server-only";
import { createClient } from "@supabase/supabase-js";
import {
  authorizeFundingAttributionRead,
  projectFundingAttribution,
  validStudioSlug
} from "@/lib/funding-attribution-read.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = {
  "Cache-Control": "private, no-store",
  "Content-Type": "application/json; charset=utf-8",
  "X-Content-Type-Options": "nosniff",
  Vary: "Authorization"
};
const json = (body: unknown, status: number) => Response.json(body, { status, headers });

/** Server-to-server, read-only verification. Never increments redirect counters. */
export async function POST(request: Request) {
  const auth = authorizeFundingAttributionRead(
    request.headers.get("authorization"),
    process.env.PCC_ATTRIBUTION_READ_TOKEN
  );
  if (!auth.ok) return json({ verified: false, reason: auth.status === 503 ? "not_configured" : "unauthorized" }, auth.status);

  const raw = await request.text();
  if (raw.length > 4096) return json({ verified: false, reason: "request_too_large" }, 413);
  let input: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("invalid");
    input = parsed as Record<string, unknown>;
  } catch {
    return json({ verified: false, reason: "invalid_json" }, 400);
  }

  if (!validStudioSlug(input.tracking_slug)
    || (input.claimed_partner_id !== undefined && (typeof input.claimed_partner_id !== "string"
      || input.claimed_partner_id.length > 120))) return json({ verified: false, reason: "invalid_request" }, 400);

  const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceKey) return json({ verified: false, reason: "not_configured" }, 503);

  try {
    const db = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    });
    const org = await db.from("organizations").select("id,slug,status")
      .eq("slug", "moonshine-capital").eq("status", "active").maybeSingle();
    if (org.error) return json({ verified: false, reason: "lookup_unavailable" }, 503);
    if (!org.data) return json({ verified: false, reason: "organization_unavailable" }, 404);

    const link = await db.from("tracking_links")
      .select("id,slug,organization_id,partner_id,is_active,metadata")
      .eq("organization_id", org.data.id).eq("slug", input.tracking_slug as string).maybeSingle();
    if (link.error) return json({ verified: false, reason: "lookup_unavailable" }, 503);
    if (!link.data) return json({ verified: false, reason: "link_unavailable" }, 404);

    const [partner, accounts, revision] = await Promise.all([
      db.from("partners").select("id,organization_id,status,partner_code,metadata")
        .eq("organization_id", org.data.id).eq("id", link.data.partner_id).maybeSingle(),
      db.from("partner_portal_accounts").select("partner_id,organization_id,status")
        .eq("organization_id", org.data.id).eq("partner_id", link.data.partner_id).eq("status", "active").limit(3),
      db.from("offer_registry_revisions").select("registry,import_summary")
        .eq("organization_id", org.data.id).order("created_at", { ascending: false }).limit(1).maybeSingle()
    ]);
    if (partner.error || accounts.error || revision.error) return json({ verified: false, reason: "lookup_unavailable" }, 503);

    const outcome = projectFundingAttribution({
      organization: org.data,
      link: link.data,
      partner: partner.data,
      activeAccounts: accounts.data || [],
      revision: revision.data,
      claimedPartnerId: input.claimed_partner_id as string | undefined
    });
    return json(outcome, outcome.verified ? 200 : 422);
  } catch {
    return json({ verified: false, reason: "lookup_unavailable" }, 503);
  }
}
