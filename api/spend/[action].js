const {
  getCatalog,
  quoteSpend,
  createCardOrder,
  getProviderStatus,
  getReceipt,
} = require('../../lib/spend');

function send(res, result) {
  return res.status(result.status || 200).json(result.body || result);
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-darksol-wallet, x-darksol-signature, x-darksol-trusted-secret');
  if (req.method === 'OPTIONS') return res.status(204).end();

  const action = req.query.action;

  try {
    switch (action) {
      case 'catalog':
        return res.json(getCatalog());
      case 'quote':
        if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed', message: 'Use POST' });
        return send(res, await quoteSpend(req));
      case 'order':
        return send(res, await createCardOrder(req));
      case 'status':
        return send(res, await getProviderStatus(req.query.orderId || req.query.tradeId));
      case 'receipt':
        return send(res, await getReceipt(req.query.orderId || req.query.tradeId));
      default:
        return res.status(404).json({
          error: `Unknown spend action: ${action}`,
          available: ['catalog', 'quote', 'order', 'status', 'receipt'],
        });
    }
  } catch (err) {
    console.error('[DARKSOL Spend Router] route error:', err);
    return res.status(500).json({ error: 'internal_error', message: err.message });
  }
};
