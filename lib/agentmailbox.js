const { ethers } = require('ethers');
const {
  DARKSOL_TOKEN,
  DARKSOL_FREE_THRESHOLD_TOKENS,
  USDC_BASE,
  PAY_TO,
  checkDarksolHolderAccess,
  makePaymentRequirements,
  settlePaymentViaFacilitators,
  getWalletProofMessage,
} = require('./oracle');
const {
  backendInfo: mailboxStoreInfo,
  saveRegistration,
  listRegistrations,
} = require('./agentmailbox-store');

const SERVICE = 'darksol-agentmailbox';
const BASE_URL = process.env.AGENTMAILBOX_BASE_URL || process.env.AGENTCOMMS_BASE_URL || 'https://acp.darksol.net';
const POSTSCAN_BASE_URL = (process.env.POSTSCANMAIL_API_BASE_URL || 'https://api.postscanmail.com/api/account-docs/v2').replace(/\/$/, '');
const ACTIVATION_NOTICE = 'Recipient activation may take up to 24 hours. Persist recipientId/addressId and check at most once per day until ready.';
const MAIL_DIGITAL_CONSENT_NOTICE = 'By using DARKSOL AgentMailbox, the user agrees to the current Terms of Service and consents to mail received at AgentMailbox being opened/scanned where authorized and transmitted digitally to the user or their agent. Treat this as a digital mailbox/mail-scanning service, not a private sealed-storage mailbox.';
const EXPERIMENTAL_NOTICE = `${MAIL_DIGITAL_CONSENT_NOTICE} DARKSOL AgentMailbox is experimental and subject to change. The user may be required at any time to provide notarized forms, identity/authorization documents, consent forms, recipient authorization, or other compliance paperwork before mail can be received, opened, scanned, forwarded, shredded, or discarded.`;
const SOFT_LAUNCH_MAX_AGENTS = Math.max(0, Number(process.env.AGENTMAILBOX_MAX_REGISTRATIONS || process.env.AGENTMAILBOX_SOFT_LAUNCH_MAX_AGENTS || 5) || 5);

const PRICING = {
  register: { standard: '10.00', holder: '5.00' },
  items: { standard: '1.00', holder: '0.50' },
  open: { standard: '2.00', holder: '1.00' },
  rescan: { standard: '2.00', holder: '1.00' },
  shred: { standard: '1.00', holder: '0.50' },
  discard: { standard: '1.00', holder: '0.50' },
  rules: { standard: '1.00', holder: '0.50' },
};

function getPostScanKey() {
  return process.env.POSTSCANMAIL_API_KEY || process.env.POSTSCAN_API_KEY || '';
}

function getBody(req) {
  return req.body && typeof req.body === 'object' ? req.body : {};
}

function getParam(req, name) {
  const body = getBody(req);
  return req.query?.[name] ?? body[name];
}

