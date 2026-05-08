#!/usr/bin/env node
const fs = require('fs');
const cp = require('child_process');
const envFile = process.argv[2] || '.env.prod-query';
const args = process.argv.slice(3);
const envText = fs.readFileSync(envFile, 'utf8');
const env = { ...process.env };
for (const line of envText.split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
  if (!m) continue;
  let v = m[2].trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
  env[m[1]] = v.replace(/\\n/g, '\n').replace(/\\r/g, '\r').trim();
}
const res = cp.spawnSync(process.execPath, ['scripts/aim-prod-query.js', ...(args.length ? args : ['summary', '--limit', '100'])], { env, encoding: 'utf8' });
const redact = (s = '') => s
  .replace(/postgres(?:ql)?:\/\/[^\s"']+/g, 'postgres://[REDACTED]')
  .replace(/aim_agent_[a-f0-9]+/g, 'aim_agent_[id]');
process.stdout.write(redact(res.stdout));
process.stderr.write(redact(res.stderr));
process.exit(res.status || 0);
