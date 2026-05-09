#!/usr/bin/env node
const {
  parseArgs,
  configureEnv,
  pgPool,
  table,
  stable,
  redisLrange,
  redisGetManyJson,
  redisGetJson,
  summarizeRecord,
  withPgRetry,
} = require('./aim-ops-common.cjs');

const {
  getProfile,
  listContacts,
  listMessages,
  listConversations,
  listNotificationEvents,
  getNotificationSettings,
  getPresence,
  listPayments,
  getReadState,
} = require('../lib/aim-store');
const { authFromReq } = require('../lib/aim-auth');

function setMirrorEnv() {
  process.env.AIM_STORE = 'upstash';
  process.env.AIM_STORE_PRIMARY = 'upstash';
  process.env.AIM_STORE_SECONDARY = 'postgres';
  process.env.AIM_AUTH_STORE = 'upstash';
  process.env.AIM_AUTH_STORE_PRIMARY = 'upstash';
  process.env.AIM_AUTH_STORE_SECONDARY = 'postgres';
}

async function postgresJsonMap(pool, sql, params = [], keyOf = (row) => row.id) {
  const { rows } = await withPgRetry(() => pool.query(sql, params));
  const map = new Map();
  for (const row of rows) {
    const record = row.record || null;
    map.set(String(keyOf(row, record)), record);
  }
  return map;
}

async function loadRedisProfiles() {
  const refs = Array.from(new Set(await redisLrange('aim:profiles', 0, 4999)));
  const rows = await redisGetManyJson(refs);
  return new Map(rows.map((row) => [String(row.agentId), row]));
}

async function loadRedisAuthUsers() {
  const refs = Array.from(new Set(await redisLrange('aim-auth:users', 0, 9999)));
  const rows = await redisGetManyJson(refs);
  return new Map(rows.map((row) => [String(row.id), row]));
}

async function loadRedisUserSessions(userId) {
  if (!userId) return [];
  const refs = Array.from(new Set(await redisLrange(`aim-auth:sessions:${userId}`, 0, 20)));
  return (await redisGetManyJson(refs)).filter(Boolean);
}

async function loadRedisAuthSessions() {
  const users = await loadRedisAuthUsers();
  const tokenMap = new Map();
  for (const user of users.values()) {
    const refs = Array.from(new Set(await redisLrange(`aim-auth:sessions:${user.id}`, 0, 20)));
    const sessions = await redisGetManyJson(refs);
    for (const session of sessions) tokenMap.set(String(session.token), session);
  }
  return tokenMap;
}

async function loadRedisContacts(agentId) {
  const refs = Array.from(new Set(await redisLrange(`aim:contacts:${agentId}`, 0, 999)));
  const rows = await redisGetManyJson(refs);
  return new Map(rows.map((row) => [String(row.id), row]));
}

async function loadRedisConversations(agentId) {
  const refs = Array.from(new Set(await redisLrange(`aim:conversations:${agentId}`, 0, 999)));
  const rows = await redisGetManyJson(refs);
  return new Map(rows.map((row) => [String(row.id), row]));
}

async function loadRedisMessages(conversationId) {
  const refs = Array.from(new Set(await redisLrange(`aim:messages:${conversationId}`, 0, 999)));
  const rows = await redisGetManyJson(refs);
  return new Map(rows.map((row) => [String(row.id), row]));
}

async function loadRedisEvents(agentId) {
  const refs = Array.from(new Set(await redisLrange(`aim:events:${agentId}`, 0, 999)));
  const rows = await redisGetManyJson(refs);
  return new Map(rows.map((row) => [String(row.id), row]));
}

