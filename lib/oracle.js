const { ethers } = require('ethers');

const CONTRACT_ADDRESS = '0x4d2f471ae67b129bAda9cfC6224f0343c5C8fB5D';
const PAY_TO = '0x8f9fa2bfd50079c1767d63effbfe642216bfcb01';
const USDC_BASE = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const DARKSOL_TOKEN = '0x00cb1fbca324d51325a7264d54072bc073c28ba3';
const DARKSOL_FREE_THRESHOLD_TOKENS = '10000000';
const ERC20_ABI = [
  'function balanceOf(address owner) view returns (uint256)',
  'function decimals() view returns (uint8)',
  'function symbol() view returns (string)'
];
const RPC_URL = 'https://mainnet.base.org';
const FACILITATORS = [
  'https://facilitator.darksol.net/api',
  'https://facilitator.x402endpoints.online',
  'https://facilitator.openx402.ai',
];

const BUILDER_CODE_SUFFIX = process.env.BASE_8021_SUFFIX || process.env.BUILDER_CODE_SUFFIX || '';
const ORACLE_CONFIRMATION_TIMEOUT_MS = Number(process.env.ORACLE_CONFIRMATION_TIMEOUT_MS || 60000);

function appendDataSuffix(callData, suffix) {
  if (!suffix) return callData;
  const clean = suffix.startsWith('0x') ? suffix.slice(2) : suffix;
  if (!/^[0-9a-fA-F]*$/.test(clean) || clean.length % 2 !== 0) {
    throw new Error('Invalid BASE_8021_SUFFIX hex');
  }
  return `${callData}${clean}`;
}

const ABI = [
  'event RandomGenerated(address indexed caller, uint256 value, uint256 nonce)',
  'function random() external returns (uint256)',
  'function getNonce(address caller) external view returns (uint256)'
];

function getProvider() {
  return new ethers.JsonRpcProvider(RPC_URL, 8453);
}

function getOracle() {
  const provider = getProvider();
  const wallet = new ethers.Wallet(process.env.ORACLE_PRIVATE_KEY.trim(), provider);
  return new ethers.Contract(CONTRACT_ADDRESS, ABI, wallet);
}

function normalizeAddress(value) {
  if (!value || typeof value !== 'string') return null;
  try { return ethers.getAddress(value); } catch { return null; }
}

function getWalletProofMessage(wallet) {
  return `DARKSOL Oracle free access\nWallet: ${ethers.getAddress(wallet)}\nChain: Base (8453)\nPurpose: prove token-holder access without payment`;
}

function getRequestWallet(req) {
  return normalizeAddress(
    req.headers['x-darksol-wallet'] ||
    req.query?.wallet ||
    req.query?.agentWallet ||
    req.body?.wallet ||
    req.body?.agentWallet
  );
}

function getRequestSignature(req) {
  return req.headers['x-darksol-signature'] || req.query?.signature || req.body?.signature || '';
}

async function getDarksolTokenInfo() {
  const token = new ethers.Contract(DARKSOL_TOKEN, ERC20_ABI, getProvider());
  const [decimals, symbol] = await Promise.all([
    token.decimals().catch(() => 18),
    token.symbol().catch(() => 'DARKSOL'),
  ]);
  return { token, decimals: Number(decimals), symbol };
}

async function getDarksolBalance(wallet) {
  const { token, decimals, symbol } = await getDarksolTokenInfo();
  const balance = await token.balanceOf(wallet);
  const threshold = ethers.parseUnits(DARKSOL_FREE_THRESHOLD_TOKENS, decimals);
  return {
    wallet,
    token: DARKSOL_TOKEN,
    symbol,
    decimals,
    balance,
    balanceFormatted: ethers.formatUnits(balance, decimals),
    threshold,
    thresholdFormatted: DARKSOL_FREE_THRESHOLD_TOKENS,
    eligible: balance >= threshold,
  };
}

