const crypto = require('crypto');

const BANKR_API_BASE = (process.env.BANKR_API_BASE || 'https://api.bankr.bot').replace(/\/$/, '');
const BANKR_ALLOWED_WALLET_KEY_PERMISSIONS = ['walletApiEnabled', 'agentApiEnabled', 'llmGatewayEnabled', 'tokenLaunchApiEnabled', 'readOnly'];
const DEFAULT_KEY_NAME = 'darklabz-aim';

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
function lowerArray(values = []) {
  return Array.from(new Set((Array.isArray(values) ? values : []).map((v) => String(v || '').trim()).filter(Boolean)));
}
function normalizePermissionBlock(permissions = {}, fallbackReadOnly = true) {
  const out = {};
  for (const key of BANKR_ALLOWED_WALLET_KEY_PERMISSIONS) {
    if (permissions[key] !== undefined) out[key] = Boolean(permissions[key]);
  }
  if (out.readOnly === undefined) out.readOnly = fallbackReadOnly;
  return out;
}
function normalizeAllowedRecipients(allowedRecipients = {}) {
  const evm = lowerArray(allowedRecipients.evm).map((v) => v.toLowerCase());
  const solana = lowerArray(allowedRecipients.solana);
  return {
    ...(evm.length ? { evm } : {}),
    ...(solana.length ? { solana } : {}),
  };
}
function summarizeWalletKey(apiKey = {}, { secret = null } = {}) {
  const keyId = firstString(apiKey.id, apiKey.keyId, apiKey.apiKeyId) || (secret && /^bk_usr_([^_]+)/.exec(secret)?.[1]) || null;
  return {
    id: keyId,
    name: firstString(apiKey.name) || null,
    isActive: apiKey.isActive !== undefined ? Boolean(apiKey.isActive) : true,
    createdAt: apiKey.createdAt || nowIso(),
    permissions: normalizePermissionBlock(apiKey.permissions || apiKey, false),
    allowedIps: lowerArray(apiKey.allowedIps),
    allowedRecipients: normalizeAllowedRecipients(apiKey.allowedRecipients || {}),
    secretRef: secret ? { present: true, preview: mask(secret), createdAt: nowIso() } : undefined,
  };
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
  const apiKeySecret = firstString(wallet.apiKey, wallet.walletApiKey, wallet.secret);
  const apiKeyMeta = wallet.apiKey && typeof wallet.apiKey === 'object' ? wallet.apiKey : (wallet.apiKeyMeta && typeof wallet.apiKeyMeta === 'object' ? wallet.apiKeyMeta : null);
  const summary = apiKeySecret || apiKeyMeta ? summarizeWalletKey(apiKeyMeta || {}, { secret: apiKeySecret }) : null;
  return {
    status: 'provisioned',
    provider: 'bankr',
    mode: 'partner_api',
    bankrWalletId: firstString(wallet.id, wallet.walletId, wallet.bankrWalletId),
    evmAddress,
    solAddress,
    supportedChains: Array.isArray(wallet.supportedChains) ? wallet.supportedChains : ['base', 'ethereum', 'polygon', 'unichain', ...(solAddress ? ['solana'] : [])],
    preferredFunding: { asset: envString('AIM_BANKR_DEFAULT_ASSET', 'USDC'), chain: envString('AIM_BANKR_DEFAULT_CHAIN', 'base') },
    walletApiKeyState: summary ? {
      activeKeyCount: 1,
      latest: summary,
      hasStoredSecret: Boolean(apiKeySecret),
      lastIssuedAt: summary.createdAt,
      generatedAtProvisioning: true,
    } : {
      activeKeyCount: 0,
      latest: null,
      hasStoredSecret: false,
      generatedAtProvisioning: false,
    },
    providerReference: firstString(wallet.reference, wallet.publicReference),
    provisionedAt: nowIso(),
    rawShape: { topLevelKeys: Object.keys(wallet).slice(0, 30) },
    addressMasked: evmAddress ? mask(evmAddress) : null,
  };
}
async function bankrRequest(method, path, body, { idempotencyKey, walletApiKey, timeoutMs = 15000 } = {}) {
  const key = walletApiKey || getPartnerKey();
  if (!key) {
    const err = new Error(walletApiKey ? 'BANKR wallet API key missing' : 'BANKR_PARTNER_KEY not configured');
    err.code = walletApiKey ? 'bankr_wallet_key_missing' : 'bankr_key_missing';
    err.status = 503;
    throw err;
  }
  const headers = {
    'content-type': 'application/json',
    ...(walletApiKey
      ? { 'x-api-key': key, authorization: `Bearer ${key}` }
      : { 'x-api-key': key, 'x-partner-key': key, authorization: `Bearer ${key}` }),
  };
  if (idempotencyKey) {
    headers['idempotency-key'] = idempotencyKey;
    headers['x-idempotency-key'] = idempotencyKey;
  }
  const res = await fetch(`${BANKR_API_BASE}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.message || data.error || `Bankr request failed with ${res.status}`);
    err.status = res.status >= 500 ? 502 : res.status;
    err.code = data.error || data.code || 'bankr_wallet_error';
    err.details = data;
    throw err;
  }
  return data;
}
async function bankrFetch(path, body, options = {}) {
  return bankrRequest('POST', path, body, options);
}
function makeWalletApiKeyRequest({
  name = DEFAULT_KEY_NAME,
  permissions = {},
  allowedIps = [],
  allowedRecipients = {},
} = {}) {
  return {
    name: String(name || DEFAULT_KEY_NAME).slice(0, 64),
    permissions: normalizePermissionBlock(permissions, true),
    allowedIps: lowerArray(allowedIps),
    allowedRecipients: normalizeAllowedRecipients(allowedRecipients),
  };
}
async function provisionBankrWallet({ user, agentId, username, displayName, idempotencyKey } = {}) {
  const key = idempotencyKey || `darklabz-aim-wallet-${sha(user?.id || agentId || username || crypto.randomBytes(8).toString('hex'), 24)}`;
  const writableAtProvision = boolEnv('AIM_BANKR_GENERATE_WRITABLE_KEY_ON_PROVISION', false);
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
    metadata: { service: 'darklabz-aim', source: 'aim-auth-register' },
    apiKey: makeWalletApiKeyRequest({
      name: `${DEFAULT_KEY_NAME}-bootstrap`,
      permissions: { walletApiEnabled: true, readOnly: !writableAtProvision },
    }),
  };
  const attempts = ['/partner/wallets', '/agent/wallets', '/wallets'];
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
async function generateWalletApiKey({ walletId, name, permissions, allowedIps, allowedRecipients }) {
  const identifier = firstString(walletId);
  if (!identifier) {
    const err = new Error('walletId is required to generate a Bankr wallet API key');
    err.code = 'wallet_id_required';
    err.status = 400;
    throw err;
  }
  const payload = makeWalletApiKeyRequest({ name, permissions, allowedIps, allowedRecipients });
  const data = await bankrRequest('POST', `/partner/wallets/${encodeURIComponent(identifier)}/api-keys`, payload);
  const secret = firstString(data.apiKey, data.secret, data.walletApiKey);
  if (!secret) {
    const err = new Error('Bankr did not return a wallet API key secret');
    err.code = 'bankr_wallet_key_missing_from_response';
    err.status = 502;
    err.details = data;
    throw err;
  }
  return {
    secret,
    summary: summarizeWalletKey({ ...payload, createdAt: nowIso() }, { secret }),
    raw: data,
  };
}
async function getWalletDetails(identifier) {
  const target = firstString(identifier);
  if (!target) {
    const err = new Error('wallet identifier required');
    err.code = 'wallet_id_required';
    err.status = 400;
    throw err;
  }
  return bankrRequest('GET', `/partner/wallets/${encodeURIComponent(target)}`);
}
async function executeWalletTransfer({ walletApiKey, tokenAddress, recipientAddress, amount, isNativeToken = false }) {
  if (!walletApiKey) {
    const err = new Error('walletApiKey is required for Bankr wallet transfer');
    err.code = 'bankr_wallet_key_missing';
    err.status = 503;
    throw err;
  }
  const payload = {
    tokenAddress: isNativeToken ? (tokenAddress || '0x0000000000000000000000000000000000000000') : String(tokenAddress || ''),
    recipientAddress: String(recipientAddress || '').trim(),
    amount: String(amount || '').trim(),
    isNativeToken: Boolean(isNativeToken),
  };
  if (!payload.recipientAddress || !payload.amount || (!payload.isNativeToken && !payload.tokenAddress)) {
    const err = new Error('tokenAddress, recipientAddress, and amount are required for Bankr wallet transfer');
    err.code = 'bankr_transfer_input_invalid';
    err.status = 400;
    throw err;
  }
  const data = await bankrRequest('POST', '/wallet/transfer', payload, { walletApiKey });
  return {
    success: Boolean(data.success !== false),
    txHash: firstString(data.txHash, data.hash),
    raw: data,
  };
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

module.exports = {
  configured,
  provisionBankrWallet,
  provisioningUnavailable,
  normalizeWalletResponse,
  generateWalletApiKey,
  getWalletDetails,
  executeWalletTransfer,
  summarizeWalletKey,
  normalizeAllowedRecipients,
  normalizePermissionBlock,
  mask,
};
