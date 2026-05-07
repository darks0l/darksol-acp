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
  telnyxEnabled,
  searchTelnyxNumbers,
  provisionTelnyxNumber,
  listTelnyxMessages,
  sendTelnyxMessage,
} = require('./agentcomms-providers');
const {
  handleTelnyxWebhook,
  listInboundEvents,
} = require('./agentcomms-webhooks');
const {
  PREMIUM_LINE_TERM_DAYS,
  backendInfo: getAgentCommsStoreInfo,
  saveLine,
  listLines,
} = require('./agentcomms-store');

const SERVICE = 'darksol-agentcomms';
const BASE_URL = process.env.AGENTCOMMS_BASE_URL || 'https://acp.darksol.net';
const ZYLA_API_ID = 1813;
const ZYLA_ENDPOINTS = {
  countries: 1466,
  numbers: 1467,
  messages: 1469,
};
const PRICING = {
  numbers: { standard: '1.00', holder: '0.50' },
  messages: { standard: '0.01', holder: '0.00' },
  premiumSearch: { standard: '0.05', holder: '0.00' },
  premiumProvision: { standard: '10.00', holder: '10.00' },
  premiumMessages: { standard: '0.02', holder: '0.00' },
  premiumSend: { standard: '0.02', holder: '0.00' },
};
const SUPPORTED_COUNTRIES = ['US'];

function maskPhone(value) {
  const s = String(value || '');
  if (s.length <= 4) return s ? '***' : null;
  return `${s.slice(0, 2)}***${s.slice(-2)}`;
}

function findPhoneCandidates(value) {
  const seen = new Set();
  const candidates = [];
  function walk(v, path = []) {
    if (!v || typeof v !== 'object') return;
    if (seen.has(v)) return;
    seen.add(v);
    if (Array.isArray(v)) {
      v.forEach((x, i) => {
        if (typeof x === 'string' || typeof x === 'number') {
          const digits = String(x).replace(/\D/g, '');
          if (digits.length >= 8 && digits.length <= 16) candidates.push({ path: [...path, i].join('.'), value: String(x), digits });
        } else walk(x, [...path, i]);
      });
      return;
    }
    for (const [k, val] of Object.entries(v)) {
      if (typeof val === 'string' || typeof val === 'number') {
        const digits = String(val).replace(/\D/g, '');
        if (digits.length >= 8 && digits.length <= 16 && /phone|number|msisdn|mobile/i.test(k)) {
          candidates.push({ path: [...path, k].join('.'), value: String(val), digits });
        }
      } else walk(val, [...path, k]);
    }
  }
  walk(value);
  return candidates;
}

function getSmsPhoneNumberParam(phoneNumber) {
  const digits = String(phoneNumber || '').replace(/\D/g, '');
  return digits.length > 2 ? digits.slice(2) : digits;
}

function getZylaKey() {
  return process.env.ZYLA_API_KEY || process.env.ZYLA_ACCESS_KEY || process.env.ZYLA_BEARER_TOKEN || '';
}

function getZylaBaseUrl() {
  return (process.env.ZYLA_API_BASE_URL || 'https://api.zylalabs.com').replace(/\/$/, '');
}

