const { Wallet } = require('ethers');
const fs = require('fs');

const env = fs.readFileSync('.env.production.local', 'utf8');
const match = env.match(/ORACLE_PRIVATE_KEY="([^"]+)/);
if (!match) throw new Error('ORACLE_PRIVATE_KEY not found');
const pk = match[1].replace(/\r\n/g, '').trim();
const w = new Wallet(pk);
console.log(w.address);
