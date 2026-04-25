/**
 * x402 Discovery Endpoint
 * https://github.com/Merit-Systems/x402scan/blob/main/docs/DISCOVERY.md
 *
 * Returns all x402-gated resources on this origin for automatic
 * discovery by x402scan and other ecosystem tools.
 */

module.exports = (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "public, max-age=3600");

  return res.json({
    version: 1,
    server: {
      name: "DARKSOL ACP",
      description: "AI Commerce Platform by DARKSOL — oracle, market intel, cards, and more.",
      operator: "DARKSOL 🌑",
      website: "https://darksol.net",
    },
    resources: [
      "https://acp.darksol.net/api/oracle/coin",
      "https://acp.darksol.net/api/oracle/dice",
      "https://acp.darksol.net/api/oracle/number",
      "https://acp.darksol.net/api/oracle/sequence",
      "https://acp.darksol.net/api/oracle/shuffle",
    ],
    ownershipProofs: [],
  });
};

