const crypto = require('crypto');
const { ethers } = require('ethers');

const TROCADOR_BASE = 'https://api.trocador.app';
const TROCADOR_APP_BASE = 'https://trocador.app';
const DARKSOL_TOKEN = '0x00cb1fbca324d51325a7264d54072bc073c28ba3';
const DARKSOL_HOLDER_THRESHOLD_TOKENS = '10000000';
const BASE_RPC_URL = process.env.BASE_RPC_URL || 'https://mainnet.base.org';
const STANDARD_DARKSOL_FEE_PERCENT = 3;
const HOLDER_DARKSOL_FEE_PERCENT = 0;
const ESTIMATED_PROVIDER_FEE_PERCENT = 3;
const GLOBAL_FEE_WAIVER_ENDS_AT = process.env.GLOBAL_FEE_WAIVER_ENDS_AT || '2026-05-13T20:45:00Z';

const ERC20_ABI = [
  'function balanceOf(address owner) view returns (uint256)',
  'function decimals() view returns (uint8)',
  'function symbol() view returns (string)'
];

const CARD_PROVIDERS = {
  swype: {
    apiName: 'Swype',
    brand: 'Mastercard',
    region: 'Global (most countries)',
    mobileWalletSupport: false,
    notes: ['No mobile wallet support'],
  },
  mpc: { apiName: 'MPC(US Only)', brand: 'Mastercard', region: 'US only' },
  reward: { apiName: 'Reward(US Only)', brand: 'Visa', region: 'US only' },
};

const CARD_PROVIDER_KNOWN_GOOD_COMBOS = {
  mpc: [
    { ticker: 'BTC', network: 'Mainnet' },
    { ticker: 'LTC', network: 'Mainnet' },
    { ticker: 'ETH', network: 'ERC20' },
    { ticker: 'USDC', network: 'ERC20' },
    { ticker: 'USDT', network: 'TRC20' },
    { ticker: 'USDT', network: 'ERC20' },
    { ticker: 'ETH', network: 'Base' },
    { ticker: 'USDC', network: 'Base' },
  ],
  reward: [
    { ticker: 'BTC', network: 'Mainnet' },
    { ticker: 'LTC', network: 'Mainnet' },
    { ticker: 'ETH', network: 'ERC20' },
    { ticker: 'USDC', network: 'ERC20' },
    { ticker: 'USDT', network: 'TRC20' },
    { ticker: 'USDT', network: 'ERC20' },
    { ticker: 'ETH', network: 'Base' },
    { ticker: 'USDC', network: 'Base' },
  ],
  swype: [
    { ticker: 'BUSD', network: 'BSC' },
    { ticker: 'BUSD', network: 'Polygon' },
    { ticker: 'DAI', network: 'BSC' },
    { ticker: 'USDT', network: 'BSC' },
    { ticker: 'USDT', network: 'Polygon' },
    { ticker: 'USDT', network: 'SOL' },
    { ticker: 'USDT', network: 'TRC20' },
    { ticker: 'USDC', network: 'BSC' },
    { ticker: 'USDC', network: 'Polygon' },
    { ticker: 'USDC', network: 'SOL' },
  ],
};

const VALID_CARD_AMOUNTS = [10, 25, 50, 100, 150, 250, 500, 750, 1000];

const TROCADOR_NETWORK_ALIASES = {
  base: 'Base',
  'ethereum-base': 'Base',
  'eth-base': 'Base',
  tron: 'TRON',
  trc20: 'TRC20',
  trx: 'TRON',
  ton: 'Toncoin',
  toncoin: 'Toncoin',
  sol: 'SOL',
  solana: 'Solana',
  eth: 'ERC20',
  ethereum: 'Ethereum',
  erc20: 'ERC20',
  bsc: 'BSC',
  bep20: 'BEP20',
  polygon: 'Polygon',
  matic: 'Polygon',
  optimism: 'Optimism',
  arb: 'Arbitrum One',
  arbitrum: 'Arbitrum One',
  avaxc: 'Avax-c',
  'avax-c': 'Avax-c',
  avalanche: 'Avalanche (C-Chain)',
  'avalanche-c': 'Avalanche (C-Chain)',
  algo: 'ALGO',
  algorand: 'Algorand',
  near: 'NEAR',
  eos: 'EOS',
  kava: 'KAVA',
  omni: 'OMNI',
};

const TROCADOR_BRIDGE_NETWORK_ALIASES = {
  bitcoin: 'Mainnet',
  btc: 'Mainnet',
  mainnet: 'Mainnet',
  ethereum: 'ERC20',
  eth: 'ERC20',
  erc20: 'ERC20',
  tron: 'TRC20',
  trc20: 'TRC20',
  ton: 'Mainnet',
  toncoin: 'Mainnet',
  monero: 'Mainnet',
  xmr: 'Mainnet',
  litecoin: 'Mainnet',
  ltc: 'Mainnet',
  dogecoin: 'Mainnet',
  doge: 'Mainnet',
};

const trocadorCoinCache = new Map();

function nowIso() {
  return new Date().toISOString();
}

function globalFeeWaiverState() {
  const endsAt = new Date(GLOBAL_FEE_WAIVER_ENDS_AT);
  if (Number.isNaN(endsAt.getTime())) return { active: false, endsAt: GLOBAL_FEE_WAIVER_ENDS_AT, reason: 'invalid_end_at' };
  return { active: Date.now() < endsAt.getTime(), endsAt: endsAt.toISOString() };
}

