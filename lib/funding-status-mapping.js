'use strict';
// Intake is evidence of receipt only. Never infer qualification or a deal stage.
function received(input) {
  const { form_id, submission_id, event_type, channel, email, request_id, projection } = input || {};
  if (!['w4R2Ad','dWvEqN'].includes(form_id) ||
      typeof submission_id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(submission_id) ||
      event_type !== 'funding.application.received' ||
      !['tally','portal','gmail','email','notion'].includes(channel)) return null;
  const id = 'tally:' + form_id + ':' + submission_id;
  if (request_id !== undefined && request_id !== id) return null;
  if (email !== undefined && (typeof email !== 'string' || email.length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()))) return null;
  // Only the signed Portal receipt path can authorize a minimal lead projection.
  // Other authenticated event producers retain their existing reconciliation-only behavior.
  if (projection !== undefined &&
      (channel !== 'portal' || request_id !== id || !projection ||
       typeof projection !== 'object' || Array.isArray(projection) ||
       typeof projection.notion_page_id !== 'string' ||
       !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(projection.notion_page_id) ||
       [projection.first_name,projection.last_name].some(v => v !== undefined && (typeof v !== 'string' || v.length > 100)))) return null;
  return { id, channel, event_type, email: email?.trim().toLowerCase() || null,
    projection: projection ? {notion_page_id:projection.notion_page_id.toLowerCase(),
      first_name:projection.first_name?.trim() || null,last_name:projection.last_name?.trim() || null} : null };
}
module.exports = { received };
