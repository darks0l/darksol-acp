const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const STORE_PREFIX = process.env.AGENTEMAIL_STORE_PREFIX || 'agentemail';
const DATA_DIR = process.env.AGENTEMAIL_DATA_DIR || process.env.AGENTCOMMS_DATA_DIR || path.join(process.cwd(), '.data');
const STORE_FILE = process.env.AGENTEMAIL_STORE_FILE || path.join(DATA_DIR, 'agentemail.json');
const MAX_INBOXES = 1000;
const MAX_MESSAGES = 5000;
const memory = { inboxes: [], messages: [] };

function getRedisConfig() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || process.env.AGENTEMAIL_REDIS_REST_URL || '';
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || process.env.AGENTEMAIL_REDIS_REST_TOKEN || '';
  return { url: url.replace(/\/$/, ''), token };
}

function preferredStoreMode() {
  return String(process.env.AGENTEMAIL_STORE || 'auto').trim().toLowerCase();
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

function key(name) { return `${STORE_PREFIX}:${name}`; }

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
    const raw = fs.readFileSync(STORE_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      inboxes: Array.isArray(parsed?.inboxes) ? parsed.inboxes : [],
      messages: Array.isArray(parsed?.messages) ? parsed.messages : [],
    };
  } catch { return { inboxes: [], messages: [] }; }
}

function writeFileStore(data) {
  ensureDir(STORE_FILE);
  fs.writeFileSync(STORE_FILE, JSON.stringify(data, null, 2));
}

