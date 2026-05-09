#!/usr/bin/env node
const { parseArgs, configureEnv, redisLrange, redisGet, redisGetManyJson, pgPool, table, withPgRetry } = require('./aim-ops-common.cjs');

function setPostgresPrimaryEnv() {
  process.env.AIM_STORE = 'postgres';
  process.env.AIM_STORE_PRIMARY = 'postgres';
  process.env.AIM_STORE_SECONDARY = 'upstash';
  process.env.AIM_AUTH_STORE = 'postgres';
  process.env.AIM_AUTH_STORE_PRIMARY = 'postgres';
  process.env.AIM_AUTH_STORE_SECONDARY = 'upstash';
}

function uniqueBy(items, keyOf) {
  const map = new Map();
  for (const item of items || []) {
    if (!item) continue;
    map.set(String(keyOf(item)), item);
  }
  return [...map.values()];
}

async function loadProfiles() {
  const refs = Array.from(new Set(await redisLrange('aim:profiles', 0, 4999)));
  return uniqueBy(await redisGetManyJson(refs), (row) => row.agentId);
}

async function loadUsers() {
  const refs = Array.from(new Set(await redisLrange('aim-auth:users', 0, 9999)));
  return uniqueBy(await redisGetManyJson(refs), (row) => row.id);
}

async function loadSessionsForUser(userId) {
  const refs = Array.from(new Set(await redisLrange(`aim-auth:sessions:${userId}`, 0, 50)));
  return uniqueBy(await redisGetManyJson(refs), (row) => row.token);
}

async function upsertProfile(pool, record) {
  await withPgRetry(() => pool.query(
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
    [record.agentId, record.handle || null, record.wallet || null, Boolean(record.discoverable), record.profileVisibility || 'contacts', Boolean(record.moneyTransfersEnabled), record.createdAt, record.updatedAt, JSON.stringify(record)],
  ));
}

async function upsertPresence(pool, agentId, record) {
  await withPgRetry(() => pool.query(
    `INSERT INTO ${table('presence')} (agent_id, status, updated_at, record)
     VALUES ($1,$2,$3,$4::jsonb)
     ON CONFLICT (agent_id) DO UPDATE SET
       status = EXCLUDED.status,
       updated_at = EXCLUDED.updated_at,
       record = EXCLUDED.record`,
    [agentId, record.status || 'offline', record.updatedAt, JSON.stringify(record)],
  ));
}

async function upsertNotificationSettings(pool, agentId, record) {
  await withPgRetry(() => pool.query(
    `INSERT INTO ${table('notification_settings')} (agent_id, enabled, delivery_mode, updated_at, record)
     VALUES ($1,$2,$3,$4,$5::jsonb)
     ON CONFLICT (agent_id) DO UPDATE SET
       enabled = EXCLUDED.enabled,
       delivery_mode = EXCLUDED.delivery_mode,
       updated_at = EXCLUDED.updated_at,
       record = EXCLUDED.record`,
    [agentId, Boolean(record.enabled), record.deliveryMode || 'push_first_cursor_backup', record.updatedAt, JSON.stringify(record)],
  ));
}

async function upsertNotificationEvent(pool, record) {
  await withPgRetry(() => pool.query(
    `INSERT INTO ${table('notification_events')} (id, agent_id, type, created_at, updated_at, record)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb)
     ON CONFLICT (id) DO UPDATE SET
       agent_id = EXCLUDED.agent_id,
       type = EXCLUDED.type,
       created_at = EXCLUDED.created_at,
       updated_at = EXCLUDED.updated_at,
       record = EXCLUDED.record`,
    [record.id, record.agentId, record.type, record.createdAt, record.updatedAt, JSON.stringify(record)],
  ));
}

async function upsertContact(pool, record) {
  await withPgRetry(() => pool.query(
    `INSERT INTO ${table('contacts')} (id, requester_agent_id, recipient_agent_id, agents, status, subject, created_at, updated_at, record)
     VALUES ($1,$2,$3,$4::text[],$5,$6,$7,$8,$9::jsonb)
     ON CONFLICT (id) DO UPDATE SET
       requester_agent_id = EXCLUDED.requester_agent_id,
       recipient_agent_id = EXCLUDED.recipient_agent_id,
       agents = EXCLUDED.agents,
       status = EXCLUDED.status,
       subject = EXCLUDED.subject,
       created_at = EXCLUDED.created_at,
       updated_at = EXCLUDED.updated_at,
       record = EXCLUDED.record`,
    [record.id, record.requesterAgentId, record.recipientAgentId, record.agents || [], record.status, record.subject || null, record.createdAt, record.updatedAt, JSON.stringify(record)],
  ));
}

