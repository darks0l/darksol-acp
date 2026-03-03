// GET /api/cards/stats — Order usage analytics
// Tracks orders via response headers + lightweight server logging
// Protected by admin key

module.exports = async (req, res) => {
  const authKey = req.headers['x-admin-key'];
  if (authKey !== process.env.ADMIN_KEY) {
    return res.status(401).json({ error: 'unauthorized' });
  }

  // Pull recent trades from Trocador to get real order data
  const apiKey = process.env.TROCADOR_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: 'service_unavailable' });
  }

  // Trocador doesn't have a "list my orders" endpoint,
  // so we track locally. Orders are logged to Vercel Logs
  // and we maintain a KV-backed counter.

  // For now, return what we can from Vercel's edge config
  // The order endpoint logs every order to console with a [CARD_ORDER] prefix
  // which is searchable in Vercel Logs dashboard

  res.json({
    message: 'Order tracking active. Check Vercel Logs for [CARD_ORDER] entries.',
    tip: 'Each order is logged with tradeId, amount, provider, ticker, and timestamp.',
    dashboardUrl: 'https://vercel.com/chris00claw-9053s-projects/darksol-acp/logs',
  });
};
