import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

spawnSync('vercel', ['env', 'pull', '.env.tmp', '--environment=production'], { stdio: 'ignore', shell: true });
try {
  const raw = fs.readFileSync('.env.tmp', 'utf8');
  const env = Object.fromEntries(raw.split(/\r?\n/).filter(Boolean).map((line) => {
    const i = line.indexOf('=');
    let value = i >= 0 ? line.slice(i + 1).trim() : '';
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    return [line.slice(0, i), value];
  }));
  const url = (env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL || env.AIM_REDIS_REST_URL || '').replace(/\/$/, '');
  const token = env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN || env.AIM_REDIS_REST_TOKEN || '';
  const prefix = env.AIM_AUTH_STORE_PREFIX || 'aim-auth';
  if (!url || !token) throw new Error('Redis REST env missing');
  async function redis(cmd) {
    const r = await fetch(`${url}/pipeline`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify([cmd]) });
    const data = await r.json();
    if (!r.ok) throw new Error(JSON.stringify(data));
    return data?.[0]?.result;
  }
  const userId = await redis(['GET', `${prefix}:username:darksol`]);
  const user = JSON.parse(await redis(['GET', `${prefix}:user:${userId}`]));
  const wallet = user.walletProvisioning || {};
  console.log(JSON.stringify({
    username: user.username,
    agentId: user.agentId,
    bankrWalletId: wallet.bankrWalletId,
    evmAddress: wallet.evmAddress,
    status: wallet.status,
    provider: wallet.provider,
    mode: wallet.mode,
    provisionedAt: wallet.provisionedAt,
    updatedAt: user.updatedAt,
    supportedChains: wallet.supportedChains,
    preferredFunding: wallet.preferredFunding,
    endpoint: wallet.endpoint,
  }, null, 2));
} finally {
  fs.rmSync('.env.tmp', { force: true });
}