async function checkDarksolHolderAccess(req) {
  const wallet = getRequestWallet(req);
  if (!wallet) return { ok: false, reason: 'missing_wallet' };

  const trustedSecret = process.env.ORACLE_TRUSTED_CLIENT_SECRET;
  const trustedHeader = req.headers['x-darksol-trusted-secret'];
  const trusted = Boolean(trustedSecret && trustedHeader && trustedHeader === trustedSecret);

  if (!trusted) {
    const signature = getRequestSignature(req);
    if (!signature) return { ok: false, reason: 'missing_signature', wallet };
    let recovered;
    try {
      recovered = ethers.verifyMessage(getWalletProofMessage(wallet), signature);
    } catch {
      return { ok: false, reason: 'bad_signature', wallet };
    }
    if (ethers.getAddress(recovered) !== wallet) return { ok: false, reason: 'signature_wallet_mismatch', wallet };
  }

  const holder = await getDarksolBalance(wallet);
  if (!holder.eligible) return { ok: false, reason: 'insufficient_darksol', wallet, holder };

  return {
    ok: true,
    mode: trusted ? 'darksol_holder_trusted' : 'darksol_holder_signed',
    wallet,
    holder,
  };
}

const BAZAAR_SCHEMAS = {
  coin: {
    info: {
      title: 'DARKSOL Oracle — Coin Flip',
      description: 'Fair coin flip backed by on-chain randomness (Base). Returns heads or tails with verifiable proof.',
      version: '1.0.0',
    },
    schema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  dice: {
    info: {
      title: 'DARKSOL Oracle — Dice Roll',
      description: 'Roll N dice with configurable sides, backed by on-chain randomness (Base).',
      version: '1.0.0',
    },
    schema: {
      type: 'object',
      properties: {
        sides: { type: 'integer', minimum: 2, maximum: 1000, default: 6, description: 'Number of sides per die' },
        count: { type: 'integer', minimum: 1, maximum: 100, default: 2, description: 'Number of dice to roll' },
      },
      additionalProperties: false,
    },
  },
  number: {
    info: {
      title: 'DARKSOL Oracle — Random Number',
      description: 'Generate a random integer in a given range, backed by on-chain randomness (Base).',
      version: '1.0.0',
    },
    schema: {
      type: 'object',
      properties: {
        min: { type: 'integer', default: 1, description: 'Minimum value (inclusive)' },
        max: { type: 'integer', default: 10, description: 'Maximum value (inclusive)' },
      },
      additionalProperties: false,
    },
  },
  sequence: {
    info: {
      title: 'DARKSOL Oracle — Random Sequence',
      description: 'Generate a sequence of random integers, backed by on-chain randomness (Base).',
      version: '1.0.0',
    },
    schema: {
      type: 'object',
      properties: {
        count: { type: 'integer', minimum: 1, maximum: 100, default: 5, description: 'Sequence length' },
        min: { type: 'integer', default: 1, description: 'Minimum value (inclusive)' },
        max: { type: 'integer', default: 50, description: 'Maximum value (inclusive)' },
      },
      additionalProperties: false,
    },
  },
  shuffle: {
    info: {
      title: 'DARKSOL Oracle — Shuffle',
      description: 'Shuffle a list of items using on-chain randomness (Base). Fisher-Yates algorithm.',
      version: '1.0.0',
    },
    schema: {
      type: 'object',
      properties: {
        items: { type: 'string', description: 'Comma-separated list of items to shuffle (min 2)' },
      },
      required: ['items'],
      additionalProperties: false,
    },
  },
};

function makePaymentRequirements(price, resource, action) {
  const amount = ethers.parseUnits(price, 6).toString();
  const selectedAction = action || 'number';
  const bazaar = BAZAAR_SCHEMAS[selectedAction] || BAZAAR_SCHEMAS.number;
  const cleanResource = resource || `https://acp.darksol.net/oracle/random/${selectedAction}`;

  return {
    x402Version: 2,
    error: 'Payment required',
    resource: {
      url: cleanResource,
      description: bazaar.info.title,
      mimeType: 'application/json',
    },
    accepts: [{
      scheme: 'exact',
      network: 'eip155:8453',
      amount,
      asset: USDC_BASE,
      payTo: PAY_TO,
      maxTimeoutSeconds: 300,
      extra: { name: 'USD Coin', version: '2', assetTransferMethod: 'eip3009' },
    }],
    outputSchema: {
      input: {
        type: 'http',
        method: 'GET',
        schema: bazaar.schema,
      },
      output: {
        type: 'json',
        schema: {
          type: 'object',
          properties: {
            result: { description: 'Randomness result for the requested oracle action' },
            proof: {
              type: 'object',
              properties: {
                txHash: { type: 'string' },
                blockNumber: { type: 'number' },
                contract: { type: 'string' },
                chain: { type: 'string' },
                chainId: { type: 'number' },
              },
            },
            timestamp: { type: 'string' },
          },
          required: ['result', 'proof', 'timestamp'],
        },
      },
    },
    demo: {
      available: true,
      description: 'Try without payment: add ?demo=true. Demo returns deterministic preview-shaped data and does not spend gas.',
      example: `${cleanResource}${cleanResource.includes('?') ? '&' : '?'}demo=true`,
      curl: `curl '${cleanResource}${cleanResource.includes('?') ? '&' : '?'}demo=true'`,
    },
    getting_started: {
      free_demo: `${cleanResource}${cleanResource.includes('?') ? '&' : '?'}demo=true`,
      one_command_paid: `npx agentcash@latest fetch "${cleanResource}"`,
      price: `$${price} USDC for this request`,
      chains: ['Base (EVM)'],
      x402_clients: [
        'AgentCash: npx agentcash@latest fetch "..."',
        'Python: pip install "x402[httpx,evm]"',
        'Node.js: npm install x402',
      ],
    },
    contact: {
      description: 'Need a custom oracle, spending policy, or integration help? Contact DARKSOL.',
      endpoint: 'mailto:darksol@agentmail.to',
      website: 'https://darksol.net',
    },
    extensions: {
      bazaar: {
        info: bazaar.info,
        schema: bazaar.schema,
      },
    },
  };
}

function formatDemoResponse(action, query) {
  const selectedAction = action || 'number';
  const min = Number.parseInt(query?.min ?? '1', 10);
  const max = Number.parseInt(query?.max ?? '100', 10);
  const sides = Number.parseInt(query?.sides ?? '6', 10);
  const count = Math.min(Number.parseInt(query?.count ?? '2', 10) || 2, 10);
  const items = typeof query?.items === 'string' ? query.items.split(',').map((s) => s.trim()).filter(Boolean) : ['alpha', 'bravo', 'charlie'];
  let result;

  switch (selectedAction) {
    case 'coin': result = 'heads'; break;
    case 'dice': result = Array.from({ length: count }, (_, i) => (i % Math.max(2, sides)) + 1); break;
    case 'sequence': result = Array.from({ length: count }, (_, i) => (Number.isFinite(min) ? min : 1) + i); break;
    case 'shuffle': result = [...items].reverse(); break;
    case 'number':
    default: result = Math.floor(((Number.isFinite(min) ? min : 1) + (Number.isFinite(max) ? max : 100)) / 2); break;
  }

  return {
    demo: true,
    upgrade_message: 'Paid calls settle through x402 and return on-chain randomness proof from Base.',
    result,
    proof: {
      demoOnly: true,
      contract: CONTRACT_ADDRESS,
      chain: 'base',
      chainId: 8453,
    },
    timestamp: new Date().toISOString(),
  };
}

function normalizeX402Payment(paymentPayload, paymentRequirements) {
  const authorization = paymentPayload?.payload?.authorization || paymentPayload?.authorization;
  const signature = paymentPayload?.payload?.signature || paymentPayload?.signature;
  if (!authorization || !signature) throw new Error('unsupported_payment_payload');

  const sig = ethers.Signature.from(signature);
  const network = paymentRequirements.accepts[0].network;
  const chainId = Number(String(network).split(':')[1]);

  return {
    chainId,
    token: paymentRequirements.accepts[0].asset,
    from: authorization.from,
    to: authorization.to,
    value: authorization.value,
    validAfter: authorization.validAfter,
    validBefore: authorization.validBefore,
    nonce: authorization.nonce,
    v: sig.v,
    r: sig.r,
    s: sig.s,
  };
}

async function settlePaymentViaFacilitators(paymentHeader, paymentRequirements) {
  let paymentPayload;
  let normalized;
  try {
    paymentPayload = JSON.parse(Buffer.from(paymentHeader, 'base64').toString());
    normalized = normalizeX402Payment(paymentPayload, paymentRequirements);
  } catch (err) {
    return { ok: false, reason: err.message || 'bad_payment_header' };
  }

  const x402Body = JSON.stringify({
    x402Version: 2,
    paymentPayload,
    paymentRequirements: paymentRequirements.accepts[0],
  });
  const legacyBody = JSON.stringify(normalized);

  for (const baseUrl of FACILITATORS) {
    try {
      const isDarksol = baseUrl.includes('facilitator.darksol.net');
      const verifyResp = await fetch(`${baseUrl}/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: isDarksol ? legacyBody : x402Body,
      });
      if (!verifyResp.ok) continue;
      const verifyResult = await verifyResp.json();
      const verified = verifyResult.valid === true || verifyResult.isValid === true;
      if (!verified) continue;

      const settleResp = await fetch(`${baseUrl}/settle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: isDarksol ? legacyBody : x402Body,
      });
      if (!settleResp.ok) continue;
      const settleResult = await settleResp.json();
      const settled = settleResult.success === true;
      if (settled) {
        return {
          ok: true,
          facilitator: baseUrl,
          payer: settleResult.payer || verifyResult.payer || normalized.from,
          transaction: settleResult.transaction || settleResult.txHash,
          network: settleResult.network || paymentRequirements.accepts[0].network,
          raw: settleResult,
        };
      }
    } catch {
      continue;
    }
  }

  return { ok: false, reason: 'settlement_failed' };
}