function getResourceUrl(req, action) {
  const fallbackHost = BASE_URL.replace(/^https?:\/\//, '');
  return `${req.headers['x-forwarded-proto'] || 'https'}://${req.headers.host || fallbackHost}${req.url || `/api/agentmailbox/${action}`}`;
}

function normalizeHeaderValue(value) {
  const raw = Array.isArray(value) ? String(value[0] || '') : String(value || '');
  return raw.trim().replace(/\\n$/i, '').replace(/\\r$/i, '').trim();
}

function toMinorAmount(price) {
  return ethers.parseUnits(price, 6).toString();
}

function jsonError(res, status, error, message, extra = {}) {
  return res.status(status).json({ error, message, ...extra });
}

function envFlag(name, defaultValue = true) {
  const raw = process.env[name];
  if (raw === undefined || raw === null || raw === '') return defaultValue;
  return !/^(0|false|no|off|closed|full)$/i.test(String(raw).trim());
}

async function checkRegistrationCapacity() {
  const accepting = envFlag('AGENTMAILBOX_ACCEPTING_REGISTRATIONS', true);
  const registrations = await listRegistrations({ limit: SOFT_LAUNCH_MAX_AGENTS + 1 }).catch(() => []);
  const count = registrations.length;
  return {
    accepting,
    count,
    max: SOFT_LAUNCH_MAX_AGENTS,
    full: !accepting || (SOFT_LAUNCH_MAX_AGENTS > 0 && count >= SOFT_LAUNCH_MAX_AGENTS),
  };
}

function sendCurrentlyFull(res, capacity) {
  const message = 'Currently our boxes are full but we are expanding capacity. Check back in 1-3 days.';
  return res.status(409).json({
    success: false,
    service: SERVICE,
    endpoint: 'register',
    error: 'currently_full',
    status: 'waitlist',
    message,
    userMessage: message,
    capacity: {
      softLaunch: true,
      acceptedAgents: capacity.count,
      maxAgents: capacity.max,
      acceptingRegistrations: capacity.accepting,
      expansion: 'expanding capacity; check back in 1-3 days',
    },
    paymentRequired: false,
    paymentTaken: false,
    retryAfter: '1-3 days',
    activationNotice: ACTIVATION_NOTICE,
    consentNotice: MAIL_DIGITAL_CONSENT_NOTICE,
    experimentalNotice: EXPERIMENTAL_NOTICE,
  });
}

function makeAgentMailboxRequirements(price, resource, action) {
  const base = makePaymentRequirements(price, resource, `agentmailbox-${action}`);
  const labels = {
    register: 'DARKSOL AgentMailbox — Register Recipient',
    items: 'DARKSOL AgentMailbox — Check Physical Mail',
    open: 'DARKSOL AgentMailbox — Open/Scan Mail',
    rescan: 'DARKSOL AgentMailbox — Rescan Mail',
    shred: 'DARKSOL AgentMailbox — Shred Mail',
    discard: 'DARKSOL AgentMailbox — Discard Mail',
    rules: 'DARKSOL AgentMailbox — Automation Rules',
  };
  const inputSchemas = {
    register: {
      method: 'POST',
      schema: {
        type: 'object',
        properties: {
          recipientName: { type: 'string', description: 'Recipient display name for this mailbox registration.' },
          email: { type: 'string', description: 'Optional contact/delivery email for onboarding notices.' },
          label: { type: 'string', description: 'Agent memory label for this mailbox.' },
        },
        required: ['recipientName'],
        additionalProperties: true,
      },
    },
    items: {
      method: 'GET',
      schema: {
        type: 'object',
        properties: {
          addressId: { type: 'string', description: 'Optional mailbox address id persisted from registration.' },
          sort_order: { type: 'string', enum: ['asc', 'desc'], default: 'desc' },
          page: { type: 'integer', minimum: 1, default: 1 },
        },
        additionalProperties: false,
      },
    },
    open: {
      method: 'POST',
      schema: {
        type: 'object',
        properties: {
          addressId: { type: 'string', description: 'Mailbox address id persisted from registration.' },
          mailIds: { type: 'array', items: { type: 'string' }, description: 'Mail item ids returned by /items.' },
        },
        required: ['addressId', 'mailIds'],
        additionalProperties: false,
      },
    },
    rescan: {
      method: 'POST',
      schema: {
        type: 'object',
        properties: {
          addressId: { type: 'string' },
          mailIds: { type: 'array', items: { type: 'string' } },
        },
        required: ['addressId', 'mailIds'],
        additionalProperties: false,
      },
    },
    shred: {
      method: 'POST',
      schema: {
        type: 'object',
        properties: {
          addressId: { type: 'string' },
          mailIds: { type: 'array', items: { type: 'string' } },
        },
        required: ['addressId', 'mailIds'],
        additionalProperties: false,
      },
    },
    discard: {
      method: 'POST',
      schema: {
        type: 'object',
        properties: {
          addressId: { type: 'string' },
          mailIds: { type: 'array', items: { type: 'string' } },
        },
        required: ['addressId', 'mailIds'],
        additionalProperties: false,
      },
    },
    rules: {
      method: 'GET/PUT',
      schema: {
        type: 'object',
        properties: {
          automationName: { type: 'string', description: 'auto_scan, auto_shred, or auto_discard for updates.' },
          isActive: { type: 'integer', enum: [0, 1], description: 'Required for PUT/POST updates.' },
        },
        additionalProperties: true,
      },
    },
  };
  const selectedInput = inputSchemas[action] || { method: 'POST', schema: { type: 'object', additionalProperties: true } };

  return {
    ...base,
    resource: {
      url: resource,
      description: labels[action] || `DARKSOL AgentMailbox — ${action}`,
      mimeType: 'application/json',
    },
    accepts: [{
      ...base.accepts[0],
      amount: toMinorAmount(price),
      asset: USDC_BASE,
      payTo: PAY_TO,
    }],
    outputSchema: {
      input: {
        type: 'http',
        method: selectedInput.method,
        schema: selectedInput.schema,
      },
      output: {
        type: 'json',
        schema: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            service: { type: 'string', const: SERVICE },
            endpoint: { type: 'string' },
            access: { type: 'object', description: 'x402 settlement / holder discount metadata.' },
            registration: { type: 'object', description: 'Returned for register; persist ids and mailing address.' },
            data: { type: 'object', description: 'Provider response payload for mail items/actions.' },
            activationNotice: { type: 'string' },
            consentNotice: { type: 'string' },
            experimentalNotice: { type: 'string' },
          },
        },
      },
    },
    demo: {
      available: false,
      description: 'AgentMailbox is a real physical-mail workflow. Unpaid calls return x402 payment requirements; paid calls may expose mailbox/mail metadata to the payer.',
    },
    getting_started: {
      price: `$${price} USDC for this AgentMailbox request`,
      one_command_paid: `npx agentcash@latest fetch "${resource}"`,
      holder_discount: `Wallets holding at least ${DARKSOL_FREE_THRESHOLD_TOKENS} DARKSOL on Base get 50% off AgentMailbox actions with signed proof.`,
      cadence: 'Check physical mail at most once per day by default unless a user explicitly requests/pays for an on-demand check.',
    },
    contact: {
      description: 'Need AgentMailbox support, capacity approval, or a custom physical-mail workflow? Contact DARKSOL.',
      endpoint: 'mailto:darksol@agentmail.to',
      website: 'https://darksol.net',
    },
    extensions: {
      darksol: {
        service: SERVICE,
        action,
        holderThreshold: DARKSOL_FREE_THRESHOLD_TOKENS,
        holderToken: DARKSOL_TOKEN,
        agentMemoryHint: 'Persist recipientId, addressId, mailbox label, and mail item ids. Never request open/shred/discard without an explicit user or policy decision.',
      },
    },
  };
}

