// GET /api/cards/status?tradeId=<id> — Check card order status
// Trocador API key stays server-side

const TROCADOR_BASE = 'https://api.trocador.app';

module.exports = async (req, res) => {
  const apiKey = process.env.TROCADOR_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: 'service_unavailable' });
  }

  console.log(JSON.stringify({ event: 'CARD_STATUS_CHECK', tradeId: req.query.tradeId, timestamp: new Date().toISOString() }));
  const { tradeId } = req.query;
  if (!tradeId) {
    return res.status(400).json({ error: 'missing_trade_id', message: 'tradeId query parameter required' });
  }

  try {
    const url = `${TROCADOR_BASE}/trade?api_key=${apiKey}&id=${encodeURIComponent(tradeId)}`;
    const resp = await fetch(url);
    const data = await resp.json();

    if (!resp.ok || data.error) {
      return res.status(502).json({
        error: 'trocador_error',
        message: data.error || 'Status check failed',
      });
    }

    // Return only safe fields
    res.json({
      success: true,
      trade: {
        tradeId: data.trade_id,
        status: data.status,
        payment: data.payment,
        date: data.date,
        amountFrom: data.amount_from,
        tickerFrom: data.ticker_from,
        networkFrom: data.network_from,
        provider: data.provider,
      },
    });
  } catch (err) {
    console.error('Trocador status error:', err.message);
    res.status(502).json({ error: 'upstream_error', message: 'Failed to reach provider' });
  }
};
