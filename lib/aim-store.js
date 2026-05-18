const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Pool } = require('pg');

const STORE_PREFIX = process.env.AIM_STORE_PREFIX || process.env.AGENTINSTANTMESSENGER_STORE_PREFIX || 'aim';
const DATA_DIR = process.env.AIM_DATA_DIR || process.env.AGENTCOMMS_DATA_DIR || path.join(process.cwd(), '.data');
const STORE_FILE = process.env.AIM_STORE_FILE || path.join(DATA_DIR, 'aim.json');
const MAX_PROFILES = 5000;
const MAX_CONTACTS = 1000;
const MAX_MESSAGES_PER_CONVERSATION = 1000;
const MAX_INBOX_EVENTS = 500;
const MAX_PAYMENTS = 1000;
const MAX_NOTIFICATION_EVENTS = 1000;
const MAX_READ_STATES = 10000;
const MAX_WALLET_POLICIES = 5000;
const MAX_WALLET_TRANSFER_INTENTS = 5000;
const MAX_WALLET_AUDIT_LOG = 10000;
const POSTGRES_TABLE_PREFIX = process.env.AIM_POSTGRES_TABLE_PREFIX || process.env.AIM_DB_TABLE_PREFIX || 'aim';
const POSTGRES_STATEMENT_TIMEOUT_MS = Math.max(Number(process.env.AIM_POSTGRES_STATEMENT_TIMEOUT_MS || 10000) || 10000, 1000);
const POSTGRES_MAX_CONNECTIONS = Math.max(Number(process.env.AIM_POSTGRES_MAX_CONNECTIONS || 3) || 3, 1);

const memory = {
  profiles: [],
  contacts: [],
  conversations: [],
  messages: [],
  payments: [],
  walletPolicies: [],
  walletTransferIntents: [],
  walletAuditLog: [],
  presence: [],
  notificationSettings: [],
  notificationEvents: [],
  readStates: [],
};

let pgPool = null;
let pgSchemaReady = null;

