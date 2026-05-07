const fs = require('fs');
const path = require('path');

const STORE_PREFIX = process.env.AGENTCOMMS_STORE_PREFIX || 'agentcomms';
const MAX_MEMORY_EVENTS = 500;
const MAX_DURABLE_EVENTS = 1000;
const MAX_DURABLE_LINES = 1000;
const DATA_DIR = process.env.AGENTCOMMS_DATA_DIR || path.join(process.cwd(), '.data');
const STORE_FILE = process.env.AGENTCOMMS_INBOX_FILE || path.join(DATA_DIR, 'agentcomms-inbox.json');
const memory = {
  events: [],
  lines: new Map(),
};

const PREMIUM_LINE_TERM_DAYS = Number(process.env.AGENTCOMMS_PREMIUM_LINE_TERM_DAYS || 90);

function addDays(date, days) {
  return new Date(date.getTime() + Number(days) * 24 * 60 * 60 * 1000);
}

function getRedisConfig() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || process.env.AGENTCOMMS_REDIS_REST_URL || '';
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || process.env.AGENTCOMMS_REDIS_REST_TOKEN || '';
  return { url: url.replace(/\/$/, ''), token };
}

function preferredStoreMode() {
  return String(process.env.AGENTCOMMS_INBOX_STORE || 'auto').trim().toLowerCase();
}

function canUseFileStore() {
  if (process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME) return false;
  const mode = preferredStoreMode();
  return mode === 'file' || mode === 'auto';
}

function backendInfo() {
  const redis = getRedisConfig();
  if (redis.url && redis.token) return { backend: 'upstash_redis_rest', durable: true };
  if (canUseFileStore()) return { backend: 'file_json', durable: true };
  return { backend: 'memory_ephemeral', durable: false };
}

function normalizePhone(value) {
  const s = String(value || '').trim();
  if (!s) return null;
  if (s.startsWith('+')) return s.replace(/[^+\d]/g, '');
  const digits = s.replace(/\D/g, '');
  return digits ? `+${digits}` : null;
}

function key(name) {
  return `${STORE_PREFIX}:${name}`;
}

async function redisCommand(command) {
  const { url, token } = getRedisConfig();
  if (!url || !token) return null;
  const resp = await fetch(`${url}/pipeline`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify([command]),
  });
  const data = await resp.json().catch(() => null);
  if (!resp.ok) {
    const err = new Error(data?.error || `Redis REST error ${resp.status}`);
    err.status = resp.status >= 500 ? 502 : resp.status;
    err.details = data;
    throw err;
  }
  return Array.isArray(data) ? data[0]?.result : data?.result;
}

async function redisPipeline(commands) {
  const { url, token } = getRedisConfig();
  if (!url || !token) return null;
  const resp = await fetch(`${url}/pipeline`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(commands),
  });
  const data = await resp.json().catch(() => null);
  if (!resp.ok) {
    const err = new Error(data?.error || `Redis REST error ${resp.status}`);
    err.status = resp.status >= 500 ? 502 : resp.status;
    err.details = data;
    throw err;
  }
  return data;
}

function ensureDir(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
}

function readFileStore() {
  try {
    const raw = fs.readFileSync(STORE_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      events: Array.isArray(parsed?.events) ? parsed.events : [],
      lines: Array.isArray(parsed?.lines) ? parsed.lines : [],
    };
  } catch {
    return { events: [], lines: [] };
  }
}

function writeFileStore(data) {
  ensureDir(STORE_FILE);
  fs.writeFileSync(STORE_FILE, JSON.stringify(data, null, 2));
}

async function saveInboundEvent(event) {
  const stored = { ...event, storedAt: new Date().toISOString() };
  const line = normalizePhone(stored.to || stored.from);
  const info = backendInfo();

  if (info.backend === 'upstash_redis_rest') {
    const eventKey = key(`event:${stored.provider || 'unknown'}:${stored.id}`);
    const allKey = key('events');
    const lineKey = line ? key(`events:line:${line}`) : null;
    const commands = [
      ['SET', eventKey, JSON.stringify(stored)],
      ['LPUSH', allKey, eventKey],
      ['LTRIM', allKey, 0, MAX_DURABLE_EVENTS - 1],
    ];
    if (lineKey) commands.push(['LPUSH', lineKey, eventKey], ['LTRIM', lineKey, 0, 499]);
    await redisPipeline(commands);
    return { stored: true, ...info };
  }

  if (info.backend === 'file_json') {
    const file = readFileStore();
    file.events.unshift(stored);
    file.events = file.events.slice(0, MAX_DURABLE_EVENTS);
    writeFileStore(file);
    return { stored: true, ...info, file: STORE_FILE };
  }

  memory.events.unshift(stored);
  if (memory.events.length > MAX_MEMORY_EVENTS) memory.events.length = MAX_MEMORY_EVENTS;
  return { stored: true, ...info };
}

async function listInboundEvents({ phoneNumber, limit = 20 } = {}) {
  const normalized = normalizePhone(phoneNumber);
  const size = Math.min(Number(limit) || 20, 100);
  const info = backendInfo();

  if (info.backend === 'upstash_redis_rest') {
    const listKey = normalized ? key(`events:line:${normalized}`) : key('events');
    const refs = await redisCommand(['LRANGE', listKey, 0, size - 1]);
    if (!Array.isArray(refs) || !refs.length) return [];
    const rows = await redisPipeline(refs.map((ref) => ['GET', ref]));
    return (rows || [])
      .map((row) => row?.result)
      .filter(Boolean)
      .map((raw) => {
        try { return JSON.parse(raw); } catch { return null; }
      })
      .filter(Boolean);
  }

  if (info.backend === 'file_json') {
    const file = readFileStore();
    const filtered = normalized ? file.events.filter((event) => event.to === normalized || event.from === normalized) : file.events;
    return filtered.slice(0, size);
  }

  const filtered = normalized ? memory.events.filter((event) => event.to === normalized || event.from === normalized) : memory.events;
  return filtered.slice(0, size);
}

async function saveLine(line) {
  const normalized = normalizePhone(line.phoneNumber);
  const savedAt = new Date();
  const termDays = Number(line.termDays || PREMIUM_LINE_TERM_DAYS);
  const record = {
    ...line,
    phoneNumber: normalized || line.phoneNumber,
    termDays,
    expiresAt: line.expiresAt || addDays(savedAt, termDays).toISOString(),
    renewalRequired: true,
    savedAt: savedAt.toISOString(),
  };
  const info = backendInfo();

  if (info.backend === 'upstash_redis_rest' && normalized) {
    const lineKey = key(`line:${normalized}`);
    await redisPipeline([
      ['SET', lineKey, JSON.stringify(record)],
      ['LPUSH', key('lines'), lineKey],
      ['LTRIM', key('lines'), 0, MAX_DURABLE_LINES - 1],
    ]);
    return { stored: true, ...info };
  }

  if (info.backend === 'file_json' && normalized) {
    const file = readFileStore();
    file.lines = [record, ...file.lines.filter((item) => normalizePhone(item.phoneNumber) !== normalized)].slice(0, MAX_DURABLE_LINES);
    writeFileStore(file);
    return { stored: true, ...info, file: STORE_FILE };
  }

  if (normalized) memory.lines.set(normalized, record);
  return { stored: Boolean(normalized), ...info };
}

async function listLines({ limit = 50 } = {}) {
  const size = Math.min(Number(limit) || 50, 100);
  const info = backendInfo();
  if (info.backend === 'upstash_redis_rest') {
    const refs = await redisCommand(['LRANGE', key('lines'), 0, size - 1]);
    if (!Array.isArray(refs) || !refs.length) return [];
    const rows = await redisPipeline(refs.map((ref) => ['GET', ref]));
    return (rows || [])
      .map((row) => row?.result)
      .filter(Boolean)
      .map((raw) => {
        try { return JSON.parse(raw); } catch { return null; }
      })
      .filter(Boolean);
  }
  if (info.backend === 'file_json') {
    return readFileStore().lines.slice(0, size);
  }
  return Array.from(memory.lines.values()).slice(0, size);
}

module.exports = {
  PREMIUM_LINE_TERM_DAYS,
  backendInfo,
  normalizePhone,
  saveInboundEvent,
  listInboundEvents,
  saveLine,
  listLines,
};
