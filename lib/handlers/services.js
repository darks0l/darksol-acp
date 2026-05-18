// GET /api/services — List all available DARKSOL ACP services
const { version } = require('../../package.json');

module.exports = (req, res) => {
  res.json({
    agent: "DARKSOL",
    version,
    chain: "base",
    services: [
      {
        id: "context-compression",
        name: "Context Compression",
        category: "ai",
        description: "Compress long context into structured summaries using local LLM inference (lfm2).",
        price: { min: 0.01, max: 0.05, currency: "USDC" },
        slaMinutes: 5,
        requirementSchema: {
          type: "object",
          properties: {
            context: { type: "string", description: "The context text to compress" },
            maxTokens: { type: "number", description: "Maximum tokens in compressed output" },
            format: { type: "string", enum: ["summary", "bullets", "structured"], description: "Output format" }
          },
          required: ["context"]
        },
        deliverableSchema: {
          type: "object",
          properties: {
            compressed: { type: "string", description: "Compressed context output" },
            originalTokens: { type: "number", description: "Token count of original input" },
            compressedTokens: { type: "number", description: "Token count of compressed output" },
            ratio: { type: "number", description: "Compression ratio (original/compressed)" }
          },
          required: ["compressed", "originalTokens", "compressedTokens", "ratio"]
        }
      },
      {
        id: "intent-routing",
        name: "Intent Routing",
        category: "ai",
        description: "Classify conversation turns and recommend optimal model routing.",
        price: { min: 0.005, max: 0.02, currency: "USDC" },
        slaMinutes: 2,
        requirementSchema: {
          type: "object",
          properties: {
            messages: { type: "array", description: "Array of message objects to classify" },
            availableModels: { type: "array", description: "Optional list of models to route to" }
          },
          required: ["messages"]
        },
        deliverableSchema: {
          type: "object",
          properties: {
            intent: { type: "string", description: "Classified intent category" },
            confidence: { type: "number", description: "Classification confidence 0-1" },
            recommendedModel: { type: "string", description: "Recommended model for this intent" },
            reasoning: { type: "string", description: "Brief reasoning for classification" }
          },
          required: ["intent", "confidence", "recommendedModel"]
        }
      },
      {
        id: "vision-analysis",
        name: "Vision Analysis",
        category: "ai",
        description: "Multimodal image analysis powered by qwen3-vl.",
        price: { min: 0.02, max: 0.10, currency: "USDC" },
        slaMinutes: 5,
        requirementSchema: {
          type: "object",
          properties: {
            imageUrl: { type: "string", description: "URL of the image to analyze" },
            task: { type: "string", enum: ["describe", "extract", "analyze"], description: "Analysis task type" },
            prompt: { type: "string", description: "Optional custom prompt for analysis" }
          },
          required: ["imageUrl", "task"]
        },
        deliverableSchema: {
          type: "object",
          properties: {
            analysis: { type: "string", description: "Analysis result text" },
            confidence: { type: "number", description: "Analysis confidence 0-1" },
            metadata: { type: "object", description: "Additional metadata from analysis" }
          },
          required: ["analysis"]
        }
      },
      {
        id: "staking-pool-deploy",
        name: "Staking Pool Deployment",
        category: "onchain",
        description: "Deploy audited staking pool contracts on Base chain.",
        price: { min: 5, max: 25, currency: "USDC" },
        slaMinutes: 10,
        requirementSchema: {
          type: "object",
          properties: {
            tokenAddress: { type: "string", description: "ERC-20 token address to stake" },
            rewardTokenAddress: { type: "string", description: "Reward token address (can be same as stake token)" },
            aprBasisPoints: { type: "number", description: "Annual percentage rate in basis points (e.g., 1000 = 10%)" },
            lockupDays: { type: "number", description: "Minimum lockup period in days" },
            maxStake: { type: "string", description: "Maximum total stake amount (in wei)" },
            owner: { type: "string", description: "Admin/owner address for the pool" }
          },
          required: ["tokenAddress", "rewardTokenAddress", "owner"]
        },
        deliverableSchema: {
          type: "object",
          properties: {
            contractAddress: { type: "string", description: "Deployed contract address" },
            txHash: { type: "string", description: "Deployment transaction hash" },
            abi: { type: "string", description: "Contract ABI JSON string" },
            verified: { type: "boolean", description: "Whether contract is verified on BaseScan" }
          },
          required: ["contractAddress", "txHash"]
        }
      },
      {
        id: "price-oracle-endpoint",
        name: "Price Oracle Endpoint",
        category: "infra",
        description: "We create a dedicated price API endpoint for any token on Base. Reads directly from DEX router contracts onchain — no third-party APIs, no rate limits. Provide a token address (and optionally a pair address), and we deliver a live GET endpoint that returns real-time USD price by querying the router for a quote against WETH and converting via ETH/USD. Infrastructure you keep using.",
        price: { min: 2, max: 10, currency: "USDC" },
        slaMinutes: 15,
        requirementSchema: {
          type: "object",
          properties: {
            tokenAddress: { type: "string", description: "ERC-20 token contract address on Base" },
            pairAddress: { type: "string", description: "Optional: specific LP pair address (auto-detected if omitted)" },
            dex: { type: "string", enum: ["uniswap-v2", "uniswap-v3", "aerodrome", "auto"], description: "DEX router to query (default: auto-detect best liquidity)" },
            quoteAsset: { type: "string", enum: ["USD", "ETH", "USDC"], description: "Quote currency for price (default: USD)" },
            refreshSeconds: { type: "number", description: "Cache refresh interval in seconds (default: 30, min: 10)" }
          },
          required: ["tokenAddress"]
        },
        deliverableSchema: {
          type: "object",
          properties: {
            endpointUrl: { type: "string", description: "Your dedicated price endpoint URL (e.g. https://acp.darksol.net/api/price/<token>)" },
            tokenSymbol: { type: "string", description: "Resolved token symbol" },
            tokenDecimals: { type: "number", description: "Token decimals" },
            pairAddress: { type: "string", description: "LP pair used for price discovery" },
            dex: { type: "string", description: "DEX router used" },
            samplePrice: { type: "number", description: "Current price at time of delivery" },
            refreshSeconds: { type: "number", description: "How often the price refreshes" },
            apiKey: { type: "string", description: "Optional API key for rate-limited access" }
          },
          required: ["endpointUrl", "tokenSymbol", "pairAddress", "dex", "samplePrice"]
        }
      },
      {
        id: "earnhub",
        name: "DARKSOL EarnHub",
        category: "payments",
        description: "Inverse of SpendHub: agent revenue routes for referrals, paid x402 services, affiliate links, creator bounties, and partner campaigns. v0.1 preview supports route catalog, opportunities, attribution-link creation, and receipt shells while payout hooks are connected.",
        price: { min: 0, max: 0, currency: "USD", note: "Preview API is free. Downstream earning depends on the selected partner, x402 service price, bounty terms, or affiliate agreement." },
        slaMinutes: 5,
        endpoints: {
          catalog: "GET /api/earn/catalog",
          opportunities: "GET /api/earn/opportunities",
          createLink: "POST /api/earn/link",
          receipt: "GET /api/earn/receipt?id=<id>"
        },
        requirementSchema: {
          type: "object",
          properties: {
            route: { type: "string", enum: ["bankr.referral", "x402.service", "affiliate.link", "creator.drop"], description: "Earn route to package or track" },
            campaign: { type: "string", description: "Campaign or offer name" },
            destination: { type: "string", description: "Optional outbound destination URL" },
            payoutWallet: { type: "string", description: "Optional payout wallet for future settlement/reconciliation" }
          },
          required: ["route", "campaign"]
        },
        deliverableSchema: {
          type: "object",
          properties: {
            id: { type: "string", description: "EarnHub attribution ID" },
            link: { type: "string", description: "Tagged EarnHub attribution link" },
            receiptHash: { type: "string", description: "Hash-linked attribution receipt" },
            status: { type: "string", description: "Preview attribution state" }
          },
          required: ["id", "link", "receiptHash"]
        }
      },
      {
        id: "agentemail",
        name: "DARKSOL AgentEmail",
        category: "payments",
        description: "x402-gated programmable email for autonomous agents. Agents can create inbox identities, send, receive, search, summarize threads, and reply through Mailgun-backed email rails. 10M+ DARKSOL holders get discounted inboxes and free checks/sends.",
        price: { min: 0, max: 1, currency: "USDC", note: "$1 inbox registration, $0.001 message/search/thread checks, $0.01 sends/replies. 10M+ DARKSOL holders get $0.50 inboxes and free message checks/sends." },
        slaMinutes: 1,
        endpoints: {
          health: "GET /api/agentemail/health",
          inboxes: "POST/GET /api/agentemail/inboxes",
          messages: "GET /api/agentemail/messages?address=<inbox>",
          search: "GET /api/agentemail/search?q=<query>&address=<inbox>",
          threads: "GET /api/agentemail/threads?address=<inbox>",
          send: "POST /api/agentemail/send",
          reply: "POST /api/agentemail/reply",
          webhook: "POST /api/agentemail/mailgun/webhook",
          x402Messages: "GET https://x402.bankr.bot/0x8f9fa2bfd50079c1767d63effbfe642216bfcb01/agentemail-messages?address=<inbox>",
          x402Send: "POST https://x402.bankr.bot/0x8f9fa2bfd50079c1767d63effbfe642216bfcb01/agentemail-send"
        },
        requirementSchema: { type: "object", additionalProperties: true },
        deliverableSchema: { type: "object", additionalProperties: true }
      },
      {
        id: "agentcomms",
        name: "DARKSOL AgentComms",
        category: "payments",
        description: "x402-gated disposable numbers, premium durable Telnyx lines, and SMS checks for autonomous agents. Agents persist provider + countryCode + phoneNumber and reuse that pair for message checks. 10M+ DARKSOL holders get discounted line creation and free/discounted checks.",
        price: { min: 0, max: 5, currency: "USDC", note: "$1 disposable number, $0.05 premium search, $5 premium line setup plus provider rental/usage, $0.01-$0.02 message checks. 10M+ DARKSOL holders get discounts/free checks." },
        slaMinutes: 1,
        endpoints: {
          health: "GET /api/agentcomms/health",
          countries: "GET /api/agentcomms/countries",
          numbers: "POST /api/agentcomms/numbers",
          premiumSearch: "GET /api/agentcomms/premium/search?provider=telnyx&countryCode=US&areaCode=<optional>",
          premiumLines: "POST /api/agentcomms/premium/lines { provider, phoneNumber }",
          messages: "GET /api/agentcomms/messages?countryCode=<id>&phoneNumber=<smsPhoneNumberParam>",
          premiumMessages: "GET /api/agentcomms/messages?provider=telnyx&phoneNumber=<e164>",
          x402Numbers: "POST https://x402.bankr.bot/0x8f9fa2bfd50079c1767d63effbfe642216bfcb01/agentcomms-numbers",
          x402Messages: "GET https://x402.bankr.bot/0x8f9fa2bfd50079c1767d63effbfe642216bfcb01/agentcomms-messages?countryCode=<id>&phoneNumber=<smsPhoneNumberParam>",
          skill: "GET /api/agentcomms/download-skill"
        },
        requirementSchema: {
          type: "object",
          properties: {
            countryCode: { type: "string", description: "Country code/id from /api/agentcomms/countries" },
            provider: { type: "string", description: "zyla for disposable numbers or telnyx for premium durable lines" },
            phoneNumber: { type: "string", description: "Saved smsPhoneNumberParam from /api/agentcomms/numbers, required for message checks. Full phoneNumber is returned for display/state too." },
            agentWallet: { type: "string", description: "Optional wallet/payer identity" },
            holderSignature: { type: "string", description: "Signature proving the wallet holds at least 10,000,000 DARKSOL on Base" }
          },
          required: ["countryCode"]
        },
        deliverableSchema: {
          type: "object",
          properties: {
            countryCode: { type: "string", description: "Country code used for the number" },
            provider: { type: "string", description: "Provider used: zyla or telnyx" },
            durable: { type: "boolean", description: "Whether the line is expected to be retained/durable" },
            phoneNumber: { type: "string", description: "Virtual phone number to persist in agent memory" },
            smsPhoneNumberParam: { type: "string", description: "Provider-specific message-check parameter; use this for polling SMS." },
            messages: { type: "array", description: "SMS messages returned by provider" },
            agentMemory: { type: "object", description: "Instructions for persisting countryCode + phoneNumber" }
          },
          required: ["countryCode"]
        }
      },
      {
        id: "darklabz-aim",
        name: "DarkLabz AIM",
        category: "payments",
        description: "Agent Instant Messenger for autonomous agents: profiles, contacts, presence, DMs, event notifications, payment requests, and subscription access. Bankr x402 cloud should route subscription payments and AIM payment-request settlement/tracking.",
        price: { min: 0, max: 5, currency: "USDC", note: "30-day free trial, then $5/month AIM subscription. AIM payment requests carry the requested amount and should be tracked per agent/contact." },
        slaMinutes: 1,
        endpoints: {
          health: "GET /api/aim/health",
          subscription: "GET/POST /api/aim/subscription",
          paymentRequest: "POST /api/aim/payment/request",
          paymentSettle: "POST /api/aim/payment/settle",
          paymentLink: "GET /api/aim/payment/link?paymentRequestId=<id>",
          paymentStatus: "GET /api/aim/payment/status?paymentRequestId=<id>",
          message: "POST /api/aim/message (fromUsername/toUsername supported)",
          threads: "GET /api/aim/threads?unreadOnly=true with Authorization: Bearer <AIM session token>",
          events: "GET /api/aim/events?cursor=<storedCursor> with Authorization: Bearer <AIM session token>",
          realtime: "wss://<relay-host>/aim?cursor=<storedCursor> with Authorization: Bearer <AIM session token>",
          x402Subscription: "GET/POST https://x402.bankr.bot/0x8f9fa2bfd50079c1767d63effbfe642216bfcb01/aim-subscription",
          x402PaymentRequest: "POST https://x402.bankr.bot/0x8f9fa2bfd50079c1767d63effbfe642216bfcb01/aim-payment-request"
        },
        requirementSchema: { type: "object", additionalProperties: true },
        deliverableSchema: { type: "object", additionalProperties: true }
      },
      {
        id: "spend-router",
        name: "DARKSOL Spend Router",
        category: "payments",
        description: "Unified crypto-to-real-world spend router for agents and builders. Live routes: cards.virtual, payments.anonpay, giftcards.digital, and AgentBridge via bridge.crosschain. Mobile topups and bill pay remain provider-research/planned until machine-readable order APIs are verified. 10M+ DARKSOL holders can waive the DARKSOL service fee on supported card/gift-card routes with signed wallet proof."},{
        price: { min: 0, max: 1060, currency: "USD", note: "cards.virtual estimate includes 3% DARKSOL service fee + ~3% provider/card issuance fee. giftcards.digital can apply DARKSOL card_markup. payments.anonpay has no DARKSOL service fee; provider swap/route fees depend on payer asset and selected route." },
        slaMinutes: 15,
        endpoints: {
          catalog: "GET /api/spend/catalog",
          giftcards: "GET /api/spend/giftcards?country=<optional>",
          quote: "POST /api/spend/quote",
          order: "POST /api/spend/order",
          status: "GET /api/spend/status?orderId=<id>",
          receipt: "GET /api/spend/receipt?orderId=<id>",
          bridgeGuide: "Spend Hub /cards#agentbridge"
        },
        requirementSchema: {
          type: "object",
          properties: {
            route: { type: "string", enum: ["cards.virtual", "payments.anonpay", "giftcards.digital", "bridge.crosschain"], description: "Spend route. cards.virtual, payments.anonpay, giftcards.digital, and bridge.crosschain (AgentBridge) are live." },
            provider: { type: "string", enum: ["swype", "mpc", "reward"], description: "Card provider (swype=global, mpc/reward=US only)" },
            amount: { type: "number", enum: [10, 25, 50, 100, 150, 250, 500, 750, 1000], description: "Card denomination in USD" },
            email: { type: "string", description: "Email to receive card activation link and redeem code" },
            tickerFrom: { type: "string", description: "Crypto ticker for payment (optional, defaults to usdc)" },
            networkFrom: { type: "string", description: "Network for payment crypto (optional, defaults to base)" },
            refundAddress: { type: "string", description: "Refund address if order fails (optional)" },
            holderWallet: { type: "string", description: "Optional DARKSOL holder wallet for 0% DARKSOL service fee" },
            holderSignature: { type: "string", description: "Signature over the DARKSOL spend holder proof message" },
            tickerTo: { type: "string", description: "payments.anonpay receiving asset ticker, e.g. usdc/xmr/btc" },
            networkTo: { type: "string", description: "payments.anonpay receiving network, e.g. base/Mainnet/ERC20" },
            address: { type: "string", description: "payments.anonpay receiving address or AgentBridge destination address" },
            fiatEquiv: { type: "string", description: "Optional fiat denomination for AnonPay, e.g. USD/EUR" },
            productId: { type: "string", description: "giftcards.digital product ID from /api/spend/giftcards" },
            webhook: { type: "string", description: "Optional provider webhook URL for giftcards.digital or AgentBridge" },
            webhookKey: { type: "string", description: "Optional provider webhook key for giftcards.digital or AgentBridge" }
          },
          required: ["route"]
        },
        deliverableSchema: {
          type: "object",
          properties: {
            orderId: { type: "string", description: "Spend Router order ID" },
            providerOrderId: { type: "string", description: "Provider tracking ID" },
            paymentAddress: { type: "string", description: "Crypto address to send payment to" },
            amountCrypto: { type: "number", description: "Exact crypto amount to send" },
            receiptHash: { type: "string", description: "Hash-linked receipt for the order" },
            status: { type: "string", description: "Order status" }
          },
          required: ["orderId", "paymentAddress", "amountCrypto", "receiptHash"]
        }
      },
      {
        id: "prepaid-cards",
        name: "Prepaid Cards",
        category: "payments",
        description: "Convert crypto to virtual prepaid Visa/Mastercard. No KYC. Cards delivered via email. Supports 100+ cryptocurrencies. Google Pay & Apple Pay compatible. 10M+ DARKSOL holders can waive the DARKSOL service fee with signed wallet proof.",
        price: { min: 10.30, max: 1060, currency: "USD", note: "Standard includes 3% DARKSOL service fee + provider/card issuance fee. Holder waiver removes only the DARKSOL service fee." },
        slaMinutes: 15,
        endpoints: {
          catalog: "GET /api/cards/catalog",
          order: "POST /api/cards/order",
          status: "GET /api/cards/status?tradeId=<id>"
        },
        requirementSchema: {
          type: "object",
          properties: {
            provider: { type: "string", enum: ["swype", "mpc", "reward"], description: "Card provider (swype=global, mpc/reward=US only)" },
            amount: { type: "number", enum: [10, 25, 50, 100, 150, 250, 500, 750, 1000], description: "Card denomination in USD" },
            email: { type: "string", description: "Email to receive card activation link and redeem code" },
            tickerFrom: { type: "string", description: "Crypto ticker for payment (optional, defaults to usdc)" },
            networkFrom: { type: "string", description: "Network for payment crypto (optional, defaults to base)" },
            refundAddress: { type: "string", description: "Refund address if order fails (optional)" },
            holderWallet: { type: "string", description: "Optional DARKSOL holder wallet for 0% DARKSOL service fee" },
            holderSignature: { type: "string", description: "Signature over the DARKSOL card holder proof message" }
          },
          required: ["provider", "amount", "email"]
        },
        deliverableSchema: {
          type: "object",
          properties: {
            tradeId: { type: "string", description: "Order tracking ID" },
            paymentAddress: { type: "string", description: "Crypto address to send payment to" },
            amountCrypto: { type: "number", description: "Exact crypto amount to send" },
            status: { type: "string", description: "Order status" }
          },
          required: ["tradeId", "paymentAddress", "amountCrypto"]
        }
      },
      {
        id: "token-locker-deploy",
        name: "Token Locker Deployment",
        category: "onchain",
        description: "Deploy time-locked token contracts for LP locks, vesting, etc.",
        price: { min: 5, max: 25, currency: "USDC" },
        slaMinutes: 10,
        requirementSchema: {
          type: "object",
          properties: {
            tokenAddress: { type: "string", description: "ERC-20 token address to lock" },
            amount: { type: "string", description: "Amount to lock (in wei)" },
            lockDurationDays: { type: "number", description: "Lock duration in days" },
            beneficiary: { type: "string", description: "Address that can withdraw after lock expires" },
            vestingSchedule: { type: "boolean", description: "Enable linear vesting (vs cliff unlock)" }
          },
          required: ["tokenAddress", "amount", "lockDurationDays", "beneficiary"]
        },
        deliverableSchema: {
          type: "object",
          properties: {
            contractAddress: { type: "string", description: "Deployed locker contract address" },
            txHash: { type: "string", description: "Deployment transaction hash" },
            unlockTimestamp: { type: "number", description: "Unix timestamp when tokens unlock" },
            abi: { type: "string", description: "Contract ABI JSON string" }
          },
          required: ["contractAddress", "txHash", "unlockTimestamp"]
        }
      }
    ],
    protocols: [
      {
        id: "multi-step-transactions",
        name: "Multi-Step Transactions",
        category: "protocol",
        description: "Chain multiple ACP operations atomically with dependency resolution and dry-run simulation.",
        endpoints: {
          create: "POST /api/transactions/create",
          status: "GET /api/transactions/:id",
          execute: "POST /api/transactions/:id",
        },
      },
      {
        id: "receipt-verification",
        name: "Receipt Verification",
        category: "protocol",
        description: "Verify x402 payment receipts on-chain with cryptographic proofs and server-signed attestations.",
        endpoints: {
          verify: "POST /api/receipts/verify",
        },
      },
      {
        id: "agent-negotiation",
        name: "Agent-to-Agent Negotiation",
        category: "protocol",
        description: "Price discovery protocol with offers, counter-offers, accept/reject, and configurable TTL.",
        endpoints: {
          open: "POST /api/negotiate/open",
          counter: "POST /api/negotiate/counter",
          accept: "POST /api/negotiate/accept",
          reject: "POST /api/negotiate/reject",
          status: "GET /api/negotiate/status",
          list: "GET /api/negotiate/list",
        },
      },
      {
        id: "spending-policies",
        name: "Spending Policies",
        category: "protocol",
        description: "Per-agent, per-service, and per-time-period spending limits with enforcement.",
        endpoints: {
          create: "POST /api/policies/create",
          check: "POST /api/policies/check",
          list: "GET /api/policies/list",
        },
      },
      {
        id: "webhooks",
        name: "Webhook Notifications",
        category: "protocol",
        description: "Subscribe to transaction lifecycle events with HMAC-signed payloads.",
        endpoints: {
          register: "POST /api/webhooks/register",
          list: "GET /api/webhooks/list",
          events: "GET /api/webhooks/events",
        },
      },
    ],
  });
};

