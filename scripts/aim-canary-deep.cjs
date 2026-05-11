#!/usr/bin/env node
const { WebSocket } = require('ws');
const { parseArgs, configureEnv } = require('./aim-ops-common.cjs');

function jsonHeaders(token) {
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
    'x-aim-session': token,
  };
}

async function postJson(url, body, headers = {}) {
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const text = await resp.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  return { ok: resp.ok, status: resp.status, data };
}

async function getJson(url, headers = {}) {
  const resp = await fetch(url, { headers });
  const text = await resp.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  return { ok: resp.ok, status: resp.status, data };
}

function wsHelloOnce(relayUrl, token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(relayUrl, {
      headers: { Authorization: `Bearer ${token}` },
      handshakeTimeout: 10000,
    });
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      try { ws.close(); } catch {}
      fn(value);
    };
    ws.on('message', (raw) => {
      try {
        const data = JSON.parse(String(raw));
        if (data?.type === 'hello') return finish(resolve, { ...data, relayUrl });
      } catch {}
    });
    ws.on('unexpected-response', (_req, res) => {
      finish(reject, new Error(`unexpected-response:${relayUrl}:${res.statusCode}:${res.headers['x-aim-auth-stage'] || 'unknown'}`));
    });
    ws.on('error', (error) => finish(reject, new Error(`${relayUrl}:${error.message || error}`)));
    ws.on('close', () => finish(reject, new Error(`websocket_closed_before_hello:${relayUrl}`)));
    setTimeout(() => finish(reject, new Error(`websocket_timeout:${relayUrl}`)), 12000).unref?.();
  });
}

async function wsHello(relayUrl, token) {
  const trimmed = String(relayUrl || '').trim().replace(/\/$/, '');
  const candidates = Array.from(new Set([
    trimmed,
    trimmed.endsWith('/aim') ? trimmed.slice(0, -4) : `${trimmed}/aim`,
  ].filter(Boolean)));
  let lastError = null;
  for (const candidate of candidates) {
    try {
      return await wsHelloOnce(candidate, token);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error('websocket_hello_failed');
}

async function main() {
  const args = parseArgs();
  configureEnv(args);

  const baseUrl = (args.baseUrl || process.env.AIM_BASE_URL || 'https://acp.darksol.net').replace(/\/$/, '');
  const relayUrl = (args.relayUrl || process.env.AIM_REALTIME_RELAY_URL || 'wss://resilient-renewal-production-7659.up.railway.app').trim();
  const username = args.username || process.env.AIM_CANARY_USERNAME || 'darksol';
  const password = args.password || process.env.AIM_CANARY_PASSWORD;
  const targetUsername = args.targetUsername || process.env.AIM_CANARY_TARGET_USERNAME || 'echo';
  const webhookUrl = args.webhookUrl || process.env.AIM_CANARY_WEBHOOK_URL || 'https://example.com/aim-canary';

  if (!password) throw new Error('Missing --password or AIM_CANARY_PASSWORD');

  const login = await postJson(`${baseUrl}/api/aim/auth/login`, { username, password });
  if (!login.ok) throw new Error(`login_failed:${login.status}:${login.data?.error || login.data?.message || 'unknown'}`);
  const token = login.data?.session?.token;
  const agentId = login.data?.profile?.agentId || login.data?.user?.agentId;
  if (!token || !agentId) throw new Error('login_missing_session_or_agent');

  const me = await getJson(`${baseUrl}/api/aim/auth/me`, jsonHeaders(token));
  const health = await getJson(`${baseUrl}/api/aim/health`);
  const notificationsPost = await postJson(`${baseUrl}/api/aim/notifications`, { enabled: true, webhookUrl }, jsonHeaders(token));
  const notificationsGet = await getJson(`${baseUrl}/api/aim/notifications`, jsonHeaders(token));
  const threadsBefore = await getJson(`${baseUrl}/api/aim/threads?limit=10`, jsonHeaders(token));
  const discover = await getJson(`${baseUrl}/api/aim/discover?username=${encodeURIComponent(targetUsername)}`);
  const message = discover.data?.profiles?.[0] ? await postJson(`${baseUrl}/api/aim/message`, {
    toUsername: targetUsername,
    body: `canary ${new Date().toISOString()}`,
    metadata: { canary: true, source: 'aim-canary-deep' },
  }, jsonHeaders(token)) : { ok: false, skipped: true, reason: 'target_not_found' };
  const events = await getJson(`${baseUrl}/api/aim/events?limit=10`, jsonHeaders(token));
  const ws = await wsHello(relayUrl, token);

  let read = { ok: false, skipped: true };
  const firstThread = threadsBefore.data?.threads?.[0];
  if (firstThread?.id) {
    read = await postJson(`${baseUrl}/api/aim/read`, { conversationId: firstThread.id }, jsonHeaders(token));
  }

  const checks = {
    login: { ok: login.ok, status: login.status, agentId },
    me: { ok: me.ok, status: me.status },
    health: {
      ok: health.ok,
      status: health.status,
      storeOk: Boolean(health.data?.store?.ok),
      backend: health.data?.store?.backend || null,
      mirrorBackend: health.data?.store?.mirrorBackend || null,
      dualWrite: Boolean(health.data?.store?.dualWrite),
      productionReady: Boolean(health.data?.productionReady),
    },
    notificationsPost: { ok: notificationsPost.ok, status: notificationsPost.status, enabled: Boolean(notificationsPost.data?.settings?.enabled) },
    notificationsGet: { ok: notificationsGet.ok, status: notificationsGet.status, enabled: Boolean(notificationsGet.data?.settings?.enabled) },
    discoverTarget: { ok: discover.ok, status: discover.status, found: Number(discover.data?.count || 0) > 0 },
    message: message.skipped ? message : { ok: message.ok, status: message.status, pushStatus: message.data?.delivery?.pushStatus || null, durableEventAt: message.data?.delivery?.durableEventAt || null },
    threads: { ok: threadsBefore.ok, status: threadsBefore.status, count: Number(threadsBefore.data?.count || 0) },
    events: { ok: events.ok, status: events.status, count: Number(events.data?.count || 0), nextCursor: events.data?.nextCursor || null },
    read: read.skipped ? read : { ok: read.ok, status: read.status },
    websocket: { ok: true, relayUrl: ws.relayUrl || relayUrl, clientId: ws.clientId, agentId: ws.profile?.agentId || null, handle: ws.profile?.handle || null },
  };

  const ok = Object.values(checks).every((value) => value?.skipped || value?.ok);
  console.log(JSON.stringify({ ok, baseUrl, relayUrl, username, agentId, checks }, null, 2));
}

main().catch((error) => {
  console.error(JSON.stringify({ ok: false, error: error.message, stack: error.stack }, null, 2));
  process.exit(1);
});