function getResourceUrl(req, action) {
  const fallbackHost = BASE_URL.replace(/^https?:\/\//, '');
  return `${req.headers['x-forwarded-proto'] || 'https'}://${req.headers.host || fallbackHost}${req.url || `/api/agentcomms/${action}`}`;
}

function jsonError(res, status, error, message, extra = {}) {
  return res.status(status).json({ error, message, ...extra });
}

function getBody(req) {
  return req.body && typeof req.body === 'object' ? req.body : {};
}

function getParam(req, name) {
  const body = getBody(req);
  return req.query?.[name] ?? body[name];
}

function getProvider(req) {
  const value = String(getParam(req, 'provider') || '').trim().toLowerCase();
  if (!value) return 'zyla';
  return value;
}

function normalizeCountryCode(value) {
  const s = String(value || '').trim();
  if (!s || !/^[0-9A-Za-z_-]{1,12}$/.test(s)) return null;
  return s;
}

function normalizeSupportedCountry(value, fallback = 'US') {
  const s = String(value || fallback).trim().toUpperCase();
  if (s === '1' || s === 'US' || s === 'USA') return 'US';
  return null;
}

function normalizePhoneNumber(value) {
  const s = String(value || '').trim().replace(/[\s()+.-]/g, '');
  if (!s || !/^\d{4,20}$/.test(s)) return null;
  return s;
}

function toMinorAmount(price) {
  return ethers.parseUnits(price, 6).toString();
}

function makeAgentCommsRequirements(price, resource, action) {
  const base = makePaymentRequirements(price, resource, `agentcomms-${action}`);
  const title = action === 'messages' || action === 'premiumMessages'
    ? 'DARKSOL AgentComms — Check SMS Messages'
    : action === 'premiumSearch'
      ? 'DARKSOL AgentComms — Search Premium Durable Lines'
    : action === 'premiumProvision'
      ? 'DARKSOL AgentComms — Provision Premium Durable Line'
    : action === 'premiumSend'
      ? 'DARKSOL AgentComms — Send Premium SMS'
      : 'DARKSOL AgentComms — Generate Virtual Phone Number';
  const inputSchemas = {
    numbers: {
      method: 'POST',
      schema: {
        type: 'object',
        properties: {
          countryCode: { type: 'string', description: 'Country calling code from /api/agentcomms/countries, e.g. 1 for US.' },
        },
        required: ['countryCode'],
        additionalProperties: false,
      },
    },
    messages: {
      method: 'GET',
      schema: {
        type: 'object',
        properties: {
          countryCode: { type: 'string', description: 'Country calling code used for the saved disposable number.' },
          phoneNumber: { type: 'string', description: 'Saved smsPhoneNumberParam or phoneNumber from number creation.' },
          provider: { type: 'string', enum: ['zyla'], default: 'zyla' },
        },
        required: ['countryCode', 'phoneNumber'],
        additionalProperties: false,
      },
    },
    premiumSearch: {
      method: 'GET',
      schema: {
        type: 'object',
        properties: {
          provider: { type: 'string', enum: ['telnyx'], default: 'telnyx' },
          countryCode: { type: 'string', enum: ['US'], default: 'US' },
          areaCode: { type: 'string' },
          contains: { type: 'string' },
          limit: { type: 'integer', minimum: 1, maximum: 50, default: 10 },
        },
        additionalProperties: false,
      },
    },
    premiumProvision: {
      method: 'POST',
      schema: {
        type: 'object',
        properties: {
          provider: { type: 'string', enum: ['telnyx'], default: 'telnyx' },
          phoneNumber: { type: 'string', description: 'Selected number from premium search.' },
          countryCode: { type: 'string', enum: ['US'], default: 'US' },
        },
        required: ['provider', 'phoneNumber'],
        additionalProperties: false,
      },
    },
    premiumMessages: {
      method: 'GET',
      schema: {
        type: 'object',
        properties: {
          provider: { type: 'string', enum: ['telnyx'] },
          phoneNumber: { type: 'string' },
          limit: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
        },
        required: ['provider', 'phoneNumber'],
        additionalProperties: false,
      },
    },
    premiumSend: {
      method: 'POST',
      schema: {
        type: 'object',
        properties: {
          provider: { type: 'string', enum: ['telnyx'] },
          from: { type: 'string' },
          to: { type: 'string' },
          text: { type: 'string' },
        },
        required: ['provider', 'from', 'to', 'text'],
        additionalProperties: false,
      },
    },
  };
  const selectedInput = inputSchemas[action] || { method: 'GET', schema: { type: 'object', additionalProperties: true } };

  return {
    ...base,
    resource: {
      url: resource,
      description: title,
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
            provider: { type: 'string' },
            countryCode: { type: 'string' },
            phoneNumber: { type: 'string' },
            smsPhoneNumberParam: { type: 'string' },
            messages: { type: 'array' },
            data: { type: 'object', description: 'Provider response payload.' },
            agentMemory: { type: 'object', description: 'State keys agents must persist.' },
          },
        },
      },
    },
    demo: {
      available: false,
      description: 'AgentComms endpoints reserve or inspect real phone/SMS resources. Unpaid calls return x402 payment requirements.',
    },
    getting_started: {
      price: `$${price} USDC for this AgentComms request`,
      one_command_paid: `npx agentcash@latest fetch "${resource}"`,
      holder_discount: `Wallets holding at least ${DARKSOL_FREE_THRESHOLD_TOKENS} DARKSOL on Base get discounted line creation and free/discounted message checks with signed proof.`,
    },
    contact: {
      description: 'Need AgentComms support, premium line approval, or a custom agent communications workflow? Contact DARKSOL.',
      endpoint: 'mailto:darksol@agentmail.to',
      website: 'https://darksol.net',
    },
    extensions: {
      darksol: {
        service: SERVICE,
        action,
        holderThreshold: DARKSOL_FREE_THRESHOLD_TOKENS,
        holderToken: DARKSOL_TOKEN,
        agentMemoryHint: 'Persist provider + countryCode + phoneNumber after number creation. Premium Telnyx lines are durable; Zyla lines are disposable and may expire quickly. Do not repeatedly request new numbers unless needed.',
      },
    },
  };
}