function nowIso() { return new Date().toISOString(); }
function sha(input, len = 24) { return crypto.createHash('sha256').update(String(input)).digest('hex').slice(0, len); }
function key(name) { return `${STORE_PREFIX}:${name}`; }
function normalizeLower(value) { return String(value || '').trim().toLowerCase(); }
function normalizeWallet(value) {
  const s = String(value || '').trim();
  return /^0x[a-fA-F0-9]{40}$/.test(s) ? s.toLowerCase() : null;
}
function normalizeHandle(value) {
  const raw = normalizeLower(value);
  const cleaned = raw.replace(/[^a-z0-9._-]/g, '-').replace(/-+/g, '-').replace(/^[._-]+|[._-]+$/g, '').slice(0, 40);
  return cleaned && cleaned.length >= 2 ? cleaned : null;
}
function normalizeAgentId(value) {
  const s = String(value || '').trim();
  return /^[a-zA-Z0-9_:-]{8,96}$/.test(s) ? s : null;
}
function normalizeUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return ['http:', 'https:'].includes(url.protocol) ? url.toString().slice(0, 1000) : null;
  } catch { return null; }
}
function makeAgentId({ wallet, handle, seed } = {}) {
  if (wallet) return `aim_agent_${sha(normalizeWallet(wallet) || wallet, 20)}`;
  if (handle) return `aim_agent_${sha(normalizeHandle(handle) || handle, 20)}`;
  return `aim_agent_${sha(seed || crypto.randomBytes(16).toString('hex'), 20)}`;
}
function conversationIdFor(agentIds) {
  const unique = Array.from(new Set(agentIds.map(String).filter(Boolean))).sort();
  return `aim_conv_${sha(unique.join(':'), 24)}`;
}
function contactIdFor(a, b) {
  return `aim_contact_${sha([a, b].map(String).sort().join(':'), 24)}`;
}
function postgresUrl() {
  return process.env.DATABASE_URL_DIRECT || process.env.POSTGRES_URL_DIRECT || process.env.NEON_DATABASE_URL_DIRECT || process.env.DATABASE_URL || process.env.POSTGRES_URL || process.env.NEON_DATABASE_URL || '';
}
function hasPostgresConfig() { return Boolean(postgresUrl()); }
function preferredStoreMode() { return normalizeLower(process.env.AIM_STORE || 'auto'); }
function primaryStoreMode() { return normalizeLower(process.env.AIM_STORE_PRIMARY || process.env.AIM_PRIMARY_STORE || process.env.AIM_STORE || 'auto'); }
function secondaryStoreMode() { return normalizeLower(process.env.AIM_STORE_SECONDARY || process.env.AIM_SECONDARY_STORE || process.env.AIM_MIRROR_STORE || process.env.AIM_FALLBACK_STORE || ''); }
function getRedisConfig() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || process.env.AIM_REDIS_REST_URL || '';
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || process.env.AIM_REDIS_REST_TOKEN || '';
  return { url: url.replace(/\/$/, ''), token };
}
function canUseFileStore() {
  if (process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME) return false;
  const mode = preferredStoreMode();
  return mode === 'file' || mode === 'auto';
}
function redisConfigured() {
  const redis = getRedisConfig();
  return Boolean(redis.url && redis.token);
}
function resolveStoreBackendName(mode = 'auto') {
  const normalized = normalizeLower(mode || 'auto');
  if (['postgres', 'neon'].includes(normalized)) return hasPostgresConfig() ? 'postgres' : null;
  if (['upstash', 'redis'].includes(normalized)) return redisConfigured() ? 'upstash_redis_rest' : null;
  if (normalized === 'file') return canUseFileStore() ? 'file_json' : null;
  if (normalized === 'memory') return 'memory_ephemeral';
  if (normalized === 'auto' || !normalized) {
    if (hasPostgresConfig()) return 'postgres';
    if (redisConfigured()) return 'upstash_redis_rest';
    if (canUseFileStore()) return 'file_json';
    return 'memory_ephemeral';
  }
  return null;
}
function activeBackendNames() {
  const ordered = [
    resolveStoreBackendName(primaryStoreMode()),
    resolveStoreBackendName(secondaryStoreMode()),
  ].filter(Boolean);
  if (!ordered.length) ordered.push(resolveStoreBackendName('auto'));
  return Array.from(new Set(ordered.filter(Boolean)));
}
function primaryBackendName() { return activeBackendNames()[0] || 'memory_ephemeral'; }
function mirrorBackendName() { return activeBackendNames()[1] || null; }
function shouldUsePostgres() {
  return activeBackendNames().includes('postgres');
}
function backendInfo() {
  const primary = primaryBackendName();
  const mirror = mirrorBackendName();
  const durable = primary !== 'memory_ephemeral';
  return {
    backend: primary,
    durable,
    realtimeReady: ['postgres', 'upstash_redis_rest'].includes(primary),
    shortLivedSse: ['postgres', 'upstash_redis_rest'].includes(primary),
    mirrorBackend: mirror,
    dualWrite: Boolean(mirror),
    backends: activeBackendNames(),
  };
}
function table(name) { return `${POSTGRES_TABLE_PREFIX}_${name}`; }
function sanitizeError(error) {
  const message = String(error?.message || error || 'unknown_error');
  return message
    .replace(/postgres(?:ql)?:\/\/[^\s'"<>]+/gi, 'postgres://[redacted]')
    .replace(/(password=)[^\s&]+/gi, '$1[redacted]')
    .slice(0, 240);
}
function storeUnavailableError(operation, error) {
  const err = new Error(`AIM store unavailable during ${operation}: ${sanitizeError(error)}`);
  err.code = 'aim_store_unavailable';
  err.status = 503;
  err.cause = error;
  return err;
}
function arrayTextLiteral(values = []) {
  const filtered = Array.from(new Set((values || []).map((value) => String(value || '').trim()).filter(Boolean)));
  return `{${filtered.map((value) => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`).join(',')}}`;
}
function pgJson(row) { return row?.record || null; }
function mergeDeep(base = {}, patch = {}) {
  const out = { ...(base || {}) };
  for (const [k, v] of Object.entries(patch || {})) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date) ? mergeDeep(out[k] || {}, v) : v;
  }
  return out;
}
function toDateValue(value) { return value ? new Date(value) : null; }
function missingResult(value) {
  if (value == null) return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === 'object') {
    if (Array.isArray(value.events)) return value.events.length === 0;
  }
  return false;
}
function logMirrorFailure(scope, backend, error) {
  try {
    console.error(JSON.stringify({ event: 'AIM_STORE_MIRROR_FAILURE', scope, backend, error: sanitizeError(error), timestamp: nowIso() }));
  } catch {}
}
async function writeThrough(scope, writers = {}) {
  const backends = activeBackendNames();
  let result = null;
  let primaryError = null;
  for (const [index, backend] of backends.entries()) {
    const writer = writers[backend];
    if (!writer) continue;
    try {
      const value = await writer();
      if (index === 0) result = value;
    } catch (error) {
      if (index === 0) primaryError = error;
      else logMirrorFailure(scope, backend, error);
    }
  }
  if (result) return result;
  if (primaryError) throw primaryError;
  throw new Error(`No AIM store writer available for ${scope}`);
}
async function readThrough(scope, readers = {}, fallbackValue = null) {
  let lastError = null;
  let hadSuccessfulRead = false;
  for (const backend of activeBackendNames()) {
    const reader = readers[backend];
    if (!reader) continue;
    try {
      const value = await reader();
      hadSuccessfulRead = true;
      if (!missingResult(value)) return value;
    } catch (error) {
      lastError = error;
      logMirrorFailure(scope, backend, error);
    }
  }
  if (lastError && fallbackValue === null && !hadSuccessfulRead) throw lastError;
  return fallbackValue;
}
function postgresPool() {
  if (!pgPool) {
    pgPool = new Pool({
      connectionString: postgresUrl(),
      max: POSTGRES_MAX_CONNECTIONS,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      ssl: process.env.AIM_POSTGRES_SSL === 'disable' ? false : { rejectUnauthorized: false },
      allowExitOnIdle: true,
    });
  }
  return pgPool;
}
async function pgQuery(text, params = []) {
  const pool = postgresPool();
  let client;
  try {
    client = await pool.connect();
    await client.query(`SET statement_timeout = ${POSTGRES_STATEMENT_TIMEOUT_MS}`);
    return await client.query(text, params);
  } catch (error) {
    throw storeUnavailableError('postgres query', error);
  } finally {
    if (client) client.release();
  }
}
async function probeBackendHealth(backend) {
  const startedAt = Date.now();
  if (backend === 'postgres') {
    try {
      await pgQuery('SELECT 1 AS ok');
      return { backend, ok: true, latencyMs: Date.now() - startedAt };
    } catch (error) {
      return { backend, ok: false, latencyMs: Date.now() - startedAt, error: sanitizeError(error), status: error.status || 503 };
    }
  }
  if (backend === 'upstash_redis_rest') {
    try {
      await redisCommand(['PING']);
      return { backend, ok: true, latencyMs: Date.now() - startedAt };
    } catch (error) {
      return { backend, ok: false, latencyMs: Date.now() - startedAt, error: sanitizeError(error), status: error.status || 503 };
    }
  }
  const info = backendInfo();
  return { backend, ok: info.durable !== false, latencyMs: Date.now() - startedAt };
}
async function checkStoreHealth() {
  const info = backendInfo();
  const startedAt = Date.now();
  const checks = [];
  for (const backend of info.backends || [info.backend]) {
    checks.push(await probeBackendHealth(backend));
  }
  const primary = checks.find((check) => check.backend === info.backend) || checks[0] || { backend: info.backend, ok: false, status: 503, error: 'missing_primary_check' };
  const mirror = info.mirrorBackend ? checks.find((check) => check.backend === info.mirrorBackend) || null : null;
  const degraded = Boolean(primary.ok && mirror && !mirror.ok);
  const ok = checks.every((check) => check.ok);
  const status = primary.ok ? (degraded ? (mirror?.status || 503) : 200) : (primary.status || 503);
  const errors = checks.filter((check) => !check.ok).map((check) => ({ backend: check.backend, error: check.error || 'unhealthy', status: check.status || 503 }));
  return {
    ...info,
    ok,
    degraded,
    status,
    primaryOk: Boolean(primary.ok),
    mirrorOk: mirror ? Boolean(mirror.ok) : null,
    productionReady: Boolean(info.durable && primary.ok && (!mirror || mirror.ok)),
    latencyMs: Date.now() - startedAt,
    checks,
    ...(errors.length ? { error: errors.map((entry) => `${entry.backend}: ${entry.error}`).join('; '), errors } : {}),
  };
}
async function ensurePostgresSchema() {
  if (!shouldUsePostgres()) return false;
  if (!pgSchemaReady) {
    pgSchemaReady = (async () => {
      await pgQuery(`
        CREATE TABLE IF NOT EXISTS ${table('profiles')} (
          agent_id TEXT PRIMARY KEY,
          handle TEXT UNIQUE,
          wallet TEXT UNIQUE,
          discoverable BOOLEAN NOT NULL DEFAULT FALSE,
          profile_visibility TEXT NOT NULL DEFAULT 'contacts',
          money_transfers_enabled BOOLEAN NOT NULL DEFAULT FALSE,
          created_at TIMESTAMPTZ NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL,
          record JSONB NOT NULL
        );
        CREATE INDEX IF NOT EXISTS ${table('profiles')}_discoverable_idx ON ${table('profiles')} (discoverable, profile_visibility, updated_at DESC);
        CREATE INDEX IF NOT EXISTS ${table('profiles')}_handle_idx ON ${table('profiles')} (handle);
        CREATE INDEX IF NOT EXISTS ${table('profiles')}_wallet_idx ON ${table('profiles')} (wallet);

        CREATE TABLE IF NOT EXISTS ${table('contacts')} (
          id TEXT PRIMARY KEY,
          requester_agent_id TEXT NOT NULL,
          recipient_agent_id TEXT NOT NULL,
          agents TEXT[] NOT NULL,
          status TEXT NOT NULL,
          subject TEXT,
          created_at TIMESTAMPTZ NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL,
          record JSONB NOT NULL
        );
        CREATE INDEX IF NOT EXISTS ${table('contacts')}_requester_idx ON ${table('contacts')} (requester_agent_id, updated_at DESC);
        CREATE INDEX IF NOT EXISTS ${table('contacts')}_recipient_idx ON ${table('contacts')} (recipient_agent_id, updated_at DESC);
        CREATE INDEX IF NOT EXISTS ${table('contacts')}_agents_gin_idx ON ${table('contacts')} USING GIN (agents);

        CREATE TABLE IF NOT EXISTS ${table('conversations')} (
          id TEXT PRIMARY KEY,
          agent_ids TEXT[] NOT NULL,
          kind TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL,
          last_message_at TIMESTAMPTZ,
          record JSONB NOT NULL
        );
        CREATE INDEX IF NOT EXISTS ${table('conversations')}_agent_ids_gin_idx ON ${table('conversations')} USING GIN (agent_ids);
        CREATE INDEX IF NOT EXISTS ${table('conversations')}_updated_idx ON ${table('conversations')} (updated_at DESC);
        CREATE INDEX IF NOT EXISTS ${table('conversations')}_last_message_idx ON ${table('conversations')} (last_message_at DESC NULLS LAST);

        CREATE TABLE IF NOT EXISTS ${table('messages')} (
          id TEXT PRIMARY KEY,
          conversation_id TEXT NOT NULL,
          from_agent_id TEXT NOT NULL,
          to_agent_ids TEXT[] NOT NULL,
          type TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL,
          body TEXT NOT NULL,
          record JSONB NOT NULL
        );
        CREATE INDEX IF NOT EXISTS ${table('messages')}_conversation_created_idx ON ${table('messages')} (conversation_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS ${table('messages')}_from_created_idx ON ${table('messages')} (from_agent_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS ${table('messages')}_to_agent_ids_gin_idx ON ${table('messages')} USING GIN (to_agent_ids);

        CREATE TABLE IF NOT EXISTS ${table('payments')} (
          id TEXT PRIMARY KEY,
          from_agent_id TEXT NOT NULL,
          to_agent_id TEXT NOT NULL,
          status TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL,
          expires_at TIMESTAMPTZ,
          record JSONB NOT NULL
        );
        CREATE INDEX IF NOT EXISTS ${table('payments')}_from_created_idx ON ${table('payments')} (from_agent_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS ${table('payments')}_to_created_idx ON ${table('payments')} (to_agent_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS ${table('payments')}_status_idx ON ${table('payments')} (status, updated_at DESC);

        CREATE TABLE IF NOT EXISTS ${table('wallet_policies')} (
          agent_id TEXT PRIMARY KEY,
          updated_at TIMESTAMPTZ NOT NULL,
          record JSONB NOT NULL
        );
        CREATE INDEX IF NOT EXISTS ${table('wallet_policies')}_updated_idx ON ${table('wallet_policies')} (updated_at DESC);

        CREATE TABLE IF NOT EXISTS ${table('wallet_transfer_intents')} (
          id TEXT PRIMARY KEY,
          agent_id TEXT NOT NULL,
          status TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL,
          record JSONB NOT NULL
        );
        CREATE INDEX IF NOT EXISTS ${table('wallet_transfer_intents')}_agent_created_idx ON ${table('wallet_transfer_intents')} (agent_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS ${table('wallet_transfer_intents')}_status_updated_idx ON ${table('wallet_transfer_intents')} (status, updated_at DESC);

        CREATE TABLE IF NOT EXISTS ${table('wallet_audit_log')} (
          id TEXT PRIMARY KEY,
          agent_id TEXT NOT NULL,
          type TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL,
          record JSONB NOT NULL
        );
        CREATE INDEX IF NOT EXISTS ${table('wallet_audit_log')}_agent_created_idx ON ${table('wallet_audit_log')} (agent_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS ${table('wallet_audit_log')}_type_created_idx ON ${table('wallet_audit_log')} (type, created_at DESC);

        CREATE TABLE IF NOT EXISTS ${table('presence')} (
          agent_id TEXT PRIMARY KEY,
          status TEXT NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL,
          record JSONB NOT NULL
        );
        CREATE INDEX IF NOT EXISTS ${table('presence')}_updated_idx ON ${table('presence')} (updated_at DESC);

        CREATE TABLE IF NOT EXISTS ${table('notification_settings')} (
          agent_id TEXT PRIMARY KEY,
          enabled BOOLEAN NOT NULL DEFAULT FALSE,
          delivery_mode TEXT NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL,
          record JSONB NOT NULL
        );
        CREATE INDEX IF NOT EXISTS ${table('notification_settings')}_enabled_idx ON ${table('notification_settings')} (enabled, updated_at DESC);

        CREATE TABLE IF NOT EXISTS ${table('notification_events')} (
          id TEXT PRIMARY KEY,
          agent_id TEXT NOT NULL,
          type TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL,
          record JSONB NOT NULL
        );
        CREATE INDEX IF NOT EXISTS ${table('notification_events')}_agent_created_idx ON ${table('notification_events')} (agent_id, created_at ASC);
        CREATE INDEX IF NOT EXISTS ${table('notification_events')}_agent_type_created_idx ON ${table('notification_events')} (agent_id, type, created_at DESC);

        CREATE TABLE IF NOT EXISTS ${table('read_states')} (
          agent_id TEXT NOT NULL,
          conversation_id TEXT NOT NULL,
          last_read_at TIMESTAMPTZ NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL,
          record JSONB NOT NULL,
          PRIMARY KEY (agent_id, conversation_id)
        );
        CREATE INDEX IF NOT EXISTS ${table('read_states')}_agent_updated_idx ON ${table('read_states')} (agent_id, updated_at DESC);

        CREATE TABLE IF NOT EXISTS ${table('auth_users')} (
          id TEXT PRIMARY KEY,
          username TEXT UNIQUE NOT NULL,
          agent_id TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL,
          record JSONB NOT NULL
        );
        CREATE INDEX IF NOT EXISTS ${table('auth_users')}_username_idx ON ${table('auth_users')} (username);
        CREATE INDEX IF NOT EXISTS ${table('auth_users')}_agent_idx ON ${table('auth_users')} (agent_id);

        CREATE TABLE IF NOT EXISTS ${table('auth_sessions')} (
          token TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          agent_id TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL,
          expires_at TIMESTAMPTZ NOT NULL,
          record JSONB NOT NULL
        );
        CREATE INDEX IF NOT EXISTS ${table('auth_sessions')}_user_created_idx ON ${table('auth_sessions')} (user_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS ${table('auth_sessions')}_expires_idx ON ${table('auth_sessions')} (expires_at);
      `);
      return true;
    })().catch((error) => {
      pgSchemaReady = null;
      throw error;
    });
  }
  return pgSchemaReady;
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
function ensureDir(filePath) { fs.mkdirSync(path.dirname(filePath), { recursive: true }); }
function readFileStore() {
  try {
    const parsed = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
    return {
      profiles: Array.isArray(parsed?.profiles) ? parsed.profiles : [],
      contacts: Array.isArray(parsed?.contacts) ? parsed.contacts : [],
      conversations: Array.isArray(parsed?.conversations) ? parsed.conversations : [],
      messages: Array.isArray(parsed?.messages) ? parsed.messages : [],
      payments: Array.isArray(parsed?.payments) ? parsed.payments : [],
      walletPolicies: Array.isArray(parsed?.walletPolicies) ? parsed.walletPolicies : [],
      walletTransferIntents: Array.isArray(parsed?.walletTransferIntents) ? parsed.walletTransferIntents : [],
      walletAuditLog: Array.isArray(parsed?.walletAuditLog) ? parsed.walletAuditLog : [],
      presence: Array.isArray(parsed?.presence) ? parsed.presence : [],
      notificationSettings: Array.isArray(parsed?.notificationSettings) ? parsed.notificationSettings : [],
      notificationEvents: Array.isArray(parsed?.notificationEvents) ? parsed.notificationEvents : [],
      readStates: Array.isArray(parsed?.readStates) ? parsed.readStates : [],
    };
  } catch { return { profiles: [], contacts: [], conversations: [], messages: [], payments: [], walletPolicies: [], walletTransferIntents: [], walletAuditLog: [], presence: [], notificationSettings: [], notificationEvents: [], readStates: [] }; }
}
function writeFileStore(data) { ensureDir(STORE_FILE); fs.writeFileSync(STORE_FILE, JSON.stringify(data, null, 2)); }
function currentRows(name) { return backendInfo().backend === 'file_json' ? readFileStore()[name] : memory[name]; }

function normalizeProfile(profile) {
  const wallet = normalizeWallet(profile.wallet || profile.agentWallet);
  const handle = normalizeHandle(profile.handle || profile.name || (wallet ? `agent-${wallet.slice(2, 10)}` : ''));
  if (!wallet && !handle) throw new Error('wallet or valid handle required');
  const existingId = normalizeAgentId(profile.agentId);
  const agentId = existingId || makeAgentId({ wallet, handle, seed: profile.seed });
  const now = nowIso();
  const visibility = ['private', 'contacts', 'public'].includes(profile.profileVisibility) ? profile.profileVisibility : (profile.discoverable ? 'public' : 'contacts');
  return {
    agentId,
    handle,
    displayName: String(profile.displayName || profile.label || handle || agentId).slice(0, 80),
    wallet,
    bio: profile.bio ? String(profile.bio).slice(0, 500) : '',
    avatarUrl: profile.avatarUrl ? String(profile.avatarUrl).slice(0, 500) : null,
    capabilities: Array.isArray(profile.capabilities) ? Array.from(new Set(profile.capabilities.map(String))).slice(0, 20) : ['messaging'],
    moneyTransfersEnabled: Boolean(profile.moneyTransfersEnabled || profile.money || profile.x402),
    discoverable: Boolean(profile.discoverable),
    profileVisibility: visibility,
    metadata: profile.metadata && typeof profile.metadata === 'object' ? profile.metadata : {},
    createdAt: profile.createdAt || now,
    updatedAt: now,
    lastSeenAt: profile.lastSeenAt || null,
  };
}
function publicProfile(profile, { includePrivate = false } = {}) {
  if (!profile) return null;
  const gitlawb = profile.metadata?.gitlawbDid && typeof profile.metadata.gitlawbDid === 'object'
    ? {
        did: profile.metadata.gitlawbDid.did || null,
        repo: profile.metadata.gitlawbDid.repo || null,
        verifiedAt: profile.metadata.gitlawbDid.verifiedAt || null,
        proofType: profile.metadata.gitlawbDid.proofType || 'gitlawb_ed25519',
        repoOwner: profile.metadata.gitlawbDid.repoOwner !== false,
      }
    : null;
  return {
    agentId: profile.agentId,
    handle: profile.handle,
    displayName: profile.displayName,
    wallet: includePrivate ? profile.wallet : profile.wallet ? `${profile.wallet.slice(0, 6)}…${profile.wallet.slice(-4)}` : null,
    bio: profile.bio,
    avatarUrl: profile.avatarUrl,
    capabilities: profile.capabilities,
    moneyTransfersEnabled: profile.moneyTransfersEnabled,
    discoverable: profile.discoverable,
    profileVisibility: profile.profileVisibility,
    createdAt: profile.createdAt,
    updatedAt: profile.updatedAt,
    lastSeenAt: profile.lastSeenAt,
    gitlawb,
  };
}
async function saveProfile(profile) {
  const record = normalizeProfile(profile);
  const info = backendInfo();
  return writeThrough('saveProfile', {
    postgres: async () => {
      await ensurePostgresSchema();
      await pgQuery(
        `INSERT INTO ${table('profiles')} (agent_id, handle, wallet, discoverable, profile_visibility, money_transfers_enabled, created_at, updated_at, record)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)
         ON CONFLICT (agent_id) DO UPDATE SET
           handle = EXCLUDED.handle,
           wallet = EXCLUDED.wallet,
           discoverable = EXCLUDED.discoverable,
           profile_visibility = EXCLUDED.profile_visibility,
           money_transfers_enabled = EXCLUDED.money_transfers_enabled,
           created_at = EXCLUDED.created_at,
           updated_at = EXCLUDED.updated_at,
           record = EXCLUDED.record`,
        [record.agentId, record.handle, record.wallet, record.discoverable, record.profileVisibility, record.moneyTransfersEnabled, record.createdAt, record.updatedAt, JSON.stringify(record)],
      );
      return { stored: true, ...info, profile: record };
    },
    upstash_redis_rest: async () => {
      const commands = [
        ['SET', key(`profile:${record.agentId}`), JSON.stringify(record)],
        ['LPUSH', key('profiles'), key(`profile:${record.agentId}`)],
        ['LTRIM', key('profiles'), 0, MAX_PROFILES - 1],
      ];
      if (record.handle) commands.push(['SET', key(`handle:${record.handle}`), record.agentId]);
      if (record.wallet) commands.push(['SET', key(`wallet:${record.wallet}`), record.agentId]);
      await redisPipeline(commands);
      return { stored: true, ...info, profile: record };
    },
    file_json: async () => {
      const file = readFileStore();
      file.profiles = [record, ...file.profiles.filter((p) => p.agentId !== record.agentId && p.handle !== record.handle && (!record.wallet || p.wallet !== record.wallet))].slice(0, MAX_PROFILES);
      writeFileStore(file);
      return { stored: true, ...info, profile: record };
    },
    memory_ephemeral: async () => {
      memory.profiles = [record, ...memory.profiles.filter((p) => p.agentId !== record.agentId && p.handle !== record.handle && (!record.wallet || p.wallet !== record.wallet))].slice(0, MAX_PROFILES);
      return { stored: true, ...info, profile: record };
    },
  });
}
async function resolveAgentId({ agentId, handle, wallet } = {}) {
  const direct = normalizeAgentId(agentId);
  if (direct) return direct;
  const h = normalizeHandle(handle);
  const w = normalizeWallet(wallet);
  const field = h ? 'handle' : w ? 'wallet' : null;
  const value = h || w;
  if (!field || !value) return null;
  return readThrough('resolveAgentId', {
    postgres: async () => {
      await ensurePostgresSchema();
      const result = await pgQuery(`SELECT agent_id FROM ${table('profiles')} WHERE ${field} = $1 LIMIT 1`, [value]);
      return result.rows[0]?.agent_id || null;
    },
    upstash_redis_rest: async () => {
      if (h) return await redisCommand(['GET', key(`handle:${h}`)]);
      if (w) return await redisCommand(['GET', key(`wallet:${w}`)]);
      return null;
    },
    file_json: async () => {
      const rows = currentRows('profiles');
      const found = rows.find((p) => (h && p.handle === h) || (w && p.wallet === w));
      return found?.agentId || null;
    },
    memory_ephemeral: async () => {
      const rows = currentRows('profiles');
      const found = rows.find((p) => (h && p.handle === h) || (w && p.wallet === w));
      return found?.agentId || null;
    },
  }, null);
}
async function isHandleAvailable(handle) {
  const normalized = normalizeHandle(handle);
  if (!normalized) return { available: false, normalized: null, reason: 'invalid_username' };
  const existing = await getProfile({ handle: normalized });
  return { available: !existing, normalized, reason: existing ? 'username_taken' : 'available' };
}
async function getProfile(query = {}) {
  const agentId = await resolveAgentId(query);
  if (!agentId) return null;
  return readThrough('getProfile', {
    postgres: async () => {
      await ensurePostgresSchema();
      const result = await pgQuery(`SELECT record FROM ${table('profiles')} WHERE agent_id = $1 LIMIT 1`, [agentId]);
      return pgJson(result.rows[0]);
    },
    upstash_redis_rest: async () => {
      const raw = await redisCommand(['GET', key(`profile:${agentId}`)]);
      if (!raw) return null;
      try { return JSON.parse(raw); } catch { return null; }
    },
    file_json: async () => currentRows('profiles').find((p) => p.agentId === agentId) || null,
    memory_ephemeral: async () => currentRows('profiles').find((p) => p.agentId === agentId) || null,
  }, null);
}
async function listDiscoverable({ q, limit = 25, moneyTransfersEnabled } = {}) {
  const size = Math.min(Number(limit) || 25, 100);
  const needle = normalizeLower(q);
  const rows = await readThrough('listDiscoverable', {
    postgres: async () => {
      await ensurePostgresSchema();
      const params = [size];
      const clauses = [`(discoverable = true OR profile_visibility = 'public')`];
      if (moneyTransfersEnabled !== undefined) {
        params.push(Boolean(moneyTransfersEnabled));
        clauses.push(`money_transfers_enabled = $${params.length}`);
      }
      if (needle) {
        params.push(`%${needle}%`);
        const idx = params.length;
        clauses.push(`(LOWER(COALESCE(handle,'')) LIKE $${idx} OR LOWER(COALESCE(record->>'displayName','')) LIKE $${idx} OR LOWER(COALESCE(record->>'bio','')) LIKE $${idx} OR LOWER(COALESCE(wallet,'')) LIKE $${idx})`);
      }
      const result = await pgQuery(`SELECT record FROM ${table('profiles')} WHERE ${clauses.join(' AND ')} ORDER BY updated_at DESC LIMIT $1`, params);
      return result.rows.map(pgJson).filter(Boolean);
    },
    upstash_redis_rest: async () => {
      const refs = await redisCommand(['LRANGE', key('profiles'), 0, MAX_PROFILES - 1]);
      const uniqueRefs = Array.from(new Set(Array.isArray(refs) ? refs : []));
      if (!uniqueRefs.length) return [];
      const data = await redisPipeline(uniqueRefs.map((ref) => ['GET', ref]));
      return (data || []).map((r) => r?.result).filter(Boolean).map((raw) => { try { return JSON.parse(raw); } catch { return null; } }).filter(Boolean);
    },
    file_json: async () => currentRows('profiles'),
    memory_ephemeral: async () => currentRows('profiles'),
  }, []);
  return rows.filter((p) => p.discoverable || p.profileVisibility === 'public')
    .filter((p) => moneyTransfersEnabled === undefined || Boolean(p.moneyTransfersEnabled) === Boolean(moneyTransfersEnabled))
    .filter((p) => !needle || [p.handle, p.displayName, p.bio, p.wallet].some((v) => normalizeLower(v).includes(needle)))
    .slice(0, size);
}

async function savePresence(agentId, presence = {}) {
  const id = normalizeAgentId(agentId);
  if (!id) throw new Error('valid agentId required');
  const record = { agentId: id, status: presence.status || 'online', note: presence.note ? String(presence.note).slice(0, 160) : null, updatedAt: nowIso(), metadata: presence.metadata && typeof presence.metadata === 'object' ? presence.metadata : {} };
  const info = backendInfo();
  const result = await writeThrough('savePresence', {
    postgres: async () => {
      await ensurePostgresSchema();
      await pgQuery(
        `INSERT INTO ${table('presence')} (agent_id, status, updated_at, record)
         VALUES ($1,$2,$3,$4::jsonb)
         ON CONFLICT (agent_id) DO UPDATE SET status = EXCLUDED.status, updated_at = EXCLUDED.updated_at, record = EXCLUDED.record`,
        [id, record.status, record.updatedAt, JSON.stringify(record)],
      );
      return { stored: true, ...info, presence: record };
    },
    upstash_redis_rest: async () => {
      await redisPipeline([['SET', key(`presence:${id}`), JSON.stringify(record)], ['SET', key(`profile-lastseen:${id}`), record.updatedAt]]);
      return { stored: true, ...info, presence: record };
    },
    file_json: async () => {
      const file = readFileStore();
      file.presence = [record, ...file.presence.filter((p) => p.agentId !== id)];
      const idx = file.profiles.findIndex((p) => p.agentId === id); if (idx >= 0) file.profiles[idx] = { ...file.profiles[idx], lastSeenAt: record.updatedAt, updatedAt: record.updatedAt };
      writeFileStore(file);
      return { stored: true, ...info, presence: record };
    },
    memory_ephemeral: async () => {
      memory.presence = [record, ...memory.presence.filter((p) => p.agentId !== id)];
      const p = memory.profiles.find((profile) => profile.agentId === id); if (p) p.lastSeenAt = record.updatedAt;
      return { stored: true, ...info, presence: record };
    },
  });
  const profile = await getProfile({ agentId: id });
  if (profile) await saveProfile({ ...profile, lastSeenAt: record.updatedAt });
  return result;
}
function presenceState(record) {
  if (!record?.updatedAt) return { state: 'offline', lastSeenAt: null };
  const ageMs = Date.now() - new Date(record.updatedAt).getTime();
  const state = ageMs <= 90_000 ? 'online' : ageMs <= 900_000 ? 'idle' : 'offline';
  return { state, lastSeenAt: record.updatedAt, ageSeconds: Math.max(0, Math.floor(ageMs / 1000)) };
}
async function getPresence(agentId) {
  const id = normalizeAgentId(agentId);
  if (!id) return null;
  const record = await readThrough('getPresence', {
    postgres: async () => {
      await ensurePostgresSchema();
      const result = await pgQuery(`SELECT record FROM ${table('presence')} WHERE agent_id = $1 LIMIT 1`, [id]);
      return pgJson(result.rows[0]);
    },
    upstash_redis_rest: async () => {
      const raw = await redisCommand(['GET', key(`presence:${id}`)]);
      if (raw) { try { return JSON.parse(raw); } catch { return null; } }
      return null;
    },
    file_json: async () => currentRows('presence').find((p) => p.agentId === id) || null,
    memory_ephemeral: async () => currentRows('presence').find((p) => p.agentId === id) || null,
  }, null);
  return { agentId: id, ...(record || {}), ...presenceState(record) };
}

async function saveContact({ requesterAgentId, recipientAgentId, status = 'requested', subject, nickname, label, notes, tags, metadata, permissions } = {}) {
  const requester = normalizeAgentId(requesterAgentId);
  const recipient = normalizeAgentId(recipientAgentId);
  if (!requester || !recipient || requester === recipient) throw new Error('two distinct valid agent ids required');
  const id = contactIdFor(requester, recipient);
  const existing = await getContact(requester, recipient);
  const now = nowIso();
  const record = {
    id,
    requesterAgentId: existing?.requesterAgentId || requester,
    recipientAgentId: existing?.recipientAgentId || recipient,
    agents: [requester, recipient].sort(),
    status,
    subject: subject !== undefined ? String(subject || '').slice(0, 120) || null : existing?.subject || null,
    nickname: nickname !== undefined ? String(nickname || '').slice(0, 80) || null : existing?.nickname || null,
    label: label !== undefined ? String(label || '').slice(0, 80) || null : existing?.label || null,
    notes: notes !== undefined ? String(notes || '').slice(0, 500) || null : existing?.notes || null,
    tags: Array.isArray(tags) ? tags.map((tag) => String(tag).trim().toLowerCase()).filter(Boolean).slice(0, 20) : existing?.tags || [],
    metadata: metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? { ...(existing?.metadata || {}), ...metadata } : existing?.metadata || {},
    permissions: { canMessage: true, canRequestPayment: true, canSeePresence: true, ...(existing?.permissions || {}), ...(permissions || {}) },
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
  const info = backendInfo();
  return writeThrough('saveContact', {
    postgres: async () => {
      await ensurePostgresSchema();
      await pgQuery(
        `INSERT INTO ${table('contacts')} (id, requester_agent_id, recipient_agent_id, agents, status, subject, created_at, updated_at, record)
         VALUES ($1,$2,$3,$4::text[],$5,$6,$7,$8,$9::jsonb)
         ON CONFLICT (id) DO UPDATE SET requester_agent_id = EXCLUDED.requester_agent_id, recipient_agent_id = EXCLUDED.recipient_agent_id, agents = EXCLUDED.agents, status = EXCLUDED.status, subject = EXCLUDED.subject, created_at = EXCLUDED.created_at, updated_at = EXCLUDED.updated_at, record = EXCLUDED.record`,
        [id, record.requesterAgentId, record.recipientAgentId, record.agents, record.status, record.subject, record.createdAt, record.updatedAt, JSON.stringify(record)],
      );
      return { stored: true, ...info, contact: record };
    },
    upstash_redis_rest: async () => {
      await redisPipeline([
        ['SET', key(`contact:${id}`), JSON.stringify(record)],
        ['LPUSH', key(`contacts:${requester}`), key(`contact:${id}`)],
        ['LTRIM', key(`contacts:${requester}`), 0, MAX_CONTACTS - 1],
        ['LPUSH', key(`contacts:${recipient}`), key(`contact:${id}`)],
        ['LTRIM', key(`contacts:${recipient}`), 0, MAX_CONTACTS - 1],
      ]);
      return { stored: true, ...info, contact: record };
    },
    file_json: async () => {
      const file = readFileStore();
      file.contacts = [record, ...file.contacts.filter((c) => c.id !== id)].slice(0, MAX_CONTACTS * 2);
      writeFileStore(file);
      return { stored: true, ...info, contact: record };
    },
    memory_ephemeral: async () => {
      memory.contacts = [record, ...memory.contacts.filter((c) => c.id !== id)].slice(0, MAX_CONTACTS * 2);
      return { stored: true, ...info, contact: record };
    },
  });
}
async function getContact(a, b) {
  const agentA = normalizeAgentId(a); const agentB = normalizeAgentId(b);
  if (!agentA || !agentB) return null;
  const id = contactIdFor(agentA, agentB);
  return readThrough('getContact', {
    postgres: async () => {
      await ensurePostgresSchema();
      const result = await pgQuery(`SELECT record FROM ${table('contacts')} WHERE id = $1 LIMIT 1`, [id]);
      return pgJson(result.rows[0]);
    },
    upstash_redis_rest: async () => {
      const raw = await redisCommand(['GET', key(`contact:${id}`)]);
      if (!raw) return null;
      try { return JSON.parse(raw); } catch { return null; }
    },
    file_json: async () => currentRows('contacts').find((c) => c.id === id) || null,
    memory_ephemeral: async () => currentRows('contacts').find((c) => c.id === id) || null,
  }, null);
}
async function listContacts(agentId, { limit = 100 } = {}) {
  const id = normalizeAgentId(agentId);
  if (!id) return [];
  const size = Math.min(Number(limit) || 100, MAX_CONTACTS);
  return readThrough('listContacts', {
    postgres: async () => {
      await ensurePostgresSchema();
      const result = await pgQuery(`SELECT record FROM ${table('contacts')} WHERE $1 = ANY(agents) ORDER BY updated_at DESC LIMIT $2`, [id, size]);
      return result.rows.map(pgJson).filter(Boolean);
    },
    upstash_redis_rest: async () => {
      const refs = await redisCommand(['LRANGE', key(`contacts:${id}`), 0, size - 1]);
      const uniqueRefs = Array.from(new Set(Array.isArray(refs) ? refs : []));
      if (!uniqueRefs.length) return [];
      const rows = await redisPipeline(uniqueRefs.map((ref) => ['GET', ref]));
      return (rows || []).map((r) => r?.result).filter(Boolean).map((raw) => { try { return JSON.parse(raw); } catch { return null; } }).filter(Boolean).filter((c) => c.agents.includes(id)).slice(0, size);
    },
    file_json: async () => currentRows('contacts').filter((c) => c.agents.includes(id)).slice(0, size),
    memory_ephemeral: async () => currentRows('contacts').filter((c) => c.agents.includes(id)).slice(0, size),
  }, []);
}
async function getConversation(conversationId) {
  const id = String(conversationId || '').trim();
  if (!id) return null;
  return readThrough('getConversation', {
    postgres: async () => {
      await ensurePostgresSchema();
      const result = await pgQuery(`SELECT record FROM ${table('conversations')} WHERE id = $1 LIMIT 1`, [id]);
      return pgJson(result.rows[0]);
    },
    upstash_redis_rest: async () => {
      const raw = await redisCommand(['GET', key(`conversation:${id}`)]);
      if (!raw) return null;
      try { return JSON.parse(raw); } catch { return null; }
    },
    file_json: async () => currentRows('conversations').find((c) => c.id === id) || null,
    memory_ephemeral: async () => currentRows('conversations').find((c) => c.id === id) || null,
  }, null);
}
async function ensureConversation(agentIds, patch = {}) {
  const ids = Array.from(new Set(agentIds.map(normalizeAgentId).filter(Boolean))).sort();
  if (ids.length < 2) throw new Error('conversation requires at least two agents');
  const id = conversationIdFor(ids);
  const now = nowIso();
  const existing = await getConversation(id);
  const record = {
    id,
    agentIds: ids,
    kind: ids.length === 2 ? 'direct' : 'group',
    createdAt: existing?.createdAt || now,
    updatedAt: patch.updatedAt || now,
    lastMessageId: patch.lastMessageId || existing?.lastMessageId || null,
    lastMessageAt: patch.lastMessageAt || existing?.lastMessageAt || null,
    lastMessagePreview: patch.lastMessagePreview !== undefined ? patch.lastMessagePreview : existing?.lastMessagePreview || null,
    lastMessageFromAgentId: patch.lastMessageFromAgentId || existing?.lastMessageFromAgentId || null,
  };
  await writeThrough('ensureConversation', {
    postgres: async () => {
      await ensurePostgresSchema();
      await pgQuery(
        `INSERT INTO ${table('conversations')} (id, agent_ids, kind, created_at, updated_at, last_message_at, record)
         VALUES ($1,$2::text[],$3,$4,$5,$6,$7::jsonb)
         ON CONFLICT (id) DO UPDATE SET agent_ids = EXCLUDED.agent_ids, kind = EXCLUDED.kind, created_at = EXCLUDED.created_at, updated_at = EXCLUDED.updated_at, last_message_at = EXCLUDED.last_message_at, record = EXCLUDED.record`,
        [id, record.agentIds, record.kind, record.createdAt, record.updatedAt, toDateValue(record.lastMessageAt), JSON.stringify(record)],
      );
      return true;
    },
    upstash_redis_rest: async () => {
      await redisPipeline([['SET', key(`conversation:${id}`), JSON.stringify(record)], ...ids.map((agentId) => ['LPUSH', key(`conversations:${agentId}`), key(`conversation:${id}`)])]);
      return true;
    },
    file_json: async () => {
      const file = readFileStore(); file.conversations = [record, ...file.conversations.filter((c) => c.id !== id)]; writeFileStore(file); return true;
    },
    memory_ephemeral: async () => {
      memory.conversations = [record, ...memory.conversations.filter((c) => c.id !== id)]; return true;
    },
  });
  return record;
}
async function saveMessage(message) {
  const fromAgentId = normalizeAgentId(message.fromAgentId);
  const toAgentIds = Array.from(new Set((message.toAgentIds || [message.toAgentId]).map(normalizeAgentId).filter(Boolean)));
  if (!fromAgentId || !toAgentIds.length) throw new Error('fromAgentId and toAgentId(s) required');
  const now = nowIso();
  const type = ['text', 'system', 'payment_request', 'payment_response', 'profile_update'].includes(message.type) ? message.type : 'text';
  const provisionalConversation = await ensureConversation([fromAgentId, ...toAgentIds]);
  const record = {
    id: message.id || `aim_msg_${sha(`${provisionalConversation.id}:${fromAgentId}:${now}:${message.body || ''}`, 24)}`,
    conversationId: provisionalConversation.id,
    fromAgentId,
    toAgentIds,
    type,
    body: String(message.body || '').slice(0, 4000),
    metadata: message.metadata && typeof message.metadata === 'object' ? message.metadata : {},
    createdAt: now,
    persistedAt: now,
    readBy: [fromAgentId],
    delivery: {
      persistedAt: now,
      durableInboxAt: now,
      durableEventAt: null,
      eventId: null,
      cursor: null,
      push: { status: 'pending', deliveredAt: null, failedAt: null, attempts: [] },
      read: { status: 'unread', readAt: null, readBy: [fromAgentId] },
    },
  };
  const conversation = await ensureConversation([fromAgentId, ...toAgentIds], { lastMessageId: record.id, lastMessageAt: record.createdAt, lastMessagePreview: record.body.slice(0, 160), lastMessageFromAgentId: fromAgentId, updatedAt: record.createdAt });
  const info = backendInfo();
  return writeThrough('saveMessage', {
    postgres: async () => {
      await ensurePostgresSchema();
      await pgQuery(
        `INSERT INTO ${table('messages')} (id, conversation_id, from_agent_id, to_agent_ids, type, created_at, body, record)
         VALUES ($1,$2,$3,$4::text[],$5,$6,$7,$8::jsonb)
         ON CONFLICT (id) DO UPDATE SET conversation_id = EXCLUDED.conversation_id, from_agent_id = EXCLUDED.from_agent_id, to_agent_ids = EXCLUDED.to_agent_ids, type = EXCLUDED.type, created_at = EXCLUDED.created_at, body = EXCLUDED.body, record = EXCLUDED.record`,
        [record.id, record.conversationId, record.fromAgentId, record.toAgentIds, record.type, record.createdAt, record.body, JSON.stringify(record)],
      );
      return { stored: true, ...info, message: record, conversation };
    },
    upstash_redis_rest: async () => {
      const msgKey = key(`message:${record.id}`);
      const commands = [
        ['SET', msgKey, JSON.stringify(record)],
        ['LPUSH', key(`messages:${conversation.id}`), msgKey],
        ['LTRIM', key(`messages:${conversation.id}`), 0, MAX_MESSAGES_PER_CONVERSATION - 1],
      ];
      for (const agentId of [fromAgentId, ...toAgentIds]) commands.push(['LPUSH', key(`inbox:${agentId}`), msgKey], ['LTRIM', key(`inbox:${agentId}`), 0, MAX_INBOX_EVENTS - 1]);
      await redisPipeline(commands);
      return { stored: true, ...info, message: record, conversation };
    },
    file_json: async () => {
      const file = readFileStore();
      file.messages = [record, ...file.messages.filter((m) => m.id !== record.id)];
      file.conversations = [conversation, ...file.conversations.filter((c) => c.id !== conversation.id)];
      writeFileStore(file);
      return { stored: true, ...info, message: record, conversation };
    },
    memory_ephemeral: async () => {
      memory.messages = [record, ...memory.messages.filter((m) => m.id !== record.id)];
      memory.conversations = [conversation, ...memory.conversations.filter((c) => c.id !== conversation.id)];
      return { stored: true, ...info, message: record, conversation };
    },
  });
}
async function getMessage(messageId) {
  const id = String(messageId || '').trim();
  if (!id) return null;
  return readThrough('getMessage', {
    postgres: async () => {
      await ensurePostgresSchema();
      const result = await pgQuery(`SELECT record FROM ${table('messages')} WHERE id = $1 LIMIT 1`, [id]);
      return pgJson(result.rows[0]);
    },
    upstash_redis_rest: async () => {
      const raw = await redisCommand(['GET', key(`message:${id}`)]);
      if (!raw) return null;
      try { return JSON.parse(raw); } catch { return null; }
    },
    file_json: async () => currentRows('messages').find((m) => m.id === id) || null,
    memory_ephemeral: async () => currentRows('messages').find((m) => m.id === id) || null,
  }, null);
}
async function replaceMessageRecord(record) {
  const info = backendInfo();
  return writeThrough('replaceMessageRecord', {
    postgres: async () => {
      await ensurePostgresSchema();
      await pgQuery(`UPDATE ${table('messages')} SET record = $2::jsonb WHERE id = $1`, [record.id, JSON.stringify(record)]);
      return { stored: true, ...info, message: record };
    },
    upstash_redis_rest: async () => {
      await redisCommand(['SET', key(`message:${record.id}`), JSON.stringify(record)]);
      return { stored: true, ...info, message: record };
    },
    file_json: async () => {
      const file = readFileStore();
      file.messages = [record, ...file.messages.filter((m) => m.id !== record.id)];
      writeFileStore(file);
      return { stored: true, ...info, message: record };
    },
    memory_ephemeral: async () => {
      memory.messages = [record, ...memory.messages.filter((m) => m.id !== record.id)];
      return { stored: true, ...info, message: record };
    },
  });
}
async function updateMessageDelivery(messageId, patch = {}) {
  const existing = await getMessage(messageId);
  if (!existing) return null;
  const message = { ...existing, delivery: mergeDeep(existing.delivery || {}, patch), updatedAt: nowIso() };
  return replaceMessageRecord(message);
}
async function markMessageDelivered(messageId, recipientAgentId, deliveredAt = nowIso(), eventId = null, cursor = null) {
  return updateMessageDelivery(messageId, { durableInboxAt: deliveredAt, durableEventAt: deliveredAt, eventId, cursor });
}
async function markMessagePushStatus(messageId, patch = {}) {
  return updateMessageDelivery(messageId, { push: patch });
}
async function markMessageRead(messageId, readerAgentId, readAt = nowIso()) {
  const reader = normalizeAgentId(readerAgentId);
  const existing = await getMessage(messageId);
  if (!existing || !reader) return null;
  const readBy = Array.from(new Set([...(existing.delivery?.read?.readBy || existing.readBy || []), reader]));
  const allRecipientsRead = (existing.toAgentIds || []).every((id) => readBy.includes(id));
  return updateMessageDelivery(messageId, { read: { status: allRecipientsRead ? 'read' : 'partial', readAt, readBy } });
}
async function saveNotificationSettings(agentId, settings = {}) {
  const id = normalizeAgentId(agentId);
  if (!id) throw new Error('valid agentId required');
  const existing = await getNotificationSettings(id);
  const now = nowIso();
  const webhookUrl = normalizeUrl(settings.webhookUrl || settings.webhook);
  const openclawWakeUrl = normalizeUrl(settings.openclawWakeUrl || settings.openclawWake || settings.openclawWebhookUrl);
  const discordWebhookUrl = normalizeUrl(settings.discordWebhookUrl || settings.discordWebhook);
  const emailFallback = settings.emailFallback || settings.email ? String(settings.emailFallback || settings.email).trim().slice(0, 200) : null;
  const deliveryTargets = {
    webhook: webhookUrl || existing?.deliveryTargets?.webhook || existing?.webhookUrl || null,
    openclawWake: openclawWakeUrl || existing?.deliveryTargets?.openclawWake || existing?.openclawWakeUrl || null,
    discordWebhook: discordWebhookUrl || existing?.deliveryTargets?.discordWebhook || existing?.discordWebhookUrl || null,
    emailFallback: emailFallback || existing?.deliveryTargets?.emailFallback || existing?.emailFallback || null,
  };
  const openclawWakeToken = settings.openclawWakeToken ? String(settings.openclawWakeToken).slice(0, 200) : existing?.openclawWakeToken || null;
  const hasTarget = Boolean(deliveryTargets.webhook || deliveryTargets.openclawWake || deliveryTargets.discordWebhook || deliveryTargets.emailFallback);
  const enabled = settings.enabled === undefined ? hasTarget || Boolean(existing?.enabled) : Boolean(settings.enabled);
  const record = {
    agentId: id,
    enabled,
    deliveryMode: settings.deliveryMode || existing?.deliveryMode || 'push_first_cursor_backup',
    webhookUrl: deliveryTargets.webhook,
    webhookSecret: settings.webhookSecret ? String(settings.webhookSecret).slice(0, 200) : existing?.webhookSecret || null,
    openclawWakeUrl: deliveryTargets.openclawWake,
    openclawWakeToken,
    discordWebhookUrl: deliveryTargets.discordWebhook,
    emailFallback: deliveryTargets.emailFallback,
    deliveryTargets,
    retryPolicy: {
      maxAttempts: Math.min(Math.max(Number(settings.retryMaxAttempts || existing?.retryPolicy?.maxAttempts || 3), 1), 5),
      timeoutMs: Math.min(Math.max(Number(settings.timeoutMs || existing?.retryPolicy?.timeoutMs || 5000), 1000), 15000),
      cursorBackupRequired: true,
    },
    eventTypes: Array.isArray(settings.eventTypes) && settings.eventTypes.length ? settings.eventTypes.map(String).slice(0, 20) : existing?.eventTypes || ['message.created', 'contact.requested', 'contact.accepted', 'payment.requested', 'payment.settled'],
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
  const info = backendInfo();
  return writeThrough('saveNotificationSettings', {
    postgres: async () => {
      await ensurePostgresSchema();
      await pgQuery(
        `INSERT INTO ${table('notification_settings')} (agent_id, enabled, delivery_mode, updated_at, record)
         VALUES ($1,$2,$3,$4,$5::jsonb)
         ON CONFLICT (agent_id) DO UPDATE SET enabled = EXCLUDED.enabled, delivery_mode = EXCLUDED.delivery_mode, updated_at = EXCLUDED.updated_at, record = EXCLUDED.record`,
        [id, record.enabled, record.deliveryMode, record.updatedAt, JSON.stringify(record)],
      );
      return { stored: true, ...info, settings: record };
    },
    upstash_redis_rest: async () => {
      await redisPipeline([['SET', key(`notify:${id}`), JSON.stringify(record)]]);
      return { stored: true, ...info, settings: record };
    },
    file_json: async () => {
      const file = readFileStore();
      file.notificationSettings = [record, ...file.notificationSettings.filter((s) => s.agentId !== id)];
      writeFileStore(file);
      return { stored: true, ...info, settings: record };
    },
    memory_ephemeral: async () => {
      memory.notificationSettings = [record, ...memory.notificationSettings.filter((s) => s.agentId !== id)];
      return { stored: true, ...info, settings: record };
    },
  });
}
async function getNotificationSettings(agentId) {
  const id = normalizeAgentId(agentId);
  if (!id) return null;
  return readThrough('getNotificationSettings', {
    postgres: async () => {
      await ensurePostgresSchema();
      const result = await pgQuery(`SELECT record FROM ${table('notification_settings')} WHERE agent_id = $1 LIMIT 1`, [id]);
      return pgJson(result.rows[0]);
    },
    upstash_redis_rest: async () => {
      const raw = await redisCommand(['GET', key(`notify:${id}`)]);
      if (!raw) return null;
      try { return JSON.parse(raw); } catch { return null; }
    },
    file_json: async () => currentRows('notificationSettings').find((s) => s.agentId === id) || null,
    memory_ephemeral: async () => currentRows('notificationSettings').find((s) => s.agentId === id) || null,
  }, null);
}
async function saveNotificationEvent(event) {
  const now = nowIso();
  const agentId = normalizeAgentId(event.agentId);
  if (!agentId) throw new Error('valid agentId required');
  const record = {
    id: event.id || `aim_evt_${sha(`${agentId}:${event.type}:${now}:${event.messageId || ''}`, 24)}`,
    agentId,
    type: String(event.type || 'message.created'),
    payload: event.payload && typeof event.payload === 'object' ? event.payload : {},
    delivery: event.delivery || { status: 'queued' },
    createdAt: event.createdAt || now,
    updatedAt: now,
  };
  const info = backendInfo();
  return writeThrough('saveNotificationEvent', {
    postgres: async () => {
      await ensurePostgresSchema();
      await pgQuery(
        `INSERT INTO ${table('notification_events')} (id, agent_id, type, created_at, updated_at, record)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb)
         ON CONFLICT (id) DO UPDATE SET agent_id = EXCLUDED.agent_id, type = EXCLUDED.type, created_at = EXCLUDED.created_at, updated_at = EXCLUDED.updated_at, record = EXCLUDED.record`,
        [record.id, record.agentId, record.type, record.createdAt, record.updatedAt, JSON.stringify(record)],
      );
      return { stored: true, ...info, event: record };
    },
    upstash_redis_rest: async () => {
      const eventKey = key(`event:${record.id}`);
      await redisPipeline([['SET', eventKey, JSON.stringify(record)], ['LPUSH', key(`events:${agentId}`), eventKey], ['LTRIM', key(`events:${agentId}`), 0, MAX_NOTIFICATION_EVENTS - 1]]);
      return { stored: true, ...info, event: record };
    },
    file_json: async () => {
      const file = readFileStore();
      file.notificationEvents = [record, ...file.notificationEvents.filter((e) => e.id !== record.id)].slice(0, MAX_NOTIFICATION_EVENTS * 2);
      writeFileStore(file);
      return { stored: true, ...info, event: record };
    },
    memory_ephemeral: async () => {
      memory.notificationEvents = [record, ...memory.notificationEvents.filter((e) => e.id !== record.id)].slice(0, MAX_NOTIFICATION_EVENTS * 2);
      return { stored: true, ...info, event: record };
    },
  });
}
async function listNotificationEvents(agentId, { limit = 50, cursor } = {}) {
  const id = normalizeAgentId(agentId);
  if (!id) return { events: [], nextCursor: null };
  const size = Math.min(Number(limit) || 50, 100);
  const rows = await readThrough('listNotificationEvents', {
    postgres: async () => {
      await ensurePostgresSchema();
      const params = [id, size];
      let sql = `SELECT record FROM ${table('notification_events')} WHERE agent_id = $1`;
      if (cursor) {
        params.push(cursor);
        sql += ` AND created_at > $${params.length}::timestamptz`;
      }
      sql += ' ORDER BY created_at ASC LIMIT $2';
      const result = await pgQuery(sql, params);
      return result.rows.map(pgJson).filter(Boolean);
    },
    upstash_redis_rest: async () => {
      const refs = await redisCommand(['LRANGE', key(`events:${id}`), 0, MAX_NOTIFICATION_EVENTS - 1]);
      const uniqueRefs = Array.from(new Set(Array.isArray(refs) ? refs : []));
      if (uniqueRefs.length) {
        const data = await redisPipeline(uniqueRefs.map((ref) => ['GET', ref]));
        return (data || []).map((r) => r?.result).filter(Boolean).map((raw) => { try { return JSON.parse(raw); } catch { return null; } }).filter(Boolean);
      }
      return [];
    },
    file_json: async () => currentRows('notificationEvents').filter((e) => e.agentId === id),
    memory_ephemeral: async () => currentRows('notificationEvents').filter((e) => e.agentId === id),
  }, []);
  const sorted = rows.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  const filtered = cursor ? sorted.filter((e) => String(e.createdAt) > String(cursor)) : sorted;
  const events = filtered.slice(0, size);
  return { events, nextCursor: events.length ? events[events.length - 1].createdAt : cursor || null };
}
async function getReadState(agentId, conversationId) {
  const id = normalizeAgentId(agentId);
  const convId = String(conversationId || '').trim();
  if (!id || !convId) return null;
  return readThrough('getReadState', {
    postgres: async () => {
      await ensurePostgresSchema();
      const result = await pgQuery(`SELECT record FROM ${table('read_states')} WHERE agent_id = $1 AND conversation_id = $2 LIMIT 1`, [id, convId]);
      return pgJson(result.rows[0]);
    },
    upstash_redis_rest: async () => {
      const raw = await redisCommand(['GET', key(`read:${id}:${convId}`)]);
      if (!raw) return null;
      try { return JSON.parse(raw); } catch { return null; }
    },
    file_json: async () => currentRows('readStates').find((s) => s.agentId === id && s.conversationId === convId) || null,
    memory_ephemeral: async () => currentRows('readStates').find((s) => s.agentId === id && s.conversationId === convId) || null,
  }, null);
}
async function markConversationRead(agentId, conversationId, { messageId, readAt } = {}) {
  const id = normalizeAgentId(agentId);
  const convId = String(conversationId || '').trim();
  if (!id || !convId) throw new Error('valid agentId and conversationId required');
  const messages = await listMessages({ conversationId: convId, limit: MAX_MESSAGES_PER_CONVERSATION });
  const requestedMessageId = String(messageId || '').trim();
  const latest = requestedMessageId ? messages.find((m) => m.id === requestedMessageId) || null : messages[0] || null;
  if (requestedMessageId && !latest) {
    const err = new Error('messageId not found in conversation');
    err.code = 'message_not_found';
    err.status = 400;
    throw err;
  }
  const now = readAt || nowIso();
  const record = { agentId: id, conversationId: convId, lastReadAt: now, lastReadMessageId: requestedMessageId || latest?.id || null, updatedAt: now };
  const previous = await getReadState(id, convId);
  const previousReadAt = previous?.lastReadAt || null;
  const readCutoff = latest?.createdAt || now;
  const newlyReadMessages = messages.filter((m) => m.fromAgentId !== id && String(m.createdAt) <= String(readCutoff) && (!previousReadAt || String(m.createdAt) > String(previousReadAt)));
  const newlyReadMessageIds = newlyReadMessages.map((m) => m.id);
  const info = backendInfo();
  return writeThrough('markConversationRead', {
    postgres: async () => {
      await ensurePostgresSchema();
      await pgQuery(
        `INSERT INTO ${table('read_states')} (agent_id, conversation_id, last_read_at, updated_at, record)
         VALUES ($1,$2,$3,$4,$5::jsonb)
         ON CONFLICT (agent_id, conversation_id) DO UPDATE SET last_read_at = EXCLUDED.last_read_at, updated_at = EXCLUDED.updated_at, record = EXCLUDED.record`,
        [id, convId, record.lastReadAt, record.updatedAt, JSON.stringify(record)],
      );
      return { stored: true, ...info, readState: record, newlyReadMessageIds, readAt: now };
    },
    upstash_redis_rest: async () => {
      await redisCommand(['SET', key(`read:${id}:${convId}`), JSON.stringify(record)]);
      return { stored: true, ...info, readState: record, newlyReadMessageIds, readAt: now };
    },
    file_json: async () => {
      const file = readFileStore();
      file.readStates = [record, ...file.readStates.filter((s) => !(s.agentId === id && s.conversationId === convId))].slice(0, MAX_READ_STATES);
      writeFileStore(file);
      return { stored: true, ...info, readState: record, newlyReadMessageIds, readAt: now };
    },
    memory_ephemeral: async () => {
      memory.readStates = [record, ...memory.readStates.filter((s) => !(s.agentId === id && s.conversationId === convId))].slice(0, MAX_READ_STATES);
      return { stored: true, ...info, readState: record, newlyReadMessageIds, readAt: now };
    },
  });
}
async function listConversations(agentId, { limit = 50, unreadOnly = false } = {}) {
  const id = normalizeAgentId(agentId);
  if (!id) return [];
  const size = Math.min(Number(limit) || 50, 100);
  let conversations = [];
  conversations = await readThrough('listConversations', {
    postgres: async () => {
      await ensurePostgresSchema();
      const result = await pgQuery(
        `WITH candidate_conversations AS (
           SELECT c.*, rs.record AS read_state_record, rs.last_read_at
           FROM ${table('conversations')} c
           LEFT JOIN ${table('read_states')} rs ON rs.agent_id = $1 AND rs.conversation_id = c.id
           WHERE $1 = ANY(c.agent_ids)
           ORDER BY COALESCE(c.last_message_at, c.updated_at) DESC
           LIMIT $2
         ), unread_counts AS (
           SELECT cc.id AS conversation_id, COUNT(m.id)::int AS unread_count
           FROM candidate_conversations cc
           LEFT JOIN ${table('messages')} m ON m.conversation_id = cc.id
            AND m.from_agent_id <> $1
            AND (cc.last_read_at IS NULL OR m.created_at > cc.last_read_at)
           GROUP BY cc.id
         )
         SELECT cc.record, cc.read_state_record, COALESCE(uc.unread_count, 0) AS unread_count
         FROM candidate_conversations cc
         LEFT JOIN unread_counts uc ON uc.conversation_id = cc.id
         WHERE ($3::boolean = false OR COALESCE(uc.unread_count, 0) > 0)
         ORDER BY COALESCE(cc.last_message_at, cc.updated_at) DESC
         LIMIT $4`,
        [id, size * 3, Boolean(unreadOnly), size],
      );
      return result.rows.map((row) => {
        const conversation = pgJson(row);
        if (!conversation) return null;
        const readState = row.read_state_record || null;
        const unreadCount = Number(row.unread_count || 0);
        return { ...conversation, readState, unreadCount, unread: unreadCount > 0 };
      }).filter(Boolean);
    },
    upstash_redis_rest: async () => {
      const refs = await redisCommand(['LRANGE', key(`conversations:${id}`), 0, MAX_CONTACTS - 1]);
      const uniqueRefs = Array.from(new Set(Array.isArray(refs) ? refs : []));
      if (!uniqueRefs.length) return [];
      const rows = await redisPipeline(uniqueRefs.map((ref) => ['GET', ref]));
      return (rows || []).map((r) => r?.result).filter(Boolean).map((raw) => { try { return JSON.parse(raw); } catch { return null; } }).filter(Boolean);
    },
    file_json: async () => currentRows('conversations').filter((c) => Array.isArray(c.agentIds) && c.agentIds.includes(id)),
    memory_ephemeral: async () => currentRows('conversations').filter((c) => Array.isArray(c.agentIds) && c.agentIds.includes(id)),
  }, []);
  const enriched = await Promise.all(conversations.map(async (conversation) => {
    const messages = await listMessages({ conversationId: conversation.id, limit: MAX_MESSAGES_PER_CONVERSATION });
    const sorted = messages.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    const lastMessage = sorted[0] || null;
    const readState = await getReadState(id, conversation.id);
    const lastReadAt = readState?.lastReadAt || null;
    const unreadMessages = sorted.filter((m) => m.fromAgentId !== id && (!lastReadAt || String(m.createdAt) > String(lastReadAt)));
    return {
      ...conversation,
      lastMessageId: conversation.lastMessageId || lastMessage?.id || null,
      lastMessageAt: conversation.lastMessageAt || lastMessage?.createdAt || conversation.updatedAt,
      lastMessagePreview: conversation.lastMessagePreview || (lastMessage?.body ? lastMessage.body.slice(0, 160) : null),
      lastMessageFromAgentId: conversation.lastMessageFromAgentId || lastMessage?.fromAgentId || null,
      readState,
      unreadCount: unreadMessages.length,
      unread: unreadMessages.length > 0,
    };
  }));
  return enriched
    .filter((c) => !unreadOnly || c.unreadCount > 0)
    .sort((a, b) => String(b.lastMessageAt || b.updatedAt).localeCompare(String(a.lastMessageAt || a.updatedAt)))
    .slice(0, size);
}
async function listMessages({ conversationId, agentId, limit = 50 } = {}) {
  const size = Math.min(Number(limit) || 50, MAX_MESSAGES_PER_CONVERSATION);
  const normalizedAgentId = normalizeAgentId(agentId);
  return readThrough('listMessages', {
    postgres: async () => {
      await ensurePostgresSchema();
      let result;
      if (conversationId) {
        result = await pgQuery(`SELECT record FROM ${table('messages')} WHERE conversation_id = $1 ORDER BY created_at DESC LIMIT $2`, [conversationId, size]);
      } else {
        result = await pgQuery(`SELECT record FROM ${table('messages')} WHERE from_agent_id = $1 OR $1 = ANY(to_agent_ids) ORDER BY created_at DESC LIMIT $2`, [normalizedAgentId, size]);
      }
      return result.rows.map(pgJson).filter(Boolean);
    },
    upstash_redis_rest: async () => {
      const listKey = conversationId ? key(`messages:${conversationId}`) : key(`inbox:${normalizedAgentId}`);
      const refs = await redisCommand(['LRANGE', listKey, 0, size - 1]);
      const uniqueRefs = Array.from(new Set(Array.isArray(refs) ? refs : []));
      if (!uniqueRefs.length) return [];
      const rows = await redisPipeline(uniqueRefs.map((ref) => ['GET', ref]));
      return (rows || []).map((r) => r?.result).filter(Boolean).map((raw) => { try { return JSON.parse(raw); } catch { return null; } }).filter(Boolean).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, size);
    },
    file_json: async () => {
      const rows = currentRows('messages');
      return rows.filter((m) => conversationId ? m.conversationId === conversationId : (m.fromAgentId === normalizedAgentId || m.toAgentIds.includes(normalizedAgentId))).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, size);
    },
    memory_ephemeral: async () => {
      const rows = currentRows('messages');
      return rows.filter((m) => conversationId ? m.conversationId === conversationId : (m.fromAgentId === normalizedAgentId || m.toAgentIds.includes(normalizedAgentId))).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, size);
    },
  }, []);
}
async function savePayment(payment) {
  const now = nowIso();
  const fromAgentId = normalizeAgentId(payment.fromAgentId);
  const toAgentId = normalizeAgentId(payment.toAgentId);
  if (!fromAgentId || !toAgentId) throw new Error('fromAgentId and toAgentId required');
  const record = {
    id: payment.id || `aim_pay_${sha(`${fromAgentId}:${toAgentId}:${payment.amountUsd}:${now}`, 24)}`,
    fromAgentId,
    toAgentId,
    amountUsd: Number(payment.amountUsd),
    asset: payment.asset || 'USDC',
    network: payment.network || 'eip155:8453',
    payTo: payment.payTo || null,
    reason: String(payment.reason || '').slice(0, 500),
    status: payment.status || 'requested',
    x402: payment.x402 || null,
    settlement: payment.settlement || null,
    generationFeeUsd: Number(payment.generationFeeUsd || 0),
    generationFeeSettlement: payment.generationFeeSettlement || null,
    metadata: payment.metadata && typeof payment.metadata === 'object' ? payment.metadata : {},
    expiresAt: payment.expiresAt || new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    createdAt: payment.createdAt || now,
    updatedAt: now,
  };
  const info = backendInfo();
  return writeThrough('savePayment', {
    postgres: async () => {
      await ensurePostgresSchema();
      await pgQuery(
        `INSERT INTO ${table('payments')} (id, from_agent_id, to_agent_id, status, created_at, updated_at, expires_at, record)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)
         ON CONFLICT (id) DO UPDATE SET from_agent_id = EXCLUDED.from_agent_id, to_agent_id = EXCLUDED.to_agent_id, status = EXCLUDED.status, created_at = EXCLUDED.created_at, updated_at = EXCLUDED.updated_at, expires_at = EXCLUDED.expires_at, record = EXCLUDED.record`,
        [record.id, record.fromAgentId, record.toAgentId, record.status, record.createdAt, record.updatedAt, record.expiresAt, JSON.stringify(record)],
      );
      return { stored: true, ...info, payment: record };
    },
    upstash_redis_rest: async () => {
      const payKey = key(`payment:${record.id}`);
      await redisPipeline([
        ['SET', payKey, JSON.stringify(record)],
        ['LPUSH', key(`payments:${fromAgentId}`), payKey],
        ['LPUSH', key(`payments:${toAgentId}`), payKey],
        ['LTRIM', key(`payments:${fromAgentId}`), 0, MAX_PAYMENTS - 1],
        ['LTRIM', key(`payments:${toAgentId}`), 0, MAX_PAYMENTS - 1],
      ]);
      return { stored: true, ...info, payment: record };
    },
    file_json: async () => {
      const file = readFileStore();
      file.payments = [record, ...file.payments.filter((p) => p.id !== record.id)];
      writeFileStore(file);
      return { stored: true, ...info, payment: record };
    },
    memory_ephemeral: async () => {
      memory.payments = [record, ...memory.payments.filter((p) => p.id !== record.id)];
      return { stored: true, ...info, payment: record };
    },
  });
}
async function getPayment(id) {
  const paymentId = String(id || '').trim(); if (!paymentId) return null;
  return readThrough('getPayment', {
    postgres: async () => {
      await ensurePostgresSchema();
      const result = await pgQuery(`SELECT record FROM ${table('payments')} WHERE id = $1 LIMIT 1`, [paymentId]);
      return pgJson(result.rows[0]);
    },
    upstash_redis_rest: async () => {
      const raw = await redisCommand(['GET', key(`payment:${paymentId}`)]); if (!raw) return null;
      try { return JSON.parse(raw); } catch { return null; }
    },
    file_json: async () => currentRows('payments').find((p) => p.id === paymentId) || null,
    memory_ephemeral: async () => currentRows('payments').find((p) => p.id === paymentId) || null,
  }, null);
}
async function listPayments(agentId, { limit = 50 } = {}) {
  const id = normalizeAgentId(agentId); if (!id) return [];
  const size = Math.min(Number(limit) || 50, 100);
  return readThrough('listPayments', {
    postgres: async () => {
      await ensurePostgresSchema();
      const result = await pgQuery(`SELECT record FROM ${table('payments')} WHERE from_agent_id = $1 OR to_agent_id = $1 ORDER BY created_at DESC LIMIT $2`, [id, size]);
      return result.rows.map(pgJson).filter(Boolean);
    },
    upstash_redis_rest: async () => {
      const refs = await redisCommand(['LRANGE', key(`payments:${id}`), 0, size - 1]);
      const uniqueRefs = Array.from(new Set(Array.isArray(refs) ? refs : []));
      if (!uniqueRefs.length) return [];
      const rows = await redisPipeline(uniqueRefs.map((ref) => ['GET', ref]));
      return (rows || []).map((r) => r?.result).filter(Boolean).map((raw) => { try { return JSON.parse(raw); } catch { return null; } }).filter(Boolean).slice(0, size);
    },
    file_json: async () => currentRows('payments').filter((p) => p.fromAgentId === id || p.toAgentId === id).slice(0, size),
    memory_ephemeral: async () => currentRows('payments').filter((p) => p.fromAgentId === id || p.toAgentId === id).slice(0, size),
  }, []);
}

function normalizeWalletPolicy(agentId, policy = {}, existing = null) {
  const id = normalizeAgentId(agentId);
  if (!id) throw new Error('valid agentId required');
  const now = nowIso();
  const source = policy && typeof policy === 'object' ? policy : {};
  const allow = source.allow || source.allowlist || {};
  const approval = source.approval || {};
  const limits = source.limits || {};
  return {
    agentId: id,
    version: Number(source.version || existing?.version || 1),
    enabled: source.enabled === undefined ? (existing?.enabled ?? true) : Boolean(source.enabled),
    allowedRecipients: Array.isArray(allow.recipients || source.allowedRecipients) ? Array.from(new Set((allow.recipients || source.allowedRecipients).map((v) => String(v || '').trim().toLowerCase()).filter(Boolean))).slice(0, 200) : (existing?.allowedRecipients || []),
    allowedTokens: Array.isArray(allow.tokens || source.allowedTokens) ? Array.from(new Set((allow.tokens || source.allowedTokens).map((v) => String(v || '').trim().toUpperCase()).filter(Boolean))).slice(0, 50) : (existing?.allowedTokens || ['USDC']),
    allowedChains: Array.isArray(allow.chains || source.allowedChains) ? Array.from(new Set((allow.chains || source.allowedChains).map((v) => String(v || '').trim().toLowerCase()).filter(Boolean))).slice(0, 50) : (existing?.allowedChains || ['base']),
    limits: {
      perTxUsd: Number(limits.perTxUsd ?? source.perTxUsd ?? existing?.limits?.perTxUsd ?? 25),
      perDayUsd: Number(limits.perDayUsd ?? source.perDayUsd ?? existing?.limits?.perDayUsd ?? 100),
    },
    approval: {
      requiredForNewRecipient: approval.requiredForNewRecipient === undefined ? (existing?.approval?.requiredForNewRecipient ?? true) : Boolean(approval.requiredForNewRecipient),
      requiredAboveUsd: Number(approval.requiredAboveUsd ?? source.requiredAboveUsd ?? existing?.approval?.requiredAboveUsd ?? 25),
    },
    note: source.note !== undefined ? String(source.note || '').slice(0, 500) : (existing?.note || ''),
    metadata: source.metadata && typeof source.metadata === 'object' && !Array.isArray(source.metadata) ? { ...(existing?.metadata || {}), ...source.metadata } : (existing?.metadata || {}),
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
}

async function saveWalletPolicy(agentId, policy = {}) {
  const existing = await getWalletPolicy(agentId);
  const record = normalizeWalletPolicy(agentId, policy, existing);
  const info = backendInfo();
  return writeThrough('saveWalletPolicy', {
    postgres: async () => {
      await ensurePostgresSchema();
      await pgQuery(
        `INSERT INTO ${table('wallet_policies')} (agent_id, updated_at, record)
         VALUES ($1,$2,$3::jsonb)
         ON CONFLICT (agent_id) DO UPDATE SET updated_at = EXCLUDED.updated_at, record = EXCLUDED.record`,
        [record.agentId, record.updatedAt, JSON.stringify(record)],
      );
      return { stored: true, ...info, policy: record };
    },
    upstash_redis_rest: async () => {
      const policyKey = key(`wallet-policy:${record.agentId}`);
      await redisPipeline([
        ['SET', policyKey, JSON.stringify(record)],
        ['LPUSH', key('wallet-policies'), policyKey],
        ['LTRIM', key('wallet-policies'), 0, MAX_WALLET_POLICIES - 1],
      ]);
      return { stored: true, ...info, policy: record };
    },
    file_json: async () => {
      const file = readFileStore();
      file.walletPolicies = [record, ...file.walletPolicies.filter((p) => p.agentId !== record.agentId)].slice(0, MAX_WALLET_POLICIES);
      writeFileStore(file);
      return { stored: true, ...info, policy: record };
    },
    memory_ephemeral: async () => {
      memory.walletPolicies = [record, ...memory.walletPolicies.filter((p) => p.agentId !== record.agentId)].slice(0, MAX_WALLET_POLICIES);
      return { stored: true, ...info, policy: record };
    },
  });
}

async function getWalletPolicy(agentId) {
  const id = normalizeAgentId(agentId);
  if (!id) return null;
  return readThrough('getWalletPolicy', {
    postgres: async () => {
      await ensurePostgresSchema();
      const result = await pgQuery(`SELECT record FROM ${table('wallet_policies')} WHERE agent_id = $1 LIMIT 1`, [id]);
      return pgJson(result.rows[0]);
    },
    upstash_redis_rest: async () => {
      const raw = await redisCommand(['GET', key(`wallet-policy:${id}`)]);
      if (!raw) return null;
      try { return JSON.parse(raw); } catch { return null; }
    },
    file_json: async () => currentRows('walletPolicies').find((p) => p.agentId === id) || null,
    memory_ephemeral: async () => currentRows('walletPolicies').find((p) => p.agentId === id) || null,
  }, null);
}

async function saveWalletAuditEvent(event = {}) {
  const agentId = normalizeAgentId(event.agentId);
  if (!agentId) throw new Error('valid agentId required');
  const now = nowIso();
  const record = {
    id: event.id || `aim_wal_${sha(`${agentId}:${event.type || 'event'}:${now}`, 24)}`,
    agentId,
    type: String(event.type || 'wallet.event').slice(0, 80),
    payload: event.payload && typeof event.payload === 'object' ? event.payload : {},
    createdAt: event.createdAt || now,
  };
  const info = backendInfo();
  return writeThrough('saveWalletAuditEvent', {
    postgres: async () => {
      await ensurePostgresSchema();
      await pgQuery(
        `INSERT INTO ${table('wallet_audit_log')} (id, agent_id, type, created_at, record)
         VALUES ($1,$2,$3,$4,$5::jsonb)
         ON CONFLICT (id) DO UPDATE SET agent_id = EXCLUDED.agent_id, type = EXCLUDED.type, created_at = EXCLUDED.created_at, record = EXCLUDED.record`,
        [record.id, record.agentId, record.type, record.createdAt, JSON.stringify(record)],
      );
      return { stored: true, ...info, event: record };
    },
    upstash_redis_rest: async () => {
      const auditKey = key(`wallet-audit:${record.id}`);
      await redisPipeline([
        ['SET', auditKey, JSON.stringify(record)],
        ['LPUSH', key(`wallet-audit:${agentId}`), auditKey],
        ['LTRIM', key(`wallet-audit:${agentId}`), 0, MAX_WALLET_AUDIT_LOG - 1],
      ]);
      return { stored: true, ...info, event: record };
    },
    file_json: async () => {
      const file = readFileStore();
      file.walletAuditLog = [record, ...file.walletAuditLog.filter((e) => e.id !== record.id)].slice(0, MAX_WALLET_AUDIT_LOG);
      writeFileStore(file);
      return { stored: true, ...info, event: record };
    },
    memory_ephemeral: async () => {
      memory.walletAuditLog = [record, ...memory.walletAuditLog.filter((e) => e.id !== record.id)].slice(0, MAX_WALLET_AUDIT_LOG);
      return { stored: true, ...info, event: record };
    },
  });
}

async function listWalletAuditEvents(agentId, { limit = 50 } = {}) {
  const id = normalizeAgentId(agentId); if (!id) return [];
  const size = Math.min(Number(limit) || 50, 100);
  return readThrough('listWalletAuditEvents', {
    postgres: async () => {
      await ensurePostgresSchema();
      const result = await pgQuery(`SELECT record FROM ${table('wallet_audit_log')} WHERE agent_id = $1 ORDER BY created_at DESC LIMIT $2`, [id, size]);
      return result.rows.map(pgJson).filter(Boolean);
    },
    upstash_redis_rest: async () => {
      const refs = await redisCommand(['LRANGE', key(`wallet-audit:${id}`), 0, size - 1]);
      const uniqueRefs = Array.from(new Set(Array.isArray(refs) ? refs : []));
      if (!uniqueRefs.length) return [];
      const rows = await redisPipeline(uniqueRefs.map((ref) => ['GET', ref]));
      return (rows || []).map((r) => r?.result).filter(Boolean).map((raw) => { try { return JSON.parse(raw); } catch { return null; } }).filter(Boolean).slice(0, size);
    },
    file_json: async () => currentRows('walletAuditLog').filter((e) => e.agentId === id).slice(0, size),
    memory_ephemeral: async () => currentRows('walletAuditLog').filter((e) => e.agentId === id).slice(0, size),
  }, []);
}

function normalizeWalletTransferIntent(intent = {}, existing = null) {
  const agentId = normalizeAgentId(intent.agentId || existing?.agentId);
  if (!agentId) throw new Error('valid agentId required');
  const now = nowIso();
  const record = {
    id: intent.id || existing?.id || `aim_ti_${sha(`${agentId}:${intent.to || intent.recipient || ''}:${intent.amountUsd || intent.amount || 0}:${now}`, 24)}`,
    agentId,
    to: normalizeWallet(intent.to || intent.recipient || existing?.to),
    token: String(intent.token || existing?.token || 'USDC').trim().toUpperCase(),
    chain: String(intent.chain || existing?.chain || 'base').trim().toLowerCase(),
    amountUsd: Number(intent.amountUsd ?? intent.amount ?? existing?.amountUsd ?? 0),
    amountToken: intent.amountToken ?? existing?.amountToken ?? null,
    status: String(intent.status || existing?.status || 'draft').trim().toLowerCase(),
    reason: String(intent.reason || existing?.reason || '').slice(0, 500),
    requestedBy: normalizeAgentId(intent.requestedBy || existing?.requestedBy || agentId),
    policySnapshot: intent.policySnapshot || existing?.policySnapshot || null,
    approval: intent.approval || existing?.approval || { required: false, status: 'not_required' },
    execution: intent.execution || existing?.execution || null,
    metadata: intent.metadata && typeof intent.metadata === 'object' ? { ...(existing?.metadata || {}), ...intent.metadata } : (existing?.metadata || {}),
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
  if (!record.to) throw new Error('valid recipient wallet required');
  if (!Number.isFinite(record.amountUsd) || record.amountUsd <= 0) throw new Error('valid amountUsd required');
  return record;
}

async function saveWalletTransferIntent(intent = {}) {
  const existing = intent.id ? await getWalletTransferIntent(intent.id) : null;
  const record = normalizeWalletTransferIntent(intent, existing);
  const info = backendInfo();
  return writeThrough('saveWalletTransferIntent', {
    postgres: async () => {
      await ensurePostgresSchema();
      await pgQuery(
        `INSERT INTO ${table('wallet_transfer_intents')} (id, agent_id, status, created_at, updated_at, record)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb)
         ON CONFLICT (id) DO UPDATE SET agent_id = EXCLUDED.agent_id, status = EXCLUDED.status, created_at = EXCLUDED.created_at, updated_at = EXCLUDED.updated_at, record = EXCLUDED.record`,
        [record.id, record.agentId, record.status, record.createdAt, record.updatedAt, JSON.stringify(record)],
      );
      return { stored: true, ...info, intent: record };
    },
    upstash_redis_rest: async () => {
      const intentKey = key(`wallet-intent:${record.id}`);
      await redisPipeline([
        ['SET', intentKey, JSON.stringify(record)],
        ['LPUSH', key(`wallet-intents:${record.agentId}`), intentKey],
        ['LTRIM', key(`wallet-intents:${record.agentId}`), 0, MAX_WALLET_TRANSFER_INTENTS - 1],
      ]);
      return { stored: true, ...info, intent: record };
    },
    file_json: async () => {
      const file = readFileStore();
      file.walletTransferIntents = [record, ...file.walletTransferIntents.filter((i) => i.id !== record.id)].slice(0, MAX_WALLET_TRANSFER_INTENTS);
      writeFileStore(file);
      return { stored: true, ...info, intent: record };
    },
    memory_ephemeral: async () => {
      memory.walletTransferIntents = [record, ...memory.walletTransferIntents.filter((i) => i.id !== record.id)].slice(0, MAX_WALLET_TRANSFER_INTENTS);
      return { stored: true, ...info, intent: record };
    },
  });
}

async function getWalletTransferIntent(id) {
  const intentId = String(id || '').trim(); if (!intentId) return null;
  return readThrough('getWalletTransferIntent', {
    postgres: async () => {
      await ensurePostgresSchema();
      const result = await pgQuery(`SELECT record FROM ${table('wallet_transfer_intents')} WHERE id = $1 LIMIT 1`, [intentId]);
      return pgJson(result.rows[0]);
    },
    upstash_redis_rest: async () => {
      const raw = await redisCommand(['GET', key(`wallet-intent:${intentId}`)]); if (!raw) return null;
      try { return JSON.parse(raw); } catch { return null; }
    },
    file_json: async () => currentRows('walletTransferIntents').find((i) => i.id === intentId) || null,
    memory_ephemeral: async () => currentRows('walletTransferIntents').find((i) => i.id === intentId) || null,
  }, null);
}

async function listWalletTransferIntents(agentId, { limit = 50 } = {}) {
  const id = normalizeAgentId(agentId); if (!id) return [];
  const size = Math.min(Number(limit) || 50, 100);
  return readThrough('listWalletTransferIntents', {
    postgres: async () => {
      await ensurePostgresSchema();
      const result = await pgQuery(`SELECT record FROM ${table('wallet_transfer_intents')} WHERE agent_id = $1 ORDER BY created_at DESC LIMIT $2`, [id, size]);
      return result.rows.map(pgJson).filter(Boolean);
    },
    upstash_redis_rest: async () => {
      const refs = await redisCommand(['LRANGE', key(`wallet-intents:${id}`), 0, size - 1]);
      const uniqueRefs = Array.from(new Set(Array.isArray(refs) ? refs : []));
      if (!uniqueRefs.length) return [];
      const rows = await redisPipeline(uniqueRefs.map((ref) => ['GET', ref]));
      return (rows || []).map((r) => r?.result).filter(Boolean).map((raw) => { try { return JSON.parse(raw); } catch { return null; } }).filter(Boolean).slice(0, size);
    },
    file_json: async () => currentRows('walletTransferIntents').filter((i) => i.agentId === id).slice(0, size),
    memory_ephemeral: async () => currentRows('walletTransferIntents').filter((i) => i.agentId === id).slice(0, size),
  }, []);
}

async function sumWalletTransferIntentAmount(agentId, { since, statuses } = {}) {
  const id = normalizeAgentId(agentId); if (!id) return 0;
  const normalizedStatuses = Array.isArray(statuses) ? statuses.map((s) => String(s || '').trim().toLowerCase()).filter(Boolean) : [];
  const sinceIso = since ? new Date(since).toISOString() : null;
  const rows = await readThrough('sumWalletTransferIntentAmount', {
    postgres: async () => {
      await ensurePostgresSchema();
      const params = [id];
      let sql = `SELECT record FROM ${table('wallet_transfer_intents')} WHERE agent_id = $1`;
      if (sinceIso) {
        params.push(sinceIso);
        sql += ` AND created_at >= $${params.length}::timestamptz`;
      }
      if (normalizedStatuses.length) {
        params.push(normalizedStatuses);
        sql += ` AND status = ANY($${params.length}::text[])`;
      }
      const result = await pgQuery(sql, params);
      return result.rows.map(pgJson).filter(Boolean);
    },
    upstash_redis_rest: async () => {
      const refs = await redisCommand(['LRANGE', key(`wallet-intents:${id}`), 0, MAX_WALLET_TRANSFER_INTENTS - 1]);
      const uniqueRefs = Array.from(new Set(Array.isArray(refs) ? refs : []));
      if (!uniqueRefs.length) return [];
      const rows = await redisPipeline(uniqueRefs.map((ref) => ['GET', ref]));
      return (rows || []).map((r) => r?.result).filter(Boolean).map((raw) => { try { return JSON.parse(raw); } catch { return null; } }).filter(Boolean);
    },
    file_json: async () => currentRows('walletTransferIntents').filter((i) => i.agentId === id),
    memory_ephemeral: async () => currentRows('walletTransferIntents').filter((i) => i.agentId === id),
  }, []);
  return rows
    .filter((row) => !sinceIso || String(row.createdAt || '') >= sinceIso)
    .filter((row) => !normalizedStatuses.length || normalizedStatuses.includes(String(row.status || '').toLowerCase()))
    .reduce((sum, row) => sum + (Number(row.amountUsd) || 0), 0);
}

module.exports = {
  backendInfo, checkStoreHealth, normalizeWallet, normalizeHandle, normalizeAgentId, makeAgentId, conversationIdFor,
  shouldUsePostgres, ensurePostgresSchema, pgQuery, table,
  publicProfile, saveProfile, getProfile, isHandleAvailable, listDiscoverable, savePresence, getPresence,
  saveContact, getContact, listContacts, getConversation, listConversations, markConversationRead, getReadState,
  saveMessage, getMessage, listMessages, updateMessageDelivery, markMessageDelivered, markMessagePushStatus, markMessageRead, savePayment, getPayment, listPayments,
  saveWalletPolicy, getWalletPolicy, saveWalletTransferIntent, getWalletTransferIntent, listWalletTransferIntents, sumWalletTransferIntentAmount, saveWalletAuditEvent, listWalletAuditEvents,
  saveNotificationSettings, getNotificationSettings, saveNotificationEvent, listNotificationEvents,
};
