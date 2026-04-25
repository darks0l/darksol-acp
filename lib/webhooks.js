// Webhook notifications for transaction events (pending, confirmed, failed)
const { ethers } = require('ethers');

const WEBHOOK_EVENTS = {
  TX_PENDING: 'transaction.pending',
  TX_CONFIRMED: 'transaction.confirmed',
  TX_FAILED: 'transaction.failed',
  TX_RETRYING: 'transaction.retrying',
  JOB_ACCEPTED: 'job.accepted',
  JOB_COMPLETED: 'job.completed',
  JOB_FAILED: 'job.failed',
  NEGOTIATION_OPENED: 'negotiation.opened',
  NEGOTIATION_COUNTER: 'negotiation.counter',
  NEGOTIATION_ACCEPTED: 'negotiation.accepted',
  NEGOTIATION_REJECTED: 'negotiation.rejected',
  POLICY_VIOLATION: 'policy.violation',
};

const registrations = new Map();

function generateWebhookId() {
  return `wh-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function registerWebhook(params) {
  const { url, events, secret } = params;

  if (!url || typeof url !== 'string') {
    throw new Error('Webhook URL is required');
  }

  try {
    new URL(url);
  } catch {
    throw new Error('Invalid webhook URL');
  }

  if (!Array.isArray(events) || events.length === 0) {
    throw new Error('At least one event type is required');
  }

  const validEvents = Object.values(WEBHOOK_EVENTS);
  for (const event of events) {
    if (!validEvents.includes(event)) {
      throw new Error(`Invalid event: ${event}. Valid: ${validEvents.join(', ')}`);
    }
  }

  const id = generateWebhookId();
  const registration = {
    id,
    url,
    events,
    secret: secret || null,
    enabled: true,
    createdAt: new Date().toISOString(),
    deliveryStats: { sent: 0, failed: 0, lastDelivery: null },
  };

  registrations.set(id, registration);
  return registration;
}

function getWebhook(id) {
  return registrations.get(id) || null;
}

function listWebhooks() {
  return Array.from(registrations.values());
}

function deleteWebhook(id) {
  if (!registrations.has(id)) throw new Error(`Webhook ${id} not found`);
  registrations.delete(id);
  return { deleted: true, id };
}

function signPayload(payload, secret) {
  const data = secret + JSON.stringify(payload);
  return ethers.keccak256(ethers.toUtf8Bytes(data));
}

async function deliverWebhook(registration, event, payload) {
  const body = {
    id: `evt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    event,
    timestamp: new Date().toISOString(),
    data: payload,
  };

  const headers = {
    'Content-Type': 'application/json',
    'X-DARKSOL-Event': event,
    'X-DARKSOL-Delivery': body.id,
  };

  if (registration.secret) {
    headers['X-DARKSOL-Signature'] = signPayload(body, registration.secret);
  }

  try {
    const resp = await fetch(registration.url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });

    registration.deliveryStats.sent++;
    registration.deliveryStats.lastDelivery = new Date().toISOString();

    return { delivered: true, statusCode: resp.status, eventId: body.id };
  } catch (err) {
    registration.deliveryStats.failed++;
    return { delivered: false, error: err.message, eventId: body.id };
  }
}

async function dispatch(event, payload, options = {}) {
  const registrationsToNotify = options.webhookId
    ? Array.from(registrations.values()).filter(reg => reg.id === options.webhookId)
    : Array.from(registrations.values()).filter(reg => reg.enabled && reg.events.includes(event));

  const results = [];

  for (const reg of registrationsToNotify) {
    const result = await deliverWebhook(reg, event, payload);
    results.push({ webhookId: reg.id, ...result });
  }

  return results;
}

module.exports = {
  WEBHOOK_EVENTS,
  registerWebhook,
  getWebhook,
  listWebhooks,
  deleteWebhook,
  signPayload,
  dispatch,
};
