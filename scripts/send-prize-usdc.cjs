const fs = require('fs');
const { ethers } = require('ethers');

(async () => {
  const env = fs.readFileSync('.env.production.local', 'utf8');
  const get = (k) => {
    const m = env.match(new RegExp(`${k}="([^\"]+)`));
    return m ? m[1].replace(/\r\n/g, '').trim() : '';
  };

  let pk = get('ORACLE_PRIVATE_KEY');
  pk = pk.replace(/\\r\\n/g, '').replace(/\r|\n/g, '').trim();
  if (!pk.startsWith('0x')) pk = `0x${pk}`;
  pk = `0x${pk.slice(2).replace(/[^0-9a-fA-F]/g, '')}`;
  if (!pk || pk.length !== 66) throw new Error('Missing/invalid ORACLE_PRIVATE_KEY');

  const provider = new ethers.JsonRpcProvider('https://mainnet.base.org');
  const wallet = new ethers.Wallet(pk, provider);

  const expectedFrom = '0x3e6e304421993d7e95a77982e11c93610dd4ffc5';
  if (wallet.address.toLowerCase() !== expectedFrom) {
    throw new Error(`Signer mismatch. got=${wallet.address}`);
  }

  const usdc = new ethers.Contract(
    '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
    [
      'function balanceOf(address) view returns (uint256)',
      'function transfer(address to, uint256 amount) returns (bool)',
      'function decimals() view returns (uint8)'
    ],
    wallet
  );

  const to = '0x701CB582987a3AeA393066f9C4d3feca0457FA43';
  const amount = 50n * 1000000n; // 50 USDC (6 decimals)

  const bal = await usdc.balanceOf(wallet.address);
  if (bal < amount) {
    throw new Error(`Insufficient USDC. balance=${bal.toString()} needed=${amount.toString()}`);
  }

  const tx = await usdc.transfer(to, amount);
  console.log('tx_hash', tx.hash);
  const receipt = await tx.wait();
  console.log('confirmed', receipt.hash, 'block', receipt.blockNumber);
})();
