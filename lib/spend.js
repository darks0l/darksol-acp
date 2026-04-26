const crypto = require('crypto');
const { ethers } = require('ethers');

const TROCADOR_BASE = 'https://api.trocador.app';
const DARKSOL_TOKEN = '0x00cb1fbca324d51325a7264d54072bc073c28ba3';
const DARKSOL_HOLDER_THRESHOLD_TOKENS = '10000000';
const BASE_RPC_URL = process.env.BASE_RPC_URL || 'https://mainnet.base.org';
const STANDARD_DARKSOL_FEE_PERCENT = 3;
const HOLDER_DARKSOL_FEE_PERCENT = 0;
const ESTIMATED_PROVIDER_FEE_PERCENT = 3;

const ERC20_ABI = [
  'function balanceOf(address owner) view returns (uint256)',
  'function decimals() view returns (uint8)',
  'function symbol() view returns (string)'
];

const CARD_PROVIDERS = {
  swype: { apiName: 'Swype', brand: 'Mastercard', region: 'Global (most countries)' },
  mpc: { apiName: 'MPC(US Only)', brand: 'Mastercard', region: 'US only' },
  reward: { apiName: 'Reward(US Only)', brand: 'Visa', region: 'US only' },
};

const VALID_CARD_AMOUNTS = [10, 25, 50, 100, 150, 250, 500, 750, 1000];

function nowIso() {
  return new Date().toISOString();
}

function usd(value) {
  return Math.round(Number(value) * 100) / 100;
}

function normalizeAddress(value) {
  if (!value || typeof value !== 'string') return null;
  try { return ethers.getAddress(value); } catch { return null; }
}

function getWalletProofMessage(wallet) {
  return `DARKSOL spend holder fee waiver\nWallet: ${ethers.getAddress(wallet)}\nChain: Base (8453)\nPurpose: prove 10M+ DARKSOL holder access for DARKSOL Spend Router perks`;
}

function getRequestWallet(req) {
  return normalizeAddress(
    req.headers['x-darksol-wallet'] ||
    req.query?.wallet ||
    req.query?.agentWallet ||
    req.body?.holderWallet ||
    req.body?.wallet ||
    req.body?.agentWallet
  );
}

function getRequestSignature(req) {
  return req.headers['x-darksol-signature'] || req.query?.signature || req.body?.holderSignature || req.body?.signature || '';
}

async function getDarksolBalance(wallet) {
  const provider = new ethers.JsonRpcProvider(BASE_RPC_URL, 8453);
  const token = new ethers.Contract(DARKSOL_TOKEN, ERC20_ABI, provider);
  const [decimals, symbol, balance] = await Promise.all([
    token.decimals().catch(() => 18),
    token.symbol().catch(() => 'DARKSOL'),
    token.balanceOf(wallet),
  ]);
  const threshold = ethers.parseUnits(DARKSOL_HOLDER_THRESHOLD_TOKENS, Number(decimals));
  return {
    wallet,
    token: DARKSOL_TOKEN,
    symbol,
    decimals: Number(decimals),
    balance,
    balanceFormatted: ethers.formatUnits(balance, Number(decimals)),
    threshold,
    thresholdFormatted: DARKSOL_HOLDER_THRESHOLD_TOKENS,
    eligible: balance >= threshold,
  };
}

async function checkHolderPerk(req) {
  const wallet = getRequestWallet(req);
  if (!wallet) return { eligible: false, reason: 'missing_wallet' };

  const trustedSecret = process.env.SPEND_TRUSTED_CLIENT_SECRET || process.env.CARDS_TRUSTED_CLIENT_SECRET || process.env.ORACLE_TRUSTED_CLIENT_SECRET;
  const trustedHeader = req.headers['x-darksol-trusted-secret'];
  const trusted = Boolean(trustedSecret && trustedHeader && trustedHeader === trustedSecret);

  if (!trusted) {
    const signature = getRequestSignature(req);
    if (!signature) return { eligible: false, reason: 'missing_signature', wallet };
    let recovered;
    try {
      recovered = ethers.verifyMessage(getWalletProofMessage(wallet), signature);
    } catch {
      return { eligible: false, reason: 'bad_signature', wallet };
    }
    if (ethers.getAddress(recovered) !== wallet) return { eligible: false, reason: 'signature_wallet_mismatch', wallet };
  }

  const holder = await getDarksolBalance(wallet);
  if (!holder.eligible) return { eligible: false, reason: 'insufficient_darksol', wallet, holder };

  return {
    eligible: true,
    mode: trusted ? 'darksol_holder_trusted' : 'darksol_holder_signed',
    wallet,
    holder,
  };
}

