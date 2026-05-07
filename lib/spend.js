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
        id: 'payments.anonpay',
        status: 'live',
        category: 'payments',
        name: 'AnonPay crypto payment links',
        description: 'Create crypto checkout/payment links for agents, builders, and client workflows.',
        settlement: 'Receiver chooses ticker_to/network_to/address; payer can use 1000+ supported cryptos.',
        limits: { providerLimit: 'Up to 5 BTC equivalent per transaction; indirect transactions must be started within 72 hours.' },
      },
      {
        id: 'giftcards.digital',
        status: 'live',
        category: 'giftcards',
        name: 'Digital gift cards',
        description: 'Buy digital gift cards through Trocador. Catalog via /giftcards, order via /order_giftcard, status through the regular /trade endpoint.',
        catalog: 'GET /api/spend/giftcards?country=<optional ISO/country>',
        requiredOrderFields: ['productId', 'tickerFrom', 'networkFrom', 'amount', 'email'],
        fees: {
          darksolServiceFeePercent: STANDARD_DARKSOL_FEE_PERCENT,
          holderDarksolServiceFeePercent: HOLDER_DARKSOL_FEE_PERCENT,
          note: 'Trocador shares gift-card income with partners; DARKSOL card markup can be applied via card_markup.',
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

function isHumanCheckout(body = {}) {
  return body.humanCheckout === true || body.humanCheckout === 'true' || body.checkoutMode === 'human';
}

async function quoteSpend(req) {
  const body = req.body || {};
  const route = normalizeRoute(body.route);
  if (route === 'payments.anonpay') return isAnonPayEnabled() ? quoteAnonPay(req) : anonPayDisabledResponse();
  if (route === 'giftcards.digital') return quoteGiftCard(req);
  if (route !== 'cards.virtual') {
    return { status: 400, body: { error: 'route_not_live', message: `${route} is not live yet. Live routes: cards.virtual, giftcards.digital, payments.anonpay` } };
  }

  const validation = validateCardRequest(body);
  if (validation.error) return { status: 400, body: validation };

  const humanCheckout = isHumanCheckout(body);
  const holder = humanCheckout ? { eligible: false, reason: 'human_checkout_discount_coming_later' } : await checkHolderPerk(req).catch((err) => ({ eligible: false, reason: 'holder_check_error', message: err.message }));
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
        note: humanCheckout ? 'Human checkout pays the standard fee for now. DARKSOL holder verification for humans is coming later this week.' : undefined,
      },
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
    tickerFrom: String(body.tickerFrom || body.ticker_from || 'usdc').toLowerCase(),
    networkFrom: String(body.networkFrom || body.network_from || 'base').toLowerCase(),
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
  const humanCheckout = isHumanCheckout(req.body || {});
  const holder = humanCheckout ? { eligible: false, reason: 'human_checkout_discount_coming_later' } : await checkHolderPerk(req).catch((err) => ({ eligible: false, reason: 'holder_check_error', message: err.message }));
  const darksolFeePercent = holder.eligible ? HOLDER_DARKSOL_FEE_PERCENT : STANDARD_DARKSOL_FEE_PERCENT;
  const darksolServiceFeeUsd = usd(validation.amount * (darksolFeePercent / 100));
  return {
    status: 200,
    body: {
      success: true,
      quoteId: crypto.randomUUID(),
      route: 'giftcards.digital',
      provider: 'trocador-giftcards',
      item: { type: 'digital_gift_card', productId: validation.productId, amountUsd: validation.amount, delivery: 'email' },
      payment: { tickerFrom: validation.tickerFrom, networkFrom: validation.networkFrom, currency: 'USD' },
      fees: { darksolServiceFeePercent: darksolFeePercent, darksolServiceFeeUsd, estimatedTotalUsd: usd(validation.amount + darksolServiceFeeUsd), note: 'Provider/seller spread may be reflected in the live Trocador payment quote. Holder waiver removes only DARKSOL service fee.' },
      holderPerk: holder.eligible ? { eligible: true, mode: holder.mode, wallet: holder.wallet, requiredBalance: DARKSOL_HOLDER_THRESHOLD_TOKENS, balance: holder.holder.balanceFormatted } : { eligible: false, reason: holder.reason, requiredBalance: DARKSOL_HOLDER_THRESHOLD_TOKENS, note: humanCheckout ? 'Human checkout pays the standard fee for now. DARKSOL holder verification for humans is coming later this week.' : undefined },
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
  const holder = await checkHolderPerk(req).catch((err) => ({ eligible: false, reason: 'holder_check_error', message: err.message }));
  const darksolFeePercent = holder.eligible ? HOLDER_DARKSOL_FEE_PERCENT : STANDARD_DARKSOL_FEE_PERCENT;

  const url = new URL(`${TROCADOR_BASE}/order_giftcard/`);
  url.searchParams.set('api_key', apiKey);
  url.searchParams.set('product_id', validation.productId);
  url.searchParams.set('ticker_from', validation.tickerFrom);
  url.searchParams.set('network_from', validation.networkFrom);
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
      pricing: { darksolServiceFeePercent: darksolFeePercent, holderDiscount: holder.eligible },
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

  const apiKey = process.env.TROCADOR_API_KEY;
  if (!apiKey) return { status: 500, body: { error: 'service_unavailable', message: 'Card provider API key is not configured' } };

  if (route === 'giftcards.digital') return createGiftCardOrder(req);
  if (route !== 'cards.virtual') {
    return { status: 400, body: { error: 'route_not_live', message: `${route} is not live yet. Live routes: cards.virtual, giftcards.digital, payments.anonpay` } };
  }

  const validation = validateCardRequest(body);
  if (validation.error) return { status: 400, body: validation };

  if (!body.email) return { status: 400, body: { error: 'missing_email', message: 'Email required for card delivery' } };

  const humanCheckout = isHumanCheckout(body);
  const holder = humanCheckout ? { eligible: false, reason: 'human_checkout_discount_coming_later' } : await checkHolderPerk(req).catch((err) => ({ eligible: false, reason: 'holder_check_error', message: err.message }));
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
        note: humanCheckout ? 'Human checkout pays the standard fee for now. DARKSOL holder verification for humans is coming later this week.' : undefined,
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

  const route = String(orderId || '').startsWith('giftcard_') ? 'giftcards.digital' : 'cards.virtual';
  const providerOrderId = String(orderId || '').replace(/^spend_/, '').replace(/^giftcard_/, '');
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
    type: statusResult.body.order?.route === 'payments.anonpay' ? 'darksol_anonpay_receipt' : statusResult.body.order?.route === 'giftcards.digital' ? 'darksol_giftcard_receipt' : 'darksol_spend_receipt',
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
