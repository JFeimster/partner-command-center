import test from "node:test";
import assert from "node:assert/strict";
import { authorizeFundingAttributionRead, isApprovedCurrentStudioDestination, projectFundingAttribution, validStudioSlug } from "../lib/funding-attribution-read.mjs";

const token = "fixture-only-secret-1234567890-1234567890";
const slug = "p-" + "a".repeat(32);
const org = { id: "org-1", slug: "moonshine-capital", status: "active" };
const link = { id: "link-1", slug, partner_id: "partner-1", organization_id: "org-1", is_active: true, metadata: { studio: "1", destination_id: "funding-any-reason" } };
const partner = { id: "partner-1", organization_id: "org-1", partner_code: "PARTNER1", status: "active", metadata: {} };
const accounts = [{ partner_id: "partner-1", organization_id: "org-1", status: "active" }];
const revision = {
  registry: { destinations: [{
    id: "funding-any-reason", status: "active", visibility: "public", approved: true,
    verification_status: "verified", referral_candidate: false, url: "https://funding-any-reason.vercel.app/"
  }] },
  import_summary: { catalog_access_policy: { owned: [{
    destination_id: "funding-any-reason", audience: "public", requires_authentication: false,
    owner_approved: true, current_distribution_enabled: true
  }] } }
};
const args = { organization: org, link, partner, activeAccounts: accounts, revision };

test("fail closed without configured shared bearer and accept only valid studio slug", () => {
  assert.equal(authorizeFundingAttributionRead(null, token).ok, false);
  assert.equal(authorizeFundingAttributionRead("Bearer " + token + "bad", token).ok, false);
  assert.equal(authorizeFundingAttributionRead("Bearer " + token, token).ok, true);
  assert.equal(authorizeFundingAttributionRead("Bearer " + token, "short").status, 503);
  assert.equal(validStudioSlug(slug), true);
  assert.equal(validStudioSlug("ref-raw"), false);
});

test("verifies active approved ownership but does not claim an actual click", () => {
  const result = projectFundingAttribution({ ...args, claimedPartnerId: "PARTNER1" });
  assert.equal(result.verified, true);
  assert.equal(result.partner_id, "partner-1");
  assert.equal(result.tracking_link_id, "link-1");
  assert.equal(result.click_verified, false);
  assert.equal("partner_email" in result, false);
});

test("rejects inactive and mismatched partner records and cross-org links", () => {
  assert.equal(projectFundingAttribution({ ...args, link: { ...link, organization_id: "other" } }).verified, false);
  assert.equal(projectFundingAttribution({ ...args, partner: { ...partner, status: "inactive" } }).verified, false);
  assert.equal(projectFundingAttribution({ ...args, activeAccounts: [] }).verified, false);
  assert.equal(projectFundingAttribution({ ...args, claimedPartnerId: "SOMEONE-ELSE" }).reason, "partner_claim_mismatch");
});

test("rechecks current registry approval, not historical link creation", () => {
  assert.equal(isApprovedCurrentStudioDestination(revision, "funding-any-reason"), true);
  assert.equal(isApprovedCurrentStudioDestination(revision, "unregistered"), false);
  const disabled = structuredClone(revision);
  disabled.import_summary.catalog_access_policy.owned[0].current_distribution_enabled = false;
  assert.equal(projectFundingAttribution({ ...args, revision: disabled }).reason, "destination_unapproved");
  const obsolete = structuredClone(revision);
  obsolete.registry.destinations[0].verification_status = "stale";
  assert.equal(projectFundingAttribution({ ...args, revision: obsolete }).verified, false);
});
