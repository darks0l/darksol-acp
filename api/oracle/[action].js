const {
  CONTRACT_ADDRESS, DARKSOL_TOKEN, DARKSOL_FREE_THRESHOLD_TOKENS, getProvider, checkPayment, fetchOnChainSeed,
  deriveValue, toBoundedValue, formatResponse, formatPendingResponse, formatDemoResponse, parseIntQuery, getWalletProofMessage,
} = require("../../lib/oracle");

async function withOracleSeed(res, access, buildResult) {
  try {
    const meta = await fetchOnChainSeed();
    return res.json(formatResponse(buildResult(meta), meta, access));
  } catch (err) {
    if (err && err.pending && err.txHash) {
      return res.status(202).json(formatPendingResponse(err, access));
    }
    throw err;
  }
}

module.exports = async (req, res) => {
  const action = req.query.action;

  try {
    switch (action) {
      case "health": {
        const provider = getProvider();
        const blockNumber = await provider.getBlockNumber();
        return res.json({
          status: "ok", contract: CONTRACT_ADDRESS, chain: "base", blockNumber,
          timestamp: new Date().toISOString(),
          pricing: { basic: "$0.05 (number, coin, dice)", premium: "$0.25 (sequence, shuffle)", payment: "x402 — USDC on Base" },
          freeAccess: {
            token: DARKSOL_TOKEN,
            chain: "base",
            requiredBalance: DARKSOL_FREE_THRESHOLD_TOKENS,
            proof: "Sign the wallet proof message, then send x-darksol-wallet + x-darksol-signature headers.",
            proofMessageTemplate: getWalletProofMessage("0x0000000000000000000000000000000000000000"),
          },
        });
      }

      case "number": {
        const access = await checkPayment(req, res, "0.05", "number");
        if (!access) return;
        if (access.demo) return res.json(formatDemoResponse("number", req.query));
        const min = parseIntQuery("min", req.query.min, { min: -1e9, max: 1e9, defaultValue: 1 });
        const max = parseIntQuery("max", req.query.max, { min: -1e9, max: 1e9, defaultValue: 10 });
        if (max < min) return res.status(400).json({ error: "max must be >= min" });
        return withOracleSeed(res, access, (meta) => toBoundedValue(meta.seedValue, min, max));
      }

      case "coin": {
        const access = await checkPayment(req, res, "0.05", "coin");
        if (!access) return;
        if (access.demo) return res.json(formatDemoResponse("coin", req.query));
        return withOracleSeed(res, access, (meta) => toBoundedValue(meta.seedValue, 0, 1) === 0 ? "heads" : "tails");
      }

      case "dice": {
        const access = await checkPayment(req, res, "0.05", "dice");
        if (!access) return;
        if (access.demo) return res.json(formatDemoResponse("dice", req.query));
        const sides = parseIntQuery("sides", req.query.sides, { min: 2, max: 1000, defaultValue: 6 });
        const count = parseIntQuery("count", req.query.count, { min: 1, max: 100, defaultValue: 2 });
        return withOracleSeed(res, access, (meta) => Array.from({ length: count }, (_, i) => toBoundedValue(deriveValue(meta.seedValue, i), 1, sides)));
      }

      case "sequence": {
        const access = await checkPayment(req, res, "0.25", "sequence");
        if (!access) return;
        if (access.demo) return res.json(formatDemoResponse("sequence", req.query));
        const count = parseIntQuery("count", req.query.count, { min: 1, max: 100, defaultValue: 5 });
        const min = parseIntQuery("min", req.query.min, { min: -1e9, max: 1e9, defaultValue: 1 });
        const max = parseIntQuery("max", req.query.max, { min: -1e9, max: 1e9, defaultValue: 50 });
        if (max < min) return res.status(400).json({ error: "max must be >= min" });
        return withOracleSeed(res, access, (meta) => Array.from({ length: count }, (_, i) => toBoundedValue(deriveValue(meta.seedValue, i), min, max)));
      }

      case "shuffle": {
        const access = await checkPayment(req, res, "0.25", "shuffle");
        if (!access) return;
        if (access.demo) return res.json(formatDemoResponse("shuffle", req.query));
        const rawItems = req.query.items;
        if (!rawItems || typeof rawItems !== "string") return res.status(400).json({ error: "items query parameter required (comma-separated)" });
        const items = rawItems.split(",").map(s => s.trim()).filter(s => s.length > 0);
        if (items.length < 2) return res.status(400).json({ error: "At least 2 items required" });
        return withOracleSeed(res, access, (meta) => {
          const shuffled = [...items];
          for (let i = shuffled.length - 1; i > 0; i--) {
            const j = toBoundedValue(deriveValue(meta.seedValue, i), 0, i);
            [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
          }
          return shuffled;
        });
      }

      default:
        return res.status(404).json({ error: `Unknown action: ${action}`, available: ["health", "number", "coin", "dice", "sequence", "shuffle"] });
    }
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
};
