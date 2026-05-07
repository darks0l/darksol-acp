const crypto = require('crypto');

const { saveInboundEvent, listInboundEvents: listStoredInboundEvents } = require('./agentcomms-store');

function normalizePhone(value) {
  const s = String(value || '').trim();
  if (!s) return null;
  if (s.startsWith('+')) return s.replace(/[^+\d]/g, '');
  const digits = s.replace(/\D/g, '');
  return digits ? `+${digits}` : null;
}

function safeString(value, max = 4000) {
  if (value === undefined || value === null) return '';
  return String(value).slice(0, max);
}

function timingSafeEqualString(a, b) {
  const left = Buffer.from(String(a || ''));
  const right = Buffer.from(String(b || ''));
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function getWebhookSecret() {
  return process.env.TELNYX_WEBHOOK_SECRET || process.env.AGENTCOMMS_WEBHOOK_SECRET || '';
}

function verifySharedSecret(req) {
  const secret = getWebhookSecret();
  if (!secret) return { ok: true, mode: 'unsigned_no_secret_configured' };

  const header = req.headers['x-agentcomms-webhook-secret'] || req.headers['x-darksol-webhook-secret'] || req.query?.secret;
  if (!header) return { ok: false, reason: 'missing_webhook_secret' };
  if (!timingSafeEqualString(header, secret)) return { ok: false, reason: 'bad_webhook_secret' };
  return { ok: true, mode: 'shared_secret' };
}

function parseTelnyxSmsEvent(body) {
  const data = body?.data || body;
  const payload = data?.payload || data;
  const eventType = data?.event_type || body?.event_type || 'unknown';

  const toRaw = Array.isArray(payload?.to) ? payload.to[0] : payload?.to;
  const fromRaw = payload?.from;
  const to = normalizePhone(toRaw?.phone_number || toRaw || payload?.to_number || payload?.to);
  const from = normalizePhone(fromRaw?.phone_number || fromRaw || payload?.from_number || payload?.from);

  return {
    id: data?.id || payload?.id || crypto.randomUUID(),
    provider: 'telnyx',
    eventType,
    messageId: payload?.id || payload?.message_id || null,
    direction: payload?.direction || null,
    from,
    to,
    text: safeString(payload?.text || payload?.body || payload?.message || ''),
    media: payload?.media || payload?.media_urls || [],
    receivedAt: payload?.received_at || payload?.created_at || data?.occurred_at || new Date().toISOString(),
    raw: body,
  };
}

async function persistInboundEvent(event) {
  return saveInboundEvent(event);
}

async function listInboundEvents({ phoneNumber, limit = 20 } = {}) {
  return listStoredInboundEvents({ phoneNumber, limit });
}

async function handleTelnyxWebhook(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed', message: 'Use POST' });

  const verification = verifySharedSecret(req);
  if (!verification.ok) return res.status(401).json({ error: 'webhook_unauthorized', reason: verification.reason });

  const event = parseTelnyxSmsEvent(req.body || {});
  const store = await persistInboundEvent(event);

  console.log(JSON.stringify({
    event: 'AGENTCOMMS_TELNYX_WEBHOOK_RECEIVED',
    eventType: event.eventType,
    messageId: event.messageId,
    from: event.from ? `${event.from.slice(0, 3)}***${event.from.slice(-2)}` : null,
    to: event.to ? `${event.to.slice(0, 3)}***${event.to.slice(-2)}` : null,
    stored: store.stored,
    backend: store.backend,
    durable: store.durable,
    timestamp: new Date().toISOString(),
  }));

  return res.status(200).json({ ok: true, service: 'darksol-agentcomms', provider: 'telnyx', eventId: event.id, stored: store });
}

module.exports = {
  handleTelnyxWebhook,
  listInboundEvents,
  parseTelnyxSmsEvent,
};