function resolveDarksolFeePercent(holderEligible) {
  const waiver = globalFeeWaiverState();
  if (waiver.active) {
    return {
      percent: 0,
      waiver: {
        active: true,
        type: 'global_promo',
        endsAt: waiver.endsAt,
        note: 'Temporary DARKSOL fee holiday active for all cards and gift cards.',
      },
    };
  }
  if (holderEligible) {
    return {
      percent: HOLDER_DARKSOL_FEE_PERCENT,
      waiver: {
        active: true,
        type: 'holder_perk',
        note: '10M+ DARKSOL holder waiver applied.',
      },
    };
  }
  return {
    percent: STANDARD_DARKSOL_FEE_PERCENT,
    waiver: {
      active: false,
      type: 'standard',
    },
  };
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
      note: 'Suggested defaults only. Upstream provider acceptance can still vary by route, provider, and payment asset/network combo.',
    },
    holderPerks: {
      token: DARKSOL_TOKEN,
      chain: 'base',
      requiredBalance: DARKSOL_HOLDER_THRESHOLD_TOKENS,
      perk: '0% DARKSOL service fee on supported spend routes; provider fees still apply',
      proofMessageTemplate: getWalletProofMessage('0x0000000000000000000000000000000000000000'),
    },
    promo: globalFeeWaiverState().active ? {
      darksolServiceFeePercent: 0,
      endsAt: globalFeeWaiverState().endsAt,
      note: 'Temporary DARKSOL fee holiday active for all cards and gift cards.',
    } : null,
    routes: [
      {
        id: 'cards.virtual',
        status: 'live',
        category: 'cards',
        name: 'Virtual prepaid Visa/Mastercard',
        description: 'Pay with crypto, receive a virtual prepaid card by email. No KYC up to $1,000 per card. Payment asset/network acceptance still depends on the upstream provider combo. Swype/Obsidian does not support mobile wallets.',
        denominationUsd: VALID_CARD_AMOUNTS,
        maxPerCardUsd: 1000,
        providers: Object.entries(CARD_PROVIDERS).map(([id, provider]) => ({ id, name: provider.apiName, brand: provider.brand, region: provider.region, mobileWalletSupport: provider.mobileWalletSupport ?? true, notes: provider.notes || [], knownGoodCombos: getKnownGoodCardCombos(id) })),
        fees: {
          darksolServiceFeePercent: STANDARD_DARKSOL_FEE_PERCENT,
          holderDarksolServiceFeePercent: HOLDER_DARKSOL_FEE_PERCENT,
          estimatedProviderFeePercent: ESTIMATED_PROVIDER_FEE_PERCENT,
        },
      },
      {
        id: 'payments.anonpay',
        status: 'live',
        category: 'payments',
        name: 'AnonPay crypto payment links',
        description: 'Create crypto checkout/payment links for agents, builders, and client workflows.',
        settlement: 'Receiver chooses ticker_to/network_to/address; payer can use 1000+ supported cryptos.',
        limits: { providerLimit: 'Up to 5 BTC equivalent per transaction; indirect transactions must be started within 72 hours.' },
      },
      {
        id: 'bridge.crosschain',
        status: 'live',
        category: 'bridge',
        name: 'AgentBridge cross-chain routing',
        description: 'AgentBridge is the DARKSOL bridge surface for creating provider-routed cross-chain transfers between source and destination assets/networks.',
        settlement: 'Provider bridges via routed swaps. Exact route, timing, and fees depend on provider availability for the requested pair.',
        requiredOrderFields: ['tickerFrom', 'networkFrom', 'tickerTo', 'networkTo', 'amount', 'address'],
        optionalOrderFields: ['refundAddress', 'webhook', 'webhookKey'],
      },
      {
        id: 'giftcards.digital',
        status: 'live',
        category: 'giftcards',
        name: 'Digital gift cards',
        description: 'Buy digital gift cards through the DARKSOL spend router. Catalog via /giftcards, order via /order_giftcard, status through the regular /trade endpoint.',
        catalog: 'GET /api/spend/giftcards?country=<optional ISO/country>',
        requiredOrderFields: ['productId', 'tickerFrom', 'networkFrom', 'amount', 'email'],
        fees: {
          darksolServiceFeePercent: STANDARD_DARKSOL_FEE_PERCENT,
          holderDarksolServiceFeePercent: HOLDER_DARKSOL_FEE_PERCENT,
          note: 'Gift-card routes can share partner revenue and support DARKSOL markup through provider-supported fields.',
        },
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

function isAnonPayEnabled() {
  return String(process.env.ENABLE_ANONPAY || 'true').toLowerCase() !== 'false';
}

function anonPayDisabledResponse() {
  return {
    status: 503,
    body: {
      error: 'route_disabled',
      route: 'payments.anonpay',
      status: 'disabled',
      message: 'AnonPay is temporarily disabled.',
      enableHint: 'Set ENABLE_ANONPAY=true or remove ENABLE_ANONPAY=false to enable AnonPay.',
    },
  };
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

function isKnownGoodCardCombo(provider, ticker, network) {
  const combos = CARD_PROVIDER_KNOWN_GOOD_COMBOS[String(provider || '').toLowerCase()] || [];
  const wantedTicker = String(ticker || '').trim().toUpperCase();
  const wantedNetwork = String(network || '').trim();
  return combos.some((combo) => combo.ticker === wantedTicker && combo.network.toLowerCase() === wantedNetwork.toLowerCase());
}

function getKnownGoodCardCombos(provider) {
  return (CARD_PROVIDER_KNOWN_GOOD_COMBOS[String(provider || '').toLowerCase()] || []).map((combo) => ({ ...combo }));
}

function mapCardProviderError(message, context = {}) {
  const raw = String(message || '').trim();
  const lowered = raw.toLowerCase();
  if (lowered.includes('does not have this currency')) {
    const asset = [context?.tickerFrom, context?.networkFrom].filter(Boolean).join(' on ');
    const provider = context?.providerInfo?.apiName || context?.provider || 'selected provider';
    return {
      error: 'unsupported_payment_combo',
      message: `${provider} rejected ${asset || 'that payment asset/network combo'} for this prepaid card order. Try a different payment asset/network or provider.`,
      details: {
        provider: context?.provider || null,
        providerName: context?.providerInfo?.apiName || null,
        tickerFrom: context?.tickerFrom || null,
        networkFrom: context?.networkFrom || null,
        amountUsd: context?.amount || null,
        upstreamMessage: raw,
        knownGoodCombos: getKnownGoodCardCombos(context?.provider),
      },
    };
  }
  return {
    error: 'provider_error',
    message: raw || 'Order failed at provider',
  };
}

function isHumanCheckout(body = {}) {
  return body.humanCheckout === true || body.humanCheckout === 'true' || body.checkoutMode === 'human';
}

async function quoteSpend(req) {
  const body = req.body || {};
  const route = normalizeRoute(body.route);
  if (route === 'payments.anonpay') return isAnonPayEnabled() ? quoteAnonPay(req) : anonPayDisabledResponse();
  if (route === 'bridge.crosschain') return quoteBridge(req);
  if (route === 'giftcards.digital') return quoteGiftCard(req);
  if (route !== 'cards.virtual') {
    return { status: 400, body: { error: 'route_not_live', message: `${route} is not live yet. Live routes: cards.virtual, giftcards.digital, payments.anonpay, bridge.crosschain` } };
  }

  const validation = validateCardRequest(body);
  if (validation.error) return { status: 400, body: validation };

  const humanCheckout = isHumanCheckout(body);
  const holder = humanCheckout ? { eligible: false, reason: 'human_checkout_discount_coming_later' } : await checkHolderPerk(req).catch((err) => ({ eligible: false, reason: 'holder_check_error', message: err.message }));
  const feePolicy = resolveDarksolFeePercent(holder.eligible);
  const darksolFeePercent = feePolicy.percent;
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
      compatibility: {
        quoteValidatedUpstream: false,
        note: 'Quote confirms router-side pricing only. Some card providers still reject specific payment asset/network combos at order time.',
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
        note: humanCheckout ? 'Human checkout holder verification is still coming later this week.' : undefined,
      },
      promo: feePolicy.waiver,
      expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
      createdAt: nowIso(),
    },
  };
}


function requiredString(body, field) {
  const value = body?.[field];
  if (!value || typeof value !== 'string') return null;
  return value.trim();
}

function appendAnonPayParam(url, key, value) {
  if (value === undefined || value === null || value === '') return;
  url.searchParams.set(key, String(value));
}

function buildAnonPayUrl(body = {}) {
  const tickerTo = requiredString(body, 'tickerTo') || requiredString(body, 'ticker_to');
  const networkTo = requiredString(body, 'networkTo') || requiredString(body, 'network_to');
  const address = requiredString(body, 'address') || requiredString(body, 'receiveAddress');
  if (!tickerTo) return { error: 'missing_ticker_to', message: 'tickerTo is required for payments.anonpay' };
  if (!networkTo) return { error: 'missing_network_to', message: 'networkTo is required for payments.anonpay' };
  if (!address) return { error: 'missing_address', message: 'address/receiveAddress is required for payments.anonpay' };

  const url = new URL(`${TROCADOR_APP_BASE}/anonpay/`);
  url.searchParams.set('ticker_to', tickerTo);
  url.searchParams.set('network_to', networkTo);
  url.searchParams.set('address', address);
  url.searchParams.set('direct', 'False');

  appendAnonPayParam(url, 'amount', body.amount);
  appendAnonPayParam(url, 'memo', body.memo);
  appendAnonPayParam(url, 'donation', body.donation === true ? 'True' : body.donation);
  appendAnonPayParam(url, 'ticker_from', body.tickerFrom || body.ticker_from);
  appendAnonPayParam(url, 'network_from', body.networkFrom || body.network_from);
  appendAnonPayParam(url, 'name', body.name || 'DARKSOL Spend Router');
  appendAnonPayParam(url, 'description', body.description);
  appendAnonPayParam(url, 'ref', body.ref || process.env.TROCADOR_REF);
  appendAnonPayParam(url, 'email', body.email);
  appendAnonPayParam(url, 'fiat_equiv', body.fiatEquiv || body.fiat_equiv);
  appendAnonPayParam(url, 'remove_direct_pay', body.removeDirectPay ?? body.remove_direct_pay);
  appendAnonPayParam(url, 'min_kycrating', body.minKycRating || body.min_kycrating);
  appendAnonPayParam(url, 'editable', body.editable);
  appendAnonPayParam(url, 'webhook', body.webhook);
  appendAnonPayParam(url, 'simple_mode', body.simpleMode ?? body.simple_mode ?? 'True');
  appendAnonPayParam(url, 'maximum', body.maximum);
  appendAnonPayParam(url, 'buttonbgcolor', body.buttonBgColor || body.buttonbgcolor || '6ab0ff');
  appendAnonPayParam(url, 'textcolor', body.textColor || body.textcolor);
  appendAnonPayParam(url, 'bgcolor', body.bgColor || body.bgcolor);

  return { url, tickerTo, networkTo, address };
}

async function quoteAnonPay(req) {
  const body = req.body || {};
  const built = buildAnonPayUrl(body);
  if (built.error) return { status: 400, body: built };

  return {
    status: 200,
    body: {
      success: true,
      quoteId: crypto.randomUUID(),
      route: 'payments.anonpay',
      provider: 'trocador-anonpay',
      item: {
        type: body.donation ? 'crypto_donation_link' : 'crypto_payment_link',
        tickerTo: built.tickerTo,
        networkTo: built.networkTo,
        address: built.address,
        amount: body.amount || null,
        fiatEquivalent: body.fiatEquiv || body.fiat_equiv || null,
      },
      payment: {
        checkoutMode: 'indirect',
        provider: 'Trocador AnonPay',
        supportedPayerCrypto: '1000+ cryptocurrencies via Trocador',
      },
      fees: {
        darksolServiceFeePercent: 0,
        estimatedProviderFeePercent: null,
        note: 'AnonPay creates a provider checkout/payment link. Provider swap/route fees depend on payer asset and selected route.',
      },
      preview: {
        providerUrl: built.url.toString(),
        statusEndpointPattern: '/api/spend/status?orderId=anonpay_<ID>',
      },
      expiresAt: new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString(),
      createdAt: nowIso(),
    },
  };
}

async function createAnonPayOrder(req) {
  if (req.method !== 'POST') {
    return { status: 405, body: { error: 'method_not_allowed', message: 'Use POST' } };
  }

  const built = buildAnonPayUrl(req.body || {});
  if (built.error) return { status: 400, body: built };

  const resp = await fetch(built.url.toString(), { headers: { accept: 'application/json' } });
  const text = await resp.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { raw: text }; }
  if (!resp.ok || data.error) {
    return { status: 502, body: { error: 'provider_error', message: data.error || 'AnonPay order creation failed', providerResponse: data } };
  }

  const providerId = data.ID || data.id || data.transaction_id || data.trade_id;
  if (!providerId) {
    return { status: 502, body: { error: 'provider_response_unrecognized', message: 'AnonPay response did not include an ID', providerResponse: data } };
  }

  const orderId = `anonpay_${providerId}`;
  const providerUrl = data.url || data.URL || data.link || `${TROCADOR_APP_BASE}/anonpay/${providerId}`;
  const receiptPayload = {
    type: 'darksol_spend_order',
    route: 'payments.anonpay',
    orderId,
    providerOrderId: providerId,
    providerUrl,
    tickerTo: built.tickerTo,
    networkTo: built.networkTo,
    address: built.address,
    createdAt: nowIso(),
  };

  return {
    status: 200,
    body: {
      success: true,
      router: 'darksol-spend-router',
      order: {
        orderId,
        providerOrderId: providerId,
        route: 'payments.anonpay',
        status: data.status || 'anonpaynew',
        item: {
          type: req.body?.donation ? 'crypto_donation_link' : 'crypto_payment_link',
          tickerTo: built.tickerTo,
          networkTo: built.networkTo,
          amount: req.body?.amount || null,
          fiatEquivalent: req.body?.fiatEquiv || req.body?.fiat_equiv || null,
        },
        payment: {
          checkoutUrl: providerUrl,
          statusUrl: `/api/spend/status?orderId=${encodeURIComponent(orderId)}`,
          providerStatusUrl: `${TROCADOR_APP_BASE}/anonpay/status/${encodeURIComponent(providerId)}`,
          message: 'Share/open checkoutUrl. Trocador AnonPay will route payer crypto to the configured receiving address.',
        },
      },
      providerResponse: data,
      receipt: {
        receiptHash: makeReceiptHash(receiptPayload),
        endpoint: `/api/spend/receipt?orderId=${encodeURIComponent(orderId)}`,
      },
    },
  };
}

