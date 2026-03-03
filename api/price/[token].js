// GET /api/price/:token — Live token price from onchain DEX router
// Queries the DEX router directly for a quote, converts via WETH/USD

const BASE_RPC = process.env.BASE_RPC_URL || 'https://mainnet.base.org';

// Well-known addresses on Base
const WETH = '0x4200000000000000000000000000000000000006';
const USDC_BASE = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';

// Uniswap V2 Router (BaseSwap / Aerodrome style)
const AERODROME_ROUTER = '0xcF77a3Ba9A5CA399B7c97c74d54e5b1Beb874E43';
// Uniswap V3 Quoter on Base
const UNISWAP_V3_QUOTER = '0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a';

// Minimal ABI fragments (hex-encoded function selectors)
const ROUTER_GET_AMOUNTS_OUT = '0xd06ca61f'; // getAmountsOut(uint256,address[])
const ERC20_DECIMALS = '0x313ce567';
const ERC20_SYMBOL = '0x95d89b41';

// Simple in-memory cache: { [token]: { price, timestamp } }
const priceCache = {};
const CACHE_TTL_MS = 30_000; // 30 seconds default

async function ethCall(to, data) {
  const resp = await fetch(BASE_RPC, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'eth_call',
      params: [{ to, data }, 'latest']
    })
  });
  const json = await resp.json();
  if (json.error) throw new Error(json.error.message);
  return json.result;
}

function padAddress(addr) {
  return addr.toLowerCase().replace('0x', '').padStart(64, '0');
}

function encodePath(addresses) {
  // For getAmountsOut: encode uint256 amount + address[] path
  const amount = '0000000000000000000000000000000000000000000000000de0b6b3a7640000'; // 1e18 (1 token worth)
  const offset = '0000000000000000000000000000000000000000000000000000000000000040'; // offset to array
  const length = (addresses.length).toString(16).padStart(64, '0');
  const addrs = addresses.map(a => padAddress(a)).join('');
  return ROUTER_GET_AMOUNTS_OUT + amount + offset + length + addrs;
}

async function getTokenDecimals(tokenAddress) {
  try {
    const result = await ethCall(tokenAddress, ERC20_DECIMALS);
    return parseInt(result, 16);
  } catch {
    return 18; // default
  }
}

async function getTokenSymbol(tokenAddress) {
  try {
    const result = await ethCall(tokenAddress, ERC20_SYMBOL);
    // Decode ABI string
    const hex = result.slice(2);
    const offset = parseInt(hex.slice(0, 64), 16) * 2;
    const length = parseInt(hex.slice(offset, offset + 64), 16);
    const strHex = hex.slice(offset + 64, offset + 64 + length * 2);
    return Buffer.from(strHex, 'hex').toString('utf8').replace(/\0/g, '');
  } catch {
    return 'UNKNOWN';
  }
}

async function getPriceViaRouter(tokenAddress) {
  // Path: token -> WETH -> USDC
  // This gives us the USDC value of 1 token unit
  const decimals = await getTokenDecimals(tokenAddress);
  
  // Encode 1 full token (10^decimals) as input amount
  const oneToken = BigInt(10) ** BigInt(decimals);
  const amountHex = oneToken.toString(16).padStart(64, '0');
  
  // Try token -> WETH -> USDC path first
  const path = [tokenAddress, WETH, USDC_BASE];
  const offset = '0000000000000000000000000000000000000000000000000000000000000040';
  const length = (path.length).toString(16).padStart(64, '0');
  const addrs = path.map(a => padAddress(a)).join('');
  const calldata = ROUTER_GET_AMOUNTS_OUT + amountHex + offset + length + addrs;
  
  try {
    const result = await ethCall(AERODROME_ROUTER, calldata);
    // Decode amounts array — last element is USDC amount
    const hex = result.slice(2);
    // Skip offset (64 chars) + length (64 chars), then each amount is 64 chars
    const amountsOffset = parseInt(hex.slice(0, 64), 16) * 2;
    const amountsLength = parseInt(hex.slice(amountsOffset, amountsOffset + 64), 16);
    const lastAmountHex = hex.slice(amountsOffset + 64 + (amountsLength - 1) * 64, amountsOffset + 64 + amountsLength * 64);
    const usdcAmount = BigInt('0x' + lastAmountHex);
    
    // USDC has 6 decimals
    const priceUSD = Number(usdcAmount) / 1e6;
    return { priceUSD, dex: 'aerodrome', path: 'token→WETH→USDC' };
  } catch (e) {
    // Try direct token -> USDC path
    try {
      const directPath = [tokenAddress, USDC_BASE];
      const directLength = (directPath.length).toString(16).padStart(64, '0');
      const directAddrs = directPath.map(a => padAddress(a)).join('');
      const directCalldata = ROUTER_GET_AMOUNTS_OUT + amountHex + offset + directLength + directAddrs;
      
      const result = await ethCall(AERODROME_ROUTER, directCalldata);
      const hex = result.slice(2);
      const amountsOffset = parseInt(hex.slice(0, 64), 16) * 2;
      const amountsLength = parseInt(hex.slice(amountsOffset, amountsOffset + 64), 16);
      const lastAmountHex = hex.slice(amountsOffset + 64 + (amountsLength - 1) * 64, amountsOffset + 64 + amountsLength * 64);
      const usdcAmount = BigInt('0x' + lastAmountHex);
      const priceUSD = Number(usdcAmount) / 1e6;
      return { priceUSD, dex: 'aerodrome', path: 'token→USDC' };
    } catch {
      throw new Error('No liquid pair found for this token on supported DEXes');
    }
  }
}

module.exports = async (req, res) => {
  // CORS
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const { token } = req.query;
  if (!token || !/^0x[a-fA-F0-9]{40}$/.test(token)) {
    return res.status(400).json({ error: 'Invalid token address. Must be 0x-prefixed 40 hex chars.' });
  }

  const tokenLower = token.toLowerCase();

  // Check cache
  const cached = priceCache[tokenLower];
  if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
    return res.json({
      token: tokenLower,
      symbol: cached.symbol,
      decimals: cached.decimals,
      priceUSD: cached.priceUSD,
      dex: cached.dex,
      path: cached.path,
      cached: true,
      updatedAt: new Date(cached.timestamp).toISOString(),
      nextRefresh: new Date(cached.timestamp + CACHE_TTL_MS).toISOString()
    });
  }

  try {
    const [priceData, symbol, decimals] = await Promise.all([
      getPriceViaRouter(tokenLower),
      getTokenSymbol(tokenLower),
      getTokenDecimals(tokenLower)
    ]);

    const entry = {
      ...priceData,
      symbol,
      decimals,
      timestamp: Date.now()
    };
    priceCache[tokenLower] = entry;

    return res.json({
      token: tokenLower,
      symbol,
      decimals,
      priceUSD: priceData.priceUSD,
      dex: priceData.dex,
      path: priceData.path,
      cached: false,
      updatedAt: new Date().toISOString(),
      nextRefresh: new Date(Date.now() + CACHE_TTL_MS).toISOString()
    });
  } catch (err) {
    return res.status(404).json({
      error: err.message,
      token: tokenLower,
      hint: 'Token may not have sufficient liquidity on Base DEXes, or the address may be incorrect.'
    });
  }
};
