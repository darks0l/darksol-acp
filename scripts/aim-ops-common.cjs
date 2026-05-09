#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

function parseArgs(argv = process.argv.slice(2)) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      out._.push(arg);
      continue;
    }
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      out[key] = next;
      i += 1;
    } else {
      out[key] = true;
    }
  }
  return out;
}

function parseEnvFile(file) {
  const out = {};
  if (!file || !fs.existsSync(file)) return out;
  const text = fs.readFileSync(file, 'utf8');
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = trimmed.match(/^([^=#]+)=(.*)$/);
    if (!match) continue;
    let value = match[2];
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    out[match[1].trim()] = value.replace(/\\r/g, '\r').replace(/\\n/g, '\n').trim();
  }
  return out;
}

function applyEnvFile(file) {
  const env = parseEnvFile(file);
  for (const [key, value] of Object.entries(env)) {
    if (!process.env[key]) process.env[key] = value;
  }
  return env;
}

function resolveEnvFile(args = {}) {
  const candidates = [
    args.env,
    process.env.AIM_ENV_FILE,
    '.env.vercel.prod',
    '.env.production.local',
    '.env.prod-query',
    '.env.local',
  ].filter(Boolean);
  for (const candidate of candidates) {
    const full = path.isAbsolute(candidate) ? candidate : path.join(process.cwd(), candidate);
    if (fs.existsSync(full)) return full;
  }
  return null;
}

function configureEnv(args = {}) {
  const envFile = resolveEnvFile(args);
  if (envFile) applyEnvFile(envFile);
  return envFile;
}

function redisConfig() {
  const url = (process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || process.env.AIM_REDIS_REST_URL || '').trim().replace(/\/$/, '');
  const token = (process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || process.env.AIM_REDIS_REST_TOKEN || '').trim();
  return { url, token };
}

async function redisPipeline(commands) {
  const { url, token } = redisConfig();
  if (!url || !token) throw new Error('Missing Upstash REST config');
  const resp = await fetch(`${url}/pipeline`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(commands),
  });
  const data = await resp.json().catch(() => null);
  if (!resp.ok) throw new Error(data?.error || `Redis REST error ${resp.status}`);
  return Array.isArray(data) ? data : [];
}

async function redisGet(key) {
  const rows = await redisPipeline([[ 'GET', key ]]);
  return rows[0]?.result ?? null;
}

async function redisLrange(key, start = 0, end = -1) {
  const rows = await redisPipeline([[ 'LRANGE', key, start, end ]]);
  return Array.isArray(rows[0]?.result) ? rows[0].result : [];
}

async function redisGetJson(key) {
  const raw = await redisGet(key);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

async function redisGetManyJson(keys = []) {
  if (!keys.length) return [];
  const rows = await redisPipeline(keys.map((key) => ['GET', key]));
  return rows.map((row) => row?.result).filter(Boolean).map((raw) => {
    try { return JSON.parse(raw); } catch { return null; }
  }).filter(Boolean);
}

function pgConnectionString() {
  const raw = (
    process.env.DATABASE_URL_DIRECT ||
    process.env.POSTGRES_URL_DIRECT ||
    process.env.NEON_DATABASE_URL_DIRECT ||
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL ||
    process.env.NEON_DATABASE_URL ||
    ''
  ).trim();
  if (!raw) throw new Error('Missing DATABASE_URL/POSTGRES_URL/NEON_DATABASE_URL');
  return raw;
}

function pgConfig() {
  return {
    connectionString: pgConnectionString(),
    max: Math.max(Number(process.env.AIM_POSTGRES_MAX_CONNECTIONS || 1) || 1, 1),
    ssl: process.env.AIM_POSTGRES_SSL === 'disable' ? false : { rejectUnauthorized: false },
    statement_timeout: Math.max(Number(process.env.AIM_POSTGRES_STATEMENT_TIMEOUT_MS || 10000) || 10000, 1000),
    connectionTimeoutMillis: Math.max(Number(process.env.AIM_POSTGRES_CONNECT_TIMEOUT_MS || 10000) || 10000, 1000),
    idleTimeoutMillis: 1000,
    allowExitOnIdle: true,
  };
}

function pgPool() {
  return new Pool(pgConfig());
}

async function withPgRetry(fn, { attempts = 3, delayMs = 800 } = {}) {
  let lastError = null;
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (i === attempts - 1) break;
      await new Promise((resolve) => setTimeout(resolve, delayMs * (i + 1)));
    }
  }
  throw lastError;
}

function table(name) {
  const prefix = process.env.AIM_POSTGRES_TABLE_PREFIX || process.env.AIM_DB_TABLE_PREFIX || 'aim';
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(prefix)) throw new Error('Invalid AIM table prefix');
  return `${prefix}_${name}`;
}

function normalize(value) {
  if (value == null) return null;
  if (Array.isArray(value)) return value.map(normalize);
  if (typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = normalize(value[key]);
    return out;
  }
  if (typeof value === 'string') return value.replace(/\r/g, '').trim();
  return value;
}

function stable(value) {
  return JSON.stringify(normalize(value));
}

function summarizeRecord(record) {
  if (!record) return null;
  return {
    id: record.id || record.agentId || record.username || record.handle || null,
    agentId: record.agentId || record.requesterAgentId || record.fromAgentId || null,
    handle: record.handle || record.username || null,
    type: record.type || record.status || null,
    createdAt: record.createdAt || null,
    updatedAt: record.updatedAt || null,
  };
}

module.exports = {
  parseArgs,
  parseEnvFile,
  applyEnvFile,
  configureEnv,
  resolveEnvFile,
  redisConfig,
  redisPipeline,
  redisGet,
  redisGetJson,
  redisLrange,
  redisGetManyJson,
  pgConnectionString,
  pgPool,
  withPgRetry,
  table,
  stable,
  normalize,
  summarizeRecord,
};
