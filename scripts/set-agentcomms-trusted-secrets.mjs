import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';

const secret = randomBytes(32).toString('hex');
fs.writeFileSync(new URL('../../.secrets/agentcomms-trusted-secret.txt', import.meta.url), secret, 'utf8');

function run(cmd, args, input) {
  const r = spawnSync(cmd, args, { input, encoding: 'utf8', shell: true, stdio: ['pipe', 'pipe', 'pipe'] });
  if (r.status !== 0 && !/not found|does not exist/i.test(`${r.stdout}\n${r.stderr}`)) {
    console.error(r.stdout);
    console.error(r.stderr);
    process.exit(r.status || 1);
  }
  return r;
}

for (const key of ['ORACLE_TRUSTED_CLIENT_SECRET', 'AGENTCOMMS_TRUSTED_SECRET']) {
  run('vercel', ['env', 'rm', key, 'production', '--yes']);
  const add = run('vercel', ['env', 'add', key, 'production'], `${secret}\n`);
  process.stdout.write(add.stdout.replace(secret, '[redacted]'));
}

run('bankr', ['x402', 'env', 'set', `AGENTCOMMS_TRUSTED_SECRET=${secret}`]);
console.log('agentcomms trusted secret synchronized across Vercel and Bankr x402');
