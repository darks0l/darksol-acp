const fs = require('fs');
const path = require('path');
function walk(d) {
  for (const f of fs.readdirSync(d)) {
    const p = path.join(d, f);
    const st = fs.statSync(p);
    if (st.isDirectory()) walk(p);
    else if (p.endsWith('.js')) {
      let s = fs.readFileSync(p, 'utf8');
      s = s
        .replace(/require\('\.\.\/_transactions'\)/g, "require('../../lib/transactions')")
        .replace(/require\('\.\.\/_webhooks'\)/g, "require('../../lib/webhooks')")
        .replace(/require\('\.\.\/_negotiation'\)/g, "require('../../lib/negotiation')")
        .replace(/require\('\.\.\/_policies'\)/g, "require('../../lib/policies')")
        .replace(/require\('\.\.\/_receipts'\)/g, "require('../../lib/receipts')")
        .replace(/require\('\.\/_lib'\)/g, "require('../../lib/oracle')");
      fs.writeFileSync(p, s);
    }
  }
}
walk('api');
