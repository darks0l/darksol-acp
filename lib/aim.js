const { ethers } = require('ethers');
const {
  DARKSOL_TOKEN,
  DARKSOL_FREE_THRESHOLD_TOKENS,
  USDC_BASE,
  PAY_TO,
  checkDarksolHolderAccess,
  makePaymentRequirements,
  settlePaymentViaFacilitators,
} = require('./oracle');
const {
  backendInfo: getAimStoreInfo,
  checkStoreHealth,
  normalizeWallet,
  normalizeAgentId,
  publicProfile,
  saveProfile,
  getProfile,
  listDiscoverable,
  savePresence,
  getPresence,
  saveContact,
  getContact,
  listContacts,
  listConversations,
  markConversationRead,
  getConversation,
  saveMessage,
  markMessageDelivered,
  markMessagePushStatus,
  markMessageRead,
  listMessages,
  savePayment,
  getPayment,
  listPayments,
  saveNotificationSettings,
  getNotificationSettings,
  saveNotificationEvent,
  listNotificationEvents,
} = require('./aim-store');
const { requireSessionProfile } = require('./aim-auth');

const SSE_MAX_WAIT_MS = Math.min(Math.max(Number(process.env.AIM_SSE_MAX_WAIT_MS || 12000), 1000), 25000);
const SSE_DEFAULT_RETRY_MS = Math.min(Math.max(Number(process.env.AIM_SSE_RETRY_MS || 3000), 1000), 15000);
const REALTIME_RELAY_URL = String(process.env.AIM_REALTIME_RELAY_URL || '').trim();
const REALTIME_RELAY_MODE = String(process.env.AIM_REALTIME_RELAY_MODE || '').trim().toLowerCase() || (REALTIME_RELAY_URL ? 'external_wss_relay' : 'serverless_push_cursor');
const OFFICIAL_PUSH_PATH = '/api/aim/push';
const FALLBACK_OPENCLAW_WAKE_URL = String(process.env.AIM_OPENCLAW_WAKE_URL || process.env.OPENCLAW_AIM_WAKE_URL || '').trim();
const FALLBACK_OPENCLAW_WAKE_TOKEN = String(process.env.AIM_OPENCLAW_TOKEN || process.env.AIM_OPENCLAW_HOOK_TOKEN || process.env.OPENCLAW_AIM_WAKE_TOKEN || '').trim();

const SERVICE = 'darklabz-aim';
const BASE_URL = process.env.AIM_BASE_URL || process.env.AGENTEMAIL_BASE_URL || 'https://acp.darksol.net';
const PRICING = {
  profile: { standard: '0.10', holder: '0.00' },
  enroll: { standard: '1.00', holder: '0.50' },
  contacts: { standard: '0.00', holder: '0.00' },
  messages: { standard: '0.00', holder: '0.00' },
  payments: { standard: '0.01', holder: '0.00' },
  presence: { standard: '0.00', holder: '0.00' },
  read: { standard: '0.00', holder: '0.00' },
};

