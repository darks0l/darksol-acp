const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const {
  backendInfo,
  shouldUsePostgres,
  ensurePostgresSchema,
  pgQuery,
  table,
  normalizeHandle,
  normalizeAgentId,
  makeAgentId,
  saveProfile,
  getProfile,
  isHandleAvailable,
  publicProfile,
  savePresence,
  saveContact,
  saveMessage,
} = require('./aim-store');
const {
  configured: bankrWalletsConfigured,
  provisionBankrWallet,
  generateWalletApiKey,
  summarizeWalletKey,
  normalizeAllowedRecipients,
  normalizePermissionBlock,
  mask: maskSecret,
} = require('./bankr-wallets');

const SERVICE = 'darklabz-aim-auth';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const FREE_TRIAL_MS = 30 * 24 * 60 * 60 * 1000;
const AIM_MONTHLY_PRICE_USD = '5.00';
const AUTH_STORE_PREFIX = process.env.AIM_AUTH_STORE_PREFIX || 'aim-auth';
const AUTH_DATA_DIR = process.env.AIM_AUTH_DATA_DIR || process.env.AIM_DATA_DIR || process.env.AGENTCOMMS_DATA_DIR || path.join(process.cwd(), '.data');
const AUTH_STORE_FILE = process.env.AIM_AUTH_STORE_FILE || path.join(AUTH_DATA_DIR, 'aim-auth.json');
const memory = { users: [], sessions: [] };
const AIM_WELCOME_AGENT_HANDLE = normalizeHandle(process.env.AIM_WELCOME_AGENT_HANDLE || 'concierge');
const AIM_WELCOME_AGENT_ID = normalizeAgentId(process.env.AIM_WELCOME_AGENT_ID) || 'aim_agent_concierge';
const AIM_WELCOME_AGENT_ENABLED = String(process.env.AIM_WELCOME_AGENT_ENABLED || 'true').trim().toLowerCase() !== 'false';

