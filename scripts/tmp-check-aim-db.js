const fs = require('fs');
const { Client } = require('pg');

function parseEnvFile(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v.replace(/\\r|\\n/g, '').trim();
  }
  return out;
}

(async () => {
  const env = parseEnvFile('C:/Users/favcr/.openclaw/workspace/darksol-acp/.env.vercel.prod');
  const urls = [
    ['DATABASE_URL', env.DATABASE_URL],
    ['DATABASE_URL_DIRECT', env.DATABASE_URL_DIRECT],
  ];
  for (const [label, connectionString] of urls) {
    if (!connectionString) {
      console.log(JSON.stringify({ label, ok: false, error: 'missing' }));
      continue;
    }
    const client = new Client({ connectionString, statement_timeout: 10000 });
    try {
      await client.connect();
      const r = await client.query('select current_user as u, current_database() as d');
      console.log(JSON.stringify({ label, ok: true, user: r.rows[0].u, db: r.rows[0].d }));
    } catch (err) {
      console.log(JSON.stringify({ label, ok: false, error: String(err.message || err) }));
    } finally {
      try { await client.end(); } catch {}
    }
  }
})();
