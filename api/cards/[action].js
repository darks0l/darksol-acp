const { ethers } = require('ethers');
const {
  getCatalog: getSpendCatalog,
  getGiftCardCatalog,
  quoteSpend,
  createCardOrder: createSpendCardOrder,
  getProviderStatus: getSpendProviderStatus,
  getReceipt: getSpendReceipt,
} = require('../../lib/spend');
const {
  handleHealth: handleAgentCommsHealth,
  handleCountries: handleAgentCommsCountries,
  handleNumbers: handleAgentCommsNumbers,
  handlePremiumSearch: handleAgentCommsPremiumSearch,
  handlePremiumLines: handleAgentCommsPremiumLines,
  handleMessages: handleAgentCommsMessages,
  handleInbox: handleAgentCommsInbox,
  handleSend: handleAgentCommsSend,
  handleTelnyxWebhook: handleAgentCommsTelnyxWebhook,
} = require('../../lib/agentcomms');
const {
  handleHealth: handleAgentMailboxHealth,
  handleRegister: handleAgentMailboxRegister,
  handleRegistrations: handleAgentMailboxRegistrations,
  handleItems: handleAgentMailboxItems,
  handleOpen: handleAgentMailboxOpen,
  handleRescan: handleAgentMailboxRescan,
  handleShred: handleAgentMailboxShred,
  handleDiscard: handleAgentMailboxDiscard,
  handleRules: handleAgentMailboxRules,
} = require('../../lib/agentmailbox');
const {
  handleHealth: handleAgentEmailHealth,
  handleInboxes: handleAgentEmailInboxes,
  handleMessages: handleAgentEmailMessages,
  handleSearch: handleAgentEmailSearch,
  handleThreads: handleAgentEmailThreads,
  handleSend: handleAgentEmailSend,
  handleReply: handleAgentEmailReply,
  handleMailgunWebhook: handleAgentEmailMailgunWebhook,
} = require('../../lib/agentemail');
const {
  handleHealth: handleAimHealth,
  handleProfile: handleAimProfile,
  handleDiscover: handleAimDiscover,
  handlePresence: handleAimPresence,
  handleContacts: handleAimContacts,
  handleContactAccept: handleAimContactAccept,
  handleContactBlock: handleAimContactBlock,
  handleMessage: handleAimMessage,
  handleMessages: handleAimMessages,
  handleThreads: handleAimThreads,
  handleRead: handleAimRead,
  handleInbox: handleAimInbox,
  handlePaymentRequest: handleAimPaymentRequest,
  handlePaymentSettle: handleAimPaymentSettle,
  handlePaymentRequests: handleAimPaymentRequests,
  handleNotifications: handleAimNotifications,
  handlePush: handleAimPush,
  handleEvents: handleAimEvents,
  handleEventsStream: handleAimEventsStream,
} = require('../../lib/aim');
const {
  handleAuthHealth: handleAimAuthHealth,
  handleRegister: handleAimAuthRegister,
  handleUsername: handleAimAuthUsername,
  handleUserLookup: handleAimAuthUserLookup,
  handleLogin: handleAimAuthLogin,
  handleMe: handleAimAuthMe,
  handleWallet: handleAimWallet,
  handleSubscription: handleAimSubscription,
} = require('../../lib/aim-auth');

const TROCADOR_BASE = 'https://api.trocador.app';
const CARD_MARKUP = 3;
const HOLDER_CARD_MARKUP = 0;
const DARKSOL_TOKEN = '0x00cb1fbca324d51325a7264d54072bc073c28ba3';
const DARKSOL_HOLDER_THRESHOLD_TOKENS = '10000000';
const BASE_RPC_URL = process.env.BASE_RPC_URL || 'https://mainnet.base.org';
const ERC20_ABI = [
  'function balanceOf(address owner) view returns (uint256)',
  'function decimals() view returns (uint8)',
  'function symbol() view returns (string)'
];

const PROVIDERS = {
  swype: 'Swype',
  mpc: 'MPC(US Only)',
  reward: 'Reward(US Only)',
};

const VALID_AMOUNTS = [10, 25, 50, 100, 150, 250, 500, 750, 1000];

function getAction(req) {
  return req.query.action;
}