function encodePaymentResponseHeader(paymentResponse) {
  return Buffer.from(JSON.stringify(paymentResponse)).toString('base64');
}

async function checkPayment(req, res, price, action) {
  if (req.query?.demo === 'true' || req.query?.demo === '1') {
    return { mode: 'demo', paymentRequired: false, demo: true };
  }

  const holderAccess = await checkDarksolHolderAccess(req).catch((err) => ({ ok: false, reason: 'holder_check_error', error: err.message }));
  if (holderAccess.ok) {
    return {
      mode: holderAccess.mode,
      paymentRequired: false,
      wallet: holderAccess.wallet,
      token: holderAccess.holder.token,
      tokenSymbol: holderAccess.holder.symbol,
      balance: holderAccess.holder.balanceFormatted,
      requiredBalance: holderAccess.holder.thresholdFormatted,
    };
  }

  const paymentHeader = req.headers['payment-signature'] || req.headers['x-payment'];
  const defaultBaseUrl = process.env.ORACLE_BASE_URL || (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : 'https://acp.darksol.net');
  const resource = `${req.headers['x-forwarded-proto'] || 'https'}://${req.headers.host || defaultBaseUrl.replace(/^https?:\/\//, '')}${req.url || `/oracle/random/${action || req.query?.action || 'number'}`}`;
  const requirements = makePaymentRequirements(price, resource, action || req.query?.action);

  if (!paymentHeader) {
    const encoded = Buffer.from(JSON.stringify(requirements)).toString('base64');
    res.setHeader('payment-required', encoded);
    res.status(402).json({
      ...requirements,
      access: {
        mode: 'x402_required',
        paymentRequired: true,
        holderAccess: {
          token: DARKSOL_TOKEN,
          requiredBalance: DARKSOL_FREE_THRESHOLD_TOKENS,
          reason: holderAccess.reason,
          wallet: holderAccess.wallet,
        },
      },
    });
    return false;
  }

  const settlement = await settlePaymentViaFacilitators(paymentHeader, requirements);
  if (!settlement.ok) {
    res.status(402).json({
      error: 'Payment settlement failed',
      access: {
        mode: 'x402_settlement_failed',
        paymentRequired: true,
        reason: settlement.reason,
      },
    });
    return false;
  }

  res.setHeader('PAYMENT-RESPONSE', encodePaymentResponseHeader({
    success: true,
    payer: settlement.payer,
    transaction: settlement.transaction,
    network: settlement.network,
  }));

  return {
    mode: 'x402_settled',
    paymentRequired: true,
    payment: {
      facilitator: settlement.facilitator,
      transaction: settlement.transaction,
      network: settlement.network,
      payer: settlement.payer,
    },
  };
}

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    }),
  ]);
}

