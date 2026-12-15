import { timingSafeEqual } from "node:crypto";

const STUDIO_SLUG = /^p-[0-9a-f]{32}$/;
const text = (v) => typeof v === "string" ? v.trim() : "";

export function authorizeFundingAttributionRead(authorization, secret) {
  if (typeof secret !== "string" || secret.length < 32) return { ok: false, status: 503 };
  if (typeof authorization !== "string" || !authorization.startsWith("Bearer ")) return { ok: false, status: 401 };
  const given = Buffer.from(authorization.slice(7));
  const expected = Buffer.from(secret);
  return { ok: given.length === expected.length && timingSafeEqual(given, expected), status: 401 };
}

export function validStudioSlug(slug) {
  return STUDIO_SLUG.test(text(slug));
}

/** Mirrors current partner_link_catalog() ownership and destination gates. */
export function isApprovedCurrentStudioDestination(revision, destinationId) {
  const registry = revision?.registry?.destinations;
  const policy = revision?.import_summary?.catalog_access_policy?.owned;
  if (!Array.isArray(registry) || !Array.isArray(policy)) return false;
  const d = registry.find((entry) => entry?.id === destinationId);
  const p = policy.find((entry) => entry?.destination_id === destinationId);
  if (!d || !p) return false;
  if (p.audience !== "public" || p.requires_authentication !== false
    || p.owner_approved !== true || p.current_distribution_enabled !== true) return false;
  if (d.status !== "active" || d.visibility !== "public" || d.approved !== true
    || d.verification_status !== "verified" || d.referral_candidate !== false) return false;
  if (typeof d.url !== "string" || !d.url.startsWith("https://")) return false;
  if (d.expires_at && (!Number.isFinite(Date.parse(d.expires_at)) || Date.parse(d.expires_at) <= Date.now())) return false;
  return true;
}

/**
 * Read-only projection. A valid public slug proves registered link ownership,
 * NOT that a particular visitor actually clicked it or consented to contact.
 */
export function projectFundingAttribution({ organization, link, partner, activeAccounts, revision, claimedPartnerId }) {
  if (!organization || organization.slug !== "moonshine-capital" || organization.status !== "active") return { verified: false, reason: "organization_unavailable" };
  if (!link || !validStudioSlug(link.slug) || link.organization_id !== organization.id
    || link.is_active !== true || link.metadata?.studio !== "1") return { verified: false, reason: "link_unavailable" };
  if (!partner || partner.id !== link.partner_id || partner.organization_id !== organization.id
    || partner.status !== "active" || partner.metadata?.fictional === true) return { verified: false, reason: "partner_unavailable" };
  if (!Array.isArray(activeAccounts) || !activeAccounts.some((row) =>
    row.partner_id === partner.id && row.organization_id === organization.id && row.status === "active"
  )) return { verified: false, reason: "partner_account_unavailable" };
  if (!isApprovedCurrentStudioDestination(revision, link.metadata?.destination_id)) return { verified: false, reason: "destination_unapproved" };
  const claim = text(claimedPartnerId);
  if (claim && claim !== partner.id && claim !== partner.partner_code) return { verified: false, reason: "partner_claim_mismatch" };
  return {
    verified: true,
    link_slug: link.slug,
    tracking_link_id: link.id,
    partner_id: partner.id,
    partner_code: text(partner.partner_code) || null,
    destination_id: link.metadata.destination_id,
    verification: "active_studio_link",
    click_verified: false
  };
}
