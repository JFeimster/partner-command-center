# Cloudflare Email Intake

## Goal

Allow an operator to forward a recent email from their normal mailbox to one Cloudflare-routed address without relying on Gmail labels, Gmail polling, n8n, or HubSpot inbox automation.

## Primary flow

```text
Operator forwards email
  -> intake@YOUR_DOMAIN
  -> Cloudflare Email Routing
  -> workers/email-intake
  -> POST /api/intake-message
  -> classify partner | applicant | unknown
```

### Partner

```text
/api/intake-message
  -> /api/partner-email-ingest
  -> /api/partner-events
  -> Notion Partners + Partner Events
```

Existing partner CRM sync remains available through `/api/partner-sync`.

### Applicant

```text
/api/intake-message
  -> /api/applicant-email-ingest
  -> parse applicant identity + funding facts
  -> HubSpot contact upsert
  -> HubSpot funding deal upsert
  -> Notion Funding Leads upsert
  -> Google Sheets applicant sync webhook
```

Applicant email intake now converges on existing records instead of creating a new record for every forwarded notification:

- HubSpot contacts are resolved by normalized email before create.
- HubSpot funding deals are searched and updated when a matching applicant deal exists; otherwise a deal is created when HubSpot deal access is configured.
- Notion Funding Leads are resolved by applicant email. The same Funding Lead is updated when possible; duplicate-email conflicts are returned for review instead of guessed.
- Google Sheets receives `action: upsert_applicant_notification` with the normalized applicant plus HubSpot and Notion record IDs in the context object.
- Source event/message IDs are retained for replay detection and auditability.

The email parser writes only high-confidence structured fields. Existing lifecycle fields are preserved on later notifications rather than being reset by a routine forwarded email.

#### Acquisition and email provenance

A Tally form submission's explicit \`source\` and \`utm_*\` fields are acquisition evidence, distinct from the transport (\`forwarded_email\`) and intake route (Tally Funding Intake). The existing authenticated Cloudflare worker receipt must have the exact Tally notification subject and verified sender, or the operator's native forward with the matching Tally forwarded header. Read attribution from the original form fields only; absent, conflicting or unusable fields remain unknown. No acquisition category is inferred from provider names, subject keywords or traffic-source properties.

The verified operator preamble containing both the original RFC Message-ID and Source Gmail ID continues to provide the same external replay identity. The original Gmail notification link is built only from that validated Gmail ID; the forward's transport RFC Message-ID is retained separately. A forward Gmail link is omitted unless a distinct, explicitly supplied validated Forward Gmail ID is present. The SMTP worker does not know the Gmail Sent ID by itself. Never use a guessed ID or arbitrary URL from applicant content.

Existing projections preserve this evidence in the HubSpot deal description and Master Applicants notes, without overwriting native traffic-source labels, the sheet event identity columns or current stage. The Notion email audit retains first-touch attribution/provenance across later updates and fills only observed existing UTM properties when blank. The canonical Tally receipt, replay/identity protection and existing automation or dispatch flags remain unchanged.

