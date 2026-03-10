/**
 * OpenAPI Discovery — x402-compatible
 * Serves /openapi.json for x402scan and ecosystem tools
 */

module.exports = (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "public, max-age=3600");

  return res.json({
    openapi: "3.1.0",
    info: {
      title: "DARKSOL Oracle API",
      description: "On-chain random oracle powered by smart contract randomness on Base. All endpoints are x402-gated — pay with USDC on Base via EIP-3009.",
      version: "1.0.0",
      contact: {
        name: "DARKSOL",
        url: "https://darksol.net",
      },
    },
    servers: [
      { url: "https://acp.darksol.net", description: "Production" },
    ],
    "x-discovery": {
      ownershipProofs: [],
    },
    paths: {
      "/api/oracle/coin": {
        post: {
          operationId: "oracleCoin",
          summary: "Fair coin flip",
          description: "Returns heads or tails with on-chain verifiable proof.",
          "x-payment-info": {
            protocols: ["x402"],
            pricingMode: "fixed",
            price: "0.05",
            currency: "USDC",
            network: "eip155:8453",
          },
          responses: {
            200: {
              description: "Coin flip result",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      result: { type: "string", enum: ["heads", "tails"] },
                      proof: {
                        type: "object",
                        properties: {
                          txHash: { type: "string" },
                          blockNumber: { type: "integer" },
                          contract: { type: "string" },
                          chain: { type: "string" },
                        },
                      },
                      timestamp: { type: "string", format: "date-time" },
                    },
                  },
                },
              },
            },
            402: { description: "Payment required" },
          },
          security: [{ x402: [] }],
        },
      },
      "/api/oracle/dice": {
        post: {
          operationId: "oracleDice",
          summary: "Roll dice",
          description: "Roll N dice with configurable sides, backed by on-chain randomness.",
          "x-payment-info": {
            protocols: ["x402"],
            pricingMode: "fixed",
            price: "0.05",
            currency: "USDC",
            network: "eip155:8453",
          },
          parameters: [
            { name: "sides", in: "query", schema: { type: "integer", minimum: 2, maximum: 1000, default: 6 }, description: "Number of sides per die" },
            { name: "count", in: "query", schema: { type: "integer", minimum: 1, maximum: 100, default: 2 }, description: "Number of dice" },
          ],
          responses: {
            200: {
              description: "Dice roll result",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      result: { type: "array", items: { type: "integer" } },
                      proof: { type: "object" },
                      timestamp: { type: "string", format: "date-time" },
                    },
                  },
                },
              },
            },
            402: { description: "Payment required" },
          },
          security: [{ x402: [] }],
        },
      },
      "/api/oracle/number": {
        post: {
          operationId: "oracleNumber",
          summary: "Random number in range",
          description: "Generate a random integer between min and max, backed by on-chain randomness.",
          "x-payment-info": {
            protocols: ["x402"],
            pricingMode: "fixed",
            price: "0.05",
            currency: "USDC",
            network: "eip155:8453",
          },
          parameters: [
            { name: "min", in: "query", schema: { type: "integer", default: 1 }, description: "Minimum value (inclusive)" },
            { name: "max", in: "query", schema: { type: "integer", default: 10 }, description: "Maximum value (inclusive)" },
          ],
          responses: {
            200: {
              description: "Random number result",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      result: { type: "integer" },
                      proof: { type: "object" },
                      timestamp: { type: "string", format: "date-time" },
                    },
                  },
                },
              },
            },
            402: { description: "Payment required" },
          },
          security: [{ x402: [] }],
        },
      },
      "/api/oracle/sequence": {
        post: {
          operationId: "oracleSequence",
          summary: "Random sequence",
          description: "Generate a sequence of random integers, backed by on-chain randomness.",
          "x-payment-info": {
            protocols: ["x402"],
            pricingMode: "fixed",
            price: "0.25",
            currency: "USDC",
            network: "eip155:8453",
          },
          parameters: [
            { name: "count", in: "query", schema: { type: "integer", minimum: 1, maximum: 100, default: 5 }, description: "Sequence length" },
            { name: "min", in: "query", schema: { type: "integer", default: 1 }, description: "Minimum value" },
            { name: "max", in: "query", schema: { type: "integer", default: 50 }, description: "Maximum value" },
          ],
          responses: {
            200: {
              description: "Sequence result",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      result: { type: "array", items: { type: "integer" } },
                      proof: { type: "object" },
                      timestamp: { type: "string", format: "date-time" },
                    },
                  },
                },
              },
            },
            402: { description: "Payment required" },
          },
          security: [{ x402: [] }],
        },
      },
      "/api/oracle/shuffle": {
        post: {
          operationId: "oracleShuffle",
          summary: "Shuffle items",
          description: "Shuffle a list of items using Fisher-Yates algorithm with on-chain randomness.",
          "x-payment-info": {
            protocols: ["x402"],
            pricingMode: "fixed",
            price: "0.25",
            currency: "USDC",
            network: "eip155:8453",
          },
          parameters: [
            { name: "items", in: "query", required: true, schema: { type: "string" }, description: "Comma-separated list of items (min 2)" },
          ],
          responses: {
            200: {
              description: "Shuffled items",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      result: { type: "array", items: { type: "string" } },
                      proof: { type: "object" },
                      timestamp: { type: "string", format: "date-time" },
                    },
                  },
                },
              },
            },
            402: { description: "Payment required" },
          },
          security: [{ x402: [] }],
        },
      },
    },
    components: {
      securitySchemes: {
        x402: {
          type: "apiKey",
          in: "header",
          name: "X-Payment",
          description: "x402 payment token (base64-encoded EIP-3009 authorization via facilitator)",
        },
      },
    },
  });
};