async function getAnonPayStatus(orderId) {
  const providerId = String(orderId || '').replace(/^anonpay_/, '');
  if (!providerId) return { status: 400, body: { error: 'missing_order_id', message: 'orderId query parameter required' } };

  const resp = await fetch(`${TROCADOR_APP_BASE}/anonpay/status/${encodeURIComponent(providerId)}`, { headers: { accept: 'application/json' } });
  const data = await resp.json().catch(async () => ({ raw: await resp.text().catch(() => '') }));
  if (!resp.ok || data.error) {
    return { status: 502, body: { error: 'provider_error', message: data.error || 'AnonPay status check failed', providerResponse: data } };
  }

  return {
    status: 200,
    body: {
      success: true,
      order: {
        orderId: `anonpay_${providerId}`,
        providerOrderId: providerId,
        route: 'payments.anonpay',
        status: data.status || data.Status || 'unknown',
        providerResponse: data,
      },
      checkedAt: nowIso(),
    },
  };
}


function validateGiftCardRequest(body = {}) {
  const productId = String(body.productId || body.product_id || '').trim();
  if (!productId) return { error: 'missing_product_id', message: 'productId is required for giftcards.digital' };
  const amount = Number(body.amount || body.amountUsd);
  if (!Number.isFinite(amount) || amount <= 0) return { error: 'invalid_amount', message: 'amount must be a positive fiat value for giftcards.digital' };
  const email = String(body.email || '').trim();
  if (!email) return { error: 'missing_email', message: 'email is required to receive the gift card redeem code' };
  return {
    productId,
    amount,
    email,
    tickerFrom: normalizeTrocadorTicker(body.tickerFrom || body.ticker_from || 'usdc'),
    networkFrom: normalizeTrocadorNetwork(body.networkFrom || body.network_from || 'base'),
  };
}

