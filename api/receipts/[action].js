const { ethers } = require('ethers');
const { createReceipt, verifyReceipt, signReceipt, verifyReceiptSignature } = require('../../lib/receipts');

const RPC_URL = process.env.BASE_RPC_URL || 'https://mainnet.base.org';

module.exports = async (req, res) => {
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const action = req.body.action || req.query.action || 'verify';
    if (action === 'verify') {
      const { txHash, from, to, amount, asset, chainId, service, jobId } = req.body;
      if (!txHash) return res.status(400).json({ error: 'txHash is required' });
      if (!from) return res.status(400).json({ error: 'from address is required' });
      if (!to) return res.status(400).json({ error: 'to address is required' });
      if (!amount) return res.status(400).json({ error: 'amount is required' });
      const receipt = createReceipt({ txHash, from, to, amount, asset, chainId, service, jobId });
      const provider = new ethers.JsonRpcProvider(RPC_URL, 8453);
      const verification = await verifyReceipt(receipt, provider);
      let signedReceipt = receipt;
      if (verification.valid && process.env.ORACLE_PRIVATE_KEY) signedReceipt = await signReceipt(receipt, process.env.ORACLE_PRIVATE_KEY.trim());
      return res.status(200).json({ success: true, receipt: signedReceipt, verification });
    }
    if (action === 'verifySignature') {
      const { receipt } = req.body;
      if (!receipt) return res.status(400).json({ error: 'receipt object is required' });
      return res.status(200).json({ success: true, result: verifyReceiptSignature(receipt) });
    }
    return res.status(400).json({ error: `Unknown action: ${action}` });
  } catch (err) {
    console.error('[DARKSOL ACP] Receipt verification error:', err);
    return res.status(500).json({ error: err.message });
  }
};