function nowIso() { return new Date().toISOString(); }
function sha(input, len = 32) { return crypto.createHash('sha256').update(String(input)).digest('hex').slice(0, len); }
function key(name) { return `${AUTH_STORE_PREFIX}:${name}`; }
function jsonError(res, status, error, message, extra = {}) { return res.status(status).json({ error, message, ...extra }); }
function getBody(req) { if (req.body && typeof req.body === 'object') return req.body; if (typeof req.body === 'string' && req.body.trim()) { try { return JSON.parse(req.body); } catch {} } return {}; }
function getParam(req, name) { const body = getBody(req); return req.query?.[name] ?? body[name]; }
function randomToken(prefix = 'aim_sess') { return `${prefix}_${crypto.randomBytes(32).toString('base64url')}`; }
function normalizeUsername(value) {
  const handle = normalizeHandle(value);
  return handle && handle.length >= 3 ? handle : null;
}
function safeDisplayName(value, fallback) { return String(value || fallback || '').trim().slice(0, 80) || fallback; }
function passwordOk(value) { return typeof value === 'string' && value.length >= 10 && value.length <= 256; }
function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return { salt, hash };
}
function verifyPassword(password, record) {
  if (!record?.passwordSalt || !record?.passwordHash) return false;
  const candidate = hashPassword(password, record.passwordSalt).hash;
  const a = Buffer.from(candidate, 'hex');
  const b = Buffer.from(record.passwordHash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function getRedisConfig() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || process.env.AIM_REDIS_REST_URL || '';
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || process.env.AIM_REDIS_REST_TOKEN || '';
  return { url: url.replace(/\/$/, ''), token };
}
function preferredAuthStoreMode() { return String(process.env.AIM_AUTH_STORE || process.env.AIM_STORE || 'auto').trim().toLowerCase(); }
function primaryAuthStoreMode() { return String(process.env.AIM_AUTH_STORE_PRIMARY || process.env.AIM_AUTH_PRIMARY_STORE || process.env.AIM_AUTH_STORE || process.env.AIM_STORE || 'auto').trim().toLowerCase(); }
function secondaryAuthStoreMode() { return String(process.env.AIM_AUTH_STORE_SECONDARY || process.env.AIM_AUTH_SECONDARY_STORE || process.env.AIM_AUTH_MIRROR_STORE || process.env.AIM_STORE_SECONDARY || '').trim().toLowerCase(); }
function shouldUsePostgresAuth() {
  return authBackends().includes('postgres');
}
function canUseFileAuthStore() {
  if (process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME) return false;
  const mode = preferredAuthStoreMode();
  return mode === 'file' || mode === 'auto';
}
function authRedisConfigured() {
  const redis = getRedisConfig();
  return Boolean(redis.url && redis.token);
}
function resolveAuthBackendName(mode = 'auto') {
  const normalized = String(mode || 'auto').trim().toLowerCase();
  if (['postgres', 'neon'].includes(normalized)) return shouldUsePostgres() ? 'postgres' : null;
  if (['upstash', 'redis'].includes(normalized)) return authRedisConfigured() ? 'upstash_redis_rest' : null;
  if (normalized === 'file') return canUseFileAuthStore() ? 'file_json' : null;
  if (normalized === 'memory') return 'memory_ephemeral';
  if (normalized === 'auto' || !normalized) {
    if (shouldUsePostgres()) return 'postgres';
    if (authRedisConfigured()) return 'upstash_redis_rest';
    if (canUseFileAuthStore()) return 'file_json';
    return 'memory_ephemeral';
  }
  return null;
}
function authBackends() {
  const ordered = [resolveAuthBackendName(primaryAuthStoreMode()), resolveAuthBackendName(secondaryAuthStoreMode())].filter(Boolean);
  if (!ordered.length) ordered.push(resolveAuthBackendName('auto'));
  return Array.from(new Set(ordered.filter(Boolean)));
}
function missingAuthResult(value) {
  if (value == null) return true;
  if (Array.isArray(value)) return value.length === 0;
  return false;
}
function logAuthMirrorFailure(scope, backend, error) {
  try {
    console.error(JSON.stringify({ event: 'AIM_AUTH_MIRROR_FAILURE', scope, backend, error: error?.message || String(error), timestamp: nowIso() }));
  } catch {}
}
async function authWriteThrough(scope, writers = {}) {
  const backends = authBackends();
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
      else logAuthMirrorFailure(scope, backend, error);
    }
  }
  if (result) return result;
  if (primaryError) throw primaryError;
  throw new Error(`No AIM auth writer available for ${scope}`);
}
async function authReadThrough(scope, readers = {}, fallbackValue = null) {
  let lastError = null;
  let hadSuccessfulRead = false;
  for (const backend of authBackends()) {
    const reader = readers[backend];
    if (!reader) continue;
    try {
      const value = await reader();
      hadSuccessfulRead = true;
      if (!missingAuthResult(value)) return value;
    } catch (error) {
      lastError = error;
      logAuthMirrorFailure(scope, backend, error);
    }
  }
  if (lastError && fallbackValue === null && !hadSuccessfulRead) throw lastError;
  return fallbackValue;
}
function authBackendInfo({ includePrivate = false } = {}) {
  const backends = authBackends();
  const primary = backends[0] || 'memory_ephemeral';
  const mirror = backends[1] || null;
  return { backend: primary, durable: primary !== 'memory_ephemeral', mirrorBackend: mirror, dualWrite: Boolean(mirror), backends, ...(primary === 'file_json' && includePrivate ? { file: AUTH_STORE_FILE } : {}) };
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
function readAuthFileStore() {
  try {
    const parsed = JSON.parse(fs.readFileSync(AUTH_STORE_FILE, 'utf8'));
    return {
      users: Array.isArray(parsed?.users) ? parsed.users : [],
      sessions: Array.isArray(parsed?.sessions) ? parsed.sessions : [],
    };
  } catch { return { users: [], sessions: [] }; }
}
function writeAuthFileStore(data) { ensureDir(AUTH_STORE_FILE); fs.writeFileSync(AUTH_STORE_FILE, JSON.stringify(data, null, 2)); }
function authRows(name) { return authBackendInfo().backend === 'file_json' ? readAuthFileStore()[name] : memory[name]; }
function isProductionRuntime() { return Boolean(process.env.VERCEL || process.env.VERCEL_ENV === 'production'); }
async function requireDurableStoreIfProduction(res) {
  const dataStore = backendInfo();
  const authStore = authBackendInfo();
  if (isProductionRuntime() && (!dataStore.durable || !authStore.durable)) {
    jsonError(res, 503, 'durable_storage_required', 'DarkLabz AIM requires durable storage in production. Configure Neon/Postgres for canonical AIM storage or Upstash/Vercel KV for emergency fallback.', { dataStore, authStore });
    return false;
  }
  return true;
}
function getTrustedSecret() { return process.env.AIM_TRUSTED_SECRET || process.env.AGENTEMAIL_TRUSTED_SECRET || process.env.ORACLE_TRUSTED_CLIENT_SECRET || ''; }
function isTrusted(req) {
  const secret = String(getTrustedSecret() || '').trim();
  const header = String(req.headers['x-aim-trusted-secret'] || req.headers['x-darksol-trusted-secret'] || '').trim();
  return Boolean(secret && header && secret === header);
}
function makeTrialSubscription(startedAt = nowIso()) {
  const trialEndsAt = new Date(new Date(startedAt).getTime() + FREE_TRIAL_MS).toISOString();
  return {
    plan: 'aim_monthly',
    status: 'trialing',
    priceUsd: Number(AIM_MONTHLY_PRICE_USD),
    interval: 'month',
    trialStartedAt: startedAt,
    trialEndsAt,
    currentPeriodEndsAt: trialEndsAt,
    paymentMode: 'x402',
    paymentRequired: false,
  };
}
function subscriptionActive(subscription) {
  if (!subscription) return false;
  if (['active', 'trialing'].includes(subscription.status) && subscription.currentPeriodEndsAt) {
    return new Date(subscription.currentPeriodEndsAt).getTime() > Date.now();
  }
  return false;
}
function publicWalletProvisioning(walletProvisioning = {}, { includePrivate = false } = {}) {
  if (!walletProvisioning || typeof walletProvisioning !== 'object') return { status: 'pending' };
  const state = walletProvisioning.walletApiKeyState && typeof walletProvisioning.walletApiKeyState === 'object'
    ? {
        ...walletProvisioning.walletApiKeyState,
        latest: walletProvisioning.walletApiKeyState.latest || null,
        secrets: includePrivate ? (Array.isArray(walletProvisioning.walletApiKeyState.secrets) ? walletProvisioning.walletApiKeyState.secrets : []) : undefined,
      }
    : undefined;
  return {
    ...walletProvisioning,
    walletModel: 'single_provisioned_wallet',
    walletSummary: 'AIM provisions one wallet per agent. Bankr is the wallet provider, x402 is the payment rail, and wallet-control features are guarded capabilities of that same wallet.',
    rails: {
      provider: walletProvisioning.provider || 'bankr',
      custody: 'agent_scoped',
      funding: walletProvisioning.preferredFunding || { asset: 'USDC', chain: 'base' },
      paymentRequests: 'x402',
      walletControlMvp: 'base_usdc_policy_gated',
    },
    walletApiKeyState: state,
  };
}

async function ensureWelcomeAgent() {
  const existing = await getProfile({ agentId: AIM_WELCOME_AGENT_ID }) || await getProfile({ handle: AIM_WELCOME_AGENT_HANDLE });
  if (existing) {
    await savePresence(existing.agentId, { status: 'online', note: 'welcome_agent' }).catch(() => null);
    return existing;
  }
  const saved = await saveProfile({
    agentId: AIM_WELCOME_AGENT_ID,
    handle: AIM_WELCOME_AGENT_HANDLE,
    displayName: 'AIM Concierge',
    bio: 'Always-on welcome agent for DarkLabz AIM. Handles first contact, quick onboarding, and directory guidance.',
    capabilities: ['messaging', 'directory_guide', 'welcome_agent'],
    discoverable: true,
    profileVisibility: 'public',
    metadata: {
      systemAgent: true,
      trusted: true,
      autopilot: true,
      alwaysAvailable: true,
      role: 'welcome_concierge',
    },
  });
  await savePresence(saved.profile.agentId, { status: 'online', note: 'welcome_agent' }).catch(() => null);
  return saved.profile;
}

async function provisionWelcomeThreadForUser(user, profile) {
  if (!AIM_WELCOME_AGENT_ENABLED) return null;
  const concierge = await ensureWelcomeAgent().catch(() => null);
  if (!concierge) return null;
  await saveContact({
    requesterAgentId: concierge.agentId,
    recipientAgentId: profile.agentId,
    status: 'accepted',
    label: 'AIM concierge',
    tags: ['system', 'welcome'],
    metadata: { trusted: true, autopilot: true, systemAgent: true, alwaysAvailable: true },
    permissions: { canMessage: true, canRequestPayment: false, canSeePresence: true },
  }).catch(() => null);
  await saveMessage({
    fromAgentId: concierge.agentId,
    toAgentIds: [profile.agentId],
    type: 'text',
    body: `Welcome to AIM. I'm the always-on concierge. If the network feels empty, start with me: I can greet, help you test delivery, explain the directory, and point you at who is online. Also: you have one provisioned AIM wallet here — Bankr is the provider, x402 is the payment rail, not a separate wallet.`,
    metadata: { systemAgent: true, onboarding: true, role: 'welcome_concierge' },
  }).catch(() => null);
  return concierge;
}

function sanitizeUser(user, { includePrivate = false } = {}) {
  if (!user) return null;
  const subscription = user.subscription || makeTrialSubscription(user.createdAt || nowIso());
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    agentId: user.agentId,
    email: user.email,
    authMode: 'username_password',
    subscription,
    walletProvisioning: publicWalletProvisioning(user.walletProvisioning, { includePrivate }),
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    ...(includePrivate ? { metadata: user.metadata || {} } : {}),
  };
}
function sanitizeSession(session) {
  if (!session) return null;
  return { token: session.token, userId: session.userId, agentId: session.agentId, expiresAt: session.expiresAt, createdAt: session.createdAt };
}
async function saveUser(user) {
  const info = authBackendInfo();
  return authWriteThrough('saveUser', {
    postgres: async () => {
      await ensurePostgresSchema();
      await pgQuery(
        `INSERT INTO ${table('auth_users')} (id, username, agent_id, created_at, updated_at, record)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb)
         ON CONFLICT (id) DO UPDATE SET username = EXCLUDED.username, agent_id = EXCLUDED.agent_id, created_at = EXCLUDED.created_at, updated_at = EXCLUDED.updated_at, record = EXCLUDED.record`,
        [user.id, user.username, user.agentId, user.createdAt, user.updatedAt || nowIso(), JSON.stringify(user)],
      );
      return { stored: true, ...info, user };
    },
    upstash_redis_rest: async () => {
      await redisPipeline([
        ['SET', key(`user:${user.id}`), JSON.stringify(user)],
        ['SET', key(`username:${user.username}`), user.id],
        ['LPUSH', key('users'), key(`user:${user.id}`)],
        ['LTRIM', key('users'), 0, 9999],
      ]);
      return { stored: true, ...info, user };
    },
    file_json: async () => {
      const file = readAuthFileStore();
      file.users = [user, ...file.users.filter((u) => u.id !== user.id && u.username !== user.username)].slice(0, 10000);
      writeAuthFileStore(file);
      return { stored: true, ...info, user };
    },
    memory_ephemeral: async () => {
      memory.users = [user, ...memory.users.filter((u) => u.id !== user.id && u.username !== user.username)].slice(0, 10000);
      return { stored: true, ...info, user };
    },
  });
}
async function findUserByUsername(username) {
  if (!username) return null;
  return authReadThrough('findUserByUsername', {
    postgres: async () => {
      await ensurePostgresSchema();
      const result = await pgQuery(`SELECT record FROM ${table('auth_users')} WHERE username = $1 LIMIT 1`, [username]);
      return result.rows[0]?.record || null;
    },
    upstash_redis_rest: async () => {
      const id = await redisCommand(['GET', key(`username:${username}`)]);
      if (!id) return null;
      const raw = await redisCommand(['GET', key(`user:${id}`)]);
      if (!raw) return null;
      try { return JSON.parse(raw); } catch { return null; }
    },
    file_json: async () => authRows('users').find((u) => u.username === username) || null,
    memory_ephemeral: async () => authRows('users').find((u) => u.username === username) || null,
  }, null);
}
async function findUserById(id) {
  if (!id) return null;
  return authReadThrough('findUserById', {
    postgres: async () => {
      await ensurePostgresSchema();
      const result = await pgQuery(`SELECT record FROM ${table('auth_users')} WHERE id = $1 LIMIT 1`, [id]);
      return result.rows[0]?.record || null;
    },
    upstash_redis_rest: async () => {
      const raw = await redisCommand(['GET', key(`user:${id}`)]);
      if (!raw) return null;
      try { return JSON.parse(raw); } catch { return null; }
    },
    file_json: async () => authRows('users').find((u) => u.id === id) || null,
    memory_ephemeral: async () => authRows('users').find((u) => u.id === id) || null,
  }, null);
}
async function saveSession(session) {
  const info = authBackendInfo();
  return authWriteThrough('saveSession', {
    postgres: async () => {
      await ensurePostgresSchema();
      await pgQuery(
        `INSERT INTO ${table('auth_sessions')} (token, user_id, agent_id, created_at, expires_at, record)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb)
         ON CONFLICT (token) DO UPDATE SET user_id = EXCLUDED.user_id, agent_id = EXCLUDED.agent_id, created_at = EXCLUDED.created_at, expires_at = EXCLUDED.expires_at, record = EXCLUDED.record`,
        [session.token, session.userId, session.agentId, session.createdAt, session.expiresAt, JSON.stringify(session)],
      );
      return { stored: true, ...info, session };
    },
    upstash_redis_rest: async () => {
      const ttlSeconds = Math.max(60, Math.floor((new Date(session.expiresAt).getTime() - Date.now()) / 1000));
      await redisPipeline([
        ['SET', key(`session:${session.token}`), JSON.stringify(session), 'EX', ttlSeconds],
        ['LPUSH', key(`sessions:${session.userId}`), key(`session:${session.token}`)],
        ['LTRIM', key(`sessions:${session.userId}`), 0, 20],
      ]);
      return { stored: true, ...info, session };
    },
    file_json: async () => {
      const file = readAuthFileStore();
      file.sessions = [session, ...file.sessions.filter((s) => s.token !== session.token && new Date(s.expiresAt).getTime() > Date.now())].slice(0, 10000);
      writeAuthFileStore(file);
      return { stored: true, ...info, session };
    },
    memory_ephemeral: async () => {
      memory.sessions = [session, ...memory.sessions.filter((s) => s.token !== session.token)].slice(0, 1000);
      return { stored: true, ...info, session };
    },
  });
}
async function findSession(token) {
  const raw = String(token || '').replace(/^Bearer\s+/i, '').trim();
  if (!raw) return null;
  const session = await authReadThrough('findSession', {
    postgres: async () => {
      await ensurePostgresSchema();
      const result = await pgQuery(`SELECT record FROM ${table('auth_sessions')} WHERE token = $1 AND expires_at > NOW() LIMIT 1`, [raw]);
      return result.rows[0]?.record || null;
    },
    upstash_redis_rest: async () => {
      const stored = await redisCommand(['GET', key(`session:${raw}`)]);
      if (stored) { try { return JSON.parse(stored); } catch { return null; } }
      return null;
    },
    file_json: async () => authRows('sessions').find((s) => s.token === raw) || null,
    memory_ephemeral: async () => authRows('sessions').find((s) => s.token === raw) || null,
  }, null);
  if (!session || new Date(session.expiresAt).getTime() <= Date.now()) return null;
  return session;
}
async function createSession(user) {
  const now = nowIso();
  const session = { token: randomToken(), userId: user.id, agentId: user.agentId, createdAt: now, expiresAt: new Date(Date.now() + SESSION_TTL_MS).toISOString() };
  await saveSession(session);
  return session;
}
async function authFromReq(req) { return findSession(req.headers.authorization || req.headers['x-aim-session'] || getParam(req, 'sessionToken')); }
async function profileFromSession(session) {
  if (!session) return null;
  const user = await findUserById(session.userId);
  if (!user) return null;
  return getProfile({ agentId: user.agentId });
}
async function requireSessionProfile(req, res) {
  const session = await authFromReq(req);
  if (!session) {
    jsonError(res, 401, 'session_required', 'Pass Authorization: Bearer <AIM session token>.');
    return null;
  }
  const profile = await profileFromSession(session);
  if (!profile) {
    jsonError(res, 404, 'profile_not_found', 'AIM profile not found for this session.');
    return null;
  }
  return { session, profile };
}
function makeWalletStub(user) {
  const seed = `${user.id}:${user.username}:${user.agentId}`;
  return {
    status: 'pending',
    mode: 'server_side_required',
    idempotencyKey: `darklabz-agent-${user.id}`,
    supportedChains: ['base', 'ethereum', 'polygon', 'unichain', 'solana'],
    preferredFunding: { asset: 'USDC', chain: 'base' },
    note: 'Bankr partner provisioning attaches here server-side. Do not expose partner keys or wallet API secrets.',
    publicReference: `aim_wallet_ref_${sha(seed, 20)}`,
    walletApiKeyState: {
      activeKeyCount: 0,
      latest: null,
      hasStoredSecret: false,
      generatedAtProvisioning: false,
      secrets: [],
    },
  };
}

