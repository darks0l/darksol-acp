#!/usr/bin/env node
'use strict';

/**
 * DarkLabz AIM external WSS relay.
 *
 * Keep AIM API/state on Vercel/serverless. Run this as the durable premium
 * realtime process. Clients connect with an AIM identity, receive low-latency
 * event fanout, and still reconcile with /api/aim/events on reconnect.
 */

const http = require('http');
const { WebSocketServer } = require('ws');
const {
  backendInfo,
  getProfile,
  listNotificationEvents,
  publicProfile,
} = require('../lib/aim-store');
const { authFromReq } = require('../lib/aim-auth');

const PORT = Number(process.env.AIM_WSS_PORT || process.env.PORT || 8787);
const HOST = process.env.AIM_WSS_HOST || '0.0.0.0';
const PATHNAME = process.env.AIM_WSS_PATH || '/aim';
const POLL_MS = Math.min(Math.max(Number(process.env.AIM_WSS_POLL_MS || 1500), 500), 30000);
const MAX_EVENTS_PER_POLL = Math.min(Math.max(Number(process.env.AIM_WSS_LIMIT || 50), 1), 100);
const AUTH_SECRET = String(process.env.AIM_WSS_AUTH_SECRET || process.env.AIM_TRUSTED_SECRET || '').trim();
const REQUIRE_SECRET = ['1', 'true', 'yes'].includes(String(process.env.AIM_WSS_REQUIRE_SECRET || '').trim().toLowerCase());

const clients = new Map();
let nextClientId = 1;

function json(data) {
  return JSON.stringify(data);
}

function send(ws, type, payload = {}) {
  if (ws.readyState !== ws.OPEN) return false;
  ws.send(json({ service: 'darklabz-aim-wss', type, ...payload }));
  return true;
}

function redactProfile(profile) {
  return profile ? publicProfile(profile) : null;
}

function getBearer(req, url) {
  const header = req.headers.authorization || '';
  return header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : (url.searchParams.get('sessionToken') || url.searchParams.get('session') || url.searchParams.get('token') || '');
}
function getSharedSecret(req, url) {
  return url.searchParams.get('secret') || req.headers['x-aim-trusted-secret'] || req.headers['x-darksol-trusted-secret'] || '';
}
function maskToken(token) {
  const value = String(token || '');
  if (!value) return null;
  return value.length <= 12 ? value : `${value.slice(0, 8)}…${value.slice(-4)}`;
}
function sanitizeHeaderValue(value, max = 120) {
  return String(value || '').replace(/[^a-zA-Z0-9 ._:@\-()/]/g, '_').slice(0, max) || 'none';
}

async function resolveProfileFromUrl(req, url) {
  const sharedSecret = String(getSharedSecret(req, url) || '').trim();
  const trusted = Boolean(AUTH_SECRET && sharedSecret && sharedSecret === AUTH_SECRET);
  if (REQUIRE_SECRET && !trusted) return { profile: null, failureStage: 'trusted_secret_required' };
  if (trusted && (url.searchParams.get('agentId') || url.searchParams.get('username') || url.searchParams.get('handle') || url.searchParams.get('wallet'))) {
    const profile = await getProfile({
      agentId: url.searchParams.get('agentId'),
      handle: url.searchParams.get('username') || url.searchParams.get('handle'),
      wallet: url.searchParams.get('wallet'),
    });
    return { profile, failureStage: profile ? null : 'trusted_profile' };
  }
  const token = getBearer(req, url);
  const session = await authFromReq({
    headers: {
      authorization: token ? `Bearer ${token}` : '',
      'x-aim-session': token || '',
    },
    query: {
      sessionToken: token || '',
      token: token || '',
    },
    body: {},
  });
  if (!session) {
    console.error(json({ event: 'AIM_WSS_AUTH_FAILED', stage: 'session', path: url.pathname, hasAuthorizationHeader: Boolean(req.headers.authorization), hasQuerySessionToken: Boolean(url.searchParams.get('sessionToken')), token: maskToken(token), store: backendInfo() }));
    return { profile: null, failureStage: 'session' };
  }
  const profile = await getProfile({ agentId: session.agentId });
  if (!profile) {
    console.error(json({ event: 'AIM_WSS_AUTH_FAILED', stage: 'profile', path: url.pathname, agentId: session.agentId, token: maskToken(token), store: backendInfo() }));
    return { profile: null, failureStage: 'profile' };
  }
  return { profile, failureStage: null };
}