function normalizeAddress(value) {
  if (!value || typeof value !== 'string') return null;
  try { return ethers.getAddress(value); } catch { return null; }
}

function getWalletProofMessage(wallet) {
  return `DARKSOL prepaid card holder fee waiver\nWallet: ${ethers.getAddress(wallet)}\nChain: Base (8453)\nPurpose: prove 10M+ DARKSOL holder access without paying the DARKSOL service fee`;
}

function getRequestWallet(req) {
  return normalizeAddress(
    req.headers['x-darksol-wallet'] ||
    req.body?.holderWallet ||
    req.body?.wallet ||
    req.body?.agentWallet
  );
}

function getRequestSignature(req) {
  return req.headers['x-darksol-signature'] || req.body?.holderSignature || req.body?.signature || '';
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

async function checkHolderFeeWaiver(req) {
  const wallet = getRequestWallet(req);
  if (!wallet) return { eligible: false, reason: 'missing_wallet' };

  const trustedSecret = process.env.CARDS_TRUSTED_CLIENT_SECRET || process.env.ORACLE_TRUSTED_CLIENT_SECRET;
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

function handleCatalog(req, res) {
  console.log(JSON.stringify({ event: 'CARD_CATALOG_VIEW', timestamp: new Date().toISOString() }));
  res.json({
    service: 'darksol-prepaid-cards',
    description: 'Crypto-to-prepaid-card service. Pay with crypto, receive a virtual Visa/Mastercard via email.',
    pricing: {
      model: 'Flat service fee per denomination + provider issuance fee',
      markup: '3% DARKSOL service fee on all denominations; waived to 0% for wallets holding 10,000,000+ DARKSOL on Base with signed proof',
      issuanceFee: '~3% card provider fee; not controlled by DARKSOL and not waived by holder status',
      holderDiscount: {
        token: DARKSOL_TOKEN,
        chain: 'base',
        requiredBalance: DARKSOL_HOLDER_THRESHOLD_TOKENS,
        darksolServiceFee: '0% for eligible holders',
        proof: 'Sign the holder proof message, then send x-darksol-wallet + x-darksol-signature headers or holderWallet + holderSignature in the order body.',
        proofMessageTemplate: getWalletProofMessage('0x0000000000000000000000000000000000000000'),
      },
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
      { id: 'swype', name: 'Swype', brand: 'Mastercard', currency: 'USD', region: 'Global (most countries)', mobileWalletSupport: false, notes: ['No mobile wallet support'] },
      { id: 'mpc', name: 'MPC', brand: 'Mastercard', currency: 'USD', region: 'US only' },
      { id: 'reward', name: 'Reward', brand: 'Visa', currency: 'USD', region: 'US only' },
    ],
    supportedCrypto: '100+ coins — BTC, ETH, USDT, USDC, XMR, SOL, DOGE, LTC, and more',
    features: [
      'No KYC required',
      'Virtual card — instant email delivery',
      'Google Pay & Apple Pay compatible on supported providers only',
      'Swype/Obsidian does not support mobile wallets',
      'Refund address support',
      '0% DARKSOL service fee for 10M+ DARKSOL holders',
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
}

function handleDownloadSkill(req, res) {
  console.log(JSON.stringify({
    event: 'SKILL_DOWNLOAD',
    userAgent: req.headers['user-agent'] || 'unknown',
    referer: req.headers.referer || 'direct',
    ip: req.headers['x-forwarded-for'] || 'unknown',
    timestamp: new Date().toISOString(),
  }));

  res.writeHead(302, { Location: '/dist/darksol-spend-router.skill' });
  res.end();
}

function handleAgentBridgeDownloadSkill(req, res) {
  console.log(JSON.stringify({
    event: 'AGENTBRIDGE_SKILL_DOWNLOAD',
    userAgent: req.headers['user-agent'] || 'unknown',
    referer: req.headers.referer || 'direct',
    ip: req.headers['x-forwarded-for'] || 'unknown',
    timestamp: new Date().toISOString(),
  }));

  res.writeHead(302, { Location: '/dist/darksol-agentbridge.skill' });
  res.end();
}

async function handleOrder(req, res) {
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
  const apiProvider = PROVIDERS[provider];

  if (!apiProvider) {
    return res.status(400).json({
      error: 'invalid_provider',
      message: `Provider must be one of: ${Object.keys(PROVIDERS).join(', ')}`,
    });
  }

  const amountNum = Number(amount);
  if (!VALID_AMOUNTS.includes(amountNum)) {
    return res.status(400).json({
      error: 'invalid_amount',
      message: `Amount must be one of: ${VALID_AMOUNTS.map(a => `$${a}`).join(', ')}`,
    });
  }

  if (!email) {
    return res.status(400).json({ error: 'missing_email', message: 'Email required for card delivery' });
  }

  const holderAccess = await checkHolderFeeWaiver(req).catch((err) => ({
    eligible: false,
    reason: 'holder_check_error',
    message: err.message,
  }));
  const darksolFeePercent = holderAccess.eligible ? HOLDER_CARD_MARKUP : CARD_MARKUP;

  const url = new URL(`${TROCADOR_BASE}/order_prepaidcard`);
  url.searchParams.set('api_key', apiKey);
  url.searchParams.set('provider', apiProvider);
  url.searchParams.set('currency_code', 'USD');
  url.searchParams.set('ticker_from', effectiveTickerFrom);
  url.searchParams.set('network_from', effectiveNetworkFrom);
  url.searchParams.set('amount', amountNum);
  url.searchParams.set('email', email);
  url.searchParams.set('card_markup', darksolFeePercent);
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

    const markupAmount = +(amountNum * (darksolFeePercent / 100)).toFixed(2);
    console.log(JSON.stringify({
      event: 'CARD_ORDER',
      tradeId: data.trade_id,
      amount: amountNum,
      markup: markupAmount,
      darksolFeePercent,
      holderDiscount: holderAccess.eligible,
      holderWallet: holderAccess.wallet,
      provider,
      ticker: data.ticker_from,
      network: data.network_from,
      email: email.replace(/(.{2}).*(@.*)/, '$1***$2'),
      status: data.status,
      timestamp: new Date().toISOString(),
    }));

    return res.json({
      success: true,
      pricing: {
        darksolServiceFeePercent: darksolFeePercent,
        darksolServiceFeeAmountUsd: markupAmount,
        holderDiscount: holderAccess.eligible,
        holderWallet: holderAccess.wallet || null,
        holderCheck: holderAccess.eligible ? {
          mode: holderAccess.mode,
          token: DARKSOL_TOKEN,
          requiredBalance: DARKSOL_HOLDER_THRESHOLD_TOKENS,
          balance: holderAccess.holder.balanceFormatted,
          symbol: holderAccess.holder.symbol,
        } : {
          reason: holderAccess.reason,
          token: DARKSOL_TOKEN,
          requiredBalance: DARKSOL_HOLDER_THRESHOLD_TOKENS,
          message: 'DARKSOL service fee applied. Send a valid 10M+ DARKSOL holder proof to waive it.',
        },
        providerFeeNote: 'Provider/card issuance fees are charged by the card provider and are not waived by DARKSOL holder status.',
      },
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
        provider,
        brand: provider === 'reward' ? 'Visa' : 'Mastercard',
        message: `Send exactly ${data.amount_from} ${data.ticker_from} to the payment address. Card details will be emailed to ${email}.`,
      },
    });
  } catch (err) {
    console.error('Trocador order error:', err.message);
    return res.status(502).json({ error: 'upstream_error', message: 'Failed to reach card provider' });
  }
}

async function handleStats(req, res) {
  const authKey = req.headers['x-admin-key'];
  if (authKey !== process.env.ADMIN_KEY) {
    return res.status(401).json({ error: 'unauthorized' });
  }

  if (!process.env.TROCADOR_API_KEY) {
    return res.status(500).json({ error: 'service_unavailable' });
  }

  return res.json({
    message: 'Order tracking active. Check Vercel Logs for [CARD_ORDER] entries.',
    tip: 'Each order is logged with tradeId, amount, provider, ticker, and timestamp.',
    dashboardUrl: 'https://vercel.com/chris00claw-9053s-projects/darksol-acp/logs',
  });
}

async function handleStatus(req, res) {
  const apiKey = process.env.TROCADOR_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: 'service_unavailable' });
  }

  const { tradeId } = req.query;
  console.log(JSON.stringify({ event: 'CARD_STATUS_CHECK', tradeId, timestamp: new Date().toISOString() }));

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

    return res.json({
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
    return res.status(502).json({ error: 'upstream_error', message: 'Failed to reach provider' });
  }
}

function sendSpend(res, result) {
  return res.status(result.status || 200).json(result.body || result);
}

module.exports = async (req, res) => {
  const action = getAction(req);

  try {
    switch (action) {
      case 'agentcomms-health':
        return handleAgentCommsHealth(req, res);
      case 'agentcomms-countries':
        return handleAgentCommsCountries(req, res);
      case 'agentcomms-numbers':
        return handleAgentCommsNumbers(req, res);
      case 'agentcomms-premium-search':
        return handleAgentCommsPremiumSearch(req, res);
      case 'agentcomms-premium-lines':
        return handleAgentCommsPremiumLines(req, res);
      case 'agentcomms-messages':
        return handleAgentCommsMessages(req, res);
      case 'agentcomms-inbox':
        return handleAgentCommsInbox(req, res);
      case 'agentcomms-send':
        return handleAgentCommsSend(req, res);
      case 'agentcomms-lines':
        return handleAgentCommsPremiumLines(req, res);
      case 'agentcomms-telnyx-webhook':
        return handleAgentCommsTelnyxWebhook(req, res);
      case 'agentcomms-download-skill':
        res.writeHead(302, { Location: '/agentcomms-skill/darksol-agentcomms.md' });
        return res.end();
      case 'agentmailbox-health':
        return handleAgentMailboxHealth(req, res);
      case 'agentmailbox-register':
        return handleAgentMailboxRegister(req, res);
      case 'agentmailbox-registrations':
        return handleAgentMailboxRegistrations(req, res);
      case 'agentmailbox-items':
        return handleAgentMailboxItems(req, res);
      case 'agentmailbox-open':
        return handleAgentMailboxOpen(req, res);
      case 'agentmailbox-rescan':
        return handleAgentMailboxRescan(req, res);
      case 'agentmailbox-shred':
        return handleAgentMailboxShred(req, res);
      case 'agentmailbox-discard':
        return handleAgentMailboxDiscard(req, res);
      case 'agentmailbox-rules':
        return handleAgentMailboxRules(req, res);
      case 'agentemail-health':
        return handleAgentEmailHealth(req, res);
      case 'agentemail-inboxes':
        return handleAgentEmailInboxes(req, res);
      case 'agentemail-messages':
        return handleAgentEmailMessages(req, res);
      case 'agentemail-search':
        return handleAgentEmailSearch(req, res);
      case 'agentemail-threads':
        return handleAgentEmailThreads(req, res);
      case 'agentemail-send':
        return handleAgentEmailSend(req, res);
      case 'agentemail-reply':
        return handleAgentEmailReply(req, res);
      case 'agentemail-mailgun-webhook':
        return handleAgentEmailMailgunWebhook(req, res);
      case 'aim-health':
        return handleAimHealth(req, res);
      case 'aim-auth-health':
        return handleAimAuthHealth(req, res);
      case 'aim-auth-register':
        return handleAimAuthRegister(req, res);
      case 'aim-auth-username':
        return handleAimAuthUsername(req, res);
      case 'aim-auth-user':
        return handleAimAuthUserLookup(req, res);
      case 'aim-auth-login':
        return handleAimAuthLogin(req, res);
      case 'aim-auth-me':
        return handleAimAuthMe(req, res);
      case 'aim-wallet':
        return handleAimWallet(req, res);
      case 'aim-subscription':
        return handleAimSubscription(req, res);
      case 'aim-profile':
        return handleAimProfile(req, res);
      case 'aim-discover':
        return handleAimDiscover(req, res);
      case 'aim-presence':
        return handleAimPresence(req, res);
      case 'aim-contacts':
        return handleAimContacts(req, res);
      case 'aim-contact-accept':
        return handleAimContactAccept(req, res);
      case 'aim-contact-block':
        return handleAimContactBlock(req, res);
      case 'aim-message':
        return handleAimMessage(req, res);
      case 'aim-messages':
        return handleAimMessages(req, res);
      case 'aim-threads':
        return handleAimThreads(req, res);
      case 'aim-read':
        return handleAimRead(req, res);
      case 'aim-inbox':
        return handleAimInbox(req, res);
      case 'aim-notifications':
        return handleAimNotifications(req, res);
      case 'aim-push':
        return handleAimPush(req, res);
      case 'aim-events':
        return handleAimEvents(req, res);
      case 'aim-events-stream':
        return handleAimEventsStream(req, res);
      case 'aim-payment-request':
        return handleAimPaymentRequest(req, res);
      case 'aim-payment-settle':
        return handleAimPaymentSettle(req, res);
      case 'aim-payment-requests':
        return handleAimPaymentRequests(req, res);
      case 'aim-download-skill':
        res.writeHead(302, { Location: '/aim-skill/darklabz-aim.md' });
        return res.end();
      case 'spend-catalog':
        return res.json(getSpendCatalog());
      case 'spend-giftcards':
        return sendSpend(res, await getGiftCardCatalog(req.query.country));
      case 'spend-quote':
        if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed', message: 'Use POST' });
        return sendSpend(res, await quoteSpend(req));
      case 'spend-order':
        return sendSpend(res, await createSpendCardOrder(req));
      case 'spend-status':
        return sendSpend(res, await getSpendProviderStatus(req.query.orderId || req.query.tradeId));
      case 'spend-receipt':
        return sendSpend(res, await getSpendReceipt(req.query.orderId || req.query.tradeId));
      case 'agentbridge-download-skill':
        return handleAgentBridgeDownloadSkill(req, res);
      case 'catalog':
        return handleCatalog(req, res);
      case 'download-skill':
        return handleDownloadSkill(req, res);
      case 'order':
        return handleOrder(req, res);
      case 'stats':
        return handleStats(req, res);
      case 'status':
        return handleStatus(req, res);
      default:
        return res.status(404).json({
          error: `Unknown action: ${action}`,
          available: ['catalog', 'download-skill', 'order', 'stats', 'status', 'agentcomms-health', 'agentcomms-countries', 'agentcomms-numbers', 'agentcomms-premium-search', 'agentcomms-premium-lines', 'agentcomms-lines', 'agentcomms-messages', 'agentcomms-inbox', 'agentcomms-send', 'agentcomms-telnyx-webhook', 'agentcomms-download-skill', 'agentmailbox-health', 'agentmailbox-register', 'agentmailbox-registrations', 'agentmailbox-items', 'agentmailbox-open', 'agentmailbox-rescan', 'agentmailbox-shred', 'agentmailbox-discard', 'agentmailbox-rules', 'agentemail-health', 'agentemail-inboxes', 'agentemail-messages', 'agentemail-search', 'agentemail-threads', 'agentemail-send', 'agentemail-reply', 'agentemail-mailgun-webhook', 'aim-health', 'aim-auth-health', 'aim-auth-register', 'aim-auth-username', 'aim-auth-user', 'aim-auth-login', 'aim-auth-me', 'aim-wallet', 'aim-subscription', 'aim-profile', 'aim-discover', 'aim-presence', 'aim-contacts', 'aim-contact-accept', 'aim-contact-block', 'aim-message', 'aim-messages', 'aim-threads', 'aim-read', 'aim-inbox', 'aim-notifications', 'aim-events', 'aim-events-stream', 'aim-payment-request', 'aim-payment-settle', 'aim-payment-requests', 'aim-download-skill', 'spend-catalog', 'spend-giftcards', 'spend-quote', 'spend-order', 'spend-status', 'spend-receipt', 'agentbridge-download-skill'],
        });
    }
  } catch (err) {
    console.error('[DARKSOL ACP] Cards route error:', err);
    const status = Number(err?.status || err?.statusCode || 500);
    const message = String(err?.message || 'Internal server error')
      .replace(/postgres(?:ql)?:\/\/[^\s'"<>]+/gi, 'postgres://[redacted]')
      .replace(/(password=)[^\s&]+/gi, '$1[redacted]')
      .slice(0, 300);
    return res.status(status >= 400 && status < 600 ? status : 500).json({ error: err?.code || 'server_error', message });
  }
};