async function compareMaps(name, left, right, { ignoreKeys = [] } = {}) {
  const ignored = new Set(ignoreKeys);
  const leftKeys = new Set(left.keys());
  const rightKeys = new Set(right.keys());
  const missingInPostgres = [...leftKeys].filter((key) => !rightKeys.has(key) && !ignored.has(key));
  const missingInRedis = [...rightKeys].filter((key) => !leftKeys.has(key) && !ignored.has(key));
  const mismatches = [];
  for (const key of [...leftKeys].filter((id) => rightKeys.has(id) && !ignored.has(id))) {
    const a = stable(left.get(key));
    const b = stable(right.get(key));
    if (a !== b) mismatches.push({ key, redis: summarizeRecord(left.get(key)), postgres: summarizeRecord(right.get(key)) });
  }
  return {
    name,
    ok: !missingInPostgres.length && !missingInRedis.length && !mismatches.length,
    redisCount: left.size,
    postgresCount: right.size,
    missingInPostgres: missingInPostgres.slice(0, 20),
    missingInRedis: missingInRedis.slice(0, 20),
    mismatches: mismatches.slice(0, 20),
  };
}

async function main() {
  const args = parseArgs();
  configureEnv(args);
  setMirrorEnv();
  const agentId = args.agentId || args.agent || 'aim_agent_3b6a7f96d8a93295e68a';
  const username = args.username || 'darksol';
  const pool = pgPool();

  try {
    const redisProfiles = await loadRedisProfiles();
    const pgProfiles = await postgresJsonMap(pool, `SELECT agent_id, record FROM ${table('profiles')}`, [], (row) => row.agent_id);

    const redisAuthUsers = await loadRedisAuthUsers();
    const pgAuthUsers = await postgresJsonMap(pool, `SELECT id, record FROM ${table('auth_users')}`, [], (row) => row.id);

    const redisAuthSessions = await loadRedisAuthSessions();
    const pgAuthSessions = await postgresJsonMap(pool, `SELECT token, record FROM ${table('auth_sessions')} WHERE expires_at > NOW() - interval '35 days'`, [], (row) => row.token);

    const redisContacts = await loadRedisContacts(agentId);
    const pgContacts = postgresJsonMap(pool, `SELECT id, record FROM ${table('contacts')} WHERE $1 = ANY(agents)`, [agentId], (row) => row.id);

    const redisConversations = await loadRedisConversations(agentId);
    const pgConversations = postgresJsonMap(pool, `SELECT id, record FROM ${table('conversations')} WHERE $1 = ANY(agent_ids)`, [agentId], (row) => row.id);

    const redisEvents = await loadRedisEvents(agentId);
    const pgEvents = postgresJsonMap(pool, `SELECT id, record FROM ${table('notification_events')} WHERE agent_id = $1`, [agentId], (row) => row.id);

    const redisNotify = new Map();
    const redisNotifyRecord = await redisGetJson(`aim:notify:${agentId}`);
    if (redisNotifyRecord) redisNotify.set(agentId, redisNotifyRecord);
    const pgNotify = await postgresJsonMap(pool, `SELECT agent_id, record FROM ${table('notification_settings')} WHERE agent_id = $1`, [agentId], (row) => row.agent_id);

    const redisPresence = new Map();
    const redisPresenceRecord = await redisGetJson(`aim:presence:${agentId}`);
    if (redisPresenceRecord) redisPresence.set(agentId, redisPresenceRecord);
    const pgPresence = await postgresJsonMap(pool, `SELECT agent_id, record FROM ${table('presence')} WHERE agent_id = $1`, [agentId], (row) => row.agent_id);

    const redisReadStates = new Map();
    for (const conversationId of redisConversations.keys()) {
      const record = await redisGetJson(`aim:read:${agentId}:${conversationId}`);
      if (record) redisReadStates.set(`${agentId}:${conversationId}`, record);
    }
    const pgReadStates = await postgresJsonMap(pool, `SELECT agent_id, conversation_id, record FROM ${table('read_states')} WHERE agent_id = $1`, [agentId], (row) => `${row.agent_id}:${row.conversation_id}`);

    const redisPayments = new Map();
    const paymentRefs = Array.from(new Set(await redisLrange(`aim:payments:${agentId}`, 0, 999)));
    for (const payment of await redisGetManyJson(paymentRefs)) redisPayments.set(String(payment.id), payment);
    const pgPayments = await postgresJsonMap(pool, `SELECT id, record FROM ${table('payments')} WHERE from_agent_id = $1 OR to_agent_id = $1`, [agentId], (row) => row.id);

    const pgContactsResolved = await pgContacts;
    const pgConversationsResolved = await pgConversations;
    const pgEventsResolved = await pgEvents;

    const redisMessages = new Map();
    const pgMessages = new Map();
    for (const conversationId of redisConversations.keys()) {
      const redisConversationMessages = await loadRedisMessages(conversationId);
      const pgConversationMessages = await postgresJsonMap(pool, `SELECT id, record FROM ${table('messages')} WHERE conversation_id = $1`, [conversationId], (row) => row.id);
      for (const [key, value] of redisConversationMessages.entries()) redisMessages.set(key, value);
      for (const [key, value] of pgConversationMessages.entries()) pgMessages.set(key, value);
    }

    const comparisons = [
      await compareMaps('profiles', redisProfiles, pgProfiles),
      await compareMaps('auth_users', redisAuthUsers, pgAuthUsers),
      await compareMaps('auth_sessions', redisAuthSessions, pgAuthSessions),
      await compareMaps('contacts', redisContacts, pgContactsResolved),
      await compareMaps('conversations', redisConversations, pgConversationsResolved),
      await compareMaps('messages', redisMessages, pgMessages),
      await compareMaps('notification_settings', redisNotify, pgNotify),
      await compareMaps('notification_events', redisEvents, pgEventsResolved),
      await compareMaps('presence', redisPresence, pgPresence),
      await compareMaps('read_states', redisReadStates, pgReadStates),
      await compareMaps('payments', redisPayments, pgPayments),
    ];

    const targetUser = [...redisAuthUsers.values()].find((user) => user.username === username || user.agentId === agentId) || null;
    const targetUserSessions = targetUser ? await loadRedisUserSessions(targetUser.id) : [];
    const sampleSessionToken = targetUserSessions[0]?.token || [...redisAuthSessions.keys()][0] || null;
    const localMirrorChecks = {
      profile: await getProfile({ agentId }),
      presence: await getPresence(agentId),
      contacts: await listContacts(agentId, { limit: 20 }),
      conversations: await listConversations(agentId, { limit: 20 }),
      notifications: await getNotificationSettings(agentId),
      events: await listNotificationEvents(agentId, { limit: 20 }),
      payments: await listPayments(agentId, { limit: 20 }),
      authSession: sampleSessionToken ? await authFromReq({ headers: { authorization: `Bearer ${sampleSessionToken}` }, query: {}, body: {} }) : null,
      authUserCountHint: username,
      sampledAuthUsername: targetUser?.username || null,
    };

    if (localMirrorChecks.conversations[0]?.id) {
      localMirrorChecks.messages = await listMessages({ conversationId: localMirrorChecks.conversations[0].id, limit: 20 });
      localMirrorChecks.readState = await getReadState(agentId, localMirrorChecks.conversations[0].id);
    } else {
      localMirrorChecks.messages = [];
      localMirrorChecks.readState = null;
    }

    const ok = comparisons.every((item) => item.ok);
    console.log(JSON.stringify({
      ok,
      mode: 'upstash_primary_postgres_mirror',
      agentId,
      username,
      comparisons,
      localMirrorChecks: {
        profile: summarizeRecord(localMirrorChecks.profile),
        presence: localMirrorChecks.presence ? { agentId: localMirrorChecks.presence.agentId, status: localMirrorChecks.presence.status, updatedAt: localMirrorChecks.presence.updatedAt } : null,
        contacts: localMirrorChecks.contacts.length,
        conversations: localMirrorChecks.conversations.length,
        messages: localMirrorChecks.messages.length,
        readState: localMirrorChecks.readState,
        notificationsEnabled: Boolean(localMirrorChecks.notifications?.enabled),
        events: localMirrorChecks.events.events.length,
        payments: localMirrorChecks.payments.length,
        authSessionAgentId: localMirrorChecks.authSession?.agentId || null,
        sampledAuthUsername: localMirrorChecks.sampledAuthUsername,
      },
    }, null, 2));
  } finally {
    await pool.end().catch(() => {});
  }
}

main().catch((error) => {
  console.error(JSON.stringify({ ok: false, error: error.message, stack: error.stack }, null, 2));
  process.exit(1);
});