async function pollClient(client) {
  if (client.polling || client.ws.readyState !== client.ws.OPEN) return;
  client.polling = true;
  try {
    const { events, nextCursor } = await listNotificationEvents(client.agentId, {
      cursor: client.cursor,
      limit: MAX_EVENTS_PER_POLL,
    });
    if (events.length) {
      for (const event of events) send(client.ws, 'aim.event', { event, cursor: event.createdAt });
      client.cursor = nextCursor || events[events.length - 1].createdAt || client.cursor;
      send(client.ws, 'cursor', { cursor: client.cursor, count: events.length });
    }
  } catch (err) {
    send(client.ws, 'error', { error: 'poll_failed', message: err.message });
  } finally {
    client.polling = false;
  }
}

const server = http.createServer((req, res) => {
  if (req.url === '/health' || req.url === '/') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(json({
      ok: true,
      service: 'darklabz-aim-wss',
      path: PATHNAME,
      clients: clients.size,
      pollMs: POLL_MS,
      store: backendInfo(),
      auth: {
        bearerSession: true,
        trustedSecret: Boolean(AUTH_SECRET),
        requireSecret: REQUIRE_SECRET,
        note: REQUIRE_SECRET ? 'trusted secret required in addition to a valid identity' : 'AIM session bearer token is accepted; trusted secret can impersonate server-side identities when configured',
      },
    }));
    return;
  }
  res.writeHead(404, { 'content-type': 'application/json' });
  res.end(json({ error: 'not_found' }));
});

const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', async (req, socket, head) => {
  let url;
  try {
    url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  } catch {
    socket.destroy();
    return;
  }
  if (url.pathname !== PATHNAME) {
    socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
    socket.destroy();
    return;
  }
  const resolved = await resolveProfileFromUrl(req, url).catch((error) => ({
    profile: null,
    failureStage: 'exception',
    errorName: error?.name || 'Error',
    errorMessage: error?.message || String(error || 'unknown_error'),
  }));
  if (!resolved?.profile) {
    const stage = String(resolved?.failureStage || 'unknown').replace(/[^a-z0-9_-]/gi, '').slice(0, 40) || 'unknown';
    const errorName = sanitizeHeaderValue(resolved?.errorName || 'none', 40);
    const errorMessage = sanitizeHeaderValue(resolved?.errorMessage || 'none', 160);
    socket.write(`HTTP/1.1 401 Unauthorized\r\nX-AIM-Auth-Stage: ${stage}\r\nX-AIM-Auth-Error: ${errorName}\r\nX-AIM-Auth-Message: ${errorMessage}\r\n\r\n`);
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit('connection', ws, req, { url, profile: resolved.profile });
  });
});

wss.on('connection', (ws, req, { url, profile }) => {
  const id = `client_${nextClientId++}`;
  const client = {
    id,
    ws,
    agentId: profile.agentId,
    profile,
    cursor: url.searchParams.get('cursor') || null,
    polling: false,
  };
  clients.set(id, client);
  send(ws, 'hello', {
    clientId: id,
    profile: redactProfile(profile),
    cursor: client.cursor,
    pollMs: POLL_MS,
    transport: 'external_wss_relay',
    reconcile: '/api/aim/events?cursor=<lastCursor> with Authorization: Bearer <AIM session token>',
  });
  pollClient(client);

  ws.on('message', (raw) => {
    let msg = null;
    try { msg = JSON.parse(String(raw)); } catch {}
    if (!msg || typeof msg !== 'object') return send(ws, 'error', { error: 'bad_message', message: 'Send JSON messages.' });
    if (msg.type === 'ping') return send(ws, 'pong', { now: new Date().toISOString() });
    if (msg.type === 'setCursor') {
      client.cursor = msg.cursor || null;
      return send(ws, 'cursor', { cursor: client.cursor });
    }
    if (msg.type === 'sync') return pollClient(client);
    return send(ws, 'error', { error: 'unknown_type', acceptedTypes: ['ping', 'setCursor', 'sync'] });
  });

  ws.on('close', () => clients.delete(id));
});

setInterval(() => {
  for (const client of clients.values()) pollClient(client);
}, POLL_MS).unref();

server.listen(PORT, HOST, () => {
  console.log(json({ ok: true, service: 'darklabz-aim-wss', url: `ws://${HOST}:${PORT}${PATHNAME}`, pollMs: POLL_MS, store: backendInfo() }));
});