For the contact timeline, a trusted worker Tally forward with the validated original Gmail ID/RFC Message-ID pair, matching contact and exact original timestamp may create a **contact-only** provenance note. Prefer \`Source Gmail Date: <UTC ISO timestamp>\` in the same trusted preamble (actual Gmail receipt time); otherwise use the timezone-qualified original RFC Date. Do not invent a timezone for a display-only date. The note contains source/UTM and source links, not applicant data or email correspondence, and is never associated with the deal.

The existing direct Master Applicants row is the durable replay guard: verify that the original Gmail link has been stored on the exact linked row before the sole note create attempt. The serialized intake worker plus initial source-event lookup distinguishes a fresh event from a retry; an existing link/event or terminal history never authorizes a second create. Search the contact's notes narrowly by the hashed provenance marker and original Gmail ID, and confirm an exact match (including legacy source notes). HubSpot search can lag, so a missing search result after a recorded source event is review-only, not permission to retry an uncertain POST. Missing verified receipt or link is skipped; uncertain lookup or timestamp does not create a note. A failed/ambiguous create is recorded as a permanent review requirement without retrying the create or modifying the existing deal.
 Historical records require a verified, separate backfill; this implementation does not replay notifications or send applicant email.

#### Verified Tally contact application fields

Only the existing trusted original Tally forward with the validated original Gmail/RFC identity pair and matching explicit Primary email can supply the contact-only application projection. Read the actual form labels; use the existing HubSpot native contact fields for phone, street address, city, state, ZIP, the verified \`dob\` date property, and \`funding_requested\`. Existing contact values are preserved; only returned blank fields or newly created contact fields are populated. Alternate identity conflicts, missing values, malformed dates/localities, and unresolved fields are not guessed. Validate the actual calendar date against the application date without using age to make any underwriting decision.

The requested funding band is set only when the actual response exactly matches an existing option or its equivalent adjacent whole-dollar bracket (e.g., $50,000–$99,999 maps to the existing $50,000–$100,000 band). An incompatible band is not forced into a nearby option; retain the original amount response in the deal description. The verified requested funding type is retained as explicit applicant text in the source note and deal description, not confused with loan purpose, marketing consent, or approval. No additional company, revenue, credit score, social-sync DOB field, traffic-source property or custom schema is created or filled from assumptions. DOB, street address and ZIP are passed to the contact write only, never added to deal/provenance notes, other sinks, responses or logs. The existing Tally raw preview is omitted from downstream payloads, and validation failures are reported without echoing the sensitive values.

#### Lead status and lifecycle defaults

A fresh authenticated original Tally funding submission (verified worker receipt, original notification timestamp no more than 30 days old, validated matching source form email) creates a new HubSpot contact with native Lead Status (`hs_lead_status=NEW`) and Lifecycle Stage (`lifecyclestage=lead`). For an existing matching contact these defaults are filled only into explicitly returned blank properties when the contact has no evidence of outreach, associated deals or partner relationship and does not already have a more advanced/non-new value. Unknown history is preserved. Existing nonblank values are never overwritten, including HubSpot Opportunity/Customer lifecycle stages; HubSpot can promote a contact to Opportunity through deal association. The private-content membership property labeled Status (`hs_content_membership_status`) is not funding status and is never read or written by this intake. Historical reconciliation, other routes and marketing membership/consent behavior remain unchanged.

### Unknown

Unknown messages return:

```json
{
  "ok": true,
  "data": {
    "result": "review_required"
  }
}
```

They are not guessed into the wrong CRM domain.

## Backup workflows

The same endpoint can be called without email infrastructure.

### ChatGPT / GPT Action

Paste the message into ChatGPT and call `routeIntakeMessage` through the Partner Operations Action schema.

### Direct API

```bash
curl -X POST https://partner-command-center-rho.vercel.app/api/intake-message \
  -H "Authorization: Bearer $PARTNER_COMMAND_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "subject": "Forwarded notification",
    "raw_text": "paste the message here"
  }'
```

### Explicit override

When the operator already knows the type:

```json
{
  "type": "partner",
  "raw_text": "..."
}
```

or

```json
{
  "type": "applicant",
  "raw_text": "..."
}
```

## No n8n dependency

The old Funding Applicant OS n8n workflow files remain reference material only. This Cloudflare/Vercel path does not require n8n.

## Environment

Vercel already requires `PARTNER_COMMAND_API_KEY`.

Applicant persistence configuration:

```text
# HubSpot — either legacy name works
HUBSPOT_PRIVATE_APP_TOKEN
# or
HUBSPOT_ACCESS_TOKEN

NOTION_API_KEY
NOTION_FUNDING_LEADS_DB_ID

# Google Sheets — preferred direct mode
# Option A: compact JSON key
GOOGLE_SERVICE_ACCOUNT_KEY
# Option B: split values
GOOGLE_SERVICE_ACCOUNT_EMAIL
GOOGLE_PRIVATE_KEY
GOOGLE_SHEET_ID
GOOGLE_SHEETS_APPLICANT_TAB=Master Applicants

# Google Sheets — optional legacy webhook mode
GOOGLE_SHEETS_SYNC_WEBHOOK_URL
GOOGLE_SHEETS_SYNC_SECRET
```

The direct Google Sheets mode reuses the existing **Master Applicants CRM** workbook and upserts applicants by normalized email / `dedupe_key`. A new spreadsheet or Apps Script receiver is not required when service-account credentials are available. The webhook integration remains supported as a fallback.

If a destination is not configured or rejects a write, the other destinations continue processing. The API response and Vercel runtime log include per-destination status for `hubspot_contact`, `hubspot_deal`, `notion`, and `google_sheets`.

### Runtime observability

Each applicant intake emits one compact production log event:

```text
[applicant-email-ingest] {
  event_id,
  result,
  destinations: {
    hubspot_contact,
    hubspot_deal,
    notion,
    google_sheets
  },
  failed_systems
}
```

The log intentionally excludes applicant name, email, phone, and raw email text. Google Sheets receiver diagnostics are reduced to safe fields such as HTTP status, action/result, row/record ID, and error/message when the receiver provides them.

A public, secret-free configuration health check is available at:

```text
GET /api/intake-health
```

It reports only whether the HubSpot, Notion, and Google Sheets destinations are configured. It never exposes tokens, webhook URLs, or secret values.

When one or more persistence destinations are absent, applicant ingestion returns `accepted_with_gaps` and lists them in `unavailable_systems` instead of reporting a misleading fully-successful result.

Cloudflare Worker secret:

```text
PARTNER_COMMAND_API_KEY
```

Cloudflare Worker variable:

```text
INTAKE_API_BASE_URL=https://partner-command-center-rho.vercel.app
```
