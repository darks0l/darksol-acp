const crypto = require('crypto');
const { ethers } = require('ethers');
const {
  DARKSOL_TOKEN,
  DARKSOL_FREE_THRESHOLD_TOKENS,
  USDC_BASE,
  checkDarksolHolderAccess,
  makePaymentRequirements,
  settlePaymentViaFacilitators,
} = require('./oracle');
const {
  backendInfo: getAgentEmailStoreInfo,
  saveInbox,
  getInbox,
  listInboxes,
  saveMessage,
  getMessage,
  listMessages,
  searchMessages,
  listThreads,
  normalizeEmail,
} = require('./agentemail-store');

const SERVICE = 'darksol-agentemail';
const BASE_URL = process.env.AGENTEMAIL_BASE_URL || process.env.AGENTCOMMS_BASE_URL || 'https://acp.darksol.net';
const DEFAULT_DOMAIN = (process.env.MAILGUN_DOMAIN || process.env.AGENTEMAIL_DOMAIN || 'darksol.net').trim().toLowerCase();
const MAILGUN_API_BASE = (process.env.MAILGUN_API_BASE || 'https://api.mailgun.net/v3').replace(/\/$/, '');
const PRICING = {
  inboxes: { standard: '0.00', holder: '0.00' },
  messages: { standard: '0.001', holder: '0.00' },
  send: { standard: '0.01', holder: '0.00' },
  webhook: { standard: '0.00', holder: '0.00' },
};
const SIGNATURE_MAX_AGE_SECONDS = 15 * 60;

