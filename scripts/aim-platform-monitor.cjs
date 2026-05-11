#!/usr/bin/env node
const { parseArgs, configureEnv } = require('./aim-ops-common.cjs');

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

function authHeaders(token) {
  return {
    Authorization: `Bearer ${token}`,
    'x-aim-session': token,
  };
}

async function main() {
  const args = parseArgs();
  configureEnv(args);

  const baseUrl = (args.baseUrl || process.env.AIM_BASE_URL || 'https://acp.darksol.net').replace(/\/$/, '');
  const username = args.username || process.env.AIM_CANARY_USERNAME || 'darksol';
  const password = args.password || process.env.AIM_CANARY_PASSWORD;
  if (!password) throw new Error('Missing --password or AIM_CANARY_PASSWORD');

  const health = await getJson(`${baseUrl}/api/aim/health`);
  const login = await postJson(`${baseUrl}/api/aim/auth/login`, { username, password });
  if (!login.ok) throw new Error(`login_failed:${login.status}:${login.data?.error || login.data?.message || 'unknown'}`);
  const token = login.data?.session?.token;
  if (!token) throw new Error('login_missing_session_token');

  const me = await getJson(`${baseUrl}/api/aim/auth/me`, authHeaders(token));
  const threads = await getJson(`${baseUrl}/api/aim/threads?limit=5`, authHeaders(token));
  const events = await getJson(`${baseUrl}/api/aim/events?limit=5`, authHeaders(token));

  const checks = {
    health: {
      ok: health.ok,
      status: health.status,
      storeOk: Boolean(health.data?.store?.ok),
      productionReady: Boolean(health.data?.productionReady),
      degraded: Boolean(health.data?.degraded || health.data?.store?.degraded),
      backend: health.data?.store?.backend || null,
      mirrorBackend: health.data?.store?.mirrorBackend || null,
      mirrorOk: health.data?.store?.mirrorOk,
    },
    login: { ok: login.ok, status: login.status },
    me: { ok: me.ok, status: me.status },
    threads: { ok: threads.ok, status: threads.status, count: Number(threads.data?.count || 0) },
    events: { ok: events.ok, status: events.status, count: Number(events.data?.count || 0) },
  };

  const ok = Object.values(checks).every((check) => check.ok) && !checks.health.degraded && checks.health.productionReady;
  const payload = { ok, baseUrl, checks };
  if (!ok) {
    console.error(JSON.stringify(payload, null, 2));
    process.exit(1);
  }
  console.log(JSON.stringify(payload, null, 2));
}

main().catch((error) => {
  console.error(JSON.stringify({ ok: false, error: error.message, stack: error.stack }, null, 2));
  process.exit(1);
});