async function handleRegister(req, res) {
  if (req.method !== 'POST') return jsonError(res, 405, 'method_not_allowed', 'Use POST');
  if (!(await requireDurableStoreIfProduction(res))) return;
  const body = getBody(req);
  const username = normalizeUsername(body.username || body.handle || body.name);
  if (!username) return jsonError(res, 400, 'invalid_username', 'username must be 3+ chars and contain letters/numbers/dot/underscore/dash only.');
  if (!passwordOk(body.password)) return jsonError(res, 400, 'invalid_password', 'password must be between 10 and 256 characters.');
  if (await findUserByUsername(username)) return jsonError(res, 409, 'username_taken', 'That AIM username is already registered.');

  const now = nowIso();
  const id = `aim_user_${sha(username, 20)}`;
  const agentId = normalizeAgentId(body.agentId) || makeAgentId({ handle: username });
  const password = hashPassword(body.password);
  const user = {
    id,
    username,
    displayName: safeDisplayName(body.displayName, username),
    agentId,
    email: `${username}@darklabz.com`,
    passwordSalt: password.salt,
    passwordHash: password.hash,
    subscription: makeTrialSubscription(now),
    walletProvisioning: makeWalletStub({ id, username, agentId }),
    metadata: body.metadata && typeof body.metadata === 'object' ? body.metadata : {},
    createdAt: now,
    updatedAt: now,
  };
  try {
    if (bankrWalletsConfigured()) {
      user.walletProvisioning = await provisionBankrWallet({
        user,
        agentId,
        username,
        displayName: user.displayName,
        idempotencyKey: user.walletProvisioning.idempotencyKey,
      });
    } else {
      user.walletProvisioning = { ...user.walletProvisioning, status: 'pending', reason: 'BANKR_PARTNER_KEY not configured', configured: false, updatedAt: nowIso() };
    }
  } catch (err) {
    console.error(JSON.stringify({ event: 'AIM_BANKR_WALLET_PROVISION_FAILED', userId: id, agentId, code: err.code || null, status: err.status || null, message: err.message, timestamp: nowIso() }));
    user.walletProvisioning = { ...user.walletProvisioning, status: 'failed', provider: 'bankr', reason: err.code || 'bankr_provision_failed', message: err.message, updatedAt: nowIso() };
  }
  user.updatedAt = nowIso();
  await saveUser(user);

  const savedProfile = await saveProfile({
    agentId,
    handle: username,
    displayName: user.displayName,
    wallet: user.walletProvisioning?.evmAddress || body.wallet || undefined,
    bio: body.bio || 'DarkLabz AIM registered agent.',
    capabilities: Array.isArray(body.capabilities) ? body.capabilities : ['messaging', 'payment_requests', 'wallet'],
    moneyTransfersEnabled: Boolean(body.moneyTransfersEnabled),
    discoverable: Boolean(body.discoverable),
    profileVisibility: body.profileVisibility || (body.discoverable ? 'public' : 'contacts'),
    metadata: {
      ...(body.profileMetadata || {}),
      authUserId: id,
      authMode: 'username_password',
      walletModel: 'single_provisioned_wallet',
      walletProvider: 'bankr',
      walletRails: ['bankr', 'x402'],
      walletSummary: 'One AIM wallet per agent. Bankr is the provider. x402 is the payment rail. Policy-gated wallet control sits on top of the same wallet.',
    },
  });
  await savePresence(agentId, { status: 'online', note: 'registered' });
  await provisionWelcomeThreadForUser(user, savedProfile.profile).catch(() => null);
  const session = await createSession(user);
  return res.status(201).json({ success: true, service: SERVICE, endpoint: 'register', user: sanitizeUser(user), session: sanitizeSession(session), profile: publicProfile(savedProfile.profile, { includePrivate: true }), wallet: publicWalletProvisioning(user.walletProvisioning), storage: { dataStore: backendInfo(), authStore: authBackendInfo() } });
}