function getCatalog() {
  return {
    service: 'darksol-spend-router',
    description: 'Unified crypto-to-real-world spend router for humans, builders, and agents.',
    version: '0.1.0',
    chain: 'base',
    defaults: {
      tickerFrom: 'usdc',
      networkFrom: 'base',
      currency: 'USD',
    },
    holderPerks: {
      token: DARKSOL_TOKEN,
      chain: 'base',
      requiredBalance: DARKSOL_HOLDER_THRESHOLD_TOKENS,
      perk: '0% DARKSOL service fee on supported spend routes; provider fees still apply',
      proofMessageTemplate: getWalletProofMessage('0x0000000000000000000000000000000000000000'),
    },
    routes: [
      {
        id: 'cards.virtual',
        status: 'live',
        category: 'cards',
        name: 'Virtual prepaid Visa/Mastercard',
        description: 'Pay with crypto, receive a virtual prepaid card by email. No KYC up to $1,000 per card.',
        denominationUsd: VALID_CARD_AMOUNTS,
        maxPerCardUsd: 1000,
        providers: Object.entries(CARD_PROVIDERS).map(([id, provider]) => ({ id, name: provider.apiName, brand: provider.brand, region: provider.region })),
        fees: {
          darksolServiceFeePercent: STANDARD_DARKSOL_FEE_PERCENT,
          holderDarksolServiceFeePercent: HOLDER_DARKSOL_FEE_PERCENT,
          estimatedProviderFeePercent: ESTIMATED_PROVIDER_FEE_PERCENT,
        },
      },
      {
        id: 'giftcards.digital',
        status: 'planned',
        category: 'giftcards',
        name: 'Digital gift cards',
        description: 'Future route for brand gift cards purchasable by agents.',
      },
      {
        id: 'topups.mobile',
        status: 'planned',
        category: 'topups',
        name: 'Mobile topups',
        description: 'Future route for prepaid phone/data topups.',
      },
      {
        id: 'bills.pay',
        status: 'researching',
        category: 'bills',
        name: 'Bill pay',
        description: 'Future route for invoices and utility-style payments where provider access is available.',
      },
    ],
    endpoints: {
      catalog: 'GET /api/spend/catalog',
      quote: 'POST /api/spend/quote',
      order: 'POST /api/spend/order',
      status: 'GET /api/spend/status?orderId=<id>',
      receipt: 'GET /api/spend/receipt?orderId=<id>',
    },
  };
}

function normalizeRoute(route) {
  return String(route || 'cards.virtual').toLowerCase();
}

function validateCardRequest(body = {}) {
  const provider = String(body.provider || 'swype').toLowerCase();
  const providerInfo = CARD_PROVIDERS[provider];
  if (!providerInfo) {
    return { error: 'invalid_provider', message: `Provider must be one of: ${Object.keys(CARD_PROVIDERS).join(', ')}` };
  }

  const amount = Number(body.amount || body.amountUsd);
  if (!VALID_CARD_AMOUNTS.includes(amount)) {
    return { error: 'invalid_amount', message: `Amount must be one of: ${VALID_CARD_AMOUNTS.map(a => `$${a}`).join(', ')}` };
  }

  return { provider, providerInfo, amount };
}

