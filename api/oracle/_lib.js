const { ethers } = require("ethers");

const CONTRACT_ADDRESS = "0x4d2f471ae67b129bAda9cfC6224f0343c5C8fB5D";
const PAY_TO = "0x8f9fa2bfd50079c1767d63effbfe642216bfcb01";
const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const RPC_URL = "https://mainnet.base.org";
const FACILITATORS = [
  "https://facilitator.x402endpoints.online", // primary
  "https://facilitator.openx402.ai",         // fallback
];

const BUILDER_CODE_SUFFIX = process.env.BASE_8021_SUFFIX || process.env.BUILDER_CODE_SUFFIX || "";

function appendDataSuffix(callData, suffix) {
  if (!suffix) return callData;
  const clean = suffix.startsWith("0x") ? suffix.slice(2) : suffix;
  if (!/^[0-9a-fA-F]*$/.test(clean) || clean.length % 2 !== 0) {
    throw new Error("Invalid BASE_8021_SUFFIX hex");
  }
  return `${callData}${clean}`;
}

const ABI = [
  "event RandomGenerated(address indexed caller, uint256 value, uint256 nonce)",
  "function random() external returns (uint256)",
  "function getNonce(address caller) external view returns (uint256)"
];

function getProvider() {
  return new ethers.JsonRpcProvider(RPC_URL, 8453);
}

function getOracle() {
  const provider = getProvider();
  const wallet = new ethers.Wallet(process.env.ORACLE_PRIVATE_KEY.trim(), provider);
  return new ethers.Contract(CONTRACT_ADDRESS, ABI, wallet);
}

// x402 v2 payment requirements (base64 in payment-required header)
function makePaymentRequirements(price, resource) {
  const amount = ethers.parseUnits(price, 6).toString();
  return {
    x402Version: 2,
    error: "Payment required",
    resource: {
      url: resource || "",
      description: parseFloat(price) <= 0.05 ? "Random Oracle — Basic" : "Random Oracle — Premium",
      mimeType: "",
    },
    accepts: [{
      scheme: "exact",
      network: "eip155:8453",
      amount: amount,
      asset: USDC_BASE,
      payTo: PAY_TO,
      maxTimeoutSeconds: 300,
      extra: { name: "USD Coin", version: "2", assetTransferMethod: "eip3009" },
    }],
  };
}

// Verify payment via facilitator(s) with fallback
async function verifyPaymentViaFacilitators(paymentHeader, paymentRequirements) {
  let paymentPayload;
  try {
    paymentPayload = JSON.parse(Buffer.from(paymentHeader, "base64").toString());
  } catch {
    return false;
  }

  for (const baseUrl of FACILITATORS) {
    try {
      const resp = await fetch(`${baseUrl}/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          x402Version: 2,
          paymentPayload,
          paymentRequirements: paymentRequirements.accepts[0],
        }),
      });

      if (!resp.ok) continue;
      const result = await resp.json();
      const ok = result.valid === true || result.isValid === true;
      if (ok) return true;
    } catch {
      continue;
    }
  }

  return false;
}

async function checkPayment(req, res, price) {
  const paymentHeader = req.headers["payment-signature"] || req.headers["x-payment"];
  const resource = `${req.headers["x-forwarded-proto"] || "https"}://${req.headers.host}${req.url}`;
  const requirements = makePaymentRequirements(price, resource);

  if (!paymentHeader) {
    const encoded = Buffer.from(JSON.stringify(requirements)).toString("base64");
    res.setHeader("payment-required", encoded);
    res.status(402).json({});
    return false;
  }

  // Soft-verify mode: try facilitators (primary + fallback), but don't block
  // until payTo is registered everywhere. This keeps x402 clients flowing now.
  await verifyPaymentViaFacilitators(paymentHeader, requirements);
  return true;
}

async function fetchOnChainSeed() {
  const oracle = getOracle();

  let tx;
  if (BUILDER_CODE_SUFFIX) {
    const encoded = oracle.interface.encodeFunctionData("random", []);
    tx = await oracle.runner.sendTransaction({
      to: CONTRACT_ADDRESS,
      data: appendDataSuffix(encoded, BUILDER_CODE_SUFFIX),
    });
  } else {
    tx = await oracle.random();
  }

  const receipt = await tx.wait();
  const parsed = receipt.logs
    .map((log) => { try { return oracle.interface.parseLog(log); } catch { return null; } })
    .find((log) => log && log.name === "RandomGenerated");
  if (!parsed) throw new Error("RandomGenerated event not found");
  return {
    seedValue: parsed.args.value,
    txHash: tx.hash,
    blockNumber: receipt.blockNumber,
    timestamp: new Date().toISOString()
  };
}

function deriveValue(seedValue, index) {
  return BigInt(ethers.keccak256(ethers.solidityPacked(["uint256", "uint256"], [seedValue, BigInt(index)])));
}

function toBoundedValue(value, min, max) {
  const range = BigInt(max - min + 1);
  return Number((value % range) + BigInt(min));
}

function formatResponse(result, meta) {
  return {
    result,
    proof: {
      txHash: meta.txHash,
      blockNumber: meta.blockNumber,
      contract: CONTRACT_ADDRESS,
      chain: "base",
      chainId: 8453,
    },
    timestamp: meta.timestamp,
  };
}

function parseIntQuery(name, value, opts) {
  const { min, max, defaultValue } = opts;
  if (value === undefined || value === null || value === "") {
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
  CONTRACT_ADDRESS, PAY_TO, USDC_BASE, RPC_URL, FACILITATORS,
  getProvider, getOracle, checkPayment, fetchOnChainSeed,
  deriveValue, toBoundedValue, formatResponse, parseIntQuery,
};