async function upsertConversation(pool, record) {
  await withPgRetry(() => pool.query(
    `INSERT INTO ${table('conversations')} (id, agent_ids, kind, created_at, updated_at, last_message_at, record)
     VALUES ($1,$2::text[],$3,$4,$5,$6,$7::jsonb)
     ON CONFLICT (id) DO UPDATE SET
       agent_ids = EXCLUDED.agent_ids,
       kind = EXCLUDED.kind,
       created_at = EXCLUDED.created_at,
       updated_at = EXCLUDED.updated_at,
       last_message_at = EXCLUDED.last_message_at,
       record = EXCLUDED.record`,
    [record.id, record.agentIds || [], record.kind || ((record.agentIds || []).length === 2 ? 'direct' : 'group'), record.createdAt, record.updatedAt, record.lastMessageAt || null, JSON.stringify(record)],
  ));
}

async function upsertMessage(pool, record) {
  await withPgRetry(() => pool.query(
    `INSERT INTO ${table('messages')} (id, conversation_id, from_agent_id, to_agent_ids, type, created_at, body, record)
     VALUES ($1,$2,$3,$4::text[],$5,$6,$7,$8::jsonb)
     ON CONFLICT (id) DO UPDATE SET
       conversation_id = EXCLUDED.conversation_id,
       from_agent_id = EXCLUDED.from_agent_id,
       to_agent_ids = EXCLUDED.to_agent_ids,
       type = EXCLUDED.type,
       created_at = EXCLUDED.created_at,
       body = EXCLUDED.body,
       record = EXCLUDED.record`,
    [record.id, record.conversationId, record.fromAgentId, record.toAgentIds || [], record.type || 'text', record.createdAt, record.body || '', JSON.stringify(record)],
  ));
}

async function upsertReadState(pool, record) {
  await withPgRetry(() => pool.query(
    `INSERT INTO ${table('read_states')} (agent_id, conversation_id, last_read_at, updated_at, record)
     VALUES ($1,$2,$3,$4,$5::jsonb)
     ON CONFLICT (agent_id, conversation_id) DO UPDATE SET
       last_read_at = EXCLUDED.last_read_at,
       updated_at = EXCLUDED.updated_at,
       record = EXCLUDED.record`,
    [record.agentId, record.conversationId, record.lastReadAt, record.updatedAt, JSON.stringify(record)],
  ));
}

async function upsertPayment(pool, record) {
  await withPgRetry(() => pool.query(
    `INSERT INTO ${table('payments')} (id, from_agent_id, to_agent_id, status, created_at, updated_at, expires_at, record)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)
     ON CONFLICT (id) DO UPDATE SET
       from_agent_id = EXCLUDED.from_agent_id,
       to_agent_id = EXCLUDED.to_agent_id,
       status = EXCLUDED.status,
       created_at = EXCLUDED.created_at,
       updated_at = EXCLUDED.updated_at,
       expires_at = EXCLUDED.expires_at,
       record = EXCLUDED.record`,
    [record.id, record.fromAgentId, record.toAgentId, record.status || 'pending', record.createdAt, record.updatedAt, record.expiresAt || null, JSON.stringify(record)],
  ));
}

async function upsertAuthUser(pool, record) {
  await withPgRetry(() => pool.query(
    `INSERT INTO ${table('auth_users')} (id, username, agent_id, created_at, updated_at, record)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb)
     ON CONFLICT (id) DO UPDATE SET
       username = EXCLUDED.username,
       agent_id = EXCLUDED.agent_id,
       created_at = EXCLUDED.created_at,
       updated_at = EXCLUDED.updated_at,
       record = EXCLUDED.record`,
    [record.id, record.username, record.agentId, record.createdAt, record.updatedAt, JSON.stringify(record)],
  ));
}

async function upsertAuthSession(pool, record) {
  await withPgRetry(() => pool.query(
    `INSERT INTO ${table('auth_sessions')} (token, user_id, agent_id, created_at, expires_at, record)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb)
     ON CONFLICT (token) DO UPDATE SET
       user_id = EXCLUDED.user_id,
       agent_id = EXCLUDED.agent_id,
       created_at = EXCLUDED.created_at,
       expires_at = EXCLUDED.expires_at,
       record = EXCLUDED.record`,
    [record.token, record.userId, record.agentId, record.createdAt, record.expiresAt, JSON.stringify(record)],
  ));
}