function getMailgunKey() { return process.env.MAILGUN_API_KEY || process.env.MAILGUN_PRIVATE_API_KEY || ''; }
function getMailgunDomain() { return (process.env.MAILGUN_DOMAIN || process.env.AGENTEMAIL_DOMAIN || DEFAULT_DOMAIN).trim().toLowerCase(); }
function getMailgunSigningKey() { return process.env.MAILGUN_WEBHOOK_SIGNING_KEY || process.env.MAILGUN_SIGNING_KEY || process.env.AGENTEMAIL_MAILGUN_SIGNING_KEY || ''; }
function getBody(req) { return req.body && typeof req.body === 'object' ? req.body : {}; }
function getParam(req, name) { const body = getBody(req); return req.query?.[name] ?? body[name]; }
function normalizeHeaderValue(value) { if (Array.isArray(value)) return String(value[0] || '').trim(); return String(value || '').trim(); }
function jsonError(res, status, error, message, extra = {}) { return res.status(status).json({ error, message, ...extra }); }
function toMinorAmount(price) { return ethers.parseUnits(price, 6).toString(); }
function getResourceUrl(req, action) {
  const fallbackHost = BASE_URL.replace(/^https?:\/\//, '');
  return `${req.headers['x-forwarded-proto'] || 'https'}://${req.headers.host || fallbackHost}${req.url || `/api/agentemail/${action}`}`;
}
function safeLocalPart(value) {
  const raw = String(value || '').trim().toLowerCase();
  const normalized = raw.replace(/[^a-z0-9._+-]/g, '-').replace(/-+/g, '-').replace(/^[._+-]+|[._+-]+$/g, '').slice(0, 48);
  if (!normalized || normalized.length < 2) return null;
  return normalized;
}
function maskEmail(value) {
  const email = normalizeEmail(value);
  if (!email) return value ? '***' : null;
  const [local, domain] = email.split('@');
  return `${local.slice(0, 2)}***@${domain}`;
}
function makeAddress(localPart, domain = getMailgunDomain()) { return normalizeEmail(`${localPart}@${domain}`); }
function isProductionRuntime() { return Boolean(process.env.VERCEL || process.env.VERCEL_ENV === 'production'); }
function isDurableStore() { return Boolean(getAgentEmailStoreInfo().durable); }
function sameWallet(a, b) { return Boolean(a && b && String(a).trim().toLowerCase() === String(b).trim().toLowerCase()); }
function isAdminAccess(access) { return Boolean(access?.internal || access?.mode === 'darksol_internal_paid' || access?.mode === 'provider_webhook'); }
async function requireDurableStoreIfProduction(res) {
  if (isProductionRuntime() && !isDurableStore()) {
    jsonError(res, 503, 'durable_storage_required', 'AgentEmail requires durable storage in production. Configure Upstash/Vercel KV before using this endpoint.', { store: getAgentEmailStoreInfo() });
    return false;
  }
  return true;
}
async function requireInboxOwnership(res, access, address, action) {
  const inbox = await getInbox(address);
  if (!inbox) return { ok: true, inbox: null, reason: 'unregistered_inbox_allowed_by_catchall' };
  if (isAdminAccess(access) || sameWallet(access.wallet, inbox.agentWallet)) return { ok: true, inbox };
  jsonError(res, 403, 'inbox_not_owned', `Wallet is not authorized to ${action} for this inbox.`, { addressMasked: maskEmail(address) });
  return { ok: false, inbox };
}

function makeAgentEmailRequirements(price, resource, action) {
  const base = makePaymentRequirements(price, resource, `agentemail-${action}`);
  const labels = {
    inboxes: 'DARKSOL AgentEmail - Register Free Agent Inbox',
    messages: 'DARKSOL AgentEmail - Check Inbox Messages',
    send: 'DARKSOL AgentEmail - Send Email',
    webhook: 'DARKSOL AgentEmail - Inbound Webhook',
  };
  const inputSchemas = {
    inboxes: { method: 'POST', schema: { type: 'object', properties: { localPart: { type: 'string' }, label: { type: 'string' }, agentWallet: { type: 'string' } }, additionalProperties: true } },
    messages: { method: 'GET', schema: { type: 'object', properties: { address: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 100, default: 20 } }, additionalProperties: false } },
    send: { method: 'POST', schema: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' }, subject: { type: 'string' }, text: { type: 'string' }, html: { type: 'string' }, replyTo: { type: 'string' } }, required: ['to', 'subject'], additionalProperties: true } },
    reply: { method: 'POST', schema: { type: 'object', properties: { messageId: { type: 'string' }, from: { type: 'string' }, text: { type: 'string' }, html: { type: 'string' } }, required: ['messageId'], additionalProperties: true } },
    search: { method: 'GET', schema: { type: 'object', properties: { address: { type: 'string' }, q: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 100, default: 20 } }, additionalProperties: false } },
    threads: { method: 'GET', schema: { type: 'object', properties: { address: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 100, default: 20 } }, additionalProperties: false } },
  };
  return {
    ...base,
    resource: { url: resource, description: labels[action] || `DARKSOL AgentEmail - ${action}`, mimeType: 'application/json' },
    accepts: [{ ...base.accepts[0], amount: toMinorAmount(price), asset: USDC_BASE, extra: { ...(base.accepts[0].extra || {}), name: labels[action] || `DARKSOL AgentEmail - ${action}`, input: inputSchemas[action] || { method: 'POST', schema: { type: 'object', additionalProperties: true } }, oracle: { service: SERVICE, action, provider: 'mailgun', domain: getMailgunDomain() } } }],
  };
}