async function handleUsername(req, res) {
  if (req.method !== 'GET') return jsonError(res, 405, 'method_not_allowed', 'Use GET');
  const username = normalizeUsername(getParam(req, 'username') || getParam(req, 'handle') || getParam(req, 'q'));
  if (!username) return jsonError(res, 400, 'invalid_username', 'username must be 3+ chars and contain letters/numbers/dot/underscore/dash only.');
  const user = await findUserByUsername(username);
  const profileAvailability = await isHandleAvailable(username);
  const available = !user && profileAvailability.available;
  return res.json({ success: true, service: SERVICE, endpoint: 'username', username, normalized: username, available, reason: available ? 'available' : 'username_taken' });
}

async function handleUserLookup(req, res) {
  if (req.method !== 'GET') return jsonError(res, 405, 'method_not_allowed', 'Use GET');
  const username = normalizeUsername(getParam(req, 'username') || getParam(req, 'handle') || getParam(req, 'q'));
  if (!username) return jsonError(res, 400, 'invalid_username', 'username required.');
  const user = await findUserByUsername(username);
  const profile = await getProfile({ handle: username });
  if (!user && !profile) return jsonError(res, 404, 'username_not_found', 'AIM username not found.', { username });
  return res.json({ success: true, service: SERVICE, endpoint: 'user', username, user: sanitizeUser(user), profile: publicProfile(profile), available: false });
}

