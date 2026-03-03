// POST /api/cards/order — Place a prepaid card order
// Trocador API key is in Vercel env vars — NEVER exposed to client

const TROCADOR_BASE = 'https://api.trocador.app';
const CARD_MARKUP = 3; // Our markup percentage

const PROVIDERS = {
  swype: 'Swype',
  mpc: 'MPC(US Only)',
  reward: 'Reward(US Only)',
};

const VALID_AMOUNTS = [10, 25, 50, 100, 150, 250, 500, 750, 1000];

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'method_not_allowed', message: 'Use POST' });
  }

  const apiKey = process.env.TROCADOR_API_KEY;
  if (!apiKey) {
    console.error('TROCADOR_API_KEY not configured');
    return res.status(500).json({ error: 'service_unavailable', message: 'Service temporarily unavailable' });
  }

  const { provider, amount, email, tickerFrom, networkFrom, refundAddress } = req.body || {};
  const effectiveTickerFrom = (tickerFrom || 'usdc').toLowerCase();
  const effectiveNetworkFrom = (networkFrom || 'base').toLowerCase();

  // Validate provider
  const apiProvider = PROVIDERS[provider];
  if (!apiProvider) {
    return res.status(400).json({
      error: 'invalid_provider',
      message: `Provider must be one of: ${Object.keys(PROVIDERS).join(', ')}`,
    });
  }

  // Validate amount
  const amountNum = Number(amount);
  if (!VALID_AMOUNTS.includes(amountNum)) {
    return res.status(400).json({
      error: 'invalid_amount',
      message: `Amount must be one of: ${VALID_AMOUNTS.map(a => `$${a}`).join(', ')}`,
    });
  }

  // Validate required fields
  if (!email) return res.status(400).json({ error: 'missing_email', message: 'Email required for card delivery' });

  // Build Trocador API URL
  const url = new URL(`${TROCADOR_BASE}/order_prepaidcard`);
  url.searchParams.set('api_key', apiKey);
  url.searchParams.set('provider', apiProvider);
  url.searchParams.set('currency_code', 'USD');
  url.searchParams.set('ticker_from', effectiveTickerFrom);
  url.searchParams.set('network_from', effectiveNetworkFrom);
  url.searchParams.set('amount', amountNum);
  url.searchParams.set('email', email);
  url.searchParams.set('card_markup', CARD_MARKUP);
  if (refundAddress) url.searchParams.set('refund_address', refundAddress);

  try {
    const resp = await fetch(url.toString());
    const data = await resp.json();

    if (!resp.ok || data.error) {
      return res.status(502).json({
        error: 'trocador_error',
        message: data.error || 'Order failed at provider',
      });
    }

    // Structured order log — searchable in Vercel Logs
    const markupAmount = +(amountNum * (CARD_MARKUP / 100)).toFixed(2);
    console.log(JSON.stringify({
      event: 'CARD_ORDER',
      tradeId: data.trade_id,
      amount: amountNum,
      markup: markupAmount,
      provider: provider,
      ticker: data.ticker_from,
      network: data.network_from,
      email: email.replace(/(.{2}).*(@.*)/, '$1***$2'), // redacted
      status: data.status,
      timestamp: new Date().toISOString(),
    }));

    // Return only safe fields — no API keys, no internal data
    res.json({
      success: true,
      order: {
        tradeId: data.trade_id,
        status: data.status,
        paymentAddress: data.address_provider,
        paymentMemo: data.address_provider_memo || null,
        amountCrypto: data.amount_from,
        ticker: data.ticker_from,
        network: data.network_from,
        cardAmount: amountNum,
        currency: 'USD',
        provider: provider,
        brand: provider === 'reward' ? 'Visa' : 'Mastercard',
        message: `Send exactly ${data.amount_from} ${data.ticker_from} to the payment address. Card details will be emailed to ${email}.`,
      },
    });
  } catch (err) {
    console.error('Trocador order error:', err.message);
    res.status(502).json({ error: 'upstream_error', message: 'Failed to reach card provider' });
  }
};