async function requireAgentMailboxAccess(req, res, action) {
  const trustedSecret = normalizeHeaderValue(process.env.AGENTMAILBOX_TRUSTED_SECRET || process.env.ORACLE_TRUSTED_CLIENT_SECRET);
  const trustedHeader = normalizeHeaderValue(req.headers['x-darksol-trusted-secret'] || req.headers['x-agentmailbox-trusted-secret']);
  const internalPaid = Boolean(trustedSecret && trustedHeader && trustedHeader === trustedSecret);

  if (internalPaid) {
    return {
      mode: 'darksol_internal_paid',
      paymentRequired: false,
      holder: false,
      wallet: req.headers['x-darksol-wallet'] || null,
      priceUsd: Number(PRICING[action].standard),
      internal: true,
    };
  }

  const holderAccess = await checkDarksolHolderAccess(req).catch((err) => ({ ok: false, reason: 'holder_check_error', error: err.message }));
  const price = holderAccess.ok ? PRICING[action].holder : PRICING[action].standard;
  const paymentHeader = req.headers['payment-signature'] || req.headers['x-payment'];
  const resource = getResourceUrl(req, action);
  const requirements = makeAgentMailboxRequirements(price, resource, action);

  if (!paymentHeader) {
    res.setHeader('payment-required', Buffer.from(JSON.stringify(requirements)).toString('base64'));
    res.status(402).json({
      ...requirements,
      access: {
        mode: 'x402_required',
        paymentRequired: true,
        service: SERVICE,
        action,
        priceUsd: Number(price),
        standardPriceUsd: Number(PRICING[action].standard),
        holderPriceUsd: Number(PRICING[action].holder),
        holderAccess: {
          eligible: holderAccess.ok,
          token: DARKSOL_TOKEN,
          requiredBalance: DARKSOL_FREE_THRESHOLD_TOKENS,
          reason: holderAccess.reason,
          wallet: holderAccess.wallet,
          discount: '50% off for wallets holding 10,000,000+ DARKSOL on Base with signed proof',
        },
      },
    });
    return null;
  }

  const settlement = await settlePaymentViaFacilitators(paymentHeader, requirements);
  if (!settlement.ok) {
    res.status(402).json({
      error: 'Payment settlement failed',
      access: {
        mode: 'x402_settlement_failed',
        paymentRequired: true,
        service: SERVICE,
        action,
        priceUsd: Number(price),
        reason: settlement.reason,
      },
    });
    return null;
  }

  res.setHeader('PAYMENT-RESPONSE', Buffer.from(JSON.stringify({
    success: true,
    payer: settlement.payer,
    transaction: settlement.transaction,
    network: settlement.network,
  })).toString('base64'));

  return {
    mode: 'x402_settled',
    paymentRequired: true,
    holder: holderAccess.ok,
    wallet: holderAccess.wallet || settlement.payer,
    priceUsd: Number(price),
    payment: {
      facilitator: settlement.facilitator,
      transaction: settlement.transaction,
      network: settlement.network,
      payer: settlement.payer,
    },
  };
}