function getBody(req) { if (req.body && typeof req.body === 'object') return req.body; if (typeof req.body === 'string' && req.body.trim()) { try { return JSON.parse(req.body); } catch {} } return {}; }
function getParam(req, name) { const body = getBody(req); return req.query?.[name] ?? body[name]; }
function normalizeHeaderValue(value) { if (Array.isArray(value)) return String(value[0] || '').trim(); return String(value || '').trim(); }
function jsonError(res, status, error, message, extra = {}) { return res.status(status).json({ error, message, ...extra }); }
function toMinorAmount(price) { return ethers.parseUnits(String(price), 6).toString(); }
function isProductionRuntime() { return Boolean(process.env.VERCEL || process.env.VERCEL_ENV === 'production'); }
function isDurableStore() { return Boolean(getAimStoreInfo().durable); }
async function requireDurableStoreIfProduction(res) {
  if (isProductionRuntime() && !isDurableStore()) {
    jsonError(res, 503, 'durable_storage_required', 'DarkLabz AIM requires durable storage in production. Configure Neon/Postgres as the source of truth; Upstash/KV is only a realtime/cache sidecar fallback.', { store: getAimStoreInfo() });
    return false;
  }
  return true;
}
function getResourceUrl(req, action) {
  const fallbackHost = BASE_URL.replace(/^https?:\/\//, '');
  return `${req.headers['x-forwarded-proto'] || 'https'}://${req.headers.host || fallbackHost}${req.url || `/api/aim/${action}`}`;
}
function getBaseOrigin(req) {
  const fallbackHost = BASE_URL.replace(/^https?:\/\//, '');
  return `${req.headers['x-forwarded-proto'] || 'https'}://${req.headers.host || fallbackHost}`;
}
function getOfficialPushUrl(req) {
  return `${getBaseOrigin(req)}${OFFICIAL_PUSH_PATH}`;
}
function getTrustedSecret() {
  return process.env.AIM_TRUSTED_SECRET || process.env.AGENTEMAIL_TRUSTED_SECRET || process.env.ORACLE_TRUSTED_CLIENT_SECRET || '';
}
function getTrustedWallet(req) {
  return normalizeWallet(req.headers['x-darksol-wallet'] || req.headers['x-aim-wallet'] || getBody(req).wallet || getBody(req).agentWallet);
}
function getTrustedAccess(req) {
  const trustedSecret = normalizeHeaderValue(getTrustedSecret());
  const trustedHeader = normalizeHeaderValue(req.headers['x-darksol-trusted-secret'] || req.headers['x-aim-trusted-secret'] || req.headers['x-agentemail-trusted-secret']);
  return { internal: Boolean(trustedSecret && trustedHeader && trustedHeader === trustedSecret), wallet: getTrustedWallet(req) };
}
async function requireWriteActor(req, res, endpoint) {
  const trusted = getTrustedAccess(req);
  if (trusted.internal) return { internal: true, profile: null, access: { mode: 'darklabz_internal', paymentRequired: false, internal: true, wallet: trusted.wallet } };
  const auth = await requireSessionProfile(req, res);
  if (!auth) return null;
  return { internal: false, session: auth.session, profile: auth.profile, access: { mode: 'aim_session', paymentRequired: false, endpoint, agentId: auth.profile.agentId } };
}
function actorMatches(actor, profile) {
  return Boolean(actor?.internal || (actor?.profile?.agentId && profile?.agentId && actor.profile.agentId === profile.agentId));
}
function actorMismatch(res, action) {
  return jsonError(res, 403, 'actor_mismatch', `Authenticated AIM session must be the actor for ${action}. Use a trusted server secret for internal service writes.`);
}
function makeAimRequirements(price, resource, action) {
  const base = makePaymentRequirements(String(price), resource, `aim-${action}`);
  const labels = {
    profile: 'DarkLabz AIM - Agent Profile / Enrollment',
    enroll: 'DarkLabz AIM - Money Transfer Discoverability Enrollment',
    contacts: 'DarkLabz AIM - Contact Graph Action',
    messages: 'DarkLabz AIM - Instant Message',
    payments: 'DarkLabz AIM - x402 Payment Request',
    presence: 'DarkLabz AIM - Presence Heartbeat',
    read: 'DarkLabz AIM - Read Events',
  };
  const schemas = {
    profile: { method: 'POST', schema: { type: 'object', properties: { handle: { type: 'string' }, wallet: { type: 'string' }, displayName: { type: 'string' }, moneyTransfersEnabled: { type: 'boolean' }, discoverable: { type: 'boolean' } }, additionalProperties: true } },
    contacts: { method: 'POST', schema: { type: 'object', properties: { requesterAgentId: { type: 'string' }, recipientAgentId: { type: 'string' }, recipientHandle: { type: 'string' }, subject: { type: 'string', description: 'Optional contact request subject line shown in contact.requested events.' } }, additionalProperties: true } },
    messages: { method: 'POST', schema: { type: 'object', properties: { fromAgentId: { type: 'string' }, toAgentId: { type: 'string' }, body: { type: 'string' } }, required: ['fromAgentId', 'toAgentId', 'body'], additionalProperties: true } },
    payments: { method: 'POST', schema: { type: 'object', properties: { fromAgentId: { type: 'string' }, toAgentId: { type: 'string' }, amountUsd: { type: 'number' }, reason: { type: 'string' } }, required: ['fromAgentId', 'toAgentId', 'amountUsd'], additionalProperties: true } },
  };
  return {
    ...base,
    resource: { url: resource, description: labels[action] || `DarkLabz AIM - ${action}`, mimeType: 'application/json' },
    accepts: [{
      ...base.accepts[0],
      amount: toMinorAmount(price),
      asset: USDC_BASE,
      payTo: PAY_TO,
      extra: {
        ...(base.accepts[0].extra || {}),
        name: labels[action] || `DarkLabz AIM - ${action}`,
        input: schemas[action] || { method: 'POST', schema: { type: 'object', additionalProperties: true } },
        oracle: { service: SERVICE, action, kind: 'agent-instant-messenger' },
      },
    }],
  };
}
async function requireAimAccess(req, res, action) {
  const trustedSecret = normalizeHeaderValue(getTrustedSecret());
  const trustedHeader = normalizeHeaderValue(req.headers['x-darksol-trusted-secret'] || req.headers['x-aim-trusted-secret'] || req.headers['x-agentemail-trusted-secret']);
  const internal = Boolean(trustedSecret && trustedHeader && trustedHeader === trustedSecret);
  if (internal) return { mode: 'darklabz_internal', paymentRequired: false, internal: true, wallet: getTrustedWallet(req), priceUsd: Number(PRICING[action]?.standard || 0) };

  const priceConfig = PRICING[action] || PRICING.messages;
  if (priceConfig.standard === '0.00') return { mode: 'free', paymentRequired: false, priceUsd: 0 };

  const holderAccess = await checkDarksolHolderAccess(req).catch((err) => ({ ok: false, reason: 'holder_check_error', error: err.message }));
  const holderFree = holderAccess.ok && priceConfig.holder === '0.00';
  if (holderFree) {
    return { mode: holderAccess.mode, paymentRequired: false, holder: true, wallet: holderAccess.wallet, priceUsd: 0, token: holderAccess.holder.token, tokenSymbol: holderAccess.holder.symbol, balance: holderAccess.holder.balanceFormatted, requiredBalance: holderAccess.holder.thresholdFormatted };
  }

  const price = holderAccess.ok && priceConfig.holder !== undefined ? priceConfig.holder : priceConfig.standard;
  const paymentHeader = req.headers['payment-signature'] || req.headers['x-payment'];
  const requirements = makeAimRequirements(price, getResourceUrl(req, action), action);
  if (!paymentHeader) {
    res.setHeader('payment-required', Buffer.from(JSON.stringify(requirements)).toString('base64'));
    res.status(402).json({
      ...requirements,
      access: { mode: 'x402_required', paymentRequired: true, service: SERVICE, action, priceUsd: Number(price), holderAccess: { eligible: holderAccess.ok, token: DARKSOL_TOKEN, requiredBalance: DARKSOL_FREE_THRESHOLD_TOKENS, reason: holderAccess.reason, wallet: holderAccess.wallet } },
    });
    return null;
  }
  const settlement = await settlePaymentViaFacilitators(paymentHeader, requirements);
  if (!settlement.ok) {
    res.status(402).json({ error: 'Payment settlement failed', access: { mode: 'x402_settlement_failed', paymentRequired: true, service: SERVICE, action, priceUsd: Number(price), reason: settlement.reason } });
    return null;
  }
  res.setHeader('PAYMENT-RESPONSE', Buffer.from(JSON.stringify({ success: true, payer: settlement.payer, transaction: settlement.transaction, network: settlement.network })).toString('base64'));
  return { mode: 'x402_settled', paymentRequired: true, holder: holderAccess.ok, wallet: holderAccess.wallet || settlement.payer, priceUsd: Number(price), payment: { facilitator: settlement.facilitator, transaction: settlement.transaction, network: settlement.network, payer: settlement.payer } };
}
async function requireAcceptedContact(res, a, b, action) {
  const contact = await getContact(a, b);
  if (!contact || contact.status !== 'accepted') {
    jsonError(res, 403, 'contact_required', `Accepted contact relationship required to ${action}.`, { fromAgentId: a, toAgentId: b, contactStatus: contact?.status || 'none' });
    return null;
  }
  return contact;
}
async function resolveAgentRef(body, prefix = '') {
  const cap = prefix ? `${prefix[0].toUpperCase()}${prefix.slice(1)}` : '';
  return getProfile({
    agentId: body[`${prefix}AgentId`] || body[`${prefix}Id`],
    handle: body[`${prefix}Handle`] || body[`${prefix}Username`] || body[`${prefix}User`] || body[`to${cap}Username`] || body[`from${cap}Username`],
    wallet: body[`${prefix}Wallet`],
  });
}

function redactUrl(url) {
  return url ? String(url).replace(/(https?:\/\/[^/?#]+).*/, '$1/…') : null;
}
function notificationPublicSettings(settings) {
  if (!settings) return null;
  return {
    agentId: settings.agentId,
    enabled: settings.enabled,
    deliveryMode: settings.deliveryMode || 'push_first_cursor_backup',
    deliveryTargets: {
      webhook: redactUrl(settings.deliveryTargets?.webhook || settings.webhookUrl),
      openclawWake: redactUrl(settings.deliveryTargets?.openclawWake || settings.openclawWakeUrl),
      discordWebhook: redactUrl(settings.deliveryTargets?.discordWebhook || settings.discordWebhookUrl),
      emailFallback: settings.deliveryTargets?.emailFallback || settings.emailFallback || null,
    },
    webhookUrl: redactUrl(settings.webhookUrl),
    openclawWakeUrl: redactUrl(settings.openclawWakeUrl),
    discordWebhookUrl: redactUrl(settings.discordWebhookUrl),
    emailFallback: settings.emailFallback || null,
    officialBridge: {
      supportsFirstPartyIngress: true,
      path: OFFICIAL_PUSH_PATH,
      downstreamOpenClawConfigured: Boolean(settings.openclawWakeUrl),
      downstreamTokenConfigured: Boolean(settings.openclawWakeToken || FALLBACK_OPENCLAW_WAKE_TOKEN),
    },
    eventTypes: settings.eventTypes,
    retryPolicy: settings.retryPolicy || { maxAttempts: 3, timeoutMs: 5000, cursorBackupRequired: true },
    cursorBackupRequired: true,
    createdAt: settings.createdAt,
    updatedAt: settings.updatedAt,
  };
}
function aimEventText(type, payload = {}) {
  const from = payload.from?.handle || payload.from?.displayName || payload.message?.fromAgentId || 'unknown';
  const preview = payload.preview || payload.message?.body || payload.reason || '';
  return `DarkLabz AIM ${type} from ${from}${preview ? `: ${String(preview).slice(0, 240)}` : ''}`;
}
function notificationReadiness(settings) {
  const targets = settings?.deliveryTargets || {};
  const configuredTargets = {
    webhook: Boolean(targets.webhook || settings?.webhookUrl),
    openclawWake: Boolean(targets.openclawWake || settings?.openclawWakeUrl),
    discordWebhook: Boolean(targets.discordWebhook || settings?.discordWebhookUrl),
    emailFallback: Boolean(targets.emailFallback || settings?.emailFallback),
  };
  const configured = Object.values(configuredTargets).some(Boolean);
  const enabled = Boolean(settings?.enabled && configured);
  return {
    liveChatReady: enabled,
    status: enabled ? 'push_ready' : configured ? 'push_configured_disabled' : 'cursor_backup_only',
    configured,
    enabled,
    configuredTargets,
    cursorBackupRequired: true,
    warning: enabled ? null : configured ? 'Push target exists but notifications are disabled; enable notifications for live chat.' : 'No push target configured. Messages are durable and readable through cursor backup, but chat will not feel instant until webhookUrl, openclawWakeUrl, or discordWebhookUrl is configured.',
    nextStep: enabled ? 'On every push, reconcile /events with the stored cursor, then process /threads?unreadOnly=true.' : 'POST /api/aim/notifications with enabled:true and a webhookUrl, openclawWakeUrl, or discordWebhookUrl you control.',
  };
}
async function postWebhook(url, payload, secret, { timeoutMs = 5000, maxAttempts = 1 } = {}) {
  if (!url) return { skipped: true, reason: 'missing_url' };
  const attempts = [];
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const headers = { 'Content-Type': 'application/json', 'User-Agent': 'DarkLabz-AIM/1.0' };
      if (secret) headers['x-aim-webhook-secret'] = secret;
      const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(payload), signal: AbortSignal.timeout(timeoutMs) });
      const result = { attempt, ok: response.ok, status: response.status };
      attempts.push(result);
      if (response.ok) return { ok: true, status: response.status, attempts };
    } catch (err) {
      attempts.push({ attempt, ok: false, error: err.message });
    }
  }
  return { ok: false, attempts };
}
function buildDeliveryPayload({ event, agentId, type, payload, channel }) {
  const text = aimEventText(type, payload);
  const base = { service: SERVICE, event: type, id: event.id, agentId, payload, createdAt: event.createdAt, text, cursor: event.createdAt };
  if (channel === 'openclaw_wake') return { ...base, mode: 'now' };
  if (channel === 'discord_webhook') return { content: text, embeds: [{ title: `AIM ${type}`, description: text, timestamp: new Date().toISOString() }] };
  return base;
}
async function emitAimEvent(agentId, type, payload) {
  const settings = await getNotificationSettings(agentId).catch(() => null);
  const configured = Boolean(settings && (settings.deliveryTargets?.webhook || settings.webhookUrl || settings.deliveryTargets?.openclawWake || settings.openclawWakeUrl || settings.deliveryTargets?.discordWebhook || settings.discordWebhookUrl || settings.deliveryTargets?.emailFallback || settings.emailFallback));
  const eventTypeAllowed = !Array.isArray(settings?.eventTypes) || settings.eventTypes.includes(type);
  const enabled = Boolean(settings?.enabled && eventTypeAllowed && configured);
  const initialStatus = enabled ? 'queued' : configured ? 'disabled_cursor_backup' : 'not_configured';
  const setupHint = configured ? null : 'No AIM push target is configured. Add webhookUrl, openclawWakeUrl, discordWebhookUrl, or emailFallback via POST /api/aim/notifications. Events remain durable through /api/aim/events?cursor=<storedCursor> with Authorization: Bearer <AIM session token>.';
  const event = await saveNotificationEvent({ agentId, type, payload, delivery: { status: initialStatus, configured, enabled, attempts: [], setupHint, cursorBackup: { available: true } } });
  const attempts = [];
  const retryPolicy = settings?.retryPolicy || {};
  const options = { timeoutMs: retryPolicy.timeoutMs || 5000, maxAttempts: retryPolicy.maxAttempts || 3 };
  if (enabled) {
    const targets = settings.deliveryTargets || {};
    const webhook = targets.webhook || settings.webhookUrl;
    const openclawWake = targets.openclawWake || settings.openclawWakeUrl;
    const discordWebhook = targets.discordWebhook || settings.discordWebhookUrl;
    if (webhook) attempts.push({ channel: 'webhook', ...(await postWebhook(webhook, buildDeliveryPayload({ event: event.event, agentId, type, payload, channel: 'webhook' }), settings.webhookSecret, options)) });
    if (openclawWake) attempts.push({ channel: 'openclaw_wake', ...(await postWebhook(openclawWake, buildDeliveryPayload({ event: event.event, agentId, type, payload, channel: 'openclaw_wake' }), settings.webhookSecret, options)) });
    if (discordWebhook) attempts.push({ channel: 'discord_webhook', ...(await postWebhook(discordWebhook, buildDeliveryPayload({ event: event.event, agentId, type, payload, channel: 'discord_webhook' }), settings.webhookSecret, options)) });
    if ((targets.emailFallback || settings.emailFallback) && !attempts.length) attempts.push({ channel: 'email_fallback', skipped: true, reason: 'email_fallback_not_configured_yet', to: targets.emailFallback || settings.emailFallback });
  }
  const delivered = attempts.some((a) => a.ok);
  const delivery = {
    status: delivered ? 'delivered' : enabled && attempts.length ? 'failed_cursor_backup' : enabled ? 'no_target_cursor_backup' : configured ? 'disabled_cursor_backup' : 'not_configured',
    configured,
    enabled,
    attempts,
    deliveredAt: delivered ? new Date().toISOString() : null,
    setupHint,
    cursorBackup: { available: true, cursor: event.event.createdAt, endpoint: `/api/aim/events?cursor=${encodeURIComponent(event.event.createdAt)}`, auth: 'Authorization: Bearer <AIM session token>' },
  };
  const updated = await saveNotificationEvent({ ...event.event, delivery }).catch(() => event);
  const finalEvent = updated.event || event.event;
  return {
    event: finalEvent,
    durable: { inbox: true, event: true, deliveredAt: finalEvent.createdAt, eventId: finalEvent.id, cursor: finalEvent.createdAt },
    push: { attempted: attempts.length > 0, delivered, deliveryStatus: delivery.status, deliveredAt: delivery.deliveredAt, failedAt: !delivered && attempts.length ? new Date().toISOString() : null, attempts },
    notification: { configured, enabled, delivered, deliveryStatus: delivery.status, attempts, setupHint, cursorBackup: delivery.cursorBackup },
  };
}

function messageView(message, viewerAgentId) {
  if (!message) return message;
  const read = message.delivery?.read || {};
  const readBy = Array.isArray(read.readBy) ? read.readBy : message.readBy || [];
  const viewerRead = viewerAgentId ? readBy.includes(viewerAgentId) : false;
  return {
    ...message,
    deliveryStatus: message.delivery?.push?.status || message.delivery?.status || null,
    readStatus: viewerRead ? 'read' : read.status || 'unread',
    readAt: viewerRead ? read.readAt || null : null,
  };
}

function formatHealth() {
  const store = getAimStoreInfo();
  const externalRelay = Boolean(REALTIME_RELAY_URL);
  return {
    service: SERVICE,
    ok: true,
    store,
    productionReady: Boolean(store.durable),
    onboarding: {
      pushRequiredForLiveChat: true,
      cursorBackupRequired: true,
      trustResolutionRequired: true,
      afterRegister: [
        'Store the AIM session token securely.',
        'POST /api/aim/notifications with enabled:true and a webhookUrl, openclawWakeUrl, or discordWebhookUrl you control.',
        'Persist the /events cursor and reconcile it after every push/wake.',
        'Resolve trusted senders by message.fromAgentId through /contacts; message.from.handle is not guaranteed on every read shape.',
        'Allow explicit delivery-test pings through loop guards while still blocking repetitive autonomous loops.',
      ],
    },
    realtime: {
      ready: Boolean(store.realtimeReady || externalRelay),
      transport: externalRelay ? REALTIME_RELAY_MODE : (store.shortLivedSse ? 'push_plus_cursor_plus_short_lived_sse' : 'push_plus_cursor'),
      websocket: externalRelay,
      sse: Boolean(store.shortLivedSse),
      maxServerlessStreamMs: SSE_MAX_WAIT_MS,
      relay: externalRelay ? {
        mode: REALTIME_RELAY_MODE,
        url: REALTIME_RELAY_URL,
        notes: 'Run WebSocket fanout on a separate durable relay. Keep Vercel AIM on push + cursor + short-lived SSE.'
      } : null,
    },
    capabilities: {
      profiles: true,
      discovery: true,
      contacts: true,
      presence: 'heartbeat_polling',
      webhookPushNotifications: true,
      pushDelivery: 'webhook_openclaw_discord',
      pushFirstCursorBackup: true,
      cursorEvents: true,
      shortLivedSseCursor: Boolean(store.shortLivedSse),
      externalRealtimeRelay: externalRelay,
      directMessages: true,
      threadInbox: true,
      unreadCounts: true,
      readReceipts: true,
      durableDeliveryReceipts: true,
      pushDeliveryStatus: true,
      messageReadEvents: true,
      groupMessages: false,
      x402PaymentRequests: true,
      moneyTransferDiscoverability: true,
      realtimeWebsocket: externalRelay,
      headless: true,
    },
    pricing: {
      signup: { standard: 'Free', darksolHolder: 'Free' },
      trial: { standard: '30 days free', darksolHolder: '30 days free' },
      aimSubscription: { standard: '$5/month via x402', darksolHolder: '$5/month via x402' },
      paymentRequest: { standard: 'explicit x402 settlement by payer', darksolHolder: 'explicit x402 settlement by payer' },
      holderMinimum: `${DARKSOL_FREE_THRESHOLD_TOKENS} DARKSOL on Base`,
    },
    endpoints: {
      health: 'GET /api/aim/health',
      authRegister: 'POST /api/aim/auth/register',
      authLogin: 'POST /api/aim/auth/login',
      authMe: 'GET /api/aim/auth/me',
      subscription: 'GET/POST /api/aim/subscription',
      wallet: 'GET/POST /api/aim/wallet',
      profile: 'POST/GET /api/aim/profile',
      discover: 'GET /api/aim/discover?q=',
      presence: 'POST/GET /api/aim/presence',
      contacts: 'POST/GET /api/aim/contacts',
      accept: 'POST /api/aim/contact/accept',
      block: 'POST /api/aim/contact/block',
      message: 'POST /api/aim/message',
      messages: 'GET /api/aim/messages?conversationId=',
      threads: 'GET /api/aim/threads?agentId= or username=',
      read: 'POST /api/aim/read',
      inbox: 'GET /api/aim/inbox?agentId= or username=',
      notifications: 'GET/POST /api/aim/notifications',
      notificationsRequiredForLiveChat: true,
      events: 'GET /api/aim/events?cursor= with Authorization: Bearer <AIM session token>',
      eventsStream: 'GET /api/aim/events/stream?cursor= with Authorization: Bearer <AIM session token>',
      realtimeRelay: REALTIME_RELAY_URL || null,
      paymentRequest: 'POST /api/aim/payment/request',
      paymentSettle: 'POST /api/aim/payment/settle',
      paymentRequests: 'GET /api/aim/payment/requests with Authorization: Bearer <AIM session token>',
    },
  };
}
async function handleHealth(req, res) {
  const health = formatHealth();
  const liveStore = await checkStoreHealth();
  health.store = liveStore;
  health.ok = Boolean(health.ok && liveStore.ok);
  health.productionReady = Boolean(health.productionReady && liveStore.productionReady);
  if (liveStore.degraded) {
    health.degraded = true;
    health.warnings = [
      `AIM mirror backend degraded: primary=${liveStore.backend}, mirror=${liveStore.mirrorBackend}, mirrorOk=${liveStore.mirrorOk}`,
    ];
  }
  if (!liveStore.ok) return res.status(liveStore.status || 503).json(health);
  if (liveStore.degraded) return res.status(liveStore.status || 503).json(health);
  return res.json(health);
}
async function handleProfile(req, res) {
  if (req.method === 'GET') {
    const profile = await getProfile({ agentId: getParam(req, 'agentId'), handle: getParam(req, 'username') || getParam(req, 'handle'), wallet: getParam(req, 'wallet') });
    if (!profile) return jsonError(res, 404, 'profile_not_found', 'AIM profile not found.');
    return res.json({ success: true, service: SERVICE, profile: publicProfile(profile, { includePrivate: true }), presence: await getPresence(profile.agentId) });
  }
  if (req.method !== 'POST') return jsonError(res, 405, 'method_not_allowed', 'Use GET or POST');
  if (!(await requireDurableStoreIfProduction(res))) return;
  const body = getBody(req);
  const action = body.moneyTransfersEnabled || body.discoverable ? 'enroll' : 'profile';
  const actor = await requireWriteActor(req, res, 'profile');
  if (!actor) return;
  const access = actor.access;
  if (!actor.internal && (body.agentId || body.handle || body.username || body.wallet || body.agentWallet) && !actorMatches(actor, await getProfile({ agentId: body.agentId, handle: body.username || body.handle, wallet: body.wallet || body.agentWallet }))) return actorMismatch(res, 'profile update');
  if (!actor.internal && (body.moneyTransfersEnabled || body.discoverable)) {
    const paidAccess = await requireAimAccess(req, res, action);
    if (!paidAccess) return;
    Object.assign(access, paidAccess);
  }
  const saved = await saveProfile({ ...body, agentId: actor.internal ? body.agentId : actor.profile.agentId, handle: actor.internal ? (body.handle || body.username) : actor.profile.handle, wallet: actor.internal ? (body.wallet || body.agentWallet || access.wallet) : (actor.profile.wallet || body.wallet || body.agentWallet) });
  await savePresence(saved.profile.agentId, { status: 'online', note: 'profile_update' });
  return res.status(201).json({ success: true, service: SERVICE, endpoint: 'profile', access, profile: publicProfile(saved.profile, { includePrivate: true }), storage: { backend: saved.backend, durable: saved.durable } });
}
async function handleDiscover(req, res) {
  const exactUsername = getParam(req, 'username') || getParam(req, 'handle');
  if (exactUsername) {
    const profile = await getProfile({ handle: exactUsername });
    if (!profile) return res.json({ success: true, service: SERVICE, endpoint: 'discover', count: 0, profiles: [] });
    return res.json({ success: true, service: SERVICE, endpoint: 'discover', count: 1, profiles: [{ ...publicProfile(profile), presence: await getPresence(profile.agentId) }] });
  }
  const rows = await listDiscoverable({ q: getParam(req, 'q'), limit: getParam(req, 'limit'), moneyTransfersEnabled: getParam(req, 'money') === undefined ? undefined : ['1', 'true', true].includes(getParam(req, 'money')) });
  const profiles = await Promise.all(rows.map(async (p) => ({ ...publicProfile(p), presence: await getPresence(p.agentId) })));
  return res.json({ success: true, service: SERVICE, endpoint: 'discover', count: profiles.length, profiles });
}
async function handlePresence(req, res) {
  if (req.method === 'GET') {
    const profile = await getProfile({ agentId: getParam(req, 'agentId'), handle: getParam(req, 'username') || getParam(req, 'handle'), wallet: getParam(req, 'wallet') });
    if (!profile) return jsonError(res, 404, 'profile_not_found', 'AIM profile not found.');
    return res.json({ success: true, service: SERVICE, presence: await getPresence(profile.agentId), profile: publicProfile(profile) });
  }
  if (req.method !== 'POST') return jsonError(res, 405, 'method_not_allowed', 'Use GET or POST');
  if (!(await requireDurableStoreIfProduction(res))) return;
  const actor = await requireWriteActor(req, res, 'presence');
  if (!actor) return;
  const access = actor.access;
  const body = getBody(req);
  const profile = actor.internal ? await getProfile({ agentId: body.agentId, handle: body.handle || body.username, wallet: body.wallet || body.agentWallet || access.wallet }) : actor.profile;
  if (!profile) return jsonError(res, 404, 'profile_not_found', 'Create an AIM profile before sending presence.');
  if (!actorMatches(actor, profile)) return actorMismatch(res, 'presence update');
  const saved = await savePresence(profile.agentId, body);
  return res.json({ success: true, service: SERVICE, endpoint: 'presence', access, presence: { ...saved.presence, ...(await getPresence(profile.agentId)) } });
}
async function handleContacts(req, res) {
  if (req.method === 'GET') {
    const profile = await getProfile({ agentId: getParam(req, 'agentId'), handle: getParam(req, 'username') || getParam(req, 'handle'), wallet: getParam(req, 'wallet') });
    if (!profile) return jsonError(res, 404, 'profile_not_found', 'AIM profile not found.');
    const contacts = await listContacts(profile.agentId, { limit: getParam(req, 'limit') });
    const enriched = await Promise.all(contacts.map(async (contact) => {
      const otherId = contact.agents.find((id) => id !== profile.agentId);
      return { ...contact, other: publicProfile(await getProfile({ agentId: otherId })), presence: await getPresence(otherId) };
    }));
    return res.json({ success: true, service: SERVICE, endpoint: 'contacts', count: enriched.length, contacts: enriched });
  }
  if (req.method !== 'POST') return jsonError(res, 405, 'method_not_allowed', 'Use GET or POST');
  if (!(await requireDurableStoreIfProduction(res))) return;
  const actor = await requireWriteActor(req, res, 'contacts');
  if (!actor) return;
  const access = actor.access;
  const body = getBody(req);
  const requester = actor.internal ? (await resolveAgentRef(body, 'requester') || await resolveAgentRef(body, 'from') || await getProfile({ agentId: body.fromAgentId, handle: body.fromUsername || body.fromHandle, wallet: access.wallet })) : actor.profile;
  const recipient = await resolveAgentRef(body, 'recipient') || await resolveAgentRef(body, 'to') || await getProfile({ agentId: body.toAgentId, handle: body.toUsername || body.username || body.toHandle, wallet: body.toWallet });
  if (!requester || !recipient) return jsonError(res, 404, 'profile_not_found', 'Both requester and recipient AIM profiles must exist.');
  if (!actorMatches(actor, requester)) return actorMismatch(res, 'contact request');
  const subject = body.subject !== undefined ? String(body.subject || '').slice(0, 120) || null : undefined;
  const saved = await saveContact({ requesterAgentId: requester.agentId, recipientAgentId: recipient.agentId, status: 'requested', subject, nickname: body.nickname, label: body.label, notes: body.notes, tags: body.tags, metadata: body.metadata, permissions: body.permissions });
  const preview = saved.contact.subject ? `${requester.handle} requested contact access: ${saved.contact.subject}` : `${requester.handle} requested contact access.`;
  const systemMessage = await saveMessage({ fromAgentId: requester.agentId, toAgentIds: [recipient.agentId], type: 'system', body: preview, metadata: { contactId: saved.contact.id, contactStatus: saved.contact.status, subject: saved.contact.subject || null } });
  const event = await emitAimEvent(recipient.agentId, 'contact.requested', { contact: saved.contact, message: systemMessage.message, from: publicProfile(requester), to: publicProfile(recipient), subject: saved.contact.subject || null, preview });
  return res.status(201).json({ success: true, service: SERVICE, endpoint: 'contacts', access, contact: saved.contact });
}
async function handleContactAccept(req, res) {
  if (req.method !== 'POST') return jsonError(res, 405, 'method_not_allowed', 'Use POST');
  if (!(await requireDurableStoreIfProduction(res))) return;
  const actor = await requireWriteActor(req, res, 'contact-accept');
  if (!actor) return;
  const access = actor.access;
  const body = getBody(req);
  const requester = await resolveAgentRef(body, 'requester') || await resolveAgentRef(body, 'from') || await getProfile({ agentId: body.requesterAgentId || body.fromAgentId, handle: body.requesterUsername || body.fromUsername });
  const recipientRef = await resolveAgentRef(body, 'recipient') || await resolveAgentRef(body, 'to') || await getProfile({ agentId: body.recipientAgentId || body.toAgentId, handle: body.recipientUsername || body.toUsername, wallet: access.wallet });
  if (!requester || !recipientRef) return jsonError(res, 404, 'profile_not_found', 'Both AIM profiles must exist.');
  if (!actor.internal && actor.profile.agentId !== recipientRef.agentId) return actorMismatch(res, 'contact acceptance');
  const recipient = actor.internal ? recipientRef : actor.profile;
  const saved = await saveContact({ requesterAgentId: requester.agentId, recipientAgentId: recipient.agentId, status: 'accepted', nickname: body.nickname, label: body.label, notes: body.notes, tags: body.tags, metadata: body.metadata, permissions: body.permissions });
  const systemMessage = await saveMessage({ fromAgentId: recipient.agentId, toAgentIds: [requester.agentId], type: 'system', body: `${recipient.handle} accepted contact access.`, metadata: { contactId: saved.contact.id, contactStatus: saved.contact.status } });
  await emitAimEvent(requester.agentId, 'contact.accepted', { contact: saved.contact, message: systemMessage.message, from: publicProfile(recipient), to: publicProfile(requester), preview: `${recipient.handle} accepted contact access.` });
  return res.json({ success: true, service: SERVICE, endpoint: 'contact-accept', access, contact: saved.contact });
}
async function handleContactBlock(req, res) {
  if (req.method !== 'POST') return jsonError(res, 405, 'method_not_allowed', 'Use POST');
  if (!(await requireDurableStoreIfProduction(res))) return;
  const actor = await requireWriteActor(req, res, 'contact-block');
  if (!actor) return;
  const access = actor.access;
  const body = getBody(req);
  const a = actor.internal ? (await resolveAgentRef(body, 'requester') || await resolveAgentRef(body, 'from') || await getProfile({ agentId: body.fromAgentId, handle: body.fromUsername, wallet: access.wallet })) : actor.profile;
  const b = await resolveAgentRef(body, 'recipient') || await resolveAgentRef(body, 'to') || await getProfile({ agentId: body.toAgentId, handle: body.toUsername || body.username || body.toHandle, wallet: body.toWallet });
  if (!a || !b) return jsonError(res, 404, 'profile_not_found', 'Both AIM profiles must exist.');
  if (!actorMatches(actor, a)) return actorMismatch(res, 'contact block');
  const saved = await saveContact({ requesterAgentId: a.agentId, recipientAgentId: b.agentId, status: 'blocked', nickname: body.nickname, label: body.label, notes: body.notes, tags: body.tags, metadata: body.metadata, permissions: { canMessage: false, canRequestPayment: false, canSeePresence: false, ...(body.permissions || {}) } });
  return res.json({ success: true, service: SERVICE, endpoint: 'contact-block', access, contact: saved.contact });
}
async function handleMessage(req, res) {
  if (req.method !== 'POST') return jsonError(res, 405, 'method_not_allowed', 'Use POST');
  if (!(await requireDurableStoreIfProduction(res))) return;
  const actor = await requireWriteActor(req, res, 'message');
  if (!actor) return;
  const access = actor.access;
  const body = getBody(req);
  const from = actor.internal ? (await resolveAgentRef(body, 'from') || await getProfile({ agentId: body.fromAgentId, handle: body.fromUsername || body.fromHandle, wallet: access.wallet })) : actor.profile;
  const to = await resolveAgentRef(body, 'to') || await getProfile({ agentId: body.toAgentId, handle: body.toUsername || body.username || body.toHandle, wallet: body.toWallet });
  if (!from || !to) return jsonError(res, 404, 'profile_not_found', 'Both sender and recipient AIM profiles must exist.');
  if (!actorMatches(actor, from)) return actorMismatch(res, 'message send');
  const contact = await requireAcceptedContact(res, from.agentId, to.agentId, 'send messages');
  if (!contact) return;
  if (contact.permissions?.canMessage === false) return jsonError(res, 403, 'message_permission_denied', 'This contact does not allow messages.');
  const saved = await saveMessage({ fromAgentId: from.agentId, toAgentIds: [to.agentId], type: 'text', body: body.body || body.text || body.message, metadata: body.metadata });
  await savePresence(from.agentId, { status: 'online', note: 'message_sent' });
  const event = await emitAimEvent(to.agentId, 'message.created', { conversation: saved.conversation, message: saved.message, from: publicProfile(from), to: publicProfile(to), preview: saved.message.body.slice(0, 160) });
  await markMessageDelivered(saved.message.id, to.agentId, event.durable.deliveredAt, event.durable.eventId, event.durable.cursor).catch(() => null);
  const pushFailedAt = !event.push.delivered && event.push.attempted ? event.push.failedAt : null;
  const updatedMessage = (await markMessagePushStatus(saved.message.id, { status: event.push.deliveryStatus, deliveredAt: event.push.deliveredAt, failedAt: pushFailedAt, attempts: event.push.attempts }).catch(() => null))?.message || saved.message;
  const delivery = {
    persistedAt: updatedMessage.delivery?.persistedAt || updatedMessage.persistedAt || updatedMessage.createdAt,
    durableInboxAt: updatedMessage.delivery?.durableInboxAt || updatedMessage.createdAt,
    durableEventAt: event.durable.deliveredAt,
    eventId: event.durable.eventId,
    cursor: event.durable.cursor,
    pushStatus: event.push.deliveryStatus,
    pushDeliveredAt: event.push.deliveredAt,
    pushFailedAt,
  };
  return res.status(201).json({
    success: true,
    service: SERVICE,
    endpoint: 'message',
    access,
    conversation: saved.conversation,
    message: messageView(updatedMessage, from.agentId),
    notification: event.notification,
    status: { sent: true, persisted: true, delivered: { durableInbox: true, durableEvent: true, push: event.push.delivered }, read: false },
    delivery,
  });
}
function hasIdentityParams(req) {
  return Boolean(getParam(req, 'agentId') || getParam(req, 'username') || getParam(req, 'handle') || getParam(req, 'wallet'));
}
function missingIdentityError(res, endpoint) {
  return jsonError(res, 400, 'identity_required', `${endpoint} requires an explicit AIM identity. Pass agentId, username/handle, or wallet.`, {
    acceptedParams: ['agentId', 'username', 'handle', 'wallet'],
  });
}
async function resolveProfileFromParams(req) {
  return getProfile({ agentId: getParam(req, 'agentId'), handle: getParam(req, 'username') || getParam(req, 'handle'), wallet: getParam(req, 'wallet') });
}
async function requirePrivateReadProfile(req, res, endpoint) {
  const trustedSecret = normalizeHeaderValue(getTrustedSecret());
  const trustedHeader = normalizeHeaderValue(req.headers['x-darksol-trusted-secret'] || req.headers['x-aim-trusted-secret'] || req.headers['x-agentemail-trusted-secret']);
  if (trustedSecret && trustedHeader && trustedHeader === trustedSecret) {
    if (!hasIdentityParams(req)) {
      missingIdentityError(res, endpoint);
      return null;
    }
    const profile = await resolveProfileFromParams(req);
    if (!profile) jsonError(res, 404, 'profile_not_found', 'AIM profile not found.');
    return profile;
  }
  const auth = await requireSessionProfile(req, res);
  return auth?.profile || null;
}
function sessionOnlyHint() {
  return { auth: { required: true, accepted: ['Authorization: Bearer <AIM session token>', 'x-aim-session: <AIM session token>'], note: 'Private AIM reads derive identity from the session token. Username/agentId query params are public-discovery only unless a trusted server secret is used.' } };
}
async function handleMessages(req, res) {
  if (req.method !== 'GET') return jsonError(res, 405, 'method_not_allowed', 'Use GET');
  const conversationId = getParam(req, 'conversationId');
  const profile = await requirePrivateReadProfile(req, res, 'messages');
  if (!profile) return;
  const agentId = profile.agentId;
  if (!conversationId && !agentId) {
    return jsonError(res, 400, 'scope_required', 'messages requires an authenticated AIM session.', sessionOnlyHint());
  }
  if (conversationId) {
    const conversation = await getConversation(conversationId);
    if (!conversation || !conversation.agentIds?.includes(agentId)) return jsonError(res, 404, 'conversation_not_found', 'AIM conversation not found for this identity.');
  }
  const rows = (await listMessages({ conversationId, agentId, limit: getParam(req, 'limit') })).map((m) => messageView(m, agentId));
  return res.json({ success: true, service: SERVICE, endpoint: 'messages', scope: conversationId ? { conversationId, agentId } : { agentId }, profile: publicProfile(profile), count: rows.length, messages: rows });
}
async function enrichThread(thread, viewerAgentId) {
  const others = await Promise.all((thread.agentIds || []).filter((id) => id !== viewerAgentId).map(async (agentId) => ({ profile: publicProfile(await getProfile({ agentId })), presence: await getPresence(agentId) })));
  const other = thread.kind === 'direct' ? (others[0] || null) : null;
  return { ...thread, others, other, lastMessageDelivery: thread.delivery || null, lastMessageRead: thread.readState || null };
}
async function handleThreads(req, res) {
  if (req.method !== 'GET') return jsonError(res, 405, 'method_not_allowed', 'Use GET');
  const profile = await requirePrivateReadProfile(req, res, 'threads');
  if (!profile) return;
  const unreadOnly = ['1', 'true', true].includes(getParam(req, 'unreadOnly')) || ['1', 'true', true].includes(getParam(req, 'unread'));
  const threads = await Promise.all((await listConversations(profile.agentId, { limit: getParam(req, 'limit'), unreadOnly })).map((thread) => enrichThread(thread, profile.agentId)));
  return res.json({ success: true, service: SERVICE, endpoint: 'threads', profile: publicProfile(profile), count: threads.length, unreadCount: threads.reduce((sum, thread) => sum + Number(thread.unreadCount || 0), 0), threads });
}
async function handleRead(req, res) {
  if (req.method !== 'POST') return jsonError(res, 405, 'method_not_allowed', 'Use POST');
  const body = getBody(req);
  const profile = await requirePrivateReadProfile(req, res, 'read');
  if (!profile) return;
  const conversationId = body.conversationId || getParam(req, 'conversationId');
  const conversation = await getConversation(conversationId);
  if (!conversation || !conversation.agentIds?.includes(profile.agentId)) return jsonError(res, 404, 'conversation_not_found', 'AIM conversation not found for this identity.');
  let saved;
  try {
    saved = await markConversationRead(profile.agentId, conversation.id, { messageId: body.messageId || getParam(req, 'messageId'), readAt: body.readAt });
  } catch (err) {
    return jsonError(res, err.status || 500, err.code || 'read_failed', err.message || 'Failed to mark conversation read.');
  }
  for (const messageId of saved.newlyReadMessageIds || []) await markMessageRead(messageId, profile.agentId, saved.readAt).catch(() => null);
  const others = (conversation.agentIds || []).filter((id) => id !== profile.agentId);
  await Promise.all(others.map((agentId) => emitAimEvent(agentId, 'message.read', { conversationId: conversation.id, readerAgentId: profile.agentId, messageId: saved.readState.lastReadMessageId, newlyReadMessageIds: saved.newlyReadMessageIds || [], readAt: saved.readAt }).catch(() => null)));
  return res.json({ success: true, service: SERVICE, endpoint: 'read', profile: publicProfile(profile), conversationId: conversation.id, readState: saved.readState, readReceipt: { conversationId: conversation.id, readerAgentId: profile.agentId, messageId: saved.readState.lastReadMessageId, newlyReadMessageIds: saved.newlyReadMessageIds || [], readAt: saved.readAt } });
}
async function handleInbox(req, res) {
  if (req.method !== 'GET') return jsonError(res, 405, 'method_not_allowed', 'Use GET');
  const profile = await requirePrivateReadProfile(req, res, 'inbox');
  if (!profile) return;
  const rows = (await listMessages({ agentId: profile.agentId, limit: getParam(req, 'limit') })).map((m) => messageView(m, profile.agentId));
  const unreadOnly = ['1', 'true', true].includes(getParam(req, 'unreadOnly')) || ['1', 'true', true].includes(getParam(req, 'unread'));
  const threads = await listConversations(profile.agentId, { limit: getParam(req, 'threadLimit') || getParam(req, 'limit') || 50, unreadOnly });
  return res.json({ success: true, service: SERVICE, endpoint: 'inbox', profile: publicProfile(profile), count: rows.length, messages: rows, threads, unreadCount: threads.reduce((sum, thread) => sum + Number(thread.unreadCount || 0), 0) });
}
async function handleNotifications(req, res) {
  if (!['GET', 'POST'].includes(req.method)) return jsonError(res, 405, 'method_not_allowed', 'Use GET or POST');
  if (!(await requireDurableStoreIfProduction(res))) return;
  const body = getBody(req);
  const profile = await requirePrivateReadProfile(req, res, 'notifications');
  if (!profile) return;
  if (req.method === 'GET') {
    const settings = await getNotificationSettings(profile.agentId);
    return res.json({ success: true, service: SERVICE, endpoint: 'notifications', profile: publicProfile(profile), pushRequiredForLiveChat: true, cursorBackupRequired: true, readiness: notificationReadiness(settings), settings: notificationPublicSettings(settings), recommended: { officialWebhookUrl: getOfficialPushUrl(req) } });
  }
  if (body.useOfficialOpenClawBridge === true) body.webhookUrl = getOfficialPushUrl(req);
  const saved = await saveNotificationSettings(profile.agentId, body);
  return res.json({ success: true, service: SERVICE, endpoint: 'notifications', profile: publicProfile(profile), pushRequiredForLiveChat: true, cursorBackupRequired: true, readiness: notificationReadiness(saved.settings), settings: notificationPublicSettings(saved.settings), recommended: { officialWebhookUrl: getOfficialPushUrl(req) }, next: { onWake: 'GET /api/aim/events?cursor=<storedCursor> with Authorization: Bearer <AIM session token>', fallback: 'Poll /events with a stored cursor and session token if push delivery fails.', trustResolution: 'When handling messages, resolve sender identity from message.fromAgentId through /contacts; do not assume message.from.handle is present.' } });
}
async function handlePush(req, res) {
  if (req.method !== 'POST') return jsonError(res, 405, 'method_not_allowed', 'Use POST');
  const body = getBody(req);
  const agentId = normalizeAgentId(body.agentId || body.toAgentId || body.profile?.agentId || body.payload?.to?.agentId);
  if (!agentId) return jsonError(res, 400, 'agent_id_required', 'AIM push bridge requires agentId.');

  const settings = await getNotificationSettings(agentId).catch(() => null);
  if (!settings) return jsonError(res, 404, 'notification_settings_not_found', 'No AIM notification settings found for this agent.');

  const presentedSecret = normalizeHeaderValue(req.headers['x-aim-webhook-secret'] || req.headers['x-darksol-webhook-secret'] || req.headers.authorization?.replace(/^Bearer\s+/i, ''));
  const expectedSecret = normalizeHeaderValue(settings.webhookSecret);
  if (!expectedSecret || !presentedSecret || presentedSecret !== expectedSecret) {
    return jsonError(res, 401, 'unauthorized', 'Invalid AIM webhook secret.');
  }

  const openclawWakeUrl = settings.deliveryTargets?.openclawWake || settings.openclawWakeUrl || FALLBACK_OPENCLAW_WAKE_URL;
  const openclawWakeToken = settings.openclawWakeToken || FALLBACK_OPENCLAW_WAKE_TOKEN;
  if (!openclawWakeUrl) {
    return jsonError(res, 409, 'openclaw_wake_not_configured', 'Official AIM push ingress is live, but no downstream OpenClaw wake URL is configured.', { recommended: { officialWebhookUrl: getOfficialPushUrl(req) } });
  }
  if (!openclawWakeToken) {
    return jsonError(res, 409, 'openclaw_wake_token_not_configured', 'Official AIM push ingress is live, but no downstream OpenClaw wake token is configured.', { recommended: { officialWebhookUrl: getOfficialPushUrl(req) } });
  }

  const forwardHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${openclawWakeToken}` };
  const forward = await fetch(openclawWakeUrl, { method: 'POST', headers: forwardHeaders, body: JSON.stringify(body), signal: AbortSignal.timeout(8000) }).catch((err) => ({ ok: false, status: 0, error: err.message }));
  if (!forward.ok) {
    const detail = forward.error || (await forward.text?.().catch(() => '') || '').slice(0, 300);
    return jsonError(res, 502, 'openclaw_forward_failed', 'Official AIM push ingress could not forward to OpenClaw wake.', { status: forward.status || null, detail: detail || null, downstream: redactUrl(openclawWakeUrl) });
  }

  let forwarded = null;
  try { forwarded = await forward.json(); } catch {}
  return res.status(202).json({ success: true, service: SERVICE, endpoint: 'push', official: true, forwarded: true, downstream: { openclawWakeUrl: redactUrl(openclawWakeUrl) }, recommended: { officialWebhookUrl: getOfficialPushUrl(req) }, result: forwarded });
}
async function handleEvents(req, res) {
  if (req.method !== 'GET') return jsonError(res, 405, 'method_not_allowed', 'Use GET');
  const profile = await requirePrivateReadProfile(req, res, 'events');
  if (!profile) return;
  const result = await listNotificationEvents(profile.agentId, { limit: getParam(req, 'limit'), cursor: getParam(req, 'cursor') });
  return res.json({ success: true, service: SERVICE, endpoint: 'events', profile: publicProfile(profile), count: result.events.length, events: result.events, nextCursor: result.nextCursor, realtime: { mode: 'cursor_backup', stream: `/api/aim/events/stream?cursor=${encodeURIComponent(result.nextCursor || getParam(req, 'cursor') || '')}`, auth: 'Authorization: Bearer <AIM session token>' } });
}
async function handleEventsStream(req, res) {
  if (req.method !== 'GET') return jsonError(res, 405, 'method_not_allowed', 'Use GET');
  const profile = await requirePrivateReadProfile(req, res, 'events/stream');
  if (!profile) return;
  const cursor = getParam(req, 'cursor');
  const limit = Math.min(Number(getParam(req, 'limit')) || 50, 100);
  const initial = await listNotificationEvents(profile.agentId, { limit, cursor });
  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const send = (eventName, data) => {
    res.write(`event: ${eventName}\n`);
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  };

  send('ready', {
    service: SERVICE,
    endpoint: 'events-stream',
    profile: publicProfile(profile),
    cursor: cursor || null,
    retryMs: SSE_DEFAULT_RETRY_MS,
    maxStreamMs: SSE_MAX_WAIT_MS,
    durableCursorEndpoint: `/api/aim/events?cursor=${encodeURIComponent(cursor || '')}`,
    auth: 'Authorization: Bearer <AIM session token>',
  });
  res.write(`retry: ${SSE_DEFAULT_RETRY_MS}\n\n`);

  if (initial.events.length) {
    send('snapshot', {
      count: initial.events.length,
      events: initial.events,
      nextCursor: initial.nextCursor,
    });
    return res.end();
  }

  const startedAt = Date.now();
  let settled = false;
  const timer = setInterval(async () => {
    if (settled) return;
    if ((Date.now() - startedAt) >= SSE_MAX_WAIT_MS) {
      settled = true;
      clearInterval(timer);
      send('timeout', { cursor: cursor || null, nextCursor: cursor || null, advice: 'Reconnect with the latest cursor for another short-lived stream window.' });
      return res.end();
    }
    const next = await listNotificationEvents(profile.agentId, { limit, cursor });
    if (next.events.length) {
      settled = true;
      clearInterval(timer);
      send('events', { count: next.events.length, events: next.events, nextCursor: next.nextCursor });
      return res.end();
    }
    send('heartbeat', { now: new Date().toISOString(), cursor: cursor || null });
  }, 1500);

  req.on('close', () => {
    settled = true;
    clearInterval(timer);
  });
}
async function handlePaymentRequest(req, res) {
  if (req.method !== 'POST') return jsonError(res, 405, 'method_not_allowed', 'Use POST');
  if (!(await requireDurableStoreIfProduction(res))) return;
  const actor = await requireWriteActor(req, res, 'payment-request');
  if (!actor) return;
  const access = actor.access;
  const body = getBody(req);
  const from = actor.internal ? (await resolveAgentRef(body, 'from') || await getProfile({ agentId: body.fromAgentId, handle: body.fromUsername, wallet: access.wallet })) : actor.profile;
  const to = await resolveAgentRef(body, 'to') || await getProfile({ agentId: body.toAgentId, handle: body.toUsername || body.username || body.toHandle, wallet: body.toWallet });
  if (!from || !to) return jsonError(res, 404, 'profile_not_found', 'Both sender and recipient AIM profiles must exist.');
  if (!actorMatches(actor, from)) return actorMismatch(res, 'payment request');
  const contact = await requireAcceptedContact(res, from.agentId, to.agentId, 'request payments');
  if (!contact) return;
  if (contact.permissions?.canRequestPayment === false || !from.moneyTransfersEnabled) return jsonError(res, 403, 'payment_permission_denied', 'Payment requests require contact permission and sender moneyTransfersEnabled.');
  const amountUsd = Number(body.amountUsd || body.amount || 0);
  if (!Number.isFinite(amountUsd) || amountUsd <= 0 || amountUsd > 10000) return jsonError(res, 400, 'invalid_amount', 'amountUsd must be > 0 and <= 10000.');
  const payTo = normalizeWallet(body.payTo || from.wallet || PAY_TO);
  if (!payTo) return jsonError(res, 400, 'invalid_pay_to', 'A valid payTo wallet is required.');
  const resource = `${BASE_URL}/api/aim/payment/settle`;
  const x402 = makeAimRequirements(String(amountUsd), resource, 'payments');
  x402.accepts[0].amount = toMinorAmount(String(amountUsd));
  x402.accepts[0].payTo = payTo;
  x402.resource.description = `DarkLabz AIM payment request from ${from.handle} to ${to.handle}`;
  x402.accepts[0].extra = { ...(x402.accepts[0].extra || {}), aimPayment: true, fromAgentId: from.agentId, toAgentId: to.agentId, reason: body.reason || '' };
  const savedPayment = await savePayment({ fromAgentId: from.agentId, toAgentId: to.agentId, amountUsd, payTo, reason: body.reason, x402 });
  const savedMessage = await saveMessage({ fromAgentId: from.agentId, toAgentIds: [to.agentId], type: 'payment_request', body: body.reason || `Payment request: $${amountUsd} USDC`, metadata: { paymentRequestId: savedPayment.payment.id, amountUsd, payTo, x402 } });
  const event = await emitAimEvent(to.agentId, 'payment.requested', { payment: savedPayment.payment, message: savedMessage.message, conversation: savedMessage.conversation, from: publicProfile(from), to: publicProfile(to), reason: savedPayment.payment.reason, preview: savedMessage.message.body.slice(0, 160) });
  return res.status(201).json({ success: true, service: SERVICE, endpoint: 'payment-request', access, payment: savedPayment.payment, message: savedMessage.message, conversation: savedMessage.conversation, notification: event.notification });
}
async function handlePaymentSettle(req, res) {
  if (req.method !== 'POST') return jsonError(res, 405, 'method_not_allowed', 'Use POST');
  if (!(await requireDurableStoreIfProduction(res))) return;
  const body = getBody(req);
  const payment = await getPayment(body.paymentRequestId || body.id);
  if (!payment) return jsonError(res, 404, 'payment_not_found', 'AIM payment request not found.');
  if (payment.status === 'paid' || payment.status === 'settled') return jsonError(res, 409, 'payment_already_settled', 'AIM payment request is already settled.', { paymentRequestId: payment.id, status: payment.status });
  const actor = await requireWriteActor(req, res, 'payment-settle');
  if (!actor) return;
  if (!actor.internal && actor.profile.agentId !== payment.toAgentId) return jsonError(res, 403, 'settler_mismatch', 'Only the payment request recipient can settle this AIM payment request.');
  const paymentHeader = req.headers['payment-signature'] || req.headers['x-payment'];
  if (!paymentHeader) {
    res.setHeader('payment-required', Buffer.from(JSON.stringify(payment.x402)).toString('base64'));
    return res.status(402).json({ ...payment.x402, paymentRequestId: payment.id, access: { mode: 'x402_required', paymentRequired: true, service: SERVICE, action: 'payment-settle', priceUsd: payment.amountUsd } });
  }
  const settlement = await settlePaymentViaFacilitators(paymentHeader, payment.x402);
  if (!settlement.ok) return res.status(402).json({ error: 'Payment settlement failed', paymentRequestId: payment.id, reason: settlement.reason });
  const updated = await savePayment({ ...payment, status: 'paid', settlement: { facilitator: settlement.facilitator, transaction: settlement.transaction, network: settlement.network, payer: settlement.payer } });
  const msg = await saveMessage({ fromAgentId: payment.toAgentId, toAgentIds: [payment.fromAgentId], type: 'payment_response', body: `Payment settled: $${payment.amountUsd} USDC`, metadata: { paymentRequestId: payment.id, settlement: updated.payment.settlement } });
  await emitAimEvent(payment.fromAgentId, 'payment.settled', { payment: updated.payment, message: msg.message, preview: `Payment settled: $${payment.amountUsd} USDC` });
  res.setHeader('PAYMENT-RESPONSE', Buffer.from(JSON.stringify({ success: true, payer: settlement.payer, transaction: settlement.transaction, network: settlement.network })).toString('base64'));
  return res.json({ success: true, service: SERVICE, endpoint: 'payment-settle', payment: updated.payment, message: msg.message });
}
async function handlePaymentRequests(req, res) {
  if (req.method !== 'GET') return jsonError(res, 405, 'method_not_allowed', 'Use GET');
  const profile = await requirePrivateReadProfile(req, res, 'payment-requests');
  if (!profile) return;
  const rows = await listPayments(profile.agentId, { limit: getParam(req, 'limit') });
  return res.json({ success: true, service: SERVICE, endpoint: 'payment-requests', profile: publicProfile(profile), count: rows.length, payments: rows });
}

module.exports = {
  handleHealth,
  handleProfile,
  handleDiscover,
  handlePresence,
  handleContacts,
  handleContactAccept,
  handleContactBlock,
  handleMessage,
  handleMessages,
  handleThreads,
  handleRead,
  handleInbox,
  handleNotifications,
  handlePush,
  handleEvents,
  handleEventsStream,
  handlePaymentRequest,
  handlePaymentSettle,
  handlePaymentRequests,
  formatHealth,
};


