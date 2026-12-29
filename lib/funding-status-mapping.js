'use strict';
// Intake is evidence of receipt only. Never infer qualification or a deal stage.
function received(input) {
  const { form_id, submission_id, event_type, channel, email, request_id } = input || {};
  if (!['w4R2Ad','dWvEqN'].includes(form_id) ||
      typeof submission_id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(submission_id) ||
      event_type !== 'funding.application.received' ||
      !['tally','portal','gmail','email','notion'].includes(channel)) return null;
  const id = 'tally:' + form_id + ':' + submission_id;
  if (request_id !== undefined && request_id !== id) return null;
  if (email !== undefined && (typeof email !== 'string' || email.length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()))) return null;
  return { id, channel, event_type, email: email?.trim().toLowerCase() || null };
}
module.exports = { received };
