#!/usr/bin/env node
const fs = require('fs');
const envFile = process.argv[2] || '.env.prod-query';
const users = process.argv.slice(3);
if (!users.length) {
  console.error('Usage: node scripts/aim-backfill-wallets.js .env.prod-query darksol echo');
  process.exit(1);
}
const env = {};
for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
  if (!m) continue;
  let v = m[2].trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
  env[m[1]] = v.replace(/\\n/g, '\n').replace(/\\r/g, '\r').trim();
}
const secret = env.AIM_TRUSTED_SECRET || env.AGENTEMAIL_TRUSTED_SECRET || env.ORACLE_TRUSTED_CLIENT_SECRET;
if (!secret) throw new Error('missing trusted secret in env file');
(async () => {
  const rows = [];
  for (const username of users) {
    const res = await fetch('https://acp.darksol.net/api/cards/aim-wallet', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-aim-trusted-secret': secret },
      body: JSON.stringify({ username, provision: true }),
    });
    const data = await res.json().catch(() => ({}));
    const w = data.wallet || {};
    rows.push({
      username,
      httpStatus: res.status,
      success: data.success,
      wallet: {
        status: w.status,
        provider: w.provider,
        endpoint: w.endpoint,
        evmAddress: Boolean(w.evmAddress),
        addressMasked: w.addressMasked,
        solAddress: Boolean(w.solAddress),
        bankrWalletId: Boolean(w.bankrWalletId),
        reason: w.reason || data.error,
        message: w.message || data.message,
      },
    });
  }
  console.log(JSON.stringify(rows, null, 2));
})().catch((err) => { console.error(JSON.stringify({ ok: false, error: err.message }, null, 2)); process.exit(1); });