function normalizeEmail(value) {
  const s = String(value || '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? s : null;
}

function normalizeInbox(inbox) {
  const address = normalizeEmail(inbox.address);
  if (!address) throw new Error('valid inbox address required');
  const now = new Date().toISOString();
  return {
    id: String(inbox.id || `inbox_${crypto.createHash('sha256').update(address).digest('hex').slice(0, 16)}`),
    address,
    localPart: String(inbox.localPart || address.split('@')[0]),
    domain: String(inbox.domain || address.split('@')[1]),
    label: inbox.label ? String(inbox.label) : null,
    agentWallet: inbox.agentWallet ? String(inbox.agentWallet) : null,
    metadata: inbox.metadata && typeof inbox.metadata === 'object' ? inbox.metadata : {},
    createdAt: inbox.createdAt || now,
    updatedAt: now,
  };
}

function normalizeMessage(message) {
  const now = new Date().toISOString();
  const recipient = normalizeEmail(message.recipient || message.to || message.address);
  if (!recipient) throw new Error('valid message recipient required');
  const rawSender = String(message.sender || message.from || 'unknown');
  const sender = normalizeEmail(rawSender) || rawSender.replace(/[\r\n]/g, ' ').trim().slice(0, 320) || 'unknown';
  const seed = String(message.id || message.messageId || `${recipient}:${sender}:${message.subject || ''}:${message.timestamp || now}`);
  return {
    id: String(message.id || `msg_${crypto.createHash('sha256').update(seed).digest('hex').slice(0, 24)}`),
    provider: String(message.provider || 'mailgun'),
    recipient,
    sender,
    subject: String(message.subject || ''),
    text: message.text ? String(message.text) : '',
    html: message.html ? String(message.html) : '',
    strippedText: message.strippedText ? String(message.strippedText) : '',
    messageId: message.messageId ? String(message.messageId) : null,
    inReplyTo: message.inReplyTo ? String(message.inReplyTo) : null,
    references: message.references ? String(message.references) : null,
    attachments: Array.isArray(message.attachments) ? message.attachments : [],
    raw: message.raw && typeof message.raw === 'object' ? message.raw : {},
    receivedAt: message.receivedAt || now,
    storedAt: now,
  };
}

async function saveInbox(inbox) {
  const record = normalizeInbox(inbox);
  const info = backendInfo();
  if (info.backend === 'upstash_redis_rest') {
    await redisPipeline([
      ['SET', key(`inbox:${record.address}`), JSON.stringify(record)],
      ['LPUSH', key('inboxes'), key(`inbox:${record.address}`)],
      ['LTRIM', key('inboxes'), 0, MAX_INBOXES - 1],
    ]);
    return { stored: true, ...info, inbox: record };
  }
  if (info.backend === 'file_json') {
    const file = readFileStore();
    file.inboxes = [record, ...file.inboxes.filter((item) => item.address !== record.address)].slice(0, MAX_INBOXES);
    writeFileStore(file);
    return { stored: true, ...info, file: STORE_FILE, inbox: record };
  }
  memory.inboxes = [record, ...memory.inboxes.filter((item) => item.address !== record.address)].slice(0, MAX_INBOXES);
  return { stored: true, ...info, inbox: record };
}

function inboxMatches(inbox, { address, agentWallet } = {}) {
  const normalizedAddress = normalizeEmail(address);
  const wallet = agentWallet ? String(agentWallet).trim().toLowerCase() : null;
  if (normalizedAddress && inbox.address !== normalizedAddress) return false;
  if (wallet && String(inbox.agentWallet || '').trim().toLowerCase() !== wallet) return false;
  return true;
}

async function getInbox(address) {
  const normalized = normalizeEmail(address);
  if (!normalized) return null;
  const info = backendInfo();
  if (info.backend === 'upstash_redis_rest') {
    const raw = await redisCommand(['GET', key(`inbox:${normalized}`)]);
    if (!raw) return null;
    try { return JSON.parse(raw); } catch { return null; }
  }
  const rows = info.backend === 'file_json' ? readFileStore().inboxes : memory.inboxes;
  return rows.find((inbox) => inbox.address === normalized) || null;
}

async function listInboxes({ limit = 100, address, agentWallet } = {}) {
  const size = Math.min(Number(limit) || 100, MAX_INBOXES);
  const info = backendInfo();
  if (info.backend === 'upstash_redis_rest') {
    const refs = await redisCommand(['LRANGE', key('inboxes'), 0, size - 1]);
    const uniqueRefs = Array.from(new Set(Array.isArray(refs) ? refs : []));
    if (!uniqueRefs.length) return [];
    const rows = await redisPipeline(uniqueRefs.map((ref) => ['GET', ref]));
    return (rows || []).map((row) => row?.result).filter(Boolean).map((raw) => { try { return JSON.parse(raw); } catch { return null; } }).filter(Boolean).filter((inbox) => inboxMatches(inbox, { address, agentWallet })).slice(0, size);
  }
  const rows = info.backend === 'file_json' ? readFileStore().inboxes : memory.inboxes;
  return rows.filter((inbox) => inboxMatches(inbox, { address, agentWallet })).slice(0, size);
}

async function saveMessage(message) {
  const record = normalizeMessage(message);
  const info = backendInfo();
  if (info.backend === 'upstash_redis_rest') {
    const msgKey = key(`message:${record.id}`);
    const recipientKey = record.recipient ? key(`messages:${record.recipient}`) : key('messages:unknown');
    await redisPipeline([
      ['SET', msgKey, JSON.stringify(record)],
      ['LPUSH', key('messages'), msgKey],
      ['LTRIM', key('messages'), 0, MAX_MESSAGES - 1],
      ['LPUSH', recipientKey, msgKey],
      ['LTRIM', recipientKey, 0, 999],
    ]);
    return { stored: true, ...info, message: record };
  }
  if (info.backend === 'file_json') {
    const file = readFileStore();
    file.messages = [record, ...file.messages.filter((item) => item.id !== record.id)].slice(0, MAX_MESSAGES);
    writeFileStore(file);
    return { stored: true, ...info, file: STORE_FILE, message: record };
  }
  memory.messages = [record, ...memory.messages.filter((item) => item.id !== record.id)].slice(0, MAX_MESSAGES);
  return { stored: true, ...info, message: record };
}

async function getMessage(id) {
  const messageId = String(id || '').trim();
  if (!messageId) return null;
  const info = backendInfo();
  if (info.backend === 'upstash_redis_rest') {
    const raw = await redisCommand(['GET', key(`message:${messageId}`)]);
    if (!raw) return null;
    try { return JSON.parse(raw); } catch { return null; }
  }
  const rows = info.backend === 'file_json' ? readFileStore().messages : memory.messages;
  return rows.find((msg) => msg.id === messageId || msg.messageId === messageId) || null;
}

async function listMessages({ address, limit = 20 } = {}) {
  const normalized = normalizeEmail(address);
  const size = Math.min(Number(limit) || 20, 100);
  const info = backendInfo();
  if (info.backend === 'upstash_redis_rest') {
    const listKey = normalized ? key(`messages:${normalized}`) : key('messages');
    const refs = await redisCommand(['LRANGE', listKey, 0, size - 1]);
    const uniqueRefs = Array.from(new Set(Array.isArray(refs) ? refs : []));
    if (!uniqueRefs.length) return [];
    const rows = await redisPipeline(uniqueRefs.map((ref) => ['GET', ref]));
    return (rows || []).map((row) => row?.result).filter(Boolean).map((raw) => { try { return JSON.parse(raw); } catch { return null; } }).filter(Boolean);
  }
  const rows = info.backend === 'file_json' ? readFileStore().messages : memory.messages;
  return (normalized ? rows.filter((msg) => msg.recipient === normalized) : rows).slice(0, size);
}

function messageSearchMatch(msg, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return true;
  return [msg.subject, msg.sender, msg.recipient, msg.text, msg.strippedText, msg.html]
    .filter(Boolean)
    .some((value) => String(value).toLowerCase().includes(q));
}

async function searchMessages({ address, query, limit = 20 } = {}) {
  const normalized = normalizeEmail(address);
  const rows = await listMessages({ address: normalized, limit: MAX_MESSAGES });
  return rows.filter((msg) => messageSearchMatch(msg, query)).slice(0, Math.min(Number(limit) || 20, 100));
}

function threadKey(msg) {
  const refs = String(msg.references || msg.inReplyTo || msg.messageId || '').trim();
  if (refs) return refs.split(/\s+/)[0].replace(/[<>]/g, '');
  return crypto.createHash('sha256').update(String(msg.subject || '').replace(/^(re|fw):\s*/i, '').toLowerCase()).digest('hex').slice(0, 16);
}

async function listThreads({ address, limit = 20 } = {}) {
  const rows = await listMessages({ address, limit: MAX_MESSAGES });
  const map = new Map();
  for (const msg of rows) {
    const id = threadKey(msg);
    const existing = map.get(id) || { id, subject: msg.subject || '', participants: new Set(), count: 0, latestAt: msg.receivedAt || msg.storedAt, latestMessageId: msg.id };
    existing.count += 1;
    if (msg.sender) existing.participants.add(msg.sender);
    if (msg.recipient) existing.participants.add(msg.recipient);
    const ts = msg.receivedAt || msg.storedAt;
    if (String(ts || '') > String(existing.latestAt || '')) {
      existing.latestAt = ts;
      existing.latestMessageId = msg.id;
      existing.subject = msg.subject || existing.subject;
    }
    map.set(id, existing);
  }
  return Array.from(map.values())
    .sort((a, b) => String(b.latestAt || '').localeCompare(String(a.latestAt || '')))
    .slice(0, Math.min(Number(limit) || 20, 100))
    .map((thread) => ({ ...thread, participants: Array.from(thread.participants).slice(0, 20) }));
}

module.exports = { backendInfo, saveInbox, getInbox, listInboxes, saveMessage, getMessage, listMessages, searchMessages, listThreads, normalizeEmail };