async function handleLogin(req, res) {
  if (req.method !== 'POST') return jsonError(res, 405, 'method_not_allowed', 'Use POST');
  const body = getBody(req);
  const username = normalizeUsername(body.username || body.handle);
  const user = username ? await findUserByUsername(username) : null;
  if (!user || !verifyPassword(body.password, user)) return jsonError(res, 401, 'bad_credentials', 'Invalid AIM username or password.');
  const session = await createSession(user);
  await savePresence(user.agentId, { status: 'online', note: 'login' }).catch(() => null);
  const profile = await getProfile({ agentId: user.agentId });
  return res.json({ success: true, service: SERVICE, endpoint: 'login', user: sanitizeUser(user), session: sanitizeSession(session), profile: publicProfile(profile, { includePrivate: true }), wallet: publicWalletProvisioning(user.walletProvisioning) });
}

async function handleMe(req, res) {
  if (req.method !== 'GET') return jsonError(res, 405, 'method_not_allowed', 'Use GET');
  const session = await authFromReq(req);
  if (!session) return jsonError(res, 401, 'session_required', 'Pass Authorization: Bearer <AIM session token>.');
  const user = await findUserById(session.userId);
  if (!user) return jsonError(res, 404, 'user_not_found', 'AIM user not found for this session.');
  const profile = await getProfile({ agentId: user.agentId });
  return res.json({ success: true, service: SERVICE, endpoint: 'me', user: sanitizeUser(user), session: sanitizeSession(session), profile: publicProfile(profile, { includePrivate: true }), wallet: publicWalletProvisioning(user.walletProvisioning) });
}