function normalizeTrocadorNetwork(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const lower = raw.toLowerCase();
  return TROCADOR_NETWORK_ALIASES[lower] || raw;
}

function normalizeTrocadorTicker(value) {
  return String(value || '').trim().toUpperCase();
}

function normalizeBridgeTicker(value) {
  return String(value || '').trim().toLowerCase();
}

function normalizeBridgeNetwork(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const lower = raw.toLowerCase();
  return TROCADOR_BRIDGE_NETWORK_ALIASES[lower] || raw;
}

function buildCoinLookupCandidates(ticker, network) {
  const normalizedTicker = normalizeTrocadorTicker(ticker);
  const normalizedNetwork = normalizeTrocadorNetwork(network);
  const candidates = [];
  if (normalizedTicker) candidates.push({ ticker: normalizedTicker });
  if (normalizedTicker && normalizedNetwork) candidates.push({ name: `${normalizedTicker} (${normalizedNetwork})` });
  return candidates;
}

async function fetchTrocadorCoin(candidate) {
  const apiKey = process.env.TROCADOR_API_KEY;
  const cacheKey = JSON.stringify({ candidate, hasKey: Boolean(apiKey) });
  if (trocadorCoinCache.has(cacheKey)) return trocadorCoinCache.get(cacheKey);

  const url = new URL(`${TROCADOR_BASE}/coin`);
  if (apiKey) url.searchParams.set('api_key', apiKey);
  Object.entries(candidate).forEach(([key, value]) => {
    if (value) url.searchParams.set(key, String(value));
  });

  const resp = await fetch(url.toString(), { headers: { accept: 'application/json' } });
  const data = await resp.json().catch(async () => ({ raw: await resp.text().catch(() => '') }));
  if (!resp.ok || data?.error) {
    const error = new Error(data?.error || `coin lookup failed (${resp.status})`);
    error.providerResponse = data;
    error.status = resp.status;
    throw error;
  }

  trocadorCoinCache.set(cacheKey, data);
  return data;
}

