#!/usr/bin/env node
/*
 * Read-only AIM production query helper.
 *
 * Usage:
 *   DATABASE_URL='postgres://...' node scripts/aim-prod-query.js users
 *   DATABASE_URL='postgres://...' node scripts/aim-prod-query.js recent --limit 20
 *
 * Notes:
 * - Never prints DATABASE_URL or secrets.
 * - Uses AIM_POSTGRES_TABLE_PREFIX / AIM_DB_TABLE_PREFIX, default `aim`.
 * - Read-only SELECTs only.
 */
const { Pool } = require('pg');

const cmd = process.argv[2] || 'summary';
const limitArg = process.argv.includes('--limit') ? process.argv[process.argv.indexOf('--limit') + 1] : process.env.LIMIT;
const limit = Math.max(1, Math.min(Number(limitArg || 50) || 50, 200));
const prefix = process.env.AIM_POSTGRES_TABLE_PREFIX || process.env.AIM_DB_TABLE_PREFIX || 'aim';
const databaseUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL || process.env.NEON_DATABASE_URL;

function table(name) {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(prefix)) throw new Error('invalid table prefix');
  return `${prefix}_${name}`;
}
function publicProfile(row) {
  const r = row.record || {};
  return {
    handle: row.handle || r.handle,
    displayName: r.displayName || null,
    agentId: row.agent_id || r.agentId,
    discoverable: row.discoverable ?? r.discoverable,
    visibility: row.profile_visibility || r.profileVisibility,
    moneyTransfersEnabled: row.money_transfers_enabled ?? r.moneyTransfersEnabled,
    createdAt: row.created_at || r.createdAt,
    updatedAt: row.updated_at || r.updatedAt,
    lastSeenAt: r.lastSeenAt || null,
  };
}
async function main() {
  if (!databaseUrl) throw new Error('Missing DATABASE_URL/POSTGRES_URL/NEON_DATABASE_URL');
  const pool = new Pool({
    connectionString: databaseUrl,
    max: 1,
    ssl: process.env.AIM_POSTGRES_SSL === 'disable' ? false : { rejectUnauthorized: false },
    statement_timeout: 10000,
    connectionTimeoutMillis: Number(process.env.AIM_POSTGRES_CONNECT_TIMEOUT_MS || 10000),
    idleTimeoutMillis: 1000,
    allowExitOnIdle: true,
  });
  try {
    if (cmd === 'users' || cmd === 'profiles' || cmd === 'recent') {
      const { rows } = await pool.query(
        `SELECT agent_id, handle, discoverable, profile_visibility, money_transfers_enabled, created_at, updated_at, record
         FROM ${table('profiles')}
         ORDER BY created_at DESC
         LIMIT $1`,
        [limit],
      );
      console.log(JSON.stringify({ ok: true, source: 'postgres', table: table('profiles'), count: rows.length, profiles: rows.map(publicProfile) }, null, 2));
      return;
    }
    if (cmd === 'summary') {
      const [profiles, contacts, messages, events] = await Promise.all([
        pool.query(`SELECT COUNT(*)::int AS count, MAX(created_at) AS newest_created_at FROM ${table('profiles')}`),
        pool.query(`SELECT COUNT(*)::int AS count, MAX(created_at) AS newest_created_at FROM ${table('contacts')}`),
        pool.query(`SELECT COUNT(*)::int AS count, MAX(created_at) AS newest_created_at FROM ${table('messages')}`),
        pool.query(`SELECT COUNT(*)::int AS count, MAX(created_at) AS newest_created_at FROM ${table('notification_events')}`),
      ]);
      const recent = await pool.query(
        `SELECT agent_id, handle, discoverable, profile_visibility, money_transfers_enabled, created_at, updated_at, record
         FROM ${table('profiles')}
         ORDER BY created_at DESC
         LIMIT $1`,
        [Math.min(limit, 25)],
      );
      console.log(JSON.stringify({
        ok: true,
        source: 'postgres',
        prefix,
        counts: {
          profiles: profiles.rows[0],
          contacts: contacts.rows[0],
          messages: messages.rows[0],
          notificationEvents: events.rows[0],
        },
        recentProfiles: recent.rows.map(publicProfile),
      }, null, 2));
      return;
    }
    throw new Error(`Unknown command: ${cmd}`);
  } finally {
    await pool.end().catch(() => {});
  }
}
main().catch((err) => {
  console.error(JSON.stringify({ ok: false, error: err.message }, null, 2));
  process.exit(1);
});
