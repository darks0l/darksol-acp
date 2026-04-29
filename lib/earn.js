const crypto = require('crypto');

const DEFAULT_BASE_URL = 'https://acp.darksol.net';

function nowIso() {
  return new Date().toISOString();
}

function makeId(prefix, input = '') {
  const seed = `${prefix}:${input}:${Date.now()}:${Math.random()}`;
  return `${prefix}_${crypto.createHash('sha256').update(seed).digest('hex').slice(0, 16)}`;
}

function makeHash(payload) {
  return `sha256:${crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex')}`;
}

function baseUrl(req) {
  const host = req?.headers?.host;
  const proto = req?.headers?.['x-forwarded-proto'] || 'https';
  return host ? `${proto}://${host}` : DEFAULT_BASE_URL;
}

const PARTNER_ROUTES = [
  {
    id: 'bankr.referral',
    name: 'Bankr referral loop',
    status: 'draft',
    category: 'referrals',
    description: 'Track invite/referral intent for Bankr-native creator, agent, and builder campaigns. Attribution is staged until partner-side payout hooks are connected.',
    rewardModel: 'partner-defined',
    settlement: 'pending_partner_hook',
  },
  {
    id: 'x402.service',
    name: 'x402 paid service route',
    status: 'live-design',
    category: 'agent-services',
    description: 'Package a skill, feed, API, or agent action as a paid x402 service and attach receipt metadata for downstream accounting.',
    rewardModel: 'per-request USDC',
    settlement: 'x402 facilitator',
  },
  {
    id: 'affiliate.link',
    name: 'Affiliate/partner link',
    status: 'draft',
    category: 'affiliates',
    description: 'Generate tagged outbound links with campaign metadata and receipt-style tracking for manual or automated reconciliation.',
    rewardModel: 'CPA / revshare / manual bounty',
    settlement: 'external_partner',
  },
  {
    id: 'creator.drop',
    name: 'Creator bounty/drop',
    status: 'draft',
    category: 'creator-bounties',
    description: 'Create a small campaign brief for posts, demos, referrals, or usage challenges, then issue claim receipts for completed actions.',
    rewardModel: 'fixed bounty or prize pool',
    settlement: 'manual_or_onchain',
  },
];

function getCatalog() {
  return {
    service: 'darksol-earnhub',
    version: '0.1.0',
    status: 'tomorrow-preview',
    description: 'EarnHub is the inverse of SpendHub: routes for agents, creators, and builders to turn attention, referrals, paid APIs, bounties, and partner actions into trackable revenue.',
    positioning: 'SpendHub turns crypto into utility. EarnHub turns activity into income.',
    defaults: {
      payoutAsset: 'USDC',
      network: 'base',
      attributionWindowDays: 30,
    },
    routes: PARTNER_ROUTES,
    endpoints: {
      catalog: 'GET /api/earn/catalog',
      opportunities: 'GET /api/earn/opportunities',
      createLink: 'POST /api/earn/link',
      receipt: 'GET /api/earn/receipt?id=<id>',
    },
    launchNotes: [
      'Preview page and API catalog are safe to announce tomorrow.',
      'Bankr route is intentionally positioned as a partner/referral loop until payout hooks are finalized.',
      'No automatic public payout claims are made yet.',
    ],
  };
}

function getOpportunities() {
  return {
    success: true,
    generatedAt: nowIso(),
    opportunities: PARTNER_ROUTES.map((route) => ({
      ...route,
      cta: route.id === 'x402.service' ? 'Package an endpoint as paid x402' : route.id === 'bankr.referral' ? 'Create Bankr referral campaign' : route.id === 'affiliate.link' ? 'Create tagged partner link' : 'Create bounty brief',
      readiness: route.status === 'live-design' ? 'ready_for_internal_use' : 'preview_ready',
    })),
  };
}

function createLink(req) {
  if (req.method !== 'POST') {
    return { status: 405, body: { error: 'method_not_allowed', message: 'Use POST' } };
  }

  const body = req.body || {};
  const route = PARTNER_ROUTES.find((item) => item.id === body.route);
  if (!route) {
    return {
      status: 400,
      body: {
        error: 'invalid_route',
        message: 'route must be one of the EarnHub route IDs',
        routes: PARTNER_ROUTES.map((item) => item.id),
      },
    };
  }

  const campaign = String(body.campaign || body.name || 'darksol-earn').trim().slice(0, 80);
  const destination = String(body.destination || body.url || '').trim();
  const wallet = String(body.wallet || body.payoutWallet || '').trim();
  const id = makeId('earn', `${route.id}:${campaign}:${destination}:${wallet}`);
  const params = new URLSearchParams({ route: route.id, campaign, ref: id });
  if (destination) params.set('to', destination);

  const link = `${baseUrl(req)}/earn?${params.toString()}`;
  const payload = {
    id,
    route: route.id,
    campaign,
    destination: destination || null,
    payoutWallet: wallet || null,
    link,
    createdAt: nowIso(),
    status: 'created',
  };

  return {
    status: 200,
    body: {
      success: true,
      earnLink: payload,
      receiptHash: makeHash(payload),
      note: 'Preview attribution link created. Store this response client-side until persistent EarnHub campaign storage is connected.',
    },
  };
}

function getReceipt(req) {
  const id = req.query?.id || req.query?.ref || '';
  if (!id) return { status: 400, body: { error: 'missing_id', message: 'id query parameter required' } };

  const payload = {
    type: 'darksol_earnhub_receipt',
    id,
    status: 'preview_attribution_record',
    issuedAt: nowIso(),
    note: 'EarnHub v0.1 receipt shell. Persistent conversion/payout reconciliation comes next.',
  };

  return {
    status: 200,
    body: {
      success: true,
      receipt: {
        ...payload,
        receiptHash: makeHash(payload),
      },
    },
  };
}

module.exports = {
  getCatalog,
  getOpportunities,
  createLink,
  getReceipt,
};