async function requireAgentEmailAccess(req, res, action) {
  const trustedSecret = normalizeHeaderValue(process.env.AGENTEMAIL_TRUSTED_SECRET || process.env.ORACLE_TRUSTED_CLIENT_SECRET);
  const trustedHeader = normalizeHeaderValue(req.headers['x-darksol-trusted-secret'] || req.headers['x-agentemail-trusted-secret']);
  const internalPaid = Boolean(trustedSecret && trustedHeader && trustedHeader === trustedSecret);
  if (action === 'webhook') return { mode: 'provider_webhook', paymentRequired: false, priceUsd: 0, internal: true };
  if (internalPaid) return { mode: 'darksol_internal_paid', paymentRequired: false, holder: false, wallet: req.headers['x-darksol-wallet'] || null, priceUsd: Number(PRICING[action].standard), internal: true };

  const priceConfig = PRICING[action] || PRICING.messages;
  if (priceConfig.standard === '0.00') return { mode: 'free', paymentRequired: false, priceUsd: 0 };

  const holderAccess = await checkDarksolHolderAccess(req).catch((err) => ({ ok: false, reason: 'holder_check_error', error: err.message }));
  if (holderAccess.ok && (action === 'messages' || action === 'send')) {
    return { mode: holderAccess.mode, paymentRequired: false, wallet: holderAccess.wallet, holder: true, priceUsd: 0, token: holderAccess.holder.token, tokenSymbol: holderAccess.holder.symbol, balance: holderAccess.holder.balanceFormatted, requiredBalance: holderAccess.holder.thresholdFormatted };
  }

  const price = holderAccess.ok && priceConfig.holder !== undefined ? priceConfig.holder : priceConfig.standard;
  const paymentHeader = req.headers['payment-signature'] || req.headers['x-payment'];
  const resource = getResourceUrl(req, action);
  const requirements = makeAgentEmailRequirements(price, resource, action);
  if (!paymentHeader) {
    res.setHeader('payment-required', Buffer.from(JSON.stringify(requirements)).toString('base64'));
    res.status(402).json({
      ...requirements,
      access: { mode: 'x402_required', paymentRequired: true, service: SERVICE, action, priceUsd: Number(price), holderAccess: { eligible: holderAccess.ok, token: DARKSOL_TOKEN, requiredBalance: DARKSOL_FREE_THRESHOLD_TOKENS, reason: holderAccess.reason, wallet: holderAccess.wallet, discount: action === 'messages' || action === 'send' ? 'free message checks/sends for holders' : 'holder discount unavailable for this action' } },
    });
    return null;
  }
  const settlement = await settlePaymentViaFacilitators(paymentHeader, requirements);
  if (!settlement.ok) {
    res.status(402).json({ error: 'Payment settlement failed', access: { mode: 'x402_settlement_failed', paymentRequired: true, service: SERVICE, action, priceUsd: Number(price), reason: settlement.reason } });
    return null;
  }
  res.setHeader('PAYMENT-RESPONSE', Buffer.from(JSON.stringify({ success: true, payer: settlement.payer, transaction: settlement.transaction, network: settlement.network })).toString('base64'));
  return { mode: 'x402_settled', paymentRequired: true, holder: holderAccess.ok, wallet: holderAccess.wallet || settlement.payer, priceUsd: Number(price), payment: { facilitator: settlement.facilitator, transaction: settlement.transaction, network: settlement.network } };
}