async function quoteSpend(req) {
  const body = req.body || {};
  const route = normalizeRoute(body.route);
  if (route !== 'cards.virtual') {
    return { status: 400, body: { error: 'route_not_live', message: `${route} is not live yet. Live route: cards.virtual` } };
  }

  const validation = validateCardRequest(body);
  if (validation.error) return { status: 400, body: validation };

  const holder = await checkHolderPerk(req).catch((err) => ({ eligible: false, reason: 'holder_check_error', message: err.message }));
  const darksolFeePercent = holder.eligible ? HOLDER_DARKSOL_FEE_PERCENT : STANDARD_DARKSOL_FEE_PERCENT;
  const darksolServiceFeeUsd = usd(validation.amount * (darksolFeePercent / 100));
  const estimatedProviderFeeUsd = usd(validation.amount * (ESTIMATED_PROVIDER_FEE_PERCENT / 100));

  return {
    status: 200,
    body: {
      success: true,
      quoteId: crypto.randomUUID(),
      route,
      item: {
        type: 'virtual_prepaid_card',
        provider: validation.provider,
        brand: validation.providerInfo.brand,
        amountUsd: validation.amount,
        noKycLimitUsd: 1000,
      },
      payment: {
        tickerFrom: String(body.tickerFrom || 'usdc').toLowerCase(),
        networkFrom: String(body.networkFrom || 'base').toLowerCase(),
        currency: 'USD',
      },
      fees: {
        darksolServiceFeePercent: darksolFeePercent,
        darksolServiceFeeUsd,
        estimatedProviderFeePercent: ESTIMATED_PROVIDER_FEE_PERCENT,
        estimatedProviderFeeUsd,
        estimatedTotalUsd: usd(validation.amount + darksolServiceFeeUsd + estimatedProviderFeeUsd),
        note: 'Provider fee is estimated until the provider returns the live payment quote. 10M+ DARKSOL holders waive only the DARKSOL service fee.',
      },
      holderPerk: holder.eligible ? {
        eligible: true,
        mode: holder.mode,
        wallet: holder.wallet,
        requiredBalance: DARKSOL_HOLDER_THRESHOLD_TOKENS,
        balance: holder.holder.balanceFormatted,
        symbol: holder.holder.symbol,
      } : {
        eligible: false,
        reason: holder.reason,
        requiredBalance: DARKSOL_HOLDER_THRESHOLD_TOKENS,
      },
      expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
      createdAt: nowIso(),
    },
  };
}

async function createCardOrder(req) {
  if (req.method !== 'POST') {
    return { status: 405, body: { error: 'method_not_allowed', message: 'Use POST' } };
  }

  const apiKey = process.env.TROCADOR_API_KEY;
  if (!apiKey) return { status: 500, body: { error: 'service_unavailable', message: 'Card provider API key is not configured' } };

  const body = req.body || {};
  const route = normalizeRoute(body.route);
  if (route !== 'cards.virtual') {
    return { status: 400, body: { error: 'route_not_live', message: `${route} is not live yet. Live route: cards.virtual` } };
  }

  const validation = validateCardRequest(body);
  if (validation.error) return { status: 400, body: validation };

  if (!body.email) return { status: 400, body: { error: 'missing_email', message: 'Email required for card delivery' } };

  const holder = await checkHolderPerk(req).catch((err) => ({ eligible: false, reason: 'holder_check_error', message: err.message }));
  const darksolFeePercent = holder.eligible ? HOLDER_DARKSOL_FEE_PERCENT : STANDARD_DARKSOL_FEE_PERCENT;

  const tickerFrom = String(body.tickerFrom || 'usdc').toLowerCase();
  const networkFrom = String(body.networkFrom || 'base').toLowerCase();
  const url = new URL(`${TROCADOR_BASE}/order_prepaidcard`);
  url.searchParams.set('api_key', apiKey);
  url.searchParams.set('provider', validation.providerInfo.apiName);
  url.searchParams.set('currency_code', 'USD');
  url.searchParams.set('ticker_from', tickerFrom);
  url.searchParams.set('network_from', networkFrom);
  url.searchParams.set('amount', validation.amount);
  url.searchParams.set('email', body.email);
  url.searchParams.set('card_markup', darksolFeePercent);
  if (body.refundAddress) url.searchParams.set('refund_address', body.refundAddress);

  const resp = await fetch(url.toString());
  const data = await resp.json();
  if (!resp.ok || data.error) {
    return { status: 502, body: { error: 'provider_error', message: data.error || 'Order failed at provider' } };
  }

  const orderId = `spend_${data.trade_id}`;
  const darksolServiceFeeUsd = usd(validation.amount * (darksolFeePercent / 100));
  const receiptPayload = {
    type: 'darksol_spend_order',
    orderId,
    providerOrderId: data.trade_id,
    route,
    provider: validation.provider,
    amountUsd: validation.amount,
    tickerFrom: data.ticker_from,
    networkFrom: data.network_from,
    paymentAddress: data.address_provider,
    status: data.status,
    holderWallet: holder.wallet || null,
    darksolServiceFeePercent: darksolFeePercent,
    createdAt: nowIso(),
  };
  const receiptHash = makeReceiptHash(receiptPayload);

  return {
    status: 200,
    body: {
      success: true,
      router: 'darksol-spend-router',
      order: {
        orderId,
        providerOrderId: data.trade_id,
        route,
        status: data.status,
        item: {
          type: 'virtual_prepaid_card',
          provider: validation.provider,
          brand: validation.providerInfo.brand,
          amountUsd: validation.amount,
          currency: 'USD',
          delivery: 'email',
        },
        payment: {
          address: data.address_provider,
          memo: data.address_provider_memo || null,
          amountCrypto: data.amount_from,
          ticker: data.ticker_from,
          network: data.network_from,
          message: `Send exactly ${data.amount_from} ${data.ticker_from} to the payment address. Card details will be emailed after settlement.`,
        },
      },
      pricing: {
        darksolServiceFeePercent: darksolFeePercent,
        darksolServiceFeeUsd,
        holderDiscount: holder.eligible,
        providerFeeNote: 'Provider/card issuance fees are charged by the card provider and are not waived by DARKSOL holder status.',
      },
      holderPerk: holder.eligible ? {
        eligible: true,
        mode: holder.mode,
        wallet: holder.wallet,
        balance: holder.holder.balanceFormatted,
        requiredBalance: DARKSOL_HOLDER_THRESHOLD_TOKENS,
      } : {
        eligible: false,
        reason: holder.reason,
        requiredBalance: DARKSOL_HOLDER_THRESHOLD_TOKENS,
      },
      receipt: {
        receiptHash,
        endpoint: `/api/spend/receipt?orderId=${encodeURIComponent(orderId)}`,
      },
    },
  };
}

