# E02: native Giggle bank connection recovery

Native workflow: E02A immediately on actual pending bank-connection notice, E02B next morning 07:35 local, E02C day 3 at 07:35 local. Each follow-up requires a case-specific check, not a dashboard polling task. The current provider intake wake creates the targeted due verification tasks for enrolled cases only. The existing Vercel project dispatches only verified due rows from its private service-role-only Supabase ledger; no control-plane secret is in source. Existing receipts key is untouched.

- Original sender, exact pending subject/body, original RFC/Gmail identifiers, original timestamp, signed existing email intake and existing single case identity are required. No retrospective enrollment. Automatic processing begins after release; provider routing alone does not enroll.
- Request ID is hubspot:<existing deal ID>. Unique request prevents repeated sequence enrollment, per-step idempotency prevents duplicate events. No duplicate contacts or deals are created by E02.
- Later verified Giggle notice, case progress, reply, appointment, withdrawal or opt-out stops follow-ups. Missing verified recipient timezone allows initial event but leaves later steps in review. Targeted case review writes verified_step and verified_at at the due time; no event if check absent.
- E02 graph uses native Resend wait-for-event nodes matched to the same request_id. Only Resend sends the actual mail. PCC notes record event acceptance (not delivery); verify real delivery in Resend runs and log exact message association on first real send.
- Existing cron runs only a bounded database query for due queue rows; it does not poll the provider dashboard. No real applicant/test sends were made during deployment.
- Production secret: RESEND_GIGGLE_EVENTS_API_KEY. Ledger schema: funding-giggle-recovery-ledger.sql. Cron uses existing CRON_SECRET. Existing R01/P01/E04, CRM dispatch and other workflows unchanged.
