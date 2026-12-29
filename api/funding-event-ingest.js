'use strict';
const { timingSafeEqual } = require('node:crypto');
const { received } = require('../lib/funding-status-mapping');
const { reconcile } = require('../lib/funding-event-reconciliation');

module.exports = async function ingest(req,res) {
  res.setHeader('Cache-Control','no-store');
  const reply = (code,outcome) => res.status(code).json({ outcome, dispatch:false });
  if (req.method !== 'POST') return reply(405,'method');
  const secret = process.env.FUNDING_EVENT_INGEST_SECRET;
  if (!secret || secret.length < 32) return reply(503,'disabled');
  const expected = Buffer.from('Bearer ' + secret);
  const actual = Buffer.from(String(req.headers?.authorization || ''));
  if (actual.length !== expected.length || !timingSafeEqual(actual,expected)) return reply(401,'unauthorized');
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) return reply(415,'format');
  const event = received(req.body);
  if (!event) return reply(400,'invalid');
  try {
    const db = require('@supabase/supabase-js').createClient(
      process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL,
      process.env.SUPABASE_SERVICE_ROLE_KEY, {auth:{persistSession:false,autoRefreshToken:false}});
    const result = await reconcile(db,event);
    return reply(result.outcome === 'review' ? 409 : 200,result.outcome);
  } catch { return reply(503,'unavailable'); }
};