async function getProviderStatus(orderId) {
  const apiKey = process.env.TROCADOR_API_KEY;
  if (!apiKey) return { status: 500, body: { error: 'service_unavailable' } };

  const providerOrderId = String(orderId || '').replace(/^spend_/, '');
  if (!providerOrderId) return { status: 400, body: { error: 'missing_order_id', message: 'orderId query parameter required' } };

  const url = `${TROCADOR_BASE}/trade?api_key=${apiKey}&id=${encodeURIComponent(providerOrderId)}`;
  const resp = await fetch(url);
  const data = await resp.json();
  if (!resp.ok || data.error) {
    return { status: 502, body: { error: 'provider_error', message: data.error || 'Status check failed' } };
  }

  const normalizedOrderId = `spend_${data.trade_id || providerOrderId}`;
  return {
    status: 200,
    body: {
      success: true,
      order: {
        orderId: normalizedOrderId,
        providerOrderId: data.trade_id || providerOrderId,
        route: 'cards.virtual',
        status: data.status,
        payment: data.payment,
        date: data.date,
        amountCrypto: data.amount_from,
        tickerFrom: data.ticker_from,
        networkFrom: data.network_from,
        provider: data.provider,
      },
      checkedAt: nowIso(),
    },
  };
}

function makeReceiptHash(payload) {
  return `sha256:${crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex')}`;
}

async function getReceipt(orderId) {
  const statusResult = await getProviderStatus(orderId);
  if (statusResult.status !== 200) return statusResult;

  const payload = {
    type: 'darksol_spend_receipt',
    router: 'darksol-spend-router',
    order: statusResult.body.order,
    issuedAt: nowIso(),
  };

  return {
    status: 200,
    body: {
      success: true,
      receipt: {
        ...payload,
        receiptHash: makeReceiptHash(payload),
        verification: {
          method: 'provider_status_hash',
          note: 'Skeleton receipt hashes the provider status payload. On-chain receipt anchoring/signing is the next layer.',
        },
      },
    },
  };
}

module.exports = {
  DARKSOL_TOKEN,
  DARKSOL_HOLDER_THRESHOLD_TOKENS,
  getWalletProofMessage,
  getCatalog,
  quoteSpend,
  createCardOrder,
  getProviderStatus,
  getReceipt,
};
