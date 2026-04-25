const fs = require('fs');
const path = require('path');
function walk(d) {
  for (const f of fs.readdirSync(d)) {
    const p = path.join(d, f);
    const st = fs.statSync(p);
    if (st.isDirectory()) walk(p);
    else if (p.endsWith('.js')) {
      const s = fs.readFileSync(p, 'utf8');
      const imports = [...s.matchAll(/(?:require\(['"]([^'"]+)|from ['"]([^'"]+))/g)].map(m => m[1] || m[2]);
      console.log('\n' + p);
      for (const x of imports) console.log('  ' + x);
    }
  }
}
walk('api');