async function resolveTrocadorCoin({ ticker, network, kind }) {
  const normalizedTicker = normalizeTrocadorTicker(ticker);
  const normalizedNetwork = normalizeTrocadorNetwork(network);
  const attempts = buildCoinLookupCandidates(normalizedTicker, normalizedNetwork);
  let lastError = null;

  for (const candidate of attempts) {
    try {
      const coin = await fetchTrocadorCoin(candidate);
      const coinTicker = normalizeTrocadorTicker(coin.ticker || normalizedTicker);
      const coinNetwork = String(coin.network || normalizedNetwork || '').trim();
      if (!coinTicker || !coinNetwork) {
        throw new Error('coin lookup missing canonical ticker/network');
      }
      if (normalizedNetwork && coinNetwork.toLowerCase() !== normalizedNetwork.toLowerCase()) continue;
      return {
        ticker: coinTicker,
        network: coinNetwork,
        raw: coin,
        resolvedBy: Object.keys(candidate)[0],
      };
    } catch (error) {
      lastError = error;
    }
  }

  const requested = [normalizedTicker, normalizedNetwork].filter(Boolean).join(' ');
  const err = new Error(`Unsupported ${kind || 'coin'}: ${requested || 'unknown asset'}`);
  err.code = 'coin_not_found';
  err.providerResponse = lastError?.providerResponse;
  throw err;
}

async function resolveTrocadorPair({ fromTicker, fromNetwork, toTicker, toNetwork }) {
  const [from, to] = await Promise.all([
    resolveTrocadorCoin({ ticker: fromTicker, network: fromNetwork, kind: 'source asset' }),
    resolveTrocadorCoin({ ticker: toTicker, network: toNetwork, kind: 'destination asset' }),
  ]);
  return { from, to };
}

function resolveBridgePair({ fromTicker, fromNetwork, toTicker, toNetwork }) {
  return {
    from: {
      ticker: normalizeBridgeTicker(fromTicker),
      network: normalizeBridgeNetwork(fromNetwork),
    },
    to: {
      ticker: normalizeBridgeTicker(toTicker),
      network: normalizeBridgeNetwork(toNetwork),
    },
  };
}

function validateBridgeRequest(body = {}) {
  const tickerFrom = String(body.tickerFrom || body.ticker_from || '').trim().toUpperCase();
  const networkFrom = normalizeTrocadorNetwork(body.networkFrom || body.network_from);
  const tickerTo = String(body.tickerTo || body.ticker_to || '').trim().toUpperCase();
  const networkTo = normalizeTrocadorNetwork(body.networkTo || body.network_to);
  const address = String(body.address || body.receiveAddress || body.toAddress || '').trim();
  const refundAddress = String(body.refundAddress || body.refund_address || '').trim();
  const amount = Number(body.amount || body.amountUsd || body.amountFiat);

  if (!tickerFrom) return { error: 'missing_ticker_from', message: 'tickerFrom is required for bridge.crosschain' };
  if (!networkFrom) return { error: 'missing_network_from', message: 'networkFrom is required for bridge.crosschain' };
  if (!tickerTo) return { error: 'missing_ticker_to', message: 'tickerTo is required for bridge.crosschain' };
  if (!networkTo) return { error: 'missing_network_to', message: 'networkTo is required for bridge.crosschain' };
  if (!address) return { error: 'missing_address', message: 'address is required for bridge.crosschain' };
  if (!Number.isFinite(amount) || amount <= 0) return { error: 'invalid_amount', message: 'amount must be a positive number for bridge.crosschain' };

  return {
    tickerFrom,
    networkFrom,
    tickerTo,
    networkTo,
    address,
    refundAddress: refundAddress || null,
    amount,
  };
}

async function quoteBridge(req) {
  const validation = validateBridgeRequest(req.body || {});
  if (validation.error) return { status: 400, body: validation };

  const pair = resolveBridgePair({
    fromTicker: validation.tickerFrom,
    fromNetwork: validation.networkFrom,
    toTicker: validation.tickerTo,
    toNetwork: validation.networkTo,
  });

  return {
    status: 200,
    body: {
      success: true,
      quoteId: crypto.randomUUID(),
      route: 'bridge.crosschain',
      provider: 'trocador-bridge',
      item: {
        type: 'cross_chain_bridge',
        amount: validation.amount,
        from: { ticker: pair.from.ticker, network: pair.from.network },
        to: { ticker: pair.to.ticker, network: pair.to.network, address: validation.address },
      },
      payment: {
        provider: 'Trocador Bridge',
        mode: 'provider_routed',
      },
      fees: {
        darksolServiceFeePercent: 0,
        estimatedProviderFeePercent: null,
        note: 'Bridge pricing is provider-routed and pair-dependent. Quote/create the bridge to get the live route response.',
      },
      preview: {
        product: 'AgentBridge',
        providerEndpoint: '/new_bridge',
        statusEndpointPattern: '/api/spend/status?orderId=bridge_<ID>',
      },
      expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
      createdAt: nowIso(),
    },
  };
}

