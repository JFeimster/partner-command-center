# Funding pipeline contract

HubSpot account 6891090, native deals pipeline ID `default`. Board/view display names may change independently: **Funding** is the operating view, not a second pipeline. Native stage IDs are the integration contract. The Ecommerce Pipeline, existing deal assignments, close outcomes, and reporting remain independent and unchanged.

## Stage lifecycle and operator fields

Stages describe the funding case, not underwriting eligibility or the number of providers involved. Skip stages when directly routed provider events provide verified evidence; preserve the original application identity and source. The current stage labels and prior label aliases resolve to the same IDs via `lib/funding-deal-stage.js`.

| Stage | Native ID | Entry evidence / next action | Conditional fields to show |
| --- | --- | --- | --- |
| New Application | `1524762150` | Application received or started; review intake | Deal source, Deal owner |
| Contact & Qualification | `appointmentscheduled` | Outreach or qualification underway; establish need and basic details | Next step, Description |
| Funding Route Identified | `qualifiedtobuy` | At least one plausible funding route identified, not a lender approval | Funding product, Funding provider, Next step |
| Applicant Action Needed | `1524762151` | Verified outstanding information, document or bank connection; record the specific blocker | Next step, Description |
| Submitted / In Review | `1524762152` | Provider submission or review explicitly confirmed, not merely form receipt | Funding provider, Funding product, Next step |
| Offer Received | `presentationscheduled` | Actual positive offer returned; review verified offer details before presentation | Funding provider, Funding product, Amount, Expected commission, Next step |
| Applicant Reviewing Offer | `decisionmakerboughtin` | Actual offer presented to applicant; awaiting decision | Funding provider, Funding product, Amount, Expected commission, Next step |
| Closing / Funding Steps | `contractsent` | Contracts issued or verified final funding steps after the applicant chooses an offer | Close date, Expected commission, Next step |
| Funded | `closedwon` | Funding actually confirmed by provider; reconcile funded principal and commission | Funded principal, Funding provider, Received commission, Commission attribution, Close date |
| Closed Lost | `closedlost` | Entire opportunity closed without funding, not a single provider decline | Closed Lost reason, Close date |

Show conditional fields as operator guidance, not blanket blocking requirements. If native UI and account plan support it, require only Funded principal when manually moving a deal to Funded and Closed Lost reason when manually moving a deal to Closed Lost. Fields listed are intended display concepts; use existing applicable properties, not invented IDs or duplicate custom fields. Native UI prompts do not establish API validation. Do not fabricate amounts, reasons, dates or commission amounts to satisfy a requirement.

## Provider results vs case disposition

- An individual provider's decline, $0 / No Quote, not-qualified response, provider file closure, or not-funded status is a **provider result**. Preserve the existing case stage and next action; capture the result in the existing HubSpot description, Notion email audit projection, and Master Applicants notes. A case-safe result without an existing record may start an open New Application/Received record for review; it is not a closed opportunity.
- A verified positive funded result maps to Funded / Closed Won. Bare negative/question/future wording (e.g. "not funded", "was the client funded?", "once funded") is not confirmation.
- An explicitly closed whole case, or explicit applicant withdrawal of the entire funding request, maps to Closed Lost. Generic withdrawal/decline text from one source is not sufficient. An offer or approval alone does not mean the case is funded.
- Existing terminal case states are not reopened by new provider status emails or automatically rewritten from historical imports. No retrospective stage migration is authorized here; historical questionable dispositions must be reconciled individually if necessary.
- Bank/document/missing-information notices may legitimately move a nonterminal deal to Applicant Action Needed; do not infer eligibility, claim approval, or trigger communications from a stage label alone.

## Integration

- `lib/funding-deal-stage.js`: HubSpot native IDs, current and legacy status aliases, transition guards.
- `lib/funding-status-mapping.js`: explicit case-outcome classifier shared across stage mapping and downstream projections; signed canonical receipt validation is unchanged.
- `lib/email-intake.js`: provider notification parsing and explicit positive funding evidence.
- `lib/hubspot-client.js`, `lib/notion/funding-leads.js`, `lib/google-sheets-sync.js`: existing identity-aware intake projections; preserve stage on matched provider-only outcomes. Sheets direct API path uses existing notes and operational columns; separately hosted legacy webhook receivers are outside this contract.
- `lib/funding-crm-dispatch.js`: private CRM dispatch remains **disabled**; manual review is still unmapped. Do not create a second dispatch path or replay historical applicant data. Existing signed receipt/event relay remains unchanged.
- Applicant emails (including R01/P01, E01–E04 and P04) remain under their existing Portal/Resend/HubSpot workflows. The case stage is a workflow marker; a verified matched case event and actual required fields govern sending.

Source-of-truth validation: targeted tests cover current/legacy stage aliases, provider decline/no quote vs whole-case closure, negative funded phrases, existing terminal preservation, canonical identity and reservation guards. No live applicant submission, CRM record edits, or email sends are part of this contract.