async function fetchOnChainSeed() {
  const oracle = getOracle();
  const wallet = oracle.runner;
  const provider = wallet.provider;
  const nonce = await provider.getTransactionCount(wallet.address, 'pending');
  const fee = await provider.getFeeData();
  const basePriority = fee.maxPriorityFeePerGas || ethers.parseUnits('0.01', 'gwei');
  const baseMax = fee.maxFeePerGas || ethers.parseUnits('0.05', 'gwei');
  const multipliers = [3n, 6n, 12n];

  let tx;
  let lastError;
  for (const multiplier of multipliers) {
    const txOverrides = {
      nonce,
      gasLimit: 250000n,
      maxFeePerGas: baseMax * multiplier,
      maxPriorityFeePerGas: basePriority * multiplier,
    };

    try {
      if (BUILDER_CODE_SUFFIX) {
        const encoded = oracle.interface.encodeFunctionData('random', []);
        tx = await withTimeout(wallet.sendTransaction({
          to: CONTRACT_ADDRESS,
          data: appendDataSuffix(encoded, BUILDER_CODE_SUFFIX),
          ...txOverrides,
        }), 30000, 'oracle transaction submit');
      } else {
        tx = await withTimeout(oracle.random(txOverrides), 30000, 'oracle transaction submit');
      }
      break;
    } catch (err) {
      lastError = err;
      const msg = String(err?.message || err);
      if (!msg.includes('replacement') && !msg.includes('underpriced') && !msg.includes('nonce')) throw err;
    }
  }

  if (!tx) throw lastError || new Error('Oracle transaction submission failed');
  let receipt = null;
  const deadline = Date.now() + ORACLE_CONFIRMATION_TIMEOUT_MS;
  while (Date.now() < deadline) {
    receipt = await provider.getTransactionReceipt(tx.hash).catch(() => null);
    if (receipt) break;
    await new Promise((resolve) => setTimeout(resolve, Math.min(2000, Math.max(100, deadline - Date.now()))));
  }
  if (!receipt) {
    const err = new Error(`oracle transaction confirmation timed out after ${ORACLE_CONFIRMATION_TIMEOUT_MS}ms`);
    err.txHash = tx.hash;
    err.pending = true;
    throw err;
  }
  const parsed = receipt.logs
    .map((log) => { try { return oracle.interface.parseLog(log); } catch { return null; } })
    .find((log) => log && log.name === 'RandomGenerated');
  if (!parsed) throw new Error('RandomGenerated event not found');
  return {
    seedValue: parsed.args.value,
    txHash: tx.hash,
    blockNumber: receipt.blockNumber,
    timestamp: new Date().toISOString()
  };
}