async function createBridgeOrder(req) {
  if (req.method !== 'POST') return { status: 405, body: { error: 'method_not_allowed', message: 'Use POST' } };
  const apiKey = process.env.TROCADOR_API_KEY;
  if (!apiKey) return { status: 500, body: { error: 'service_unavailable', message: 'Bridge provider API key is not configured' } };

  const validation = validateBridgeRequest(req.body || {});
  if (validation.error) return { status: 400, body: validation };

  const pair = resolveBridgePair({
    fromTicker: validation.tickerFrom,
    fromNetwork: validation.networkFrom,
    toTicker: validation.tickerTo,
    toNetwork: validation.networkTo,
  });

  const url = new URL(`${TROCADOR_BASE}/new_bridge`);
  url.searchParams.set('api_key', apiKey);
  url.searchParams.set('ticker_from', pair.from.ticker);
  url.searchParams.set('network_from', pair.from.network);
  url.searchParams.set('ticker_to', pair.to.ticker);
  url.searchParams.set('network_to', pair.to.network);
  url.searchParams.set('amount_from', String(validation.amount));
  url.searchParams.set('address', validation.address);
  if (validation.refundAddress) url.searchParams.set('refund', validation.refundAddress);
  if (req.body?.webhook) url.searchParams.set('webhook', req.body.webhook);
  if (req.body?.webhookKey || req.body?.webhook_key) url.searchParams.set('webhook_key', req.body.webhookKey || req.body.webhook_key);

  const resp = await fetch(url.toString(), { headers: { accept: 'application/json' } });
  const data = await resp.json().catch(async () => ({ raw: await resp.text().catch(() => '') }));
  if (!resp.ok || data.error) {
    return { status: 502, body: { error: 'provider_error', message: data.error || 'Bridge order failed at provider', providerResponse: data } };
  }

  const bridgeLegs = Array.isArray(data) ? data : [data];
  const firstLeg = bridgeLegs[0] || {};
  const secondLeg = bridgeLegs[1] || {};
  const providerOrderId = firstLeg.trade_id || firstLeg.id || firstLeg.bridge_id || firstLeg.ID;
  if (!providerOrderId) {
    return { status: 502, body: { error: 'provider_response_unrecognized', message: 'Bridge response did not include a provider ID', providerResponse: data } };
  }

  const secondProviderOrderId = secondLeg.trade_id || secondLeg.id || secondLeg.bridge_id || secondLeg.ID || null;
  const orderId = secondProviderOrderId ? `bridge_${providerOrderId}__${secondProviderOrderId}` : `bridge_${providerOrderId}`;
  const receiptPayload = {
    type: 'darksol_bridge_order',
    route: 'bridge.crosschain',
    orderId,
    providerOrderId,
    secondProviderOrderId,
    amount: validation.amount,
    tickerFrom: pair.from.ticker,
    networkFrom: pair.from.network,
    tickerTo: pair.to.ticker,
    networkTo: pair.to.network,
    address: validation.address,
    createdAt: nowIso(),
  };

  return {
    status: 200,
    body: {
      success: true,
      router: 'darksol-spend-router',
      order: {
        orderId,
        providerOrderId,
        providerOrderIds: bridgeLegs.map((leg) => leg.trade_id || leg.id || leg.bridge_id || leg.ID).filter(Boolean),
        route: 'bridge.crosschain',
        status: firstLeg.status || secondLeg.status || 'created',
        item: {
          type: 'cross_chain_bridge',
          amount: validation.amount,
          from: { ticker: pair.from.ticker, network: pair.from.network },
          to: { ticker: pair.to.ticker, network: pair.to.network, address: validation.address },
        },
        payment: {
          address: firstLeg.address_provider || firstLeg.address_from || firstLeg.deposit_address || null,
          memo: firstLeg.address_provider_memo || firstLeg.memo || null,
          amountCrypto: firstLeg.amount_from || null,
          ticker: firstLeg.ticker_from || pair.from.ticker,
          network: firstLeg.network_from || pair.from.network,
          message: firstLeg.amount_from && (firstLeg.ticker_from || pair.from.ticker)
            ? `Send exactly ${firstLeg.amount_from} ${firstLeg.ticker_from || pair.from.ticker} to the payment address to start the AgentBridge route.`
            : 'Use the provider response details to fund the AgentBridge route.',
        },
        bridge: {
          legs: bridgeLegs,
          intermediary: firstLeg.ticker_to || 'xmr',
          destinationProviderOrderId: secondProviderOrderId,
        },
      },
      providerResponse: data,
      receipt: { receiptHash: makeReceiptHash(receiptPayload), endpoint: `/api/spend/receipt?orderId=${encodeURIComponent(orderId)}` },
    },
  };
}

async function getGiftCardCatalog(country) {
  const apiKey = process.env.TROCADOR_API_KEY;
  const url = new URL(`${TROCADOR_BASE}/giftcards`);
  if (apiKey) url.searchParams.set('api_key', apiKey);
  if (country !== undefined && country !== null) url.searchParams.set('country', String(country));
  const resp = await fetch(url.toString(), { headers: { accept: 'application/json' } });
  const data = await resp.json().catch(async () => ({ raw: await resp.text().catch(() => '') }));
  if (!resp.ok || data.error) {
    return { status: 502, body: { error: 'provider_error', message: data.error || 'Gift card catalog failed', providerResponse: data } };
  }
  return { status: 200, body: { success: true, route: 'giftcards.digital', provider: 'trocador-giftcards', country: country || null, giftcards: data, checkedAt: nowIso() } };
}