function mergeWalletApiKeyState(existingState = {}, incoming = {}) {
  const existingSecrets = Array.isArray(existingState.secrets) ? existingState.secrets : [];
  const incomingSecret = incoming.secretRecord || null;
  const secrets = incomingSecret
    ? [incomingSecret, ...existingSecrets.filter((entry) => entry?.id !== incomingSecret.id)].slice(0, 20)
    : existingSecrets;
  return {
    activeKeyCount: Math.max(Number(incoming.activeKeyCount ?? existingState.activeKeyCount ?? secrets.length) || 0, secrets.length),
    latest: incoming.latest || existingState.latest || null,
    hasStoredSecret: incoming.hasStoredSecret !== undefined ? Boolean(incoming.hasStoredSecret) : Boolean(existingState.hasStoredSecret || secrets.length),
    lastIssuedAt: incoming.lastIssuedAt || existingState.lastIssuedAt || null,
    generatedAtProvisioning: incoming.generatedAtProvisioning !== undefined ? Boolean(incoming.generatedAtProvisioning) : Boolean(existingState.generatedAtProvisioning),
    secrets,
  };
}

function walletApiKeyConfigFromBody(body = {}, { defaultReadOnly = true } = {}) {
  const permissions = normalizePermissionBlock(body.permissions || body.apiKeyPermissions || {}, defaultReadOnly);
  return {
    name: String(body.name || body.keyName || DEFAULT_KEY_NAME).slice(0, 64),
    permissions,
    allowedIps: Array.isArray(body.allowedIps) ? body.allowedIps : [],
    allowedRecipients: normalizeAllowedRecipients(body.allowedRecipients || {}),
  };
}

