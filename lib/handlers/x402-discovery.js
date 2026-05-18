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
      "https://acp.darksol.net/api/agentcomms/numbers",
      "https://acp.darksol.net/api/agentcomms/premium/search",
      "https://acp.darksol.net/api/agentcomms/premium/lines",
      "https://acp.darksol.net/api/agentcomms/messages",
      "https://acp.darksol.net/api/agentcomms/inbox",
      "https://acp.darksol.net/api/agentcomms/send",
      "https://acp.darksol.net/api/agentmailbox/register",
      "https://acp.darksol.net/api/agentmailbox/items",
      "https://acp.darksol.net/api/agentmailbox/open",
      "https://acp.darksol.net/api/agentmailbox/rescan",
      "https://acp.darksol.net/api/agentmailbox/shred",
      "https://acp.darksol.net/api/agentmailbox/discard",
      "https://acp.darksol.net/api/agentmailbox/rules",
      "https://acp.darksol.net/api/aim/subscription",
      "https://acp.darksol.net/api/aim/payment/request",
      "https://acp.darksol.net/api/aim/payment/settle",
      "https://acp.darksol.net/api/aim/payment/link",
      "https://acp.darksol.net/api/aim/payment/status",
    ],
    ownershipProofs: [],
  });
};

