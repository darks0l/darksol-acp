const crypto = require('crypto');

const BANKR_API_BASE = (process.env.BANKR_API_BASE || 'https://api.bankr.bot').replace(/\/$/, '');

function nowIso() { return new Date().toISOString(); }
function sha(input, len = 24) { return crypto.createHash('sha256').update(String(input)).digest('hex').slice(0, len); }
function getPartnerKey() { return process.env.BANKR_PARTNER_KEY || process.env.BANKR_API_KEY || ''; }
function boolEnv(name, fallback = false) {
  const value = process.env[name];
  if (value === undefined || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}
function configured() { return Boolean(getPartnerKey()); }
function mask(value) {
  const s = String(value || '');
  if (!s) return null;
  if (s.startsWith('0x') && s.length >= 10) return `${s.slice(0, 6)}…${s.slice(-4)}`;
  return `${s.slice(0, 6)}…${s.slice(-4)}`;
}
function firstString(...values) {
  for (const value of values) if (typeof value === 'string' && value.trim()) return value.trim();
  return null;
}
function envString(name, fallback) {
  const value = firstString(process.env[name]);
  return value || fallback;
}
function normalizeWalletResponse(data = {}) {
  const wallet = data.wallet || data.data || data.result || data;
  const evmAddress = firstString(
    wallet.evmAddress,
    wallet.address,
    wallet.walletAddress,
    wallet.evm?.address,
    wallet.addresses?.evm,
    wallet.addresses?.base,
    Array.isArray(wallet.addresses) ? wallet.addresses.find((a) => a?.chain === 'base' || a?.chain === 'ethereum')?.address : null,
  );
  const solAddress = firstString(
    wallet.solAddress,
    wallet.solanaAddress,
    wallet.solana?.address,
    wallet.addresses?.solana,
    wallet.addresses?.sol,
    Array.isArray(wallet.addresses) ? wallet.addresses.find((a) => ['solana', 'sol'].includes(a?.chain))?.address : null,
  );
  return {
    status: 'provisioned',
    provider: 'bankr',
    mode: 'partner_api',
    bankrWalletId: firstString(wallet.id, wallet.walletId, wallet.bankrWalletId),
    evmAddress,
    solAddress,
    supportedChains: Array.isArray(wallet.supportedChains) ? wallet.supportedChains : ['base', 'ethereum', 'polygon', 'unichain', ...(solAddress ? ['solana'] : [])],
    preferredFunding: { asset: envString('AIM_BANKR_DEFAULT_ASSET', 'USDC'), chain: envString('AIM_BANKR_DEFAULT_CHAIN', 'base') },
    walletApiKeySecretLocation: wallet.apiKey || wallet.walletApiKey || wallet.secret ? 'bankr_partner_response_not_persisted' : undefined,
    providerReference: firstString(wallet.reference, wallet.publicReference),
    provisionedAt: nowIso(),
    rawShape: { topLevelKeys: Object.keys(wallet).slice(0, 30) },
    addressMasked: evmAddress ? mask(evmAddress) : null,
  };
}
async function bankrFetch(path, body, { idempotencyKey } = {}) {
  const key = getPartnerKey();
  if (!key) {
    const err = new Error('BANKR_PARTNER_KEY not configured');
    err.code = 'bankr_key_missing';
    err.status = 503;
    throw err;
  }
  const res = await fetch(`${BANKR_API_BASE}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': key,
      'x-partner-key': key,
      'authorization': `Bearer ${key}`,
      ...(idempotencyKey ? { 'idempotency-key': idempotencyKey, 'x-idempotency-key': idempotencyKey } : {}),
    },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.message || data.error || `Bankr wallet provisioning failed with ${res.status}`);
    err.status = res.status >= 500 ? 502 : res.status;
    err.code = data.error || data.code || 'bankr_wallet_error';
    err.details = data;
    throw err;
  }
  return data;
}
async function provisionBankrWallet({ user, agentId, username, displayName, idempotencyKey } = {}) {
  const key = idempotencyKey || `darklabz-aim-wallet-${sha(user?.id || agentId || username || crypto.randomBytes(8).toString('hex'), 24)}`;
  const body = {
    idempotencyKey: key,
    externalUserId: user?.id,
    agentId,
    username,
    displayName,
    label: `DarkLabz AIM ${username || agentId || 'agent'}`,
    chains: ['base', 'ethereum', 'polygon', 'unichain', ...(boolEnv('AIM_BANKR_PROVISION_SOLANA', true) ? ['solana'] : [])],
    defaultChain: envString('AIM_BANKR_DEFAULT_CHAIN', 'base'),
    defaultAsset: envString('AIM_BANKR_DEFAULT_ASSET', 'USDC'),
    keyMode: envString('AIM_BANKR_KEY_MODE', 'read_only'),
    metadata: { service: 'darklabz-aim', source: 'aim-auth-register' },
  };
  const attempts = [
    '/partner/wallets',
    '/agent/wallets',
    '/wallets',
  ];
  let lastErr;
  for (const path of attempts) {
    try {
      const data = await bankrFetch(path, body, { idempotencyKey: key });
      return { ...normalizeWalletResponse(data), idempotencyKey: key, endpoint: path };
    } catch (err) {
      lastErr = err;
      if (![404, 405].includes(Number(err.status))) break;
    }
  }
  throw lastErr;
}
function provisioningUnavailable(reason = 'not_configured') {
  return {
    status: 'pending',
    provider: 'bankr',
    mode: 'partner_api',
    reason,
    configured: configured(),
    updatedAt: nowIso(),
  };
}

module.exports = { configured, provisionBankrWallet, provisioningUnavailable, normalizeWalletResponse };