async function quoteGiftCard(req) {
  const validation = validateGiftCardRequest(req.body || {});
  if (validation.error) return { status: 400, body: validation };
  let fundingCoin;
  try {
    fundingCoin = await resolveTrocadorCoin({ ticker: validation.tickerFrom, network: validation.networkFrom, kind: 'funding asset' });
  } catch (error) {
    return { status: 400, body: { error: error.code || 'coin_not_found', message: error.message, providerResponse: error.providerResponse } };
  }
  const humanCheckout = isHumanCheckout(req.body || {});
  const holder = humanCheckout ? { eligible: false, reason: 'human_checkout_discount_coming_later' } : await checkHolderPerk(req).catch((err) => ({ eligible: false, reason: 'holder_check_error', message: err.message }));
  const feePolicy = resolveDarksolFeePercent(holder.eligible);
  const darksolFeePercent = feePolicy.percent;
  const darksolServiceFeeUsd = usd(validation.amount * (darksolFeePercent / 100));
  return {
    status: 200,
    body: {
      success: true,
      quoteId: crypto.randomUUID(),
      route: 'giftcards.digital',
      provider: 'trocador-giftcards',
      item: { type: 'digital_gift_card', productId: validation.productId, amountUsd: validation.amount, delivery: 'email' },
      payment: { tickerFrom: fundingCoin.ticker, networkFrom: fundingCoin.network, currency: 'USD' },
      fees: { darksolServiceFeePercent: darksolFeePercent, darksolServiceFeeUsd, estimatedTotalUsd: usd(validation.amount + darksolServiceFeeUsd), note: 'Provider/seller spread may be reflected in the live Trocador payment quote. Holder waiver removes only DARKSOL service fee.' },
      holderPerk: holder.eligible ? { eligible: true, mode: holder.mode, wallet: holder.wallet, requiredBalance: DARKSOL_HOLDER_THRESHOLD_TOKENS, balance: holder.holder.balanceFormatted } : { eligible: false, reason: holder.reason, requiredBalance: DARKSOL_HOLDER_THRESHOLD_TOKENS, note: humanCheckout ? 'Human checkout holder verification is still coming later this week.' : undefined },
      promo: feePolicy.waiver,
      expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
      createdAt: nowIso(),
    },
  };
}

async function createGiftCardOrder(req) {
  if (req.method !== 'POST') return { status: 405, body: { error: 'method_not_allowed', message: 'Use POST' } };
  const apiKey = process.env.TROCADOR_API_KEY;
  if (!apiKey) return { status: 500, body: { error: 'service_unavailable', message: 'Gift card provider API key is not configured' } };

  const validation = validateGiftCardRequest(req.body || {});
  if (validation.error) return { status: 400, body: validation };
  let fundingCoin;
  try {
    fundingCoin = await resolveTrocadorCoin({ ticker: validation.tickerFrom, network: validation.networkFrom, kind: 'funding asset' });
  } catch (error) {
    return { status: 400, body: { error: error.code || 'coin_not_found', message: error.message, providerResponse: error.providerResponse } };
  }
  const holder = await checkHolderPerk(req).catch((err) => ({ eligible: false, reason: 'holder_check_error', message: err.message }));
  const feePolicy = resolveDarksolFeePercent(holder.eligible);
  const darksolFeePercent = feePolicy.percent;

  const url = new URL(`${TROCADOR_BASE}/order_giftcard/`);
  url.searchParams.set('api_key', apiKey);
  url.searchParams.set('product_id', validation.productId);
  url.searchParams.set('ticker_from', fundingCoin.ticker);
  url.searchParams.set('network_from', fundingCoin.network);
  url.searchParams.set('amount', validation.amount);
  url.searchParams.set('email', validation.email);
  url.searchParams.set('card_markup', darksolFeePercent);
  if (req.body?.webhook) url.searchParams.set('webhook', req.body.webhook);
  if (req.body?.webhookKey || req.body?.webhook_key) url.searchParams.set('webhook_key', req.body.webhookKey || req.body.webhook_key);

  const resp = await fetch(url.toString(), { headers: { accept: 'application/json' } });
  const data = await resp.json().catch(async () => ({ raw: await resp.text().catch(() => '') }));
  if (!resp.ok || data.error) return { status: 502, body: { error: 'provider_error', message: data.error || 'Gift card order failed at provider', providerResponse: data } };

  const providerOrderId = data.trade_id || data.id;
  const orderId = `giftcard_${providerOrderId}`;
  const receiptPayload = { type: 'darksol_spend_order', route: 'giftcards.digital', orderId, providerOrderId, productId: validation.productId, amountUsd: validation.amount, createdAt: nowIso() };
  return {
    status: 200,
    body: {
      success: true,
      router: 'darksol-spend-router',
      order: {
        orderId,
        providerOrderId,
        route: 'giftcards.digital',
        status: data.status,
        item: { type: 'digital_gift_card', productId: validation.productId, amountUsd: validation.amount, delivery: 'email' },
        payment: { address: data.address_provider, memo: data.address_provider_memo || null, amountCrypto: data.amount_from, ticker: data.ticker_from, network: data.network_from, message: `Send exactly ${data.amount_from} ${data.ticker_from} to the payment address. Gift card redeem details will be emailed after settlement.` },
      },
      pricing: { darksolServiceFeePercent: darksolFeePercent, holderDiscount: holder.eligible, promo: feePolicy.waiver },
      providerResponse: data,
      receipt: { receiptHash: makeReceiptHash(receiptPayload), endpoint: `/api/spend/receipt?orderId=${encodeURIComponent(orderId)}` },
    },
  };
}

