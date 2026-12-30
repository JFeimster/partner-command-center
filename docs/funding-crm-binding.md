# Funding CRM reservation contract

No custom HubSpot properties. Notion is canonical; the service-only binding stores request identity, organization, page, attempt state and native deal ID. One reservation allows one create attempt; uncertain outcomes require manual reconciliation. No automatic retry.

The migration is applied to platform-core. The internal adapter uses the existing contact upsert and one standard deal POST with contact association. The canonical loader requires a unique exact Tally request, matching receipt and consent projection in the configured Notion database. It excludes raw DOB and residential address. The stored dispatch helper defaults to disabled and uses the active Moonshine Capital organization. There is no public route or scheduled worker.

Remaining activation prerequisites: authenticated operator approval persisted and loaded server-side (including request, organization, page and classification); review/reconciliation UI or operator workflow; live dispatch authorization. Never supply approval from untrusted request JSON. No production application replay or live CRM test is required for this batch.

## Operator invocation
The operator action now loads the persisted exact-evidence approval and invokes the private dispatch primitive with enabled=false. The readiness action cannot send to HubSpot, even if a deployment environment flag changes. Live activation requires a separate explicitly authorized code change. The approval loader is passed to the worker for fresh evidence validation. No scheduling or public endpoint is introduced.

## Approval revisions and reconciliation
Approval history is append-only. Only the latest receipt can authorize current evidence. Reapproval requires a fresh operator confirmation and expected revision; the service-only RPC serializes the request and preserves prior receipts. The reconciliation RPC binds only an explicitly reconciliation_required attempt with matching request, organization, page and attempt ID. A creating attempt is never reclaimed based on age; unresolved creating attempts require separate incident investigation and an explicit uncertain-state transition. Live dispatch remains hard-disabled. Apply the additive revision migration before releasing the new UI.

## Live funding-event projection

The authenticated Portal relay emits a minimal projection only after the signed Tally submission has been persisted under its exact canonical Notion request ID. The receiver reuses a resolved lead or creates one internal platform-core lead with the canonical request ID, Notion page ID, contact name/email and receipt-only status. Existing lead statuses, contact and deal associations are preserved. Unique organization/request and event keys converge repeated deliveries. Conflicting identity or prior unresolved binding is review-only. Transient storage/network failures can be retried through the original signed Tally delivery without repeating the applicant receipt. The CRM dispatch primitive remains hard-disabled. No historical replay or lender submissions are performed.