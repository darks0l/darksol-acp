const fs = require('fs');
const path = require('path');

const STORE_PREFIX = process.env.AGENTMAILBOX_STORE_PREFIX || 'agentmailbox';
const DATA_DIR = process.env.AGENTMAILBOX_DATA_DIR || process.env.AGENTCOMMS_DATA_DIR || path.join(process.cwd(), '.data');
const STORE_FILE = process.env.AGENTMAILBOX_STORE_FILE || path.join(DATA_DIR, 'agentmailbox-registrations.json');
const MAX_REGISTRATIONS = 1000;
const memory = { registrations: [] };

function parseJsonEnv(name) {
  const raw = process.env[name];
  if (!raw) return null;
  const candidates = [raw, raw.trim()];
  const trimmed = raw.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    candidates.push(trimmed.slice(1, -1));
  }
  for (const candidate of candidates) {
    try { return JSON.parse(candidate); } catch {}
    try { return JSON.parse(candidate.replace(/\\n/g, '\\n').replace(/\\r/g, '\\r')); } catch {}
    try { return JSON.parse(JSON.parse(candidate)); } catch {}
  }
  return null;
}

function getRedisConfig() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || process.env.AGENTMAILBOX_REDIS_REST_URL || '';
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || process.env.AGENTMAILBOX_REDIS_REST_TOKEN || '';
  return { url: url.replace(/\/$/, ''), token };
}

function preferredStoreMode() {
  return String(process.env.AGENTMAILBOX_STORE || 'auto').trim().toLowerCase();
}

function canUseFileStore() {
  if (process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME) return false;
  const mode = preferredStoreMode();
  return mode === 'file' || mode === 'auto';
}

function backendInfo() {
  const redis = getRedisConfig();
  if (redis.url && redis.token) return { backend: 'upstash_redis_rest', durable: true };
  if (process.env.AGENTMAILBOX_REGISTRATIONS_JSON) return { backend: 'env_json_seed_readonly', durable: false, seeded: true, note: 'Read-only seed is configured; set KV/Upstash for durable runtime writes.' };
  if (canUseFileStore()) return { backend: 'file_json', durable: true };
  return { backend: 'memory_ephemeral', durable: false };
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
    return { registrations: Array.isArray(parsed?.registrations) ? parsed.registrations : [] };
  } catch {
    return { registrations: [] };
  }
}

function writeFileStore(data) {
  ensureDir(STORE_FILE);
  fs.writeFileSync(STORE_FILE, JSON.stringify(data, null, 2));
}

function normalizeRegistration(registration) {
  return {
    ...registration,
    requestId: String(registration.requestId || ''),
    recipientId: registration.recipientId ? String(registration.recipientId) : null,
    addressId: registration.addressId ? String(registration.addressId) : null,
    recipientName: String(registration.recipientName || registration.label || 'AgentMailbox recipient'),
    savedAt: registration.savedAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

async function saveRegistration(registration) {
  const record = normalizeRegistration(registration);
  if (!record.requestId) throw new Error('registration requestId required');
  const info = backendInfo();

  if (info.backend === 'env_json_seed_readonly') {
    memory.registrations = [record, ...memory.registrations.filter((item) => item.requestId !== record.requestId)].slice(0, MAX_REGISTRATIONS);
    return { stored: true, backend: 'memory_ephemeral_with_env_seed', durable: false, note: 'Set KV/Upstash for durable write storage; env seed is read-only at runtime.' };
  }

  if (info.backend === 'upstash_redis_rest') {
    const regKey = key(`registration:${record.requestId}`);
    const recipientKey = record.recipientId ? key(`registration:recipient:${record.recipientId}`) : null;
    const commands = [
      ['SET', regKey, JSON.stringify(record)],
      ['LPUSH', key('registrations'), regKey],
      ['LTRIM', key('registrations'), 0, MAX_REGISTRATIONS - 1],
    ];
    if (recipientKey) commands.push(['SET', recipientKey, JSON.stringify(record)]);
    await redisPipeline(commands);
    return { stored: true, ...info };
  }

  if (info.backend === 'file_json') {
    const file = readFileStore();
    file.registrations = [record, ...file.registrations.filter((item) => item.requestId !== record.requestId)].slice(0, MAX_REGISTRATIONS);
    writeFileStore(file);
    return { stored: true, ...info, file: STORE_FILE };
  }

  memory.registrations = [record, ...memory.registrations.filter((item) => item.requestId !== record.requestId)].slice(0, MAX_REGISTRATIONS);
  return { stored: true, ...info };
}

async function listRegistrations({ limit = 100 } = {}) {
  const size = Math.min(Number(limit) || 100, MAX_REGISTRATIONS);
  const info = backendInfo();

  if (info.backend === 'env_json_seed_readonly') {
    const seeded = parseJsonEnv('AGENTMAILBOX_REGISTRATIONS_JSON');
    const rows = Array.isArray(seeded) ? seeded : (Array.isArray(seeded?.registrations) ? seeded.registrations : []);
    const merged = [...memory.registrations, ...rows].filter(Boolean);
    const seen = new Set();
    return merged.filter((row) => {
      const id = row.requestId || row.recipientId || JSON.stringify(row);
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    }).slice(0, size);
  }

  if (info.backend === 'upstash_redis_rest') {
    const refs = await redisCommand(['LRANGE', key('registrations'), 0, size - 1]);
    const uniqueRefs = Array.from(new Set(Array.isArray(refs) ? refs : []));
    if (!uniqueRefs.length) return [];
    const rows = await redisPipeline(uniqueRefs.map((ref) => ['GET', ref]));
    return (rows || [])
      .map((row) => row?.result)
      .filter(Boolean)
      .map((raw) => {
        try { return JSON.parse(raw); } catch { return null; }
      })
      .filter(Boolean);
  }

  if (info.backend === 'file_json') return readFileStore().registrations.slice(0, size);
  return memory.registrations.slice(0, size);
}

module.exports = {
  backendInfo,
  saveRegistration,
  listRegistrations,
};