async function mailgunFetch(path, { method = 'GET', form } = {}) {
  const key = getMailgunKey();
  if (!key) {
    const err = new Error('MAILGUN_API_KEY not configured');
    err.status = 500;
    throw err;
  }
  const body = form ? new URLSearchParams(form) : undefined;
  const resp = await fetch(`${MAILGUN_API_BASE}/${path.replace(/^\//, '')}`, {
    method,
    headers: { Authorization: `Basic ${Buffer.from(`api:${key}`).toString('base64')}`, ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
    body,
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const err = new Error(data?.message || data?.error || `Mailgun error ${resp.status}`);
    err.status = resp.status >= 500 ? 502 : resp.status;
    err.details = data;
    throw err;
  }
  return data;
}

function formatHealth() {
  const store = getAgentEmailStoreInfo();
  return {
    service: SERVICE,
    ok: true,
    provider: 'mailgun',
    domain: getMailgunDomain(),
    configured: { mailgunApiKey: Boolean(getMailgunKey()), mailgunDomain: Boolean(getMailgunDomain()) },
    store,
    productionReady: Boolean(getMailgunKey() && getMailgunDomain() && store.durable && !getMailgunDomain().includes('sandbox')),
    capabilities: {
      inboxCreation: true,
      send: true,
      receiveWebhook: true,
      webhookSignatureVerification: Boolean(getMailgunSigningKey() || process.env.AGENTEMAIL_WEBHOOK_SECRET || process.env.MAILGUN_WEBHOOK_SECRET),
      polling: true,
      inboxOwnership: true,
      replyThreading: true,
      search: true,
      threadSummaries: true,
      attachments: 'metadata_only',
      realtime: false,
      imapSmtp: false,
      sdk: false,
      mcp: false,
      customDomains: getMailgunDomain().includes('sandbox') ? 'dns_required' : 'configured_domain_only',
    },
    pricing: { inbox: { standard: 'Free', darksolHolder: 'Free' }, messages: { standard: `$${PRICING.messages.standard}`, darksolHolder: '$0.00' }, send: { standard: `$${PRICING.send.standard}`, darksolHolder: '$0.00' }, holderMinimum: `${DARKSOL_FREE_THRESHOLD_TOKENS} DARKSOL on Base` },
    endpoints: { health: 'GET /api/agentemail/health', inboxes: 'POST/GET /api/agentemail/inboxes', messages: 'GET /api/agentemail/messages?address=<inbox>', search: 'GET /api/agentemail/search?q=<query>&address=<inbox>', threads: 'GET /api/agentemail/threads?address=<inbox>', send: 'POST /api/agentemail/send', reply: 'POST /api/agentemail/reply', webhook: 'POST /api/agentemail/mailgun/webhook' },
  };
}

async function handleHealth(req, res) { return res.json(formatHealth()); }

async function handleInboxes(req, res) {
  if (!(await requireDurableStoreIfProduction(res))) return;
  if (req.method === 'GET') {
    const access = await requireAgentEmailAccess(req, res, 'messages');
    if (!access) return;
    const address = normalizeEmail(getParam(req, 'address'));
    const rows = await listInboxes({ limit: Number(getParam(req, 'limit') || 100), address, agentWallet: isAdminAccess(access) ? null : access.wallet });
    return res.json({ success: true, service: SERVICE, endpoint: 'inboxes', access, count: rows.length, inboxes: rows.map((row) => ({ ...row, addressMasked: maskEmail(row.address) })) });
  }
  if (req.method !== 'POST') return jsonError(res, 405, 'method_not_allowed', 'Use GET or POST');
  const access = await requireAgentEmailAccess(req, res, 'inboxes');
  if (!access) return;
  const body = getBody(req);
  const localPart = safeLocalPart(body.localPart || body.alias || body.name || `agent-${crypto.randomBytes(4).toString('hex')}`);
  if (!localPart) return jsonError(res, 400, 'invalid_local_part', 'Provide a valid localPart/alias/name.');
  const domain = String(body.domain || getMailgunDomain()).trim().toLowerCase();
  if (domain !== getMailgunDomain()) return jsonError(res, 400, 'unsupported_domain', `Configured Mailgun domain is ${getMailgunDomain()}.`, { domain });
  const address = makeAddress(localPart, domain);
  if (!address) return jsonError(res, 400, 'invalid_address', 'Could not build a valid inbox address.');
  const stored = await saveInbox({ address, localPart, domain, label: body.label, agentWallet: body.agentWallet || access.wallet, metadata: { source: 'x402-agentemail', accessMode: access.mode } });
  return res.status(201).json({ success: true, service: SERVICE, endpoint: 'inboxes', access, inbox: { ...stored.inbox, addressMasked: maskEmail(stored.inbox.address) }, storage: { backend: stored.backend, durable: stored.durable } });
}

async function handleMessages(req, res) {
  if (!(await requireDurableStoreIfProduction(res))) return;
  if (req.method !== 'GET') return jsonError(res, 405, 'method_not_allowed', 'Use GET');
  const access = await requireAgentEmailAccess(req, res, 'messages');
  if (!access) return;
  const address = normalizeEmail(getParam(req, 'address'));
  if (address) {
    const ownership = await requireInboxOwnership(res, access, address, 'read messages');
    if (!ownership.ok) return;
  }
  const rows = await listMessages({ address, limit: Number(getParam(req, 'limit') || 20) });
  return res.json({ success: true, service: SERVICE, endpoint: 'messages', access, address: address || null, count: rows.length, messages: rows.map((msg) => ({ ...msg, recipientMasked: maskEmail(msg.recipient), raw: undefined })) });
}

async function handleSearch(req, res) {
  if (!(await requireDurableStoreIfProduction(res))) return;
  if (req.method !== 'GET') return jsonError(res, 405, 'method_not_allowed', 'Use GET');
  const access = await requireAgentEmailAccess(req, res, 'messages');
  if (!access) return;
  const address = normalizeEmail(getParam(req, 'address'));
  if (address) {
    const ownership = await requireInboxOwnership(res, access, address, 'search messages');
    if (!ownership.ok) return;
  }
  const query = String(getParam(req, 'q') || getParam(req, 'query') || '').trim();
  if (!query) return jsonError(res, 400, 'missing_query', 'q query parameter required');
  const rows = await searchMessages({ address, query, limit: Number(getParam(req, 'limit') || 20) });
  return res.json({ success: true, service: SERVICE, endpoint: 'search', access, address: address || null, query, count: rows.length, messages: rows.map((msg) => ({ ...msg, recipientMasked: maskEmail(msg.recipient), raw: undefined })) });
}

async function handleThreads(req, res) {
  if (!(await requireDurableStoreIfProduction(res))) return;
  if (req.method !== 'GET') return jsonError(res, 405, 'method_not_allowed', 'Use GET');
  const access = await requireAgentEmailAccess(req, res, 'messages');
  if (!access) return;
  const address = normalizeEmail(getParam(req, 'address'));
  if (address) {
    const ownership = await requireInboxOwnership(res, access, address, 'list threads');
    if (!ownership.ok) return;
  }
  const threads = await listThreads({ address, limit: Number(getParam(req, 'limit') || 20) });
  return res.json({ success: true, service: SERVICE, endpoint: 'threads', access, address: address || null, count: threads.length, threads });
}

async function handleSend(req, res) {
  if (!(await requireDurableStoreIfProduction(res))) return;
  if (req.method !== 'POST') return jsonError(res, 405, 'method_not_allowed', 'Use POST');
  const access = await requireAgentEmailAccess(req, res, 'send');
  if (!access) return;
  const body = getBody(req);
  const domain = getMailgunDomain();
  const from = normalizeEmail(body.from) || makeAddress(safeLocalPart(body.fromLocalPart || 'agent'), domain);
  const to = normalizeEmail(body.to);
  if (!from || !from.endsWith(`@${domain}`)) return jsonError(res, 400, 'invalid_from', `from must be an address on ${domain}.`);
  const ownership = await requireInboxOwnership(res, access, from, 'send from');
  if (!ownership.ok) return;
  if (!to) return jsonError(res, 400, 'invalid_to', 'Provide a valid recipient email address.');
  const subject = String(body.subject || '').trim();
  if (!subject) return jsonError(res, 400, 'missing_subject', 'subject required');
  const text = body.text ? String(body.text) : '';
  const html = body.html ? String(body.html) : '';
  if (!text && !html) return jsonError(res, 400, 'missing_body', 'text or html required');
  const form = { from, to, subject };
  if (text) form.text = text;
  if (html) form.html = html;
  if (body.replyTo) form['h:Reply-To'] = String(body.replyTo);
  if (body.inReplyTo) form['h:In-Reply-To'] = String(body.inReplyTo);
  if (body.references) form['h:References'] = String(body.references);
  const data = await mailgunFetch(`${domain}/messages`, { method: 'POST', form });
  return res.json({ success: true, service: SERVICE, endpoint: 'send', access, provider: 'mailgun', id: data.id || null, message: data.message || 'Queued', from: maskEmail(from), to: maskEmail(to) });
}

async function handleReply(req, res) {
  if (!(await requireDurableStoreIfProduction(res))) return;
  if (req.method !== 'POST') return jsonError(res, 405, 'method_not_allowed', 'Use POST');
  const access = await requireAgentEmailAccess(req, res, 'send');
  if (!access) return;
  const body = getBody(req);
  const original = await getMessage(body.messageId || body.id);
  if (!original) return jsonError(res, 404, 'message_not_found', 'Original message not found.');
  const domain = getMailgunDomain();
  const from = normalizeEmail(body.from) || normalizeEmail(original.recipient) || makeAddress(safeLocalPart(body.fromLocalPart || 'agent'), domain);
  const to = normalizeEmail(body.to) || normalizeEmail(original.sender);
  if (!from || !from.endsWith(`@${domain}`)) return jsonError(res, 400, 'invalid_from', `from must be an address on ${domain}.`);
  const ownership = await requireInboxOwnership(res, access, from, 'reply from');
  if (!ownership.ok) return;
  if (!to) return jsonError(res, 400, 'invalid_to', 'Could not determine reply recipient.');
  const baseSubject = String(body.subject || original.subject || '').trim();
  const subject = /^re:/i.test(baseSubject) ? baseSubject : `Re: ${baseSubject || 'message'}`;
  const text = body.text ? String(body.text) : '';
  const html = body.html ? String(body.html) : '';
  if (!text && !html) return jsonError(res, 400, 'missing_body', 'text or html required');
  const references = [original.references, original.messageId].filter(Boolean).join(' ').trim();
  const form = { from, to, subject };
  if (text) form.text = text;
  if (html) form.html = html;
  if (original.messageId) form['h:In-Reply-To'] = original.messageId;
  if (references) form['h:References'] = references;
  const data = await mailgunFetch(`${domain}/messages`, { method: 'POST', form });
  return res.json({ success: true, service: SERVICE, endpoint: 'reply', access, provider: 'mailgun', id: data.id || null, message: data.message || 'Queued', from: maskEmail(from), to: maskEmail(to), inReplyTo: original.id });
}

function verifyMailgunWebhook(req) {
  const signingKey = getMailgunSigningKey();
  if (!signingKey) return { ok: true, reason: 'no_signing_key_configured' };
  const body = getBody(req);
  const timestamp = body.timestamp || body.signature?.timestamp;
  const token = body.token || body.signature?.token;
  const signature = body.signature || body.signature?.signature;
  if (!timestamp || !token || !signature || typeof signature === 'object') return { ok: false, reason: 'missing_signature_fields' };
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(Math.floor(Date.now() / 1000) - ts) > SIGNATURE_MAX_AGE_SECONDS) return { ok: false, reason: 'signature_timestamp_stale' };
  const expected = crypto.createHmac('sha256', signingKey).update(String(timestamp) + String(token)).digest('hex');
  try {
    if (!crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(String(signature)))) return { ok: false, reason: 'signature_mismatch' };
  } catch { return { ok: false, reason: 'signature_mismatch' }; }
  return { ok: true };
}