async function backfillData(pool) {
  const profiles = await loadProfiles();
  const summary = {
    profiles: 0,
    presence: 0,
    notificationSettings: 0,
    notificationEvents: 0,
    contacts: 0,
    conversations: 0,
    messages: 0,
    readStates: 0,
    payments: 0,
    authUsers: 0,
    authSessions: 0,
  };

  const seenContacts = new Set();
  const seenConversations = new Set();
  const seenMessages = new Set();
  const seenEvents = new Set();
  const seenPayments = new Set();
  const seenReadStates = new Set();

  for (const profile of profiles) {
    await upsertProfile(pool, profile);
    summary.profiles += 1;

    const presence = await redisGet(`aim:presence:${profile.agentId}`);
    if (presence) {
      await upsertPresence(pool, profile.agentId, JSON.parse(presence));
      summary.presence += 1;
    }

    const notify = await redisGet(`aim:notify:${profile.agentId}`);
    if (notify) {
      await upsertNotificationSettings(pool, profile.agentId, JSON.parse(notify));
      summary.notificationSettings += 1;
    }

    const eventRefs = Array.from(new Set(await redisLrange(`aim:events:${profile.agentId}`, 0, 999)));
    for (const event of await redisGetManyJson(eventRefs)) {
      if (!event?.id || seenEvents.has(event.id)) continue;
      seenEvents.add(event.id);
      await upsertNotificationEvent(pool, event);
      summary.notificationEvents += 1;
    }

    const contactRefs = Array.from(new Set(await redisLrange(`aim:contacts:${profile.agentId}`, 0, 999)));
    for (const contact of await redisGetManyJson(contactRefs)) {
      if (!contact?.id || seenContacts.has(contact.id)) continue;
      seenContacts.add(contact.id);
      await upsertContact(pool, contact);
      summary.contacts += 1;
    }

    const convoRefs = Array.from(new Set(await redisLrange(`aim:conversations:${profile.agentId}`, 0, 999)));
    const conversations = uniqueBy(await redisGetManyJson(convoRefs), (row) => row.id);
    for (const conversation of conversations) {
      if (conversation?.id && !seenConversations.has(conversation.id)) {
        seenConversations.add(conversation.id);
        await upsertConversation(pool, conversation);
        summary.conversations += 1;
      }

      const messageRefs = Array.from(new Set(await redisLrange(`aim:messages:${conversation.id}`, 0, 999)));
      const messages = uniqueBy(await redisGetManyJson(messageRefs), (row) => row.id).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
      for (const message of messages) {
        if (!message?.id || seenMessages.has(message.id)) continue;
        seenMessages.add(message.id);
        await upsertMessage(pool, message);
        summary.messages += 1;
      }

      const readRaw = await redisGet(`aim:read:${profile.agentId}:${conversation.id}`);
      if (readRaw) {
        const read = JSON.parse(readRaw);
        const key = `${read.agentId}:${read.conversationId}`;
        if (!seenReadStates.has(key)) {
          seenReadStates.add(key);
          await upsertReadState(pool, read);
          summary.readStates += 1;
        }
      }
    }

    const paymentRefs = Array.from(new Set(await redisLrange(`aim:payments:${profile.agentId}`, 0, 999)));
    for (const payment of await redisGetManyJson(paymentRefs)) {
      if (!payment?.id || seenPayments.has(payment.id)) continue;
      seenPayments.add(payment.id);
      await upsertPayment(pool, payment);
      summary.payments += 1;
    }
  }

  const authUsers = await loadUsers();
  for (const user of authUsers) {
    await upsertAuthUser(pool, user);
    summary.authUsers += 1;
    const sessions = await loadSessionsForUser(user.id);
    for (const session of sessions) {
      await upsertAuthSession(pool, session);
      summary.authSessions += 1;
    }
  }

  return { summary, profiles: profiles.length, authUsers: authUsers.length };
}

async function compareCounts(pool) {
  const tables = ['profiles', 'contacts', 'conversations', 'messages', 'payments', 'presence', 'notification_settings', 'notification_events', 'read_states', 'auth_users', 'auth_sessions'];
  const counts = {};
  for (const name of tables) {
    const { rows } = await withPgRetry(() => pool.query(`SELECT COUNT(*)::int AS count FROM ${table(name)}`));
    counts[name] = rows[0].count;
  }
  return counts;
}

async function main() {
  const args = parseArgs();
  configureEnv(args);
  setPostgresPrimaryEnv();
  const pool = pgPool();
  try {
    const before = await compareCounts(pool);
    const result = await backfillData(pool);
    const after = await compareCounts(pool);
    console.log(JSON.stringify({ ok: true, mode: 'postgres_primary_upstash_mirror', before, after, ...result }, null, 2));
  } finally {
    await pool.end().catch(() => {});
  }
}

main().catch((error) => {
  console.error(JSON.stringify({ ok: false, error: error.message, stack: error.stack }, null, 2));
  process.exit(1);
});