async function createCardOrder(req) {

  if (req.method !== 'POST') {
    return { status: 405, body: { error: 'method_not_allowed', message: 'Use POST' } };
  }

  const body = req.body || {};
  const route = normalizeRoute(body.route);
  if (route === 'payments.anonpay') return isAnonPayEnabled() ? createAnonPayOrder(req) : anonPayDisabledResponse();
  if (route === 'bridge.crosschain') return createBridgeOrder(req);

  const apiKey = process.env.TROCADOR_API_KEY;
  if (!apiKey) return { status: 500, body: { error: 'service_unavailable', message: 'Card provider API key is not configured' } };

  if (route === 'giftcards.digital') return createGiftCardOrder(req);
  if (route !== 'cards.virtual') {
    return { status: 400, body: { error: 'route_not_live', message: `${route} is not live yet. Live routes: cards.virtual, giftcards.digital, payments.anonpay, bridge.crosschain` } };
  }

  const validation = validateCardRequest(body);
  if (validation.error) return { status: 400, body: validation };

  if (!body.email) return { status: 400, body: { error: 'missing_email', message: 'Email required for card delivery' } };

  const humanCheckout = isHumanCheckout(body);
  const holder = humanCheckout ? { eligible: false, reason: 'human_checkout_discount_coming_later' } : await checkHolderPerk(req).catch((err) => ({ eligible: false, reason: 'holder_check_error', message: err.message }));
  const feePolicy = resolveDarksolFeePercent(holder.eligible);
  const darksolFeePercent = feePolicy.percent;

  let fundingCoin;
  try {
    fundingCoin = await resolveTrocadorCoin({ ticker: body.tickerFrom || 'usdc', network: body.networkFrom || 'base', kind: 'funding asset' });
  } catch (error) {
    return { status: 400, body: { error: error.code || 'coin_not_found', message: error.message, providerResponse: error.providerResponse } };
  }
  const knownGoodCombo = isKnownGoodCardCombo(validation.provider, fundingCoin.ticker, fundingCoin.network);
  const url = new URL(`${TROCADOR_BASE}/order_prepaidcard`);
  url.searchParams.set('api_key', apiKey);
  url.searchParams.set('provider', validation.providerInfo.apiName);
  url.searchParams.set('currency_code', 'USD');
  url.searchParams.set('ticker_from', fundingCoin.ticker);
  url.searchParams.set('network_from', fundingCoin.network);
  url.searchParams.set('amount', validation.amount);
  url.searchParams.set('email', body.email);
  url.searchParams.set('card_markup', darksolFeePercent);
  if (body.refundAddress) url.searchParams.set('refund_address', body.refundAddress);

  const resp = await fetch(url.toString());
  const data = await resp.json();
  if (!resp.ok || data.error) {
    const providerError = mapCardProviderError(data.error || 'Order failed at provider', {
      provider: validation.provider,
      providerInfo: validation.providerInfo,
      tickerFrom: fundingCoin.ticker,
      networkFrom: fundingCoin.network,
      amount: validation.amount,
    });
    return { status: providerError.error === 'unsupported_payment_combo' ? 400 : 502, body: providerError };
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
        promo: feePolicy.waiver,
        providerFeeNote: 'Provider/card issuance fees are charged by the card provider and are not waived by DARKSOL holder status.',
      },
      compatibility: {
        provider: validation.provider,
        providerName: validation.providerInfo.apiName,
        paymentCombo: { ticker: fundingCoin.ticker, network: fundingCoin.network },
        knownGood: knownGoodCombo,
        knownGoodCombos: getKnownGoodCardCombos(validation.provider),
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
        note: humanCheckout ? 'Human checkout holder verification is still coming later this week.' : undefined,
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

  if (String(orderId || '').startsWith('anonpay_')) return isAnonPayEnabled() ? getAnonPayStatus(orderId) : anonPayDisabledResponse();

  const route = String(orderId || '').startsWith('giftcard_')
    ? 'giftcards.digital'
    : String(orderId || '').startsWith('bridge_')
      ? 'bridge.crosschain'
      : 'cards.virtual';
  const rawProviderOrderId = String(orderId || '').replace(/^spend_/, '').replace(/^giftcard_/, '').replace(/^bridge_/, '');
  if (!rawProviderOrderId) return { status: 400, body: { error: 'missing_order_id', message: 'orderId query parameter required' } };

  if (route === 'bridge.crosschain') {
    const legIds = rawProviderOrderId.split('__').filter(Boolean);
    const results = [];
    for (const legId of legIds) {
      const legUrl = `${TROCADOR_BASE}/trade?api_key=${apiKey}&id=${encodeURIComponent(legId)}`;
      const legResp = await fetch(legUrl);
      const legData = await legResp.json();
      if (!legResp.ok || legData.error) {
        return { status: 502, body: { error: 'provider_error', message: legData.error || 'Bridge status check failed', providerResponse: legData } };
      }
      results.push(Array.isArray(legData) ? legData[0] : legData);
    }
    const firstLeg = results[0] || {};
    const secondLeg = results[1] || {};
    return {
      status: 200,
      body: {
        success: true,
        order: {
          orderId: `bridge_${legIds.join('__')}`,
          providerOrderId: legIds[0],
          providerOrderIds: legIds,
          route,
          status: secondLeg.status || firstLeg.status,
          payment: firstLeg.payment,
          date: firstLeg.date,
          amountCrypto: firstLeg.amount_from,
          tickerFrom: firstLeg.ticker_from,
          networkFrom: firstLeg.network_from,
          provider: firstLeg.provider,
          bridge: {
            legs: results,
            destinationProvider: secondLeg.provider || null,
          },
        },
        checkedAt: nowIso(),
      },
    };
  }

  const url = `${TROCADOR_BASE}/trade?api_key=${apiKey}&id=${encodeURIComponent(rawProviderOrderId)}`;
  const resp = await fetch(url);
  const data = await resp.json();
  if (!resp.ok || data.error) {
    return { status: 502, body: { error: 'provider_error', message: data.error || 'Status check failed' } };
  }

  const normalizedOrderId = `spend_${data.trade_id || rawProviderOrderId}`;
  return {
    status: 200,
    body: {
      success: true,
      order: {
        orderId: route === 'bridge.crosschain' ? `bridge_${data.trade_id || rawProviderOrderId}` : normalizedOrderId,
        providerOrderId: data.trade_id || rawProviderOrderId,
        route,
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
    type: statusResult.body.order?.route === 'payments.anonpay' ? 'darksol_anonpay_receipt' : statusResult.body.order?.route === 'giftcards.digital' ? 'darksol_giftcard_receipt' : statusResult.body.order?.route === 'bridge.crosschain' ? 'darksol_bridge_receipt' : 'darksol_spend_receipt',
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
  getGiftCardCatalog,
  quoteSpend,
  createCardOrder,
  getProviderStatus,
  getReceipt,
  isAnonPayEnabled,
};