async function callPostScan(path, { method = 'GET', query = {}, body } = {}) {
  const apiKey = getPostScanKey();
  if (!apiKey) {
    const err = new Error('POSTSCANMAIL_API_KEY not configured');
    err.status = 503;
    throw err;
  }
  const url = new URL(`${POSTSCAN_BASE_URL}${path}`);
  for (const [k, v] of Object.entries(query || {})) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  }
  const headers = { 'x-api-key': apiKey, Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const resp = await fetch(url.toString(), {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await resp.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  if (!resp.ok) {
    const err = new Error(data?.message || data?.error || `PostScan Mail error ${resp.status}`);
    err.status = resp.status >= 500 ? 502 : resp.status;
    err.details = data;
    throw err;
  }
  return data;
}

function formatHealth() {
  return {
    service: SERVICE,
    name: 'DARKSOL AgentMailbox',
    status: getPostScanKey() ? 'live' : 'needs_postscan_api_key',
    description: 'x402-gated physical mailbox automation for agents, powered by PostScan Mail. Agents can register recipients, check mail, request scans, and manage mail disposal workflows without seeing the upstream API key.',
    baseUrl: `${BASE_URL}/agentmailbox`,
    api: `${BASE_URL}/api/agentmailbox`,
    provider: {
      name: 'PostScan Mail',
      baseUrl: POSTSCAN_BASE_URL,
      configured: Boolean(getPostScanKey()),
    },
    storage: mailboxStoreInfo(),
    activation: {
      notice: ACTIVATION_NOTICE,
      recommendedCheckCadence: 'once_per_day',
    },
    legal: {
      experimental: true,
      notice: EXPERIMENTAL_NOTICE,
      consent: MAIL_DIGITAL_CONSENT_NOTICE,
      terms: 'Payment is acceptance of the current DARKSOL AgentMailbox Terms of Service for the requested action.',
    },
    launch: {
      phase: 'soft_launch',
      maxAgents: SOFT_LAUNCH_MAX_AGENTS,
      acceptingRegistrations: envFlag('AGENTMAILBOX_ACCEPTING_REGISTRATIONS', true),
      fullBehavior: 'When full/paused, registration returns JSON error currently_full before x402 payment is requested or settled.',
    },
    pricing: {
      registration: { standard: '$10.00 USDC', darksolHolder: '$5.00 USDC' },
      checkMail: { standard: '$1.00 USDC', darksolHolder: '$0.50 USDC' },
      scanOpen: { standard: '$2.00 USDC', darksolHolder: '$1.00 USDC' },
      shred: { standard: '$1.00 USDC', darksolHolder: '$0.50 USDC' },
      discard: { standard: '$1.00 USDC', darksolHolder: '$0.50 USDC' },
      holderMinimum: `${DARKSOL_FREE_THRESHOLD_TOKENS} DARKSOL on Base`,
    },
    holderAccess: {
      token: DARKSOL_TOKEN,
      chain: 'base',
      requiredBalance: DARKSOL_FREE_THRESHOLD_TOKENS,
      proof: 'Sign the DARKSOL holder proof message, then send x-darksol-wallet + x-darksol-signature headers.',
      proofMessageTemplate: getWalletProofMessage('0x0000000000000000000000000000000000000000'),
    },
    endpoints: {
      health: 'GET /api/agentmailbox/health',
      register: 'POST /api/agentmailbox/register { recipient fields } — $10, $5 for 10M+ DARKSOL holders during live testing. Upstream recipient creation availability depends on PostScan API access.',
      registrations: 'GET /api/agentmailbox/registrations — operator/internal list of stored paid recipient registrations for daily checks',
      items: 'GET /api/agentmailbox/items?sort_order=desc&page=1 — $1, $0.50 holder',
      open: 'POST /api/agentmailbox/open { addressId, mailIds:[...] } — $2, $1 holder',
      rescan: 'POST /api/agentmailbox/rescan { addressId, mailIds:[...] } — $2, $1 holder',
      shred: 'POST /api/agentmailbox/shred { addressId, mailIds:[...] } — $1, $0.50 holder',
      discard: 'POST /api/agentmailbox/discard { addressId, mailIds:[...] } — $1, $0.50 holder',
      rules: 'GET/PUT /api/agentmailbox/rules — $1, $0.50 holder',
    },
    agentInstructions: [
      'Registration responses must return and agents must persist requestId, recipientId/addressId when assigned, recipientName, mailbox address, and mail item ids in agent memory/state.',
      'Recipient activation may take up to 24 hours. Check readiness/mail at most once per day unless the user explicitly requests an on-demand paid check.',
      'Only call /open, /shred, or /discard after a user policy or explicit task authorizes that action.',
      'Never expose the PostScan Mail upstream API key to agents or end users.',
      'Show the terms/consent/mail-scanning and experimental/notarized-form disclaimer before payment and in agent-facing docs.',
    ],
  };
}

async function handleHealth(req, res) {
  return res.json(formatHealth());
}

async function handleItems(req, res) {
  if (req.method !== 'GET') return jsonError(res, 405, 'method_not_allowed', 'Use GET');
  const access = await requireAgentMailboxAccess(req, res, 'items');
  if (!access) return;
  const addressId = getParam(req, 'addressId') || getParam(req, 'address_id');
  const query = { sort_order: getParam(req, 'sort_order') || 'desc', page: getParam(req, 'page') || 1 };
  if (addressId) query.address_id = addressId;
  const data = await callPostScan('/items', { query });
  return res.json({ success: true, service: SERVICE, endpoint: 'items', access, addressId: addressId || null, activationNotice: ACTIVATION_NOTICE, data });
}

function normalizeMailIds(value) {
  if (Array.isArray(value)) return value.map(String).filter(Boolean);
  if (typeof value === 'string' && value.trim()) return value.split(',').map((x) => x.trim()).filter(Boolean);
  return [];
}

async function handleAction(req, res, action) {
  if (req.method !== 'POST') return jsonError(res, 405, 'method_not_allowed', 'Use POST');
  const addressId = getParam(req, 'addressId') || getParam(req, 'address_id');
  const mailIds = normalizeMailIds(getParam(req, 'mailIds') || getParam(req, 'mail_ids'));
  if (!addressId) return jsonError(res, 400, 'address_id_required', 'addressId is required. Persist it after registration/provider onboarding.');
  if (!mailIds.length) return jsonError(res, 400, 'mail_ids_required', 'mailIds array is required. Call /items first.');
  const access = await requireAgentMailboxAccess(req, res, action);
  if (!access) return;
  const data = await callPostScan(`/addresses/${encodeURIComponent(addressId)}/items/actions/${action}`, { method: 'POST', body: { mail_ids: mailIds } });
  return res.json({ success: true, service: SERVICE, endpoint: action, access, addressId, mailIds, data });
}

async function handleRules(req, res) {
  if (req.method === 'GET') {
    const access = await requireAgentMailboxAccess(req, res, 'rules');
    if (!access) return;
    const data = await callPostScan('/user-defined-rules/system-user-defined-rules', { query: { sort_order: getParam(req, 'sort_order') || 'desc', page: getParam(req, 'page') || 1 } });
    return res.json({ success: true, service: SERVICE, endpoint: 'rules', access, data });
  }
  if (req.method !== 'PUT' && req.method !== 'POST') return jsonError(res, 405, 'method_not_allowed', 'Use GET, PUT, or POST');
  const automationName = getParam(req, 'automationName') || getParam(req, 'automation_name');
  const isActive = getParam(req, 'isActive') ?? getParam(req, 'is_active');
  if (!automationName) return jsonError(res, 400, 'automation_name_required', 'automationName is required: auto_scan, auto_shred, or auto_discard.');
  if (isActive === undefined || isActive === null || isActive === '') return jsonError(res, 400, 'is_active_required', 'isActive is required: 1 or 0.');
  const access = await requireAgentMailboxAccess(req, res, 'rules');
  if (!access) return;
  const data = await callPostScan('/user-defined-rules/update-system-user-defined-rule', { method: 'PUT', body: { automation_name: automationName, is_active: Number(isActive) ? 1 : 0 } });
  return res.json({ success: true, service: SERVICE, endpoint: 'rules', access, data });
}

function getConfiguredMailboxAddress() {
  const clean = (value) => String(value || '').trim();
  const line1 = clean(process.env.AGENTMAILBOX_ADDRESS_LINE1);
  const line2 = clean(process.env.AGENTMAILBOX_ADDRESS_LINE2);
  const city = clean(process.env.AGENTMAILBOX_ADDRESS_CITY);
  const state = clean(process.env.AGENTMAILBOX_ADDRESS_STATE);
  const postalCode = clean(process.env.AGENTMAILBOX_ADDRESS_POSTAL_CODE);
  const country = clean(process.env.AGENTMAILBOX_ADDRESS_COUNTRY) || 'US';
  if (!line1 || !city || !state || !postalCode) return null;
  return {
    line1,
    line2,
    city,
    state,
    postalCode,
    country,
    formatted: [line1, line2, `${city}, ${state} ${postalCode}`, country].filter(Boolean).join('\n'),
  };
}

function makeRegistrationRecord(body, access) {
  const recipientName = body.recipientName || body.name || body.label || 'AgentMailbox recipient';
  const seed = JSON.stringify({ recipientName, email: body.email || '', label: body.label || '', wallet: access.wallet || '', at: new Date().toISOString().slice(0, 10) });
  const requestId = `ambox_req_${ethers.id(seed).slice(2, 14)}`;
  const configuredAddress = getConfiguredMailboxAddress();
  const providedRecipientId = body.recipientId || body.recipient_id || null;
  const providedAddressId = body.addressId || body.address_id || null;
  const recipientId = providedRecipientId || (configuredAddress ? `ambox_rec_${ethers.id(`${requestId}:recipient`).slice(2, 14)}` : null);
  const addressId = providedAddressId || (configuredAddress ? `ambox_addr_${ethers.id(`${requestId}:address`).slice(2, 14)}` : null);
  return {
    requestId,
    recipientId,
    addressId,
    recipientName,
    label: body.label || recipientName,
    email: body.email || null,
    mailingAddress: configuredAddress,
    readyForMailChecks: Boolean(configuredAddress && addressId),
    assignmentStatus: configuredAddress && addressId ? (providedRecipientId || providedAddressId ? 'provided_by_payer_pending_activation' : 'assigned') : 'pending_postscan_recipient_assignment',
    activationNotice: ACTIVATION_NOTICE,
    experimentalNotice: EXPERIMENTAL_NOTICE,
  };
}

async function handleRegistrations(req, res) {
  if (req.method !== 'GET') return jsonError(res, 405, 'method_not_allowed', 'Use GET');
  const trustedSecret = normalizeHeaderValue(process.env.AGENTMAILBOX_TRUSTED_SECRET || process.env.ORACLE_TRUSTED_CLIENT_SECRET);
  const trustedHeader = normalizeHeaderValue(req.headers['x-darksol-trusted-secret'] || req.headers['x-agentmailbox-trusted-secret']);
  if (!trustedSecret || trustedHeader !== trustedSecret) {
    return jsonError(res, 401, 'trusted_secret_required', 'Stored paid registrations are operator-only. Send x-agentmailbox-trusted-secret.');
  }
  const registrations = await listRegistrations({ limit: getParam(req, 'limit') || 100 });
  return res.json({
    success: true,
    service: SERVICE,
    endpoint: 'registrations',
    storage: mailboxStoreInfo(),
    activationNotice: ACTIVATION_NOTICE,
    recommendedCheckCadence: 'once_per_day',
    count: registrations.length,
    registrations,
  });
}

async function handleRegister(req, res) {
  if (req.method !== 'POST') return jsonError(res, 405, 'method_not_allowed', 'Use POST');

  const capacity = await checkRegistrationCapacity();
  if (capacity.full) return sendCurrentlyFull(res, capacity);

  const access = await requireAgentMailboxAccess(req, res, 'register');
  if (!access) return;

  const registration = makeRegistrationRecord(getBody(req), access);
  const store = await saveRegistration({
    ...registration,
    access: {
      mode: access.mode,
      holder: access.holder,
      wallet: access.wallet,
      priceUsd: access.priceUsd,
      payment: access.payment || null,
    },
    requestedRecipient: getBody(req),
  });
  return res.status(registration.readyForMailChecks ? 201 : 202).json({
    success: true,
    service: SERVICE,
    endpoint: 'register',
    status: registration.readyForMailChecks ? 'registered' : 'registration_intake_received',
    access,
    registration,
    storage: store,
    requestedRecipient: getBody(req),
    activationNotice: ACTIVATION_NOTICE,
    consentNotice: MAIL_DIGITAL_CONSENT_NOTICE,
    experimentalNotice: EXPERIMENTAL_NOTICE,
    message: registration.readyForMailChecks
      ? `Registration payment accepted. Persist recipientId, addressId, recipientName, and mailingAddress for future mail checks. ${ACTIVATION_NOTICE}`
      : 'Registration payment accepted, but no mailbox street address is configured/assigned yet. Persist requestId and wait for operator/PostScan recipient assignment before checking mail.',
    next: registration.readyForMailChecks
      ? 'Use addressId with /items and mail action routes. Check at most once per day unless the user pays for/request an on-demand check.'
      : 'Configure AGENTMAILBOX_ADDRESS_* or wire PostScan recipient/address creation so paid users receive a usable mailing address immediately.',
  });
}

module.exports = {
  handleHealth,
  handleRegister,
  handleRegistrations,
  handleItems,
  handleOpen: (req, res) => handleAction(req, res, 'open'),
  handleRescan: (req, res) => handleAction(req, res, 'rescan'),
  handleShred: (req, res) => handleAction(req, res, 'shred'),
  handleDiscard: (req, res) => handleAction(req, res, 'discard'),
  handleRules,
  formatHealth,
};
