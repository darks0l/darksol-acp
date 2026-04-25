const fs = require('fs');
const { ethers } = require('ethers');
const provider = new ethers.JsonRpcProvider('https://mainnet.base.org');
const files = ['.env.production.local', '.env.local', '.env'];
const env = {};
for (const f of files) {
  if (!fs.existsSync(f)) continue;
  for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
}
(async () => {
  for (const k of ['ORACLE_PRIVATE_KEY', 'PRIVATE_KEY']) {
    const v = env[k];
    if (!v || !/^0x[0-9a-fA-F]{64}$/.test(v)) {
      console.log(k, 'not set/valid');
      continue;
    }
    const w = new ethers.Wallet(v);
    const b = await provider.getBalance(w.address);
    console.log(k.replace('PRIVATE_KEY', 'WALLET'), w.address, ethers.formatEther(b), 'ETH');
  }
})();