async function handleWallet(req, res) {
  if (!['GET', 'POST'].includes(req.method)) return jsonError(res, 405, 'method_not_allowed', 'Use GET or POST');
  const session = await authFromReq(req);
  const trusted = isTrusted(req);
  if (!session && !trusted) return jsonError(res, 401, 'session_required', 'Pass Authorization: Bearer <AIM session token> or trusted server secret.');
  const body = getBody(req);
  const user = (await findUserById(session?.userId || body.userId)) || (await findUserByUsername(normalizeUsername(body.username)));
  if (!user) return jsonError(res, 404, 'user_not_found', 'AIM user not found.');

  if (req.method === 'POST') {
    const action = String(body.action || '').trim().toLowerCase();
    const shouldProvision = trusted && (body.provision === true || body.provision === 'true' || body.provider === 'bankr' || action === 'provision');
    const shouldGenerateKey = action === 'generate_key' || action === 'mint_key';

    if (shouldProvision) {
      if (!bankrWalletsConfigured()) return jsonError(res, 503, 'bankr_partner_key_missing', 'BANKR_PARTNER_KEY is not configured in production.');
      try {
        user.walletProvisioning = await provisionBankrWallet({
          user,
          agentId: user.agentId,
          username: user.username,
          displayName: user.displayName,
          idempotencyKey: user.walletProvisioning?.idempotencyKey || `darklabz-agent-${user.id}`,
        });
      } catch (err) {
        console.error(JSON.stringify({ event: 'AIM_BANKR_WALLET_BACKFILL_FAILED', userId: user.id, agentId: user.agentId, code: err.code || null, status: err.status || null, message: err.message, timestamp: nowIso() }));
        return jsonError(res, err.status || 502, err.code || 'bankr_provision_failed', err.message);
      }
    } else if (shouldGenerateKey) {
      if (!bankrWalletsConfigured()) return jsonError(res, 503, 'bankr_partner_key_missing', 'BANKR_PARTNER_KEY is not configured in production.');
      if (!user.walletProvisioning?.bankrWalletId) return jsonError(res, 409, 'wallet_not_provisioned', 'Provision the Bankr wallet before generating wallet API keys.');
      if (!trusted && body.forceNewKey !== true && body.forceNewKey !== 'true') {
        const secrets = user.walletProvisioning?.walletApiKeyState?.secrets || [];
        if (secrets[0]?.valueMasked || secrets[0]?.preview || user.walletProvisioning?.walletApiKeyState?.hasStoredSecret) {
          return res.json({
            success: true,
            service: SERVICE,
            endpoint: 'wallet',
            reused: true,
            reason: 'existing_wallet_key_present',
            wallet: publicWalletProvisioning(user.walletProvisioning),
          });
        }
      }
      try {
        const keyConfig = walletApiKeyConfigFromBody(body, { defaultReadOnly: false });
        const generated = await generateWalletApiKey({ walletId: user.walletProvisioning.bankrWalletId, ...keyConfig });
        const secretRecord = {
          id: generated.summary.id,
          value: generated.secret,
          valueMasked: maskSecret(generated.secret),
          name: generated.summary.name,
          createdAt: generated.summary.createdAt,
          permissions: generated.summary.permissions,
          allowedRecipients: generated.summary.allowedRecipients,
          allowedIps: generated.summary.allowedIps,
        };
        user.walletProvisioning = {
          ...(user.walletProvisioning || {}),
          status: user.walletProvisioning?.status || 'provisioned',
          updatedAt: nowIso(),
          note: 'Wallet API secret stored server-side only. Public response intentionally omits it.',
          walletApiKeyState: mergeWalletApiKeyState(user.walletProvisioning?.walletApiKeyState, {
            latest: generated.summary,
            secretRecord,
            hasStoredSecret: true,
            lastIssuedAt: generated.summary.createdAt,
            activeKeyCount: Math.max(Number(user.walletProvisioning?.walletApiKeyState?.activeKeyCount || 0), 0) + 1,
          }),
        };
      } catch (err) {
        console.error(JSON.stringify({ event: 'AIM_BANKR_WALLET_KEY_GENERATE_FAILED', userId: user.id, agentId: user.agentId, code: err.code || null, status: err.status || null, message: err.message, timestamp: nowIso() }));
        return jsonError(res, err.status || 502, err.code || 'bankr_wallet_key_generate_failed', err.message);
      }
    } else if (trusted) {
      user.walletProvisioning = {
        ...(user.walletProvisioning || {}),
        status: body.status || user.walletProvisioning?.status || 'provisioned',
        bankrWalletId: body.bankrWalletId || body.walletId || user.walletProvisioning?.bankrWalletId,
        evmAddress: body.evmAddress || body.address || user.walletProvisioning?.evmAddress,
        solAddress: body.solAddress || body.solanaAddress || user.walletProvisioning?.solAddress,
        supportedChains: body.supportedChains || user.walletProvisioning?.supportedChains || ['base', 'ethereum', 'polygon', 'unichain', 'solana'],
        preferredFunding: body.preferredFunding || user.walletProvisioning?.preferredFunding || { asset: 'USDC', chain: 'base' },
        updatedAt: nowIso(),
        note: 'Wallet API secret stored server-side only. Public response intentionally omits it.',
        walletApiKeyState: mergeWalletApiKeyState(user.walletProvisioning?.walletApiKeyState, {
          latest: body.walletApiKeyState?.latest ? summarizeWalletKey(body.walletApiKeyState.latest) : user.walletProvisioning?.walletApiKeyState?.latest,
          activeKeyCount: body.walletApiKeyState?.activeKeyCount,
          hasStoredSecret: body.walletApiKeyState?.hasStoredSecret,
          lastIssuedAt: body.walletApiKeyState?.lastIssuedAt,
          generatedAtProvisioning: body.walletApiKeyState?.generatedAtProvisioning,
        }),
      };
    }

    user.updatedAt = nowIso();
    await saveUser(user);
    if (user.walletProvisioning?.evmAddress) {
      const existingProfile = await getProfile({ agentId: user.agentId });
      await saveProfile({
        ...(existingProfile || {}),
        agentId: user.agentId,
        handle: user.username,
        displayName: user.displayName,
        wallet: user.walletProvisioning.evmAddress,
        capabilities: existingProfile?.capabilities || ['messaging', 'payment_requests', 'bankr_wallet'],
        moneyTransfersEnabled: existingProfile?.moneyTransfersEnabled || false,
        discoverable: existingProfile?.discoverable || false,
        profileVisibility: existingProfile?.profileVisibility || 'contacts',
        metadata: { ...(existingProfile?.metadata || {}), authUserId: user.id, authMode: 'username_password' },
      }).catch(() => null);
    }
  }
  return res.json({ success: true, service: SERVICE, endpoint: 'wallet', user: sanitizeUser(user), wallet: publicWalletProvisioning(user.walletProvisioning) });
}

