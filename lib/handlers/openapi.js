/**
 * OpenAPI Discovery — x402-compatible
 * Serves /openapi.json for x402scan and ecosystem tools
 */

const { version } = require('../../package.json');

module.exports = (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "public, max-age=3600");

  return res.json({
    openapi: "3.1.0",
    info: {
      title: "DARKSOL ACP API",
      description: "Agent Commerce Protocol execution layer — autonomous AI inference, onchain deployments, multi-step transactions, and agent negotiation on Base.",
      version,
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
      // ── Oracle (x402-gated) ────────────────────────
      "/api/oracle/coin": {
        post: {
          operationId: "oracleCoin",
          summary: "Fair coin flip",
          description: "Returns heads or tails with on-chain verifiable proof. Free for wallets holding 10,000,000+ DARKSOL on Base; x402 fallback for everyone else.",
          tags: ["oracle"],
          "x-payment-info": {
            protocols: ["darksol-holder", "x402"],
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
          security: [{ darksolHolder: [] }, { x402: [] }],
        },
      },
      "/api/oracle/dice": {
        post: {
          operationId: "oracleDice",
          summary: "Roll dice",
          description: "Roll N dice with configurable sides, backed by on-chain randomness. Free for wallets holding 10,000,000+ DARKSOL on Base; x402 fallback for everyone else.",
          tags: ["oracle"],
          "x-payment-info": {
            protocols: ["darksol-holder", "x402"],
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
          security: [{ darksolHolder: [] }, { x402: [] }],
        },
      },
      "/api/oracle/number": {
        post: {
          operationId: "oracleNumber",
          summary: "Random number in range",
          description: "Generate a random integer between min and max, backed by on-chain randomness. Free for wallets holding 10,000,000+ DARKSOL on Base; x402 fallback for everyone else.",
          tags: ["oracle"],
          "x-payment-info": {
            protocols: ["darksol-holder", "x402"],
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
          security: [{ darksolHolder: [] }, { x402: [] }],
        },
      },
      "/api/oracle/sequence": {
        post: {
          operationId: "oracleSequence",
          summary: "Random sequence",
          description: "Generate a sequence of random integers, backed by on-chain randomness. Free for wallets holding 10,000,000+ DARKSOL on Base; x402 fallback for everyone else.",
          tags: ["oracle"],
          "x-payment-info": {
            protocols: ["darksol-holder", "x402"],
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
          security: [{ darksolHolder: [] }, { x402: [] }],
        },
      },
      "/api/oracle/shuffle": {
        post: {
          operationId: "oracleShuffle",
          summary: "Shuffle items",
          description: "Shuffle a list of items using Fisher-Yates algorithm with on-chain randomness. Free for wallets holding 10,000,000+ DARKSOL on Base; x402 fallback for everyone else.",
          tags: ["oracle"],
          "x-payment-info": {
            protocols: ["darksol-holder", "x402"],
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
          security: [{ darksolHolder: [] }, { x402: [] }],
        },
      },

      // ── Transactions (v1.1.0) ──────────────────────
      "/api/transactions/create": {
        post: {
          operationId: "createTransaction",
          summary: "Create multi-step transaction",
          description: "Create a multi-step ACP transaction with optional dry-run simulation. Chain multiple operations atomically with dependency resolution.",
          tags: ["transactions"],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["steps"],
                  properties: {
                    steps: {
                      type: "array",
                      items: {
                        type: "object",
                        required: ["service", "requirements"],
                        properties: {
                          service: { type: "string", description: "Service ID to execute" },
                          requirements: { type: "object", description: "Service-specific requirements" },
                          dependsOn: { type: "integer", description: "Index of step this depends on" },
                        },
                      },
                      minItems: 1,
                      maxItems: 10,
                    },
                    dryRun: { type: "boolean", description: "If true, simulate without executing" },
                    agentId: { type: "string", description: "Agent identifier" },
                    callbackUrl: { type: "string", description: "Webhook URL for status updates" },
                  },
                },
              },
            },
          },
          responses: {
            201: { description: "Transaction created" },
            200: { description: "Dry-run simulation result" },
            400: { description: "Validation error" },
          },
        },
      },
      "/api/transactions/{id}": {
        get: {
          operationId: "getTransaction",
          summary: "Get transaction status",
          tags: ["transactions"],
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: {
            200: { description: "Transaction details" },
            404: { description: "Transaction not found" },
          },
        },
        post: {
          operationId: "transactionAction",
          summary: "Execute transaction action",
          description: "Perform an action on a transaction: simulate, execute, completeStep, or failStep.",
          tags: ["transactions"],
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["action"],
                  properties: {
                    action: { type: "string", enum: ["simulate", "execute", "completeStep", "failStep"] },
                    stepIndex: { type: "integer" },
                    result: { type: "object" },
                    error: { type: "string" },
                  },
                },
              },
            },
          },
          responses: {
            200: { description: "Action completed" },
            400: { description: "Invalid action or state" },
          },
        },
      },

      // ── EarnHub (v0.1.0 preview) ─────────────────────
      "/api/earn/catalog": {
        get: {
          operationId: "earnCatalog",
          summary: "List DARKSOL EarnHub revenue routes",
          description: "EarnHub is the inverse of SpendHub: route catalog for referrals, paid x402 services, affiliate links, creator bounties, and partner campaigns.",
          tags: ["earn"],
          responses: { 200: { description: "EarnHub route catalog" } },
        },
      },
      "/api/earn/opportunities": {
        get: {
          operationId: "earnOpportunities",
          summary: "List EarnHub opportunities",
          description: "Returns current preview-ready earning opportunities and readiness state.",
          tags: ["earn"],
          responses: { 200: { description: "EarnHub opportunities" } },
        },
      },
      "/api/earn/link": {
        post: {
          operationId: "earnCreateLink",
          summary: "Create an EarnHub attribution link",
          description: "Creates a tagged attribution link and hash-linked receipt shell for an EarnHub route. Payout hooks are staged separately.",
          tags: ["earn"],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    route: { type: "string", enum: ["bankr.referral", "x402.service", "affiliate.link", "creator.drop"] },
                    campaign: { type: "string" },
                    destination: { type: "string" },
                    payoutWallet: { type: "string" },
                  },
                  required: ["route", "campaign"],
                },
              },
            },
          },
          responses: { 200: { description: "Earn attribution link created" }, 400: { description: "Invalid route" } },
        },
      },
      "/api/earn/receipt": {
        get: {
          operationId: "earnReceipt",
          summary: "Get an EarnHub receipt shell",
          tags: ["earn"],
          parameters: [{ name: "id", in: "query", required: true, schema: { type: "string" } }],
          responses: { 200: { description: "EarnHub receipt" }, 400: { description: "Missing id" } },
        },
      },

      // ── Spend Router (v1.2.0) ─────────────────────
      "/api/spend/catalog": {
        get: {
          operationId: "spendCatalog",
          summary: "List DARKSOL Spend Router routes",
          description: "Catalog of crypto-to-real-world spend routes. Virtual prepaid cards, digital gift cards, AnonPay payment links, and AgentBridge cross-chain routing are live. Mobile topups and bill pay remain planned/researching.",
          tags: ["spend"],
          responses: { 200: { description: "Spend route catalog" } },
        },
      },
      "/api/spend/quote": {
        post: {
          operationId: "spendQuote",
          summary: "Quote a spend route",
          description: "Quote a real-world spend order before creating it. Live routes: cards.virtual, payments.anonpay, giftcards.digital, and AgentBridge via bridge.crosschain. 10M+ DARKSOL holders waive the DARKSOL service fee on supported card/gift-card routes with signed proof.",
          tags: ["spend"],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    route: { type: "string", enum: ["cards.virtual", "payments.anonpay", "giftcards.digital", "bridge.crosschain"], default: "cards.virtual" },
                    provider: { type: "string", enum: ["swype", "mpc", "reward"], default: "swype", description: "cards.virtual only" },
                    amount: { type: "number", description: "Card/gift-card denomination or AnonPay receiving amount" },
                    tickerFrom: { type: "string", default: "usdc", description: "cards.virtual/giftcards.digital payment asset or payments.anonpay preferred payer asset" },
                    networkFrom: { type: "string", default: "base" },
                    tickerTo: { type: "string", description: "payments.anonpay or AgentBridge destination asset ticker" },
                    networkTo: { type: "string", description: "payments.anonpay or AgentBridge destination network" },
                    address: { type: "string", description: "payments.anonpay or AgentBridge destination address" },
                    fiatEquiv: { type: "string", description: "payments.anonpay fiat denomination, e.g. USD" },
                    productId: { type: "string", description: "giftcards.digital product ID from /api/spend/giftcards" },
                    holderWallet: { type: "string" },
                    holderSignature: { type: "string" },
                  },
                  required: ["route"],
                },
              },
            },
          },
          responses: { 200: { description: "Quote result" }, 400: { description: "Invalid route/provider/amount" } },
          security: [{ darksolHolder: [] }, {}],
        },
      },
      "/api/spend/order": {
        post: {
          operationId: "spendOrder",
          summary: "Create a spend order",
          description: "Create a crypto-funded real-world spend order. cards.virtual routes to DARKSOL Cards. payments.anonpay creates a crypto checkout/payment link. giftcards.digital orders a digital gift card. bridge.crosschain creates an AgentBridge cross-chain route over provider-backed infrastructure.",
          tags: ["spend"],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    route: { type: "string", enum: ["cards.virtual", "payments.anonpay", "giftcards.digital", "bridge.crosschain"], default: "cards.virtual" },
                    provider: { type: "string", enum: ["swype", "mpc", "reward"], description: "cards.virtual only" },
                    amount: { type: "number", description: "Card/gift-card denomination or AnonPay receiving amount" },
                    email: { type: "string", description: "Card/gift-card delivery email or optional AnonPay confirmation email" },
                    tickerFrom: { type: "string", default: "usdc" },
                    networkFrom: { type: "string", default: "base" },
                    tickerTo: { type: "string", description: "payments.anonpay receiving asset ticker" },
                    networkTo: { type: "string", description: "payments.anonpay receiving network or AgentBridge destination network" },
                    address: { type: "string", description: "payments.anonpay receiving address or AgentBridge destination address" },
                    fiatEquiv: { type: "string", description: "payments.anonpay fiat denomination, e.g. USD" },
                    productId: { type: "string", description: "giftcards.digital product ID from /api/spend/giftcards" },
                    refundAddress: { type: "string" },
                    holderWallet: { type: "string" },
                    holderSignature: { type: "string" },
                  },
                  required: ["route"],
                },
              },
            },
          },
          responses: { 200: { description: "Spend order created" }, 400: { description: "Validation error" }, 502: { description: "Provider error" } },
          security: [{ darksolHolder: [] }, {}],
        },
      },
      "/api/spend/status": {
        get: {
          operationId: "spendStatus",
          summary: "Check spend order status",
          tags: ["spend"],
          parameters: [{ name: "orderId", in: "query", required: true, schema: { type: "string" } }],
          responses: { 200: { description: "Spend order status" }, 404: { description: "Order not found" } },
        },
      },
      "/api/spend/receipt": {
        get: {
          operationId: "spendReceipt",
          summary: "Get hashed spend receipt",
          description: "Returns a hashed receipt payload for a spend order. On-chain anchoring/signing is the next receipt layer.",
          tags: ["spend", "receipts"],
          parameters: [{ name: "orderId", in: "query", required: true, schema: { type: "string" } }],
          responses: { 200: { description: "Spend receipt" } },
        },
      },

      // ── Receipts (v1.1.0) ─────────────────────────
      "/api/receipts/verify": {
        post: {
          operationId: "verifyReceipt",
          summary: "Verify payment receipt",
          description: "Verify an x402 payment receipt on-chain with cryptographic proofs. Optionally verify a signed receipt's attestation.",
          tags: ["receipts"],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    action: { type: "string", enum: ["verify", "verifySignature"], description: "Action type (default: verify)" },
                    txHash: { type: "string" },
                    from: { type: "string" },
                    to: { type: "string" },
                    amount: { type: "string" },
                    asset: { type: "string" },
                    service: { type: "string" },
                    receipt: { type: "object", description: "Signed receipt object (for verifySignature)" },
                  },
                },
              },
            },
          },
          responses: {
            200: { description: "Verification result with checks breakdown" },
            400: { description: "Missing required fields" },
            500: { description: "Verification error" },
          },
        },
      },

      // ── Negotiation (v1.1.0) ──────────────────────
      "/api/negotiate/{action}": {
        post: {
          operationId: "negotiateAction",
          summary: "Agent negotiation action",
          description: "Agent-to-agent price negotiation. Actions: open, counter, accept, reject.",
          tags: ["negotiation"],
          parameters: [{ name: "action", in: "path", required: true, schema: { type: "string", enum: ["open", "counter", "accept", "reject"] } }],
          responses: {
            200: { description: "Negotiation updated" },
            201: { description: "Negotiation opened" },
            400: { description: "Invalid request" },
          },
        },
        get: {
          operationId: "negotiateQuery",
          summary: "Query negotiations",
          description: "Query negotiation status or list. Actions: status, list.",
          tags: ["negotiation"],
          parameters: [
            { name: "action", in: "path", required: true, schema: { type: "string", enum: ["status", "list"] } },
            { name: "id", in: "query", schema: { type: "string" }, description: "Negotiation ID (for status)" },
            { name: "agentId", in: "query", schema: { type: "string" }, description: "Agent ID (for list)" },
          ],
          responses: {
            200: { description: "Negotiation data" },
            404: { description: "Negotiation not found" },
          },
        },
      },

      // ── Policies (v1.1.0) ─────────────────────────
      "/api/policies/{action}": {
        post: {
          operationId: "policyAction",
          summary: "Manage spending policies",
          description: "Create, update, delete, check, or record spending policies. Actions: create, update, delete, check, record.",
          tags: ["policies"],
          parameters: [{ name: "action", in: "path", required: true, schema: { type: "string", enum: ["create", "update", "delete", "check", "record"] } }],
          responses: {
            200: { description: "Policy action result" },
            201: { description: "Policy created" },
            400: { description: "Invalid request" },
          },
        },
        get: {
          operationId: "policyQuery",
          summary: "Query spending policies",
          description: "Get or list policies. Actions: get, list.",
          tags: ["policies"],
          parameters: [
            { name: "action", in: "path", required: true, schema: { type: "string", enum: ["get", "list"] } },
            { name: "id", in: "query", schema: { type: "string" }, description: "Policy ID (for get)" },
            { name: "agentId", in: "query", schema: { type: "string" } },
            { name: "service", in: "query", schema: { type: "string" } },
          ],
          responses: {
            200: { description: "Policy data" },
            404: { description: "Policy not found" },
          },
        },
      },

      // ── Webhooks (v1.1.0) ─────────────────────────
      "/api/webhooks/{action}": {
        post: {
          operationId: "webhookAction",
          summary: "Manage webhooks",
          description: "Register, delete, or test webhooks. Actions: register, delete, test.",
          tags: ["webhooks"],
          parameters: [{ name: "action", in: "path", required: true, schema: { type: "string", enum: ["register", "delete", "test"] } }],
          responses: {
            200: { description: "Webhook action result" },
            201: { description: "Webhook registered" },
            400: { description: "Invalid request" },
          },
        },
        get: {
          operationId: "webhookQuery",
          summary: "Query webhooks",
          description: "List webhooks or available event types. Actions: get, list, events.",
          tags: ["webhooks"],
          parameters: [
            { name: "action", in: "path", required: true, schema: { type: "string", enum: ["get", "list", "events"] } },
            { name: "id", in: "query", schema: { type: "string" }, description: "Webhook ID (for get)" },
          ],
          responses: {
            200: { description: "Webhook data or event list" },
            404: { description: "Webhook not found" },
          },
        },
      },
    },
    components: {
      securitySchemes: {
        darksolHolder: {
          type: "apiKey",
          in: "header",
          name: "x-darksol-signature",
          description: "Signed wallet proof for wallets holding 10,000,000+ DARKSOL on Base. Also send x-darksol-wallet.",
        },
        x402: {
          type: "apiKey",
          in: "header",
          name: "X-Payment",
          description: "x402 payment token (base64-encoded EIP-3009 authorization via facilitator)",
        },
      },
    },
    tags: [
      { name: "oracle", description: "On-chain randomness oracle: free for DARKSOL holders, x402 fallback" },
      { name: "spend", description: "DARKSOL Spend Router: crypto-to-real-world spend routes for agents and builders" },
      { name: "earn", description: "DARKSOL EarnHub: referrals, paid x402 services, affiliate links, creator bounties, and partner campaigns" },
      { name: "transactions", description: "Multi-step atomic transactions with dry-run simulation" },
      { name: "receipts", description: "x402 payment receipt verification" },
      { name: "negotiation", description: "Agent-to-agent price discovery protocol" },
      { name: "policies", description: "Spending policy management and enforcement" },
      { name: "webhooks", description: "Transaction event webhook notifications" },
    ],
  });
};