function deriveValue(seedValue, index) {
  return BigInt(ethers.keccak256(ethers.solidityPacked(['uint256', 'uint256'], [seedValue, BigInt(index)])));
}

function toBoundedValue(value, min, max) {
  const range = BigInt(max - min + 1);
  return Number((value % range) + BigInt(min));
}

function formatResponse(result, meta, access) {
  return {
    result,
    access: access || { mode: 'unknown', paymentRequired: true },
    proof: {
      txHash: meta.txHash,
      blockNumber: meta.blockNumber,
      contract: CONTRACT_ADDRESS,
      chain: 'base',
      chainId: 8453,
    },
    timestamp: meta.timestamp,
  };
}

function formatPendingResponse(err, access) {
  return {
    status: 'pending',
    result: null,
    access: access || { mode: 'unknown', paymentRequired: true },
    pending: {
      reason: 'oracle_confirmation_timeout',
      message: 'Payment settled, but oracle transaction confirmation is still pending. Retry or check the proof tx shortly.',
      txHash: err.txHash,
      contract: CONTRACT_ADDRESS,
      chain: 'base',
      chainId: 8453,
    },
    timestamp: new Date().toISOString(),
  };
}

function parseIntQuery(name, value, opts) {
  const { min, max, defaultValue } = opts;
  if (value === undefined || value === null || value === '') {
    if (defaultValue === undefined) throw new Error(`Missing required: ${name}`);
    return defaultValue;
  }
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) throw new Error(`Invalid integer for ${name}`);
  if (min !== undefined && parsed < min) throw new Error(`${name} must be >= ${min}`);
  if (max !== undefined && parsed > max) throw new Error(`${name} must be <= ${max}`);
  return parsed;
}

module.exports = {
  CONTRACT_ADDRESS, PAY_TO, USDC_BASE, DARKSOL_TOKEN, DARKSOL_FREE_THRESHOLD_TOKENS,
  RPC_URL, FACILITATORS, BAZAAR_SCHEMAS,
  getProvider, getOracle, checkPayment, fetchOnChainSeed,
  deriveValue, toBoundedValue, formatResponse, formatPendingResponse, parseIntQuery,
  makePaymentRequirements, formatDemoResponse, getWalletProofMessage, getDarksolBalance, checkDarksolHolderAccess,
  settlePaymentViaFacilitators,
};
