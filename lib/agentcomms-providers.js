const TELNYX_API_BASE = (process.env.TELNYX_API_BASE_URL || 'https://api.telnyx.com/v2').replace(/\/$/, '');
const TELNYX_CONNECTION_ID = process.env.TELNYX_MESSAGING_PROFILE_ID || process.env.TELNYX_MESSAGING_CONNECTION_ID || '';
const TELNYX_DEFAULT_COUNTRY = process.env.TELNYX_DEFAULT_COUNTRY || 'US';

function normalizeTelnyxPhone(value) {
  const s = String(value || '').trim();
  if (!s) return null;
  if (s.startsWith('+')) return s.replace(/[^+\d]/g, '');
  const digits = s.replace(/\D/g, '');
  return digits ? `+${digits}` : null;
}

function getTelnyxKey() {
  return process.env.TELNYX_API_KEY || '';
}

function telnyxEnabled() {
  return Boolean(getTelnyxKey());
}

async function telnyxFetch(path, { method = 'GET', body, query } = {}) {
  const key = getTelnyxKey();
  if (!key) {
    const err = new Error('TELNYX_API_KEY not configured');
    err.status = 503;
    throw err;
  }

  const url = new URL(`${TELNYX_API_BASE}${path}`);
  for (const [k, v] of Object.entries(query || {})) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  }

  const resp = await fetch(url.toString(), {
    method,
    headers: {
      Authorization: `Bearer ${key}`,
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const err = new Error(data?.errors?.[0]?.detail || data?.errors?.[0]?.title || data?.message || `Telnyx error ${resp.status}`);
    err.status = resp.status >= 500 ? 502 : resp.status;
    err.details = data;
    throw err;
  }
  return data;
}

function mapTelnyxNumber(item) {
  return {
    provider: 'telnyx',
    phoneNumber: item.phone_number || item.phoneNumber,
    locality: item.locality,
    region: item.region_information?.[0]?.region_name || item.region,
    countryCode: item.iso_country_code || item.country_code,
    features: item.features || item.best_effort_features || [],
    monthlyCost: item.cost_information?.monthly_cost || item.monthly_cost,
    upfrontCost: item.cost_information?.upfront_cost || item.upfront_cost,
    raw: item,
  };
}

async function searchTelnyxNumbers({ countryCode = TELNYX_DEFAULT_COUNTRY, areaCode, contains, limit = 10 } = {}) {
  const data = await telnyxFetch('/available_phone_numbers', {
    query: {
      'filter[country_code]': countryCode,
      'filter[features]': 'sms',
      ...(areaCode ? { 'filter[national_destination_code]': areaCode } : {}),
      ...(contains ? { 'filter[phone_number][contains]': contains } : {}),
      limit,
    },
  });
  return {
    provider: 'telnyx',
    countryCode,
    numbers: (data.data || []).map(mapTelnyxNumber),
    raw: data,
  };
}

async function provisionTelnyxNumber({ phoneNumber, countryCode = TELNYX_DEFAULT_COUNTRY, messagingProfileId = TELNYX_CONNECTION_ID, termDays = 90 } = {}) {
  const normalized = normalizeTelnyxPhone(phoneNumber);
  if (!normalized) {
    const err = new Error('phoneNumber is required for premium provisioning. Search available lines first.');
    err.status = 400;
    throw err;
  }

  const order = await telnyxFetch('/number_orders', {
    method: 'POST',
    body: {
      phone_numbers: [{ phone_number: normalized }],
      customer_reference: `darksol-agentcomms-${Date.now()}`,
    },
  });

  // Assign to a messaging profile/connection when configured. If not configured, return a setup-needed hint.
  let assignment = null;
  if (messagingProfileId) {
    assignment = await telnyxFetch(`/phone_numbers/${encodeURIComponent(normalized)}`, {
      method: 'PATCH',
      body: { connection_id: messagingProfileId },
    }).catch((err) => ({ error: err.message, details: err.details || null }));
  }

  return {
    provider: 'telnyx',
    durable: true,
    countryCode,
    phoneNumber: normalized,
    providerNumberId: order.data?.id || null,
    order,
    assignment,
    termDays,
    expiresAt: new Date(Date.now() + Number(termDays) * 24 * 60 * 60 * 1000).toISOString(),
    renewalRequired: true,
    agentMemory: {
      required: true,
      keys: ['provider', 'countryCode', 'phoneNumber', 'providerNumberId', 'durable', 'expiresAt', 'renewalRequired'],
      instruction: 'Persist this premium durable line. It is reserved for 3 months by default and must be renewed before expiresAt to keep it. Reuse phoneNumber for future inbound message checks and do not buy a replacement unless the user explicitly requests a new premium line.',
    },
  };
}

async function listTelnyxMessages({ phoneNumber, limit = 20 } = {}) {
  const normalized = normalizeTelnyxPhone(phoneNumber);
  const data = await telnyxFetch('/messages', {
    query: {
      ...(normalized ? { 'filter[to]': normalized } : {}),
      'page[size]': Math.min(Number(limit) || 20, 100),
    },
  });
  return {
    provider: 'telnyx',
    phoneNumber: normalized,
    messages: (data.data || []).map((msg) => ({
      id: msg.id,
      direction: msg.direction,
      from: msg.from?.phone_number || msg.from,
      to: Array.isArray(msg.to) ? msg.to.map((item) => item.phone_number || item) : msg.to,
      text: msg.text,
      receivedAt: msg.received_at || msg.created_at,
      status: msg.to?.[0]?.status || msg.status,
      raw: msg,
    })),
    raw: data,
  };
}

async function sendTelnyxMessage({ from, to, text, messagingProfileId = TELNYX_CONNECTION_ID } = {}) {
  const fromNumber = normalizeTelnyxPhone(from);
  const toNumber = normalizeTelnyxPhone(to);
  if (!fromNumber || !toNumber || !text) {
    const err = new Error('from, to, and text are required to send a Telnyx SMS.');
    err.status = 400;
    throw err;
  }
  const data = await telnyxFetch('/messages', {
    method: 'POST',
    body: {
      from: fromNumber,
      to: toNumber,
      text: String(text).slice(0, 1400),
      ...(messagingProfileId ? { messaging_profile_id: messagingProfileId } : {}),
    },
  });
  return {
    provider: 'telnyx',
    from: fromNumber,
    to: toNumber,
    messageId: data.data?.id || null,
    status: data.data?.to?.[0]?.status || data.data?.status || null,
    raw: data,
  };
}

module.exports = {
  TELNYX_DEFAULT_COUNTRY,
  TELNYX_CONNECTION_ID,
  telnyxEnabled,
  searchTelnyxNumbers,
  provisionTelnyxNumber,
  listTelnyxMessages,
  sendTelnyxMessage,
};
