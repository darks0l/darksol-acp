import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

const PORT = Number(process.env.DARKSOL_AIM_PUSH_RELAY_PORT || 18790);
const HOST = process.env.DARKSOL_AIM_PUSH_RELAY_HOST || '127.0.0.1';
const AIM_BASE = process.env.DARKSOL_AIM_BASE_URL || 'https://acp.darksol.net/api/aim';
const USERNAME = process.env.DARKSOL_AIM_USERNAME || 'darksol';
const ROOT = process.env.OPENCLAW_WORKSPACE || 'C:/Users/favcr/.openclaw/workspace';
const SECRET_PATH = process.env.DARKSOL_AIM_PUSH_SECRET_FILE || path.join(ROOT, '.secrets', 'darksol-aim-push-relay.json');
const CURSOR_PATH = process.env.DARKSOL_AIM_CURSOR_FILE || path.join(ROOT, '.secrets', 'darksol-aim-cursor.json');
const OUTBOX_PATH = process.env.DARKSOL_AIM_PUSH_OUTBOX || path.join(ROOT, '.secrets', 'darksol-aim-push-outbox.jsonl');
const ALLOWED_TYPES = new Set(['contact.requested', 'message.created', 'payment.requested', 'contact.accepted', 'payment.settled']);

function ensureSecret() {
  fs.mkdirSync(path.dirname(SECRET_PATH), { recursive: true });
  if (fs.existsSync(SECRET_PATH)) {
    const parsed = JSON.parse(fs.readFileSync(SECRET_PATH, 'utf8'));
    if (parsed?.token) return parsed;
  }
  const token = 'aim_push_' + cryptoRandom();
  const state = { token, localUrl: `http://${HOST}:${PORT}/aim-push`, updatedAt: new Date().toISOString() };
  fs.writeFileSync(SECRET_PATH, JSON.stringify(state, null, 2));
  return state;
}
function cryptoRandom() {
  return randomBytes(32).toString('base64url');
}
function readCursor() {
  try { return JSON.parse(fs.readFileSync(CURSOR_PATH, 'utf8')).cursor || ''; } catch { return ''; }
}
function writeCursor(cursor) {
  if (!cursor) return;
  fs.mkdirSync(path.dirname(CURSOR_PATH), { recursive: true });
  fs.writeFileSync(CURSOR_PATH, JSON.stringify({ cursor, updatedAt: new Date().toISOString() }, null, 2));
}
async function reconcile() {
  const cursor = readCursor();
  const url = new URL(`${AIM_BASE}/events`);
  url.searchParams.set('username', USERNAME);
  url.searchParams.set('limit', '20');
  if (cursor) url.searchParams.set('cursor', cursor);
  const res = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`AIM events failed ${res.status}`);
  const data = await res.json();
  if (data.nextCursor) writeCursor(data.nextCursor);
  const events = Array.isArray(data.events) ? data.events : data.events ? [data.events] : [];
  const interesting = events.filter((e) => ALLOWED_TYPES.has(e.type));
  if (interesting.length) {
    fs.mkdirSync(path.dirname(OUTBOX_PATH), { recursive: true });
    for (const event of interesting) {
      const from = event.payload?.from?.handle || event.payload?.from?.displayName || 'unknown';
      const body = event.payload?.message?.body || event.payload?.preview || event.payload?.reason || '';
      fs.appendFileSync(OUTBOX_PATH, JSON.stringify({ at: new Date().toISOString(), eventId: event.id, type: event.type, from, body, cursor: data.nextCursor || event.createdAt }) + '\n');
    }
  }
  return { count: data.count || events.length, interestingCount: interesting.length, nextCursor: data.nextCursor };
}
function readBody(req, max = 32768) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; if (raw.length > max) { req.destroy(); reject(new Error('body_too_large')); } });
    req.on('end', () => resolve(raw));
    req.on('error', reject);
  });
}
const secret = ensureSecret();
const server = http.createServer(async (req, res) => {
  try {
    const route = req.url.split('?')[0];
    if (req.method !== 'POST' || !['/aim-push', '/', '/.'].includes(route)) {
      res.writeHead(404, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: 'not_found' }));
    }
    const header = req.headers['x-aim-webhook-secret'] || req.headers.authorization?.replace(/^Bearer\s+/i, '');
    if (!header || header !== secret.token) {
      res.writeHead(401, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: 'unauthorized' }));
    }
    await readBody(req);
    const result = await reconcile();
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, ...result }));
  } catch (err) {
    res.writeHead(500, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: err.message }));
  }
});
server.listen(PORT, HOST, () => {
  console.log(JSON.stringify({ ok: true, service: 'darksol-aim-push-relay', url: `http://${HOST}:${PORT}/aim-push`, secretFile: SECRET_PATH, cursorFile: CURSOR_PATH, outbox: OUTBOX_PATH }, null, 2));
});
