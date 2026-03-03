// GET /api/cards/catalog — Public catalog of available prepaid cards
module.exports = (req, res) => {
  console.log(JSON.stringify({ event: 'CARD_CATALOG_VIEW', timestamp: new Date().toISOString() }));
  res.json({
    service: 'darksol-prepaid-cards',
    description: 'Crypto-to-prepaid-card service. Pay with crypto, receive a virtual Visa/Mastercard via email.',
    pricing: {
      model: 'Flat service fee per denomination + provider issuance fee',
      markup: '3% service fee on all denominations',
      issuanceFee: '~3% card provider fee',
      tiers: [
        { card: '$10', totalCost: '$10.60' },
        { card: '$25', totalCost: '$26.50' },
        { card: '$50', totalCost: '$53' },
        { card: '$100', totalCost: '$106' },
        { card: '$250', totalCost: '$265' },
        { card: '$500', totalCost: '$530' },
        { card: '$1,000', totalCost: '$1,060' },
      ],
    },
    providers: [
      { id: 'swype', name: 'Swype', brand: 'Mastercard', currency: 'USD', region: 'Global (most countries)' },
      { id: 'mpc', name: 'MPC', brand: 'Mastercard', currency: 'USD', region: 'US only' },
      { id: 'reward', name: 'Reward', brand: 'Visa', currency: 'USD', region: 'US only' },
    ],
    supportedCrypto: '100+ coins — BTC, ETH, USDT, USDC, XMR, SOL, DOGE, LTC, and more',
    features: [
      'No KYC required',
      'Virtual card — instant email delivery',
      'Google Pay & Apple Pay compatible',
      'Refund address support',
    ],
    defaults: {
      tickerFrom: 'usdc',
      networkFrom: 'base',
      note: 'If tickerFrom/networkFrom are omitted on order, API defaults to USDC on Base.',
    },
    endpoints: {
      catalog: 'GET /api/cards/catalog',
      order: 'POST /api/cards/order',
      status: 'GET /api/cards/status?tradeId=<id>',
    },
  });
};