function normalizeHeaderValue(value) {
  if (Array.isArray(value)) return String(value[0] || '').trim();
  return String(value || '').trim();
}

async function requireAgentCommsAccess(req, res, action) {
  const trustedSecret = normalizeHeaderValue(process.env.AGENTCOMMS_TRUSTED_SECRET || process.env.ORACLE_TRUSTED_CLIENT_SECRET);
  const trustedHeader = normalizeHeaderValue(req.headers['x-darksol-trusted-secret'] || req.headers['x-agentcomms-trusted-secret']);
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

  if (holderAccess.ok && (action === 'messages' || action === 'premiumMessages' || action === 'premiumSearch' || action === 'premiumSend')) {
    return {
      mode: holderAccess.mode,
      paymentRequired: false,
      wallet: holderAccess.wallet,
      holder: true,
      priceUsd: 0,
      token: holderAccess.holder.token,
      tokenSymbol: holderAccess.holder.symbol,
      balance: holderAccess.holder.balanceFormatted,
      requiredBalance: holderAccess.holder.thresholdFormatted,
    };
  }

  const price = holderAccess.ok && PRICING[action].holder !== undefined ? PRICING[action].holder : PRICING[action].standard;
  const paymentHeader = req.headers['payment-signature'] || req.headers['x-payment'];
  const resource = getResourceUrl(req, action);
  const requirements = makeAgentCommsRequirements(price, resource, action);

  if (!paymentHeader) {
    const encoded = Buffer.from(JSON.stringify(requirements)).toString('base64');
    res.setHeader('payment-required', encoded);
    res.status(402).json({
      ...requirements,
      access: {
        mode: 'x402_required',
        paymentRequired: true,
        service: SERVICE,
        action,
        priceUsd: Number(price),
        holderAccess: {
          eligible: holderAccess.ok,
          token: DARKSOL_TOKEN,
          requiredBalance: DARKSOL_FREE_THRESHOLD_TOKENS,
          reason: holderAccess.reason,
          wallet: holderAccess.wallet,
          discount: action === 'premiumProvision' ? '$10 premium durable line setup' : action === 'numbers' ? '$0.50 disposable number creation' : 'free/discounted message checks',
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

async function callZyla(endpointId, params = {}) {
  const key = getZylaKey();

  if (process.env.ZYLA_MCP_URL) {
    const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
    if (key) headers.Authorization = `Bearer ${key}`;
    const resp = await fetch(process.env.ZYLA_MCP_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'call_api', arguments: { api_id: ZYLA_API_ID, endpoint_id: endpointId, method: 'GET', params } },
      }),
    });
    const text = await resp.text();
    const sse = text.match(/^data:\s*(.*)$/ms);
    const payload = JSON.parse(sse ? sse[1] : text);
    if (payload.error) {
      const err = new Error(payload.error.message || 'Zyla MCP error');
      err.status = 502;
      err.details = payload.error;
      throw err;
    }
    const content = payload.result?.content?.find?.((item) => item.type === 'text')?.text;
    if (content) {
      try { return JSON.parse(content); } catch { return { raw: content }; }
    }
    return payload.result;
  }

  if (!key) {
    const err = new Error('ZYLA_API_KEY not configured');
    err.status = 503;
    throw err;
  }

  const url = new URL(`${getZylaBaseUrl()}/api/${ZYLA_API_ID}/endpoint/${endpointId}`);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  }
  const resp = await fetch(url.toString(), { headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' } });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const err = new Error(data?.message || data?.error || `Zyla REST error ${resp.status}`);
    err.status = resp.status >= 500 ? 502 : resp.status;
    err.details = data;
    throw err;
  }
  return data;
}

function formatHealth() {
  const storage = getAgentCommsStoreInfo();
  return {
    service: SERVICE,
    name: 'DARKSOL AgentComms',
    status: 'scaffolded',
    description: 'x402-gated worldwide-access disposable phone numbers plus US-only premium durable lines for autonomous agents. Disposable SMS checks are live; premium durable line messaging is rolling out over the next 72 hours.',
    baseUrl: `${BASE_URL}/agentcomms`,
    api: `${BASE_URL}/api/agentcomms`,
    webhooks: {
      telnyxInboundSms: `${BASE_URL}/api/agentcomms/telnyx/webhook`,
      auth: process.env.TELNYX_WEBHOOK_SECRET || process.env.AGENTCOMMS_WEBHOOK_SECRET ? 'shared-secret header or query secret configured' : 'no shared secret configured yet',
      durableStorage: storage.durable,
      storage,
      storageNote: storage.durable ? 'Inbound SMS inbox is backed by durable storage.' : 'Inbound SMS inbox is using ephemeral memory fallback until KV/Upstash env vars are configured.',
    },
    pricing: {
      disposableNumber: { provider: 'zyla', coverage: 'worldwide-access where upstream inventory is available', standard: '$1.00 USDC', darksolHolder: '$0.50 USDC', retention: 'temporary/provider-dependent' },
      premiumSearch: { provider: 'telnyx', standard: '$0.05 USDC', darksolHolder: 'free' },
      premiumLine: { provider: 'telnyx', standard: '$10.00 USDC setup + pass-through provider rental', darksolHolder: '$10.00 USDC setup + pass-through provider rental', term: '3 months; renewal required before expiry' },
      messages: { disposable: '$0.01 USDC', premium: '$0.02 USDC', darksolHolder: 'free where enabled' },
      holderMinimum: `${DARKSOL_FREE_THRESHOLD_TOKENS} DARKSOL on Base`,
    },
    providers: {
      zyla: { tier: 'disposable', enabled: Boolean(getZylaKey() || process.env.ZYLA_MCP_URL), durable: false },
      telnyx: { tier: 'premium', enabled: telnyxEnabled(), durable: true, note: 'Requires TELNYX_API_KEY and optional TELNYX_MESSAGING_PROFILE_ID.' },
      twilio: { tier: 'premium', enabled: false, durable: true, status: 'adapter placeholder/fallback' },
    },
    disposableCoverage: 'worldwide-access via Zyla country inventory; call /countries for available country codes',
    premiumSupportedCountries: SUPPORTED_COUNTRIES,
    currentLimitations: [
      'Disposable Zyla tier has worldwide access where upstream inventory is available.',
      'Disposable tier is intended for short-lived 15-20 minute verification workflows.',
      'Premium durable lines are $10 USDC setup, US-only, designed for persistent agent identity, and last 3 months unless renewed.',
      'Premium inbound/verification messaging is being completed over the next 72 hours; outbound is limited preview only until 10DLC/Toll-Free verification is enabled.',
      'Telnyx paid account limitations currently include no 10DLC, no Toll-Free verification, no hosted messaging, 5 concurrent outbound calls, 10 outbound calls/hour, and 100 outbound calls/day.',
      'Voice/calls are not public yet.',
    ],
    holderAccess: {
      token: DARKSOL_TOKEN,
      chain: 'base',
      requiredBalance: DARKSOL_FREE_THRESHOLD_TOKENS,
      proof: 'Sign the DARKSOL holder proof message, then send x-darksol-wallet + x-darksol-signature headers.',
      proofMessageTemplate: getWalletProofMessage('0x0000000000000000000000000000000000000000'),
    },
    endpoints: {
      health: 'GET /api/agentcomms/health',
      countries: 'GET /api/agentcomms/countries',
      numbers: 'POST /api/agentcomms/numbers { countryCode }',
      premiumSearch: 'GET /api/agentcomms/premium-search?provider=telnyx&countryCode=US&areaCode=857',
      premiumProvision: 'POST /api/agentcomms/premium-lines { provider:"telnyx", phoneNumber:"+1..." } — $10 setup, 3-month term, renewal required',
      premiumProvisionBankr: 'https://x402.bankr.bot/0x8f9fa2bfd50079c1767d63effbfe642216bfcb01/agentcomms-premium-lines',
      messages: 'GET /api/agentcomms/messages?countryCode=<id>&phoneNumber=<number>',
      inbox: 'GET /api/agentcomms/inbox?provider=telnyx&phoneNumber=%2B1...&limit=20',
      send: 'POST /api/agentcomms/send { provider:"telnyx", from:"+1...", to:"+1...", text:"..." } — limited preview; no marketing/blast traffic until 10DLC/Toll-Free verification is enabled',
      lines: 'GET /api/agentcomms/lines',
      telnyxWebhook: 'POST /api/agentcomms/telnyx/webhook',
      skill: 'GET /api/agentcomms/download-skill',
    },
    agentInstructions: [
      'Call /countries first if you do not know the countryCode.',
      'Use provider=zyla for worldwide-access disposable verification numbers; these can expire quickly and availability depends on upstream country inventory.',
      'Use premium-search then premium-lines with provider=telnyx for durable US agent phone lines. Persist expiresAt; lines last 3 months unless renewed.',
      'After any number endpoint returns a phoneNumber, persist provider + countryCode + phoneNumber in your own memory/state.',
      'Reuse the saved provider + countryCode + phoneNumber when calling /messages or /inbox.',
      'Do not create a new number for the same workflow unless the previous number failed, expired, or the user explicitly requested a new premium line.',
      'Do not tight-loop message checks; use reasonable backoff.',
    ],
  };
}

async function handlePremiumSearch(req, res) {
  const provider = getProvider(req);
  if (provider !== 'telnyx') return jsonError(res, 400, 'unsupported_provider', 'Premium search currently supports provider=telnyx.', { provider });

  const access = await requireAgentCommsAccess(req, res, 'premiumSearch');
  if (!access) return;

  const countryCode = normalizeSupportedCountry(getParam(req, 'countryCode') || getParam(req, 'country'), 'US');
  if (!countryCode) return jsonError(res, 400, 'unsupported_country', 'Premium AgentComms currently supports US numbers only.', { supportedCountries: SUPPORTED_COUNTRIES });
  const areaCode = getParam(req, 'areaCode');
  const contains = getParam(req, 'contains');
  const limit = Number(getParam(req, 'limit') || 10);
  const data = await searchTelnyxNumbers({ countryCode, areaCode, contains, limit });
  return res.json({ success: true, service: SERVICE, endpoint: 'premium-search', provider, access, ...data });
}

async function handlePremiumLines(req, res) {
  if (req.method === 'GET') {
    const access = await requireAgentCommsAccess(req, res, 'premiumSearch');
    if (!access) return;
    const lines = await listLines({ limit: Number(getParam(req, 'limit') || 50) });
    return res.json({ success: true, service: SERVICE, endpoint: 'premium-lines', access, storage: getAgentCommsStoreInfo(), lines });
  }
  if (req.method !== 'POST') return jsonError(res, 405, 'method_not_allowed', 'Use POST');
  const provider = getProvider(req);
  if (provider !== 'telnyx') return jsonError(res, 400, 'unsupported_provider', 'Premium provisioning currently supports provider=telnyx.', { provider });

  const phoneNumber = getParam(req, 'phoneNumber');
  if (!phoneNumber) return jsonError(res, 400, 'phone_number_required', 'phoneNumber is required. Call /api/agentcomms/premium-search first.');

  const access = await requireAgentCommsAccess(req, res, 'premiumProvision');
  if (!access) return;

  const countryCode = normalizeSupportedCountry(getParam(req, 'countryCode'), 'US');
  if (!countryCode) return jsonError(res, 400, 'unsupported_country', 'Premium AgentComms currently supports US numbers only.', { supportedCountries: SUPPORTED_COUNTRIES });
  const data = await provisionTelnyxNumber({ phoneNumber, countryCode, termDays: PREMIUM_LINE_TERM_DAYS });
  const store = await saveLine({ provider, countryCode, phoneNumber: data.phoneNumber, providerNumberId: data.providerNumberId, durable: true, wallet: access.wallet || null, orderId: data.order?.data?.id || null, termDays: PREMIUM_LINE_TERM_DAYS, expiresAt: data.expiresAt });
  console.log(JSON.stringify({
    event: 'AGENTCOMMS_PREMIUM_LINE_PROVISIONED',
    provider,
    phoneNumber: maskPhone(data.phoneNumber),
    wallet: access.wallet || null,
    mode: access.mode,
    priceUsd: access.priceUsd,
    storage: store.backend,
    durableStorage: store.durable,
    termDays: PREMIUM_LINE_TERM_DAYS,
    expiresAt: data.expiresAt,
    timestamp: new Date().toISOString(),
  }));

  return res.json({ success: true, service: SERVICE, endpoint: 'premium-lines', access, storage: store, ...data });
}

async function handleHealth(req, res) {
  return res.json(formatHealth());
}

async function handleCountries(req, res) {
  const data = await callZyla(ZYLA_ENDPOINTS.countries, {});
  return res.json({ success: true, service: SERVICE, endpoint: 'countries', disposableCoverage: 'worldwide-access via Zyla country inventory', premiumSupportedCountries: SUPPORTED_COUNTRIES, note: 'Disposable Zyla numbers can be requested for countries returned by this endpoint. Premium Telnyx durable lines are currently US-only.', data });
}

async function handleNumbers(req, res) {
  if (req.method !== 'POST') return jsonError(res, 405, 'method_not_allowed', 'Use POST');
  const countryCode = normalizeCountryCode(getParam(req, 'countryCode'));
  if (!countryCode) return jsonError(res, 400, 'invalid_country_code', 'countryCode is required. Call /api/agentcomms/countries first if unknown.');
  const access = await requireAgentCommsAccess(req, res, 'numbers');
  if (!access) return;

  const data = await callZyla(ZYLA_ENDPOINTS.numbers, { countryCode });
  console.log(JSON.stringify({
    event: 'AGENTCOMMS_NUMBER_CREATED',
    countryCode,
    wallet: access.wallet || null,
    mode: access.mode,
    priceUsd: access.priceUsd,
    timestamp: new Date().toISOString(),
  }));

  const phoneCandidates = findPhoneCandidates(data);
  const primaryPhone = phoneCandidates[0]?.digits;

  return res.json({
    success: true,
    service: SERVICE,
    endpoint: 'numbers',
    access,
    countryCode,
    phoneNumber: primaryPhone,
    smsPhoneNumberParam: primaryPhone ? getSmsPhoneNumberParam(primaryPhone) : undefined,
    phoneCandidates: phoneCandidates.map((item) => ({ path: item.path, phoneNumber: item.digits, smsPhoneNumberParam: getSmsPhoneNumberParam(item.digits) })),
    data,
    agentMemory: {
      required: true,
      instruction: 'Persist countryCode, phoneNumber, and smsPhoneNumberParam in your agent memory/state. Zyla SMS checks require removing the first 2 digits from the returned number, so use smsPhoneNumberParam when checking messages.',
      keys: ['countryCode', 'phoneNumber', 'smsPhoneNumberParam'],
    },
  });
}

async function handleMessages(req, res) {
  const provider = getProvider(req);
  if (provider === 'telnyx') {
    const phoneNumber = normalizePhoneNumber(getParam(req, 'phoneNumber')) || getParam(req, 'phoneNumber');
    if (!phoneNumber) return jsonError(res, 400, 'invalid_phone_number', 'phoneNumber is required for Telnyx premium message checks.');
    const access = await requireAgentCommsAccess(req, res, 'premiumMessages');
    if (!access) return;
    let data = await listTelnyxMessages({ phoneNumber, limit: Number(getParam(req, 'limit') || 20) });
    const webhookMessages = await listInboundEvents({ phoneNumber, limit: Number(getParam(req, 'limit') || 20) });
    if (webhookMessages.length) data = { ...data, webhookMessages, webhookStorage: getAgentCommsStoreInfo() };
    console.log(JSON.stringify({
      event: 'AGENTCOMMS_PREMIUM_MESSAGES_CHECKED',
      provider,
      phoneNumber: maskPhone(phoneNumber),
      wallet: access.wallet || null,
      mode: access.mode,
      priceUsd: access.priceUsd,
      timestamp: new Date().toISOString(),
    }));
    return res.json({ success: true, service: SERVICE, endpoint: 'messages', provider, access, ...data, storage: getAgentCommsStoreInfo(), privacy: { note: 'SMS contents are returned to the caller and inbox API. DARKSOL logs only masked phone metadata.' } });
  }
  if (provider !== 'zyla') return jsonError(res, 400, 'unsupported_provider', 'Use provider=zyla for disposable checks or provider=telnyx for premium durable lines.', { provider });

  const countryCode = normalizeCountryCode(getParam(req, 'countryCode'));
  const phoneNumber = normalizePhoneNumber(getParam(req, 'phoneNumber'));
  if (!countryCode) return jsonError(res, 400, 'invalid_country_code', 'countryCode is required.');
  if (!phoneNumber) return jsonError(res, 400, 'invalid_phone_number', 'phoneNumber is required. Use the number saved from /api/agentcomms/numbers.');

  const access = await requireAgentCommsAccess(req, res, 'messages');
  if (!access) return;

  const data = await callZyla(ZYLA_ENDPOINTS.messages, { countryCode, phoneNumber });
  console.log(JSON.stringify({
    event: 'AGENTCOMMS_MESSAGES_CHECKED',
    countryCode,
    phoneNumber: maskPhone(phoneNumber),
    wallet: access.wallet || null,
    mode: access.mode,
    priceUsd: access.priceUsd,
    timestamp: new Date().toISOString(),
  }));

  return res.json({
    success: true,
    service: SERVICE,
    endpoint: 'messages',
    provider,
    access,
    countryCode,
    phoneNumber,
    data,
    privacy: {
      note: 'SMS contents are returned to the caller but should not be stored in durable logs. DARKSOL logs only masked phone metadata.',
    },
  });
}

async function handleInbox(req, res) {
  if (req.method !== 'GET') return jsonError(res, 405, 'method_not_allowed', 'Use GET');
  const provider = getProvider(req);
  if (provider !== 'telnyx') return jsonError(res, 400, 'unsupported_provider', 'Inbox polling currently supports provider=telnyx durable lines only.', { provider });
  const phoneNumber = getParam(req, 'phoneNumber');
  if (!phoneNumber) return jsonError(res, 400, 'phone_number_required', 'phoneNumber is required for inbox polling.');
  const access = await requireAgentCommsAccess(req, res, 'premiumMessages');
  if (!access) return;
  const messages = await listInboundEvents({ phoneNumber, limit: Number(getParam(req, 'limit') || 20) });
  return res.json({
    success: true,
    service: SERVICE,
    endpoint: 'inbox',
    provider,
    phoneNumber,
    access,
    storage: getAgentCommsStoreInfo(),
    messages,
  });
}

async function handleSend(req, res) {
  if (req.method !== 'POST') return jsonError(res, 405, 'method_not_allowed', 'Use POST');
  const provider = getProvider(req);
  if (provider !== 'telnyx') return jsonError(res, 400, 'unsupported_provider', 'Outbound send currently supports provider=telnyx only.', { provider });
  const from = getParam(req, 'from');
  const to = getParam(req, 'to');
  const text = getParam(req, 'text');
  if (!from || !to || !text) return jsonError(res, 400, 'missing_fields', 'from, to, and text are required.');
  const access = await requireAgentCommsAccess(req, res, 'premiumSend');
  if (!access) return;
  const data = await sendTelnyxMessage({ from, to, text });
  console.log(JSON.stringify({
    event: 'AGENTCOMMS_PREMIUM_MESSAGE_SENT',
    provider,
    from: maskPhone(from),
    to: maskPhone(to),
    wallet: access.wallet || null,
    mode: access.mode,
    priceUsd: access.priceUsd,
    timestamp: new Date().toISOString(),
  }));
  return res.json({ success: true, service: SERVICE, endpoint: 'send', provider, access, ...data });
}

module.exports = {
  SERVICE,
  ZYLA_API_ID,
  ZYLA_ENDPOINTS,
  PRICING,
  formatHealth,
  handleHealth,
  handleCountries,
  handleNumbers,
  handlePremiumSearch,
  handlePremiumLines,
  handleMessages,
  handleInbox,
  handleSend,
  handleTelnyxWebhook,
};