async function handleMailgunWebhook(req, res) {
  if (!(await requireDurableStoreIfProduction(res))) return;
  if (req.method !== 'POST') return jsonError(res, 405, 'method_not_allowed', 'Use POST');
  const trustedSecret = normalizeHeaderValue(process.env.AGENTEMAIL_WEBHOOK_SECRET || process.env.MAILGUN_WEBHOOK_SECRET || '');
  const trustedHeader = normalizeHeaderValue(req.headers['x-agentemail-webhook-secret'] || req.query?.secret);
  if (trustedSecret && trustedHeader !== trustedSecret) return jsonError(res, 401, 'unauthorized', 'Webhook secret mismatch');
  const verified = verifyMailgunWebhook(req);
  if (!verified.ok && trustedSecret) {
    if (trustedHeader !== trustedSecret) return jsonError(res, 401, 'unauthorized', 'Webhook secret mismatch');
    verified.ok = true;
    verified.reason = 'shared_secret';
  }
  if (!verified.ok) return jsonError(res, 401, 'bad_signature', 'Mailgun webhook signature verification failed.', { reason: verified.reason });
  const body = getBody(req);
  const token = body.token || body.signature?.token;
  if (token) {
    const replayId = `mailgun-token:${crypto.createHash('sha256').update(String(token)).digest('hex').slice(0, 24)}`;
    const existing = await getMessage(replayId);
    if (existing) return res.json({ success: true, service: SERVICE, endpoint: 'mailgun-webhook', verified, duplicate: true, messageId: existing.id, recipient: maskEmail(existing.recipient) });
    body.__agentemailReplayId = replayId;
  }
  const recipient = body.recipient || body.To || body.to;
  if (!normalizeEmail(recipient)) return jsonError(res, 400, 'invalid_recipient', 'Webhook recipient is missing or invalid.');
  const stored = await saveMessage({
    provider: 'mailgun',
    id: body.__agentemailReplayId,
    recipient,
    sender: body.sender || body.From || body.from,
    subject: body.subject,
    text: body['body-plain'] || body.text,
    html: body['body-html'] || body.html,
    strippedText: body['stripped-text'],
    messageId: body['Message-Id'] || body['message-id'] || body.messageId,
    inReplyTo: body['In-Reply-To'] || body.inReplyTo,
    references: body.References || body.references,
    attachments: body.attachments ? (Array.isArray(body.attachments) ? body.attachments : [body.attachments]) : [],
    raw: { recipient: body.recipient, sender: body.sender, subject: body.subject, timestamp: body.timestamp, token: body.token ? 'present' : undefined },
  });
  return res.json({ success: true, service: SERVICE, endpoint: 'mailgun-webhook', verified, stored: true, messageId: stored.message.id, recipient: maskEmail(stored.message.recipient), storage: { backend: stored.backend, durable: stored.durable } });
}

module.exports = { SERVICE, PRICING, formatHealth, handleHealth, handleInboxes, handleMessages, handleSearch, handleThreads, handleSend, handleReply, handleMailgunWebhook };