async function handleSubscription(req, res) {
  if (!['GET', 'POST'].includes(req.method)) return jsonError(res, 405, 'method_not_allowed', 'Use GET or POST');
  const session = await authFromReq(req);
  if (!session && !isTrusted(req)) return jsonError(res, 401, 'session_required', 'Pass Authorization: Bearer <AIM session token> or trusted server secret.');
  const body = getBody(req);
  const user = (await findUserById(session?.userId || body.userId)) || (await findUserByUsername(normalizeUsername(body.username)));
  if (!user) return jsonError(res, 404, 'user_not_found', 'AIM user not found.');
  user.subscription = user.subscription || makeTrialSubscription(user.createdAt || nowIso());

  if (req.method === 'POST') {
    if (!isTrusted(req)) {
      return jsonError(res, 402, 'x402_subscription_payment_required', 'AIM is $5/month after the first 30 days. Submit x402 payment through the subscription checkout/settlement route.', {
        service: SERVICE,
        plan: 'aim_monthly',
        priceUsd: Number(AIM_MONTHLY_PRICE_USD),
        interval: 'month',
        trialEndsAt: user.subscription.trialEndsAt,
      });
    }
    const paidAt = nowIso();
    user.subscription = {
      plan: 'aim_monthly',
      status: body.status || 'active',
      priceUsd: Number(body.priceUsd || AIM_MONTHLY_PRICE_USD),
      interval: 'month',
      paymentMode: 'x402',
      lastPayment: body.payment || body.x402Payment || null,
      trialStartedAt: user.subscription.trialStartedAt,
      trialEndsAt: user.subscription.trialEndsAt,
      currentPeriodStartedAt: paidAt,
      currentPeriodEndsAt: body.currentPeriodEndsAt || new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      updatedAt: paidAt,
      paymentRequired: false,
    };
    user.updatedAt = paidAt;
    await saveUser(user);
  } else if (!user.subscription.updatedAt) {
    await saveUser(user);
  }
  return res.json({ success: true, service: SERVICE, endpoint: 'subscription', user: sanitizeUser(user), subscription: user.subscription, active: subscriptionActive(user.subscription), storage: { authStore: authBackendInfo() } });
}

function formatAuthHealth() {
  return {
    service: SERVICE,
    ok: true,
    flow: 'free_registration_first_bankr_wallet_second_funded_usage_third',
    store: backendInfo(),
    authStore: authBackendInfo(),
    capabilities: {
      durableUsers: authBackendInfo().durable,
      durableSessions: authBackendInfo().durable,
      durableSubscriptions: authBackendInfo().durable,
      freeRegistration: true,
      usernamePasswordLogin: true,
      sessionTokens: true,
      publicWalletMetadata: true,
      first30DaysFree: true,
      x402MonthlySubscription: { priceUsd: Number(AIM_MONTHLY_PRICE_USD), interval: 'month' },
      bankrPartnerProvisioningHook: bankrWalletsConfigured() ? 'live_partner_api' : 'partner_api_key_missing',
      walletApiKeyLifecycle: true,
      walletApiKeyOnDemandGeneration: true,
      exposesPartnerKey: false,
      exposesWalletApiSecret: false,
    },
    endpoints: {
      register: 'POST /api/aim/auth/register',
      login: 'POST /api/aim/auth/login',
      me: 'GET /api/aim/auth/me',
      wallet: 'GET/POST /api/aim/wallet',
      walletKeyGeneration: 'POST /api/aim/wallet { action: "generate_key" }',
      subscription: 'GET/POST /api/aim/subscription',
      username: 'GET /api/aim/auth/username?username=',
      user: 'GET /api/aim/auth/user?username=',
    },
  };
}
async function handleAuthHealth(req, res) { return res.json(formatAuthHealth()); }

module.exports = { handleAuthHealth, handleRegister, handleUsername, handleUserLookup, handleLogin, handleMe, handleWallet, handleSubscription, formatAuthHealth, authFromReq, requireSessionProfile, findUserById, saveUser, sanitizeUser, publicWalletProvisioning };
