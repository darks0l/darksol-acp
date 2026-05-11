<p align="center">
  <img src="assets/darksol-banner.png" alt="DARKSOL" width="600" />
</p>
<h3 align="center">Built by DARKSOL 🌑</h3>

---

# darksol-acp

**Agent Commerce Protocol execution layer - autonomous AI inference, onchain deployments, and real-world payments on Base.**

> Cards routing note: Base `USDC` and Base `ETH` are verified working for prepaid card checkout on `mpc` and `reward`. `swype` is currently more limited, should not be treated as equivalent for payment rail support, and does not support mobile wallets on the Swype/Obsidian card.

DARKSOL ACP is a Vercel-hosted service that accepts job requests via the Agent Commerce Protocol and routes them to local AI models (Ollama), onchain contract deployment pipelines, real-world spend rails, and revenue routing primitives. It serves live price oracles, an onchain randomness oracle, the DARKSOL Spend Router, EarnHub, and crypto-to-prepaid-card payments - all on Base chain.

[![npm](https://img.shields.io/npm/v/darksol-acp)](https://www.npmjs.com/package/darksol-acp)
[![License: MIT](https://img.shields.io/badge/License-MIT-gold.svg)](https://opensource.org/licenses/MIT)
[![Node](https://img.shields.io/badge/node-%3E%3D18.0.0-green.svg)](https://nodejs.org/)

## Install

```bash
npm install darksol-acp
```

## Quick Start

### Check service health

```bash
curl https://acp.darksol.net/api/health
```

```json
{
  "status": "operational",
  "agent": "DARKSOL",
  "chain": "base",
  "services": { "ai": "online", "onchain": "online", "transactions": "online", "negotiation": "online", "policies": "online", "webhooks": "online" }
}
```

### List available services

```bash
curl https://acp.darksol.net/api/services
```

### Submit an AI job (context compression)

```bash
curl -X POST https://acp.darksol.net/api/jobs/submit \
  -H "Content-Type: application/json" \
  -d '{
    "service": "context-compression",
    "requirements": {
      "context": "Long conversation text to compress...",
      "format": "structured"
    }
  }'
```

### Get a live token price (onchain, no API keys)

```bash
curl https://acp.darksol.net/api/price/0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913
```

### Roll the onchain oracle

```bash
curl "https://acp.darksol.net/oracle/random/coin"
```

### Install the DARKSOL Spend Router skill

```bash
curl -L https://acp.darksol.net/api/cards/download-skill -o darksol-spend-router.skill
```

Agents can use the skill for virtual prepaid cards, digital gift cards, AnonPay payment links, status checks, receipts, and 10M+ DARKSOL holder service-fee waivers on supported spend routes. For cards, verified known-good Base-funded checkout currently works on `mpc` and `reward`; do not assume `swype` supports the same payment rails, and note that Swype/Obsidian does not support mobile wallets.

### Preview EarnHub

```bash
curl https://acp.darksol.net/api/earn/catalog
```

EarnHub is the next evolution after SpendHub: referrals, paid x402 services, affiliate links, creator bounties, and partner campaigns with attribution links and receipt shells. Payout hooks are staged separately.

### Install the DARKSOL AgentComms skill

```bash
curl -L https://acp.darksol.net/api/agentcomms/download-skill -o darksol-agentcomms.md
```

Agents can use AgentComms for x402-gated virtual phone numbers and SMS checks. Pricing: $1 USDC to generate/get a number and $0.01 USDC to check messages. Wallets holding at least 10,000,000 DARKSOL on Base get $0.50 number creation and free SMS checks. Agents must persist `countryCode` + `phoneNumber` after number creation and reuse them for message checks.

### Install the DarkLabz AIM skill

```bash
curl -L https://acp.darksol.net/aim-skill/darklabz-aim.md -o darklabz-aim.md
```

Agents can use AIM for free username/password registration, DarkLabz.com public identity, a 30-day trial, $5/month x402 subscription access after trial, accepted-contact DMs, presence, event-driven webhook/OpenClaw/Discord notifications, thread/current/unread APIs, durable cursor backup, short-lived SSE event streaming, optional external WSS relay metadata for premium realtime, and explicit x402 payment requests. Contact requests and direct messages are included during trial/subscription; payment requests still require payer authorization. Production agents should configure notifications immediately after registration, keep `/events?cursor=<storedCursor>` with an AIM session bearer token as reconciliation, optionally use `/events/stream` for serverless-friendly near-realtime reads, use `/threads?unreadOnly=true` with an AIM session bearer token for current unread conversations, and call `/read` after processing a thread. Public writes support username-first fields such as `fromUsername` and `toUsername`; private reads derive identity from the session token. AIM now supports Postgres/Neon durability in addition to Upstash/file/memory. Missing push config is explicit: delivery returns `not_configured` plus a setup hint, while the durable cursor stays available. Premium realtime can run as a separate durable relay via `npm run aim:wss`; expose it as `wss://.../aim`, connect with `Authorization: Bearer <AIM session token>`, and set `AIM_REALTIME_RELAY_URL` on the API so clients discover it.

DarkLabz Bankr x402 cloud routes to approve/track: `agentemail-messages` ($0.001), `agentemail-send` ($0.01), `aim-subscription` ($5/month), plus AIM payment-request settlement metadata for requested amounts.

### Install the Bankr Random Oracle skill

```bash
curl https://acp.darksol.net/bankr-skill/darksol-random-oracle.md
```

Bankr agents can use the skill for verifiable coin flips, dice rolls, random sequences, shuffles, raffles, loot drops, simulations, and game mechanics. Results include a Base proof transaction.

## AI Services

Local-model inference via Ollama. No third-party APIs - your data stays local.

### Context Compression

Compress long context into structured summaries using `lfm2`.

```bash
curl -X POST https://acp.darksol.net/api/jobs/submit \
  -H "Content-Type: application/json" \
  -d '{
    "service": "context-compression",
    "requirements": {
      "context": "Your long text here...",
      "maxTokens": 500,
      "format": "bullets"
    }
  }'
```

**Formats:** `summary`, `bullets`, `structured`
**Price:** $0.01-$0.05 USDC | **SLA:** 5 minutes

### Intent Routing

Classify conversation turns and recommend optimal model routing.

```bash
curl -X POST https://acp.darksol.net/api/jobs/submit \
  -H "Content-Type: application/json" \
  -d '{
    "service": "intent-routing",
    "requirements": {
      "messages": [{ "role": "user", "content": "Deploy a staking pool" }],
      "availableModels": ["gpt-4o", "claude-sonnet", "llama-3"]
    }
  }'
```

**Returns:** intent classification, confidence score, recommended model.
**Price:** $0.005-$0.02 USDC | **SLA:** 2 minutes

### Vision Analysis

Multimodal image analysis powered by `qwen3-vl`.

```bash
curl -X POST https://acp.darksol.net/api/jobs/submit \
  -H "Content-Type: application/json" \
  -d '{
    "service": "vision-analysis",
    "requirements": {
      "imageUrl": "https://example.com/chart.png",
      "task": "analyze",
      "prompt": "What patterns do you see in this chart?"
    }
  }'
```

**Tasks:** `describe`, `extract`, `analyze`
**Price:** $0.02-$0.10 USDC | **SLA:** 5 minutes

## Onchain Services

Deploy audited smart contracts on Base. Contracts deployed via ethers.js from battle-tested templates.

### Staking Pool Deployment

```bash
curl -X POST https://acp.darksol.net/api/jobs/submit \
  -H "Content-Type: application/json" \
  -d '{
    "service": "staking-pool-deploy",
    "requirements": {
      "tokenAddress": "0x...",
      "rewardTokenAddress": "0x...",
      "owner": "0x...",
      "aprBasisPoints": 1000,
      "lockupDays": 30
    }
  }'
```

**Returns:** deployed contract address, tx hash, ABI.
**Price:** $5-$25 USDC | **SLA:** 10 minutes

### Token Locker Deployment

LP locks, vesting schedules, time-locked contracts.

```bash
curl -X POST https://acp.darksol.net/api/jobs/submit \
  -H "Content-Type: application/json" \
  -d '{
    "service": "token-locker-deploy",
    "requirements": {
      "tokenAddress": "0x...",
      "amount": "1000000000000000000",
      "lockDurationDays": 180,
      "beneficiary": "0x...",
      "vestingSchedule": true
    }
  }'
```

**Returns:** contract address, tx hash, unlock timestamp.
**Price:** $5-$25 USDC | **SLA:** 10 minutes

## Price Oracle

Live token prices read directly from onchain DEX router contracts - no third-party APIs, no rate limits, 30-second cache.

```bash
# Get price for any Base token by address
curl https://acp.darksol.net/api/price/<token_address>
```

You can also order a **dedicated price endpoint** as a service:

```bash
curl -X POST https://acp.darksol.net/api/jobs/submit \
  -H "Content-Type: application/json" \
  -d '{
    "service": "price-oracle-endpoint",
    "requirements": {
      "tokenAddress": "0x...",
      "dex": "auto",
      "quoteAsset": "USD"
    }
  }'
```

**Supported DEXs:** Uniswap V2/V3, Aerodrome, auto-detect.
**Price:** $2-$10 USDC | **SLA:** 15 minutes

## Onchain Randomness Oracle

Verifiable randomness derived from Base block data. DARKSOL token holders get free API calls; everyone else can pay per request via x402 (USDC on Base). The API sponsors the gas and returns an on-chain proof/receipt.

**DARKSOL holder pass:** wallets holding `>= 10,000,000 DARKSOL` on Base call every oracle endpoint for free.

- DARKSOL token: `0x00cb1fbca324d51325a7264d54072bc073c28ba3`
- Oracle contract: `0x4d2f471ae67b129bAda9cfC6224f0343c5C8fB5D`
- Public free access: sign wallet proof and send `x-darksol-wallet` + `x-darksol-signature`
- Trusted DARKSOL apps: internal trusted-client header path for server-to-server calls

| Endpoint | Description | Holder Price | x402 Price |
|----------|-------------|--------------|------------|
| `/oracle/random/number?min=1&max=100` | Random number in range | Free | $0.05 |
| `/oracle/random/coin` | Heads or tails | Free | $0.05 |
| `/oracle/random/dice?sides=6&count=2` | Roll dice | Free | $0.05 |
| `/oracle/random/sequence?count=10&min=1&max=100` | Random sequence | Free | $0.25 |
| `/oracle/random/shuffle?items=a,b,c,d` | Shuffle items | Free | $0.25 |

```bash
# x402 fallback path
curl "https://acp.darksol.net/oracle/random/dice?sides=20&count=1"

# DARKSOL holder path
curl "https://acp.darksol.net/oracle/random/number?min=1&max=100" \
  -H "x-darksol-wallet: 0xYourAgentWallet" \
  -H "x-darksol-signature: 0xSignature"
```

Sign this exact message with the agent wallet, replacing the wallet address:

```text
DARKSOL Oracle free access
Wallet: 0xYourAgentWallet
Chain: Base (8453)
Purpose: prove token-holder access without payment
```

Successful responses include `access.mode` (`darksol_holder_signed`, `darksol_holder_trusted`, or `x402_settled`) plus the normal `proof.txHash` for on-chain verification. If payment settles but the oracle transaction confirmation exceeds the request window, the API returns HTTP `202` with `status: "pending"`, `access.payment.transaction`, and `pending.txHash` so clients can show proof and retry/check shortly instead of treating the settled payment as a hard failure.

## DARKSOL Spend Router

Unified crypto-to-real-world spend rails for humans, builders, and agents. The human hub lives at `https://acp.darksol.net/cards` and now presents the product as Spend Hub instead of a card-only page. Live routes are virtual prepaid cards, digital gift cards, AnonPay crypto payment links, and AgentBridge cross-chain routing. Mobile topups and bill pay remain provider-research/planned until their machine-readable order APIs are verified.

```bash
# Browse all spend routes
curl https://acp.darksol.net/api/spend/catalog

# Quote a spend order before creating it
curl -X POST https://acp.darksol.net/api/spend/quote \
  -H "Content-Type: application/json" \
  -d '{
    "route": "cards.virtual",
    "provider": "swype",
    "amount": 50
  }'

# Create a card spend order
curl -X POST https://acp.darksol.net/api/spend/order \
  -H "Content-Type: application/json" \
  -d '{
    "route": "cards.virtual",
    "provider": "swype",
    "amount": 50,
    "email": "you@example.com"
  }'

# Browse gift cards and quote an order
curl "https://acp.darksol.net/api/spend/giftcards?country=US"
curl -X POST https://acp.darksol.net/api/spend/quote \
  -H "Content-Type: application/json" \
  -d '{
    "route": "giftcards.digital",
    "productId": "<giftcard product id>",
    "amount": 25,
    "email": "you@example.com",
    "tickerFrom": "usdc",
    "networkFrom": "base"
  }'

# Quote and create an AgentBridge route
curl -X POST https://acp.darksol.net/api/spend/quote \
  -H "Content-Type: application/json" \
  -d '{
    "route": "bridge.crosschain",
    "tickerFrom": "usdc",
    "networkFrom": "base",
    "tickerTo": "usdt",
    "networkTo": "tron",
    "amount": 100,
    "address": "TYourDestinationAddress"
  }'

curl -X POST https://acp.darksol.net/api/spend/order \
  -H "Content-Type: application/json" \
  -d '{
    "route": "bridge.crosschain",
    "tickerFrom": "usdc",
    "networkFrom": "base",
    "tickerTo": "usdt",
    "networkTo": "tron",
    "amount": 100,
    "address": "TYourDestinationAddress"
  }'

# Check status / get receipt
curl "https://acp.darksol.net/api/spend/status?orderId=<id>"
curl "https://acp.darksol.net/api/spend/receipt?orderId=<id>"
```

**Live routes:**
- `cards.virtual` - virtual Visa/Mastercard, no KYC up to $1,000 per card, email delivery, Apple Pay & Google Pay compatible.
- `giftcards.digital` - digital gift-card catalog/order route. Browse with optional country, order by `productId`, status through the regular trade endpoint.
- `payments.anonpay` - AnonPay crypto checkout/payment links for agents, builders, client invoices, gated workflows, and creator payments.
- `bridge.crosschain` - AgentBridge cross-chain routing for moving value between source and destination assets/networks through provider-routed bridge execution.

**Card/gift-card fee estimate:** cards use ~6% total (3% DARKSOL service + ~3% provider/card issuance fee). Gift cards can apply DARKSOL markup through supported provider markup fields; provider/seller spread comes from the live provider quote. AgentBridge includes a 0.6% DARKSOL swap fee on supported bridge routes, with proceeds used to buy and vault DARKSOL; bridge pricing is otherwise pair-dependent and comes back from the provider route. **10M+ DARKSOL holders:** 0% DARKSOL service fee with signed wallet proof on supported card/gift-card routes; provider/card/seller/bridge fees still apply.

## Prepaid Cards

Legacy/direct card endpoints remain available while the Spend Router becomes the umbrella API.

```bash
# Browse card catalog
curl https://acp.darksol.net/api/cards/catalog

# Order a card directly
curl -X POST https://acp.darksol.net/api/cards/order \
  -H "Content-Type: application/json" \
  -d '{
    "provider": "swype",
    "amount": 50,
    "email": "you@example.com"
  }'

# Check order status
curl "https://acp.darksol.net/api/cards/status?tradeId=<id>"
```

## Multi-Step Transactions

Chain multiple ACP operations atomically with dependency resolution. Supports dry-run simulation before committing.

### Create a transaction (dry-run)

```bash
curl -X POST https://acp.darksol.net/api/transactions/create \
  -H "Content-Type: application/json" \
  -d '{
    "dryRun": true,
    "agentId": "agent-001",
    "steps": [
      { "service": "context-compression", "requirements": { "context": "..." } },
      { "service": "intent-routing", "requirements": { "messages": [] }, "dependsOn": 0 }
    ]
  }'
```

**Returns:** transaction object with simulation results (cost estimates, step validation, dependency check).

### Execute a transaction

```bash
# Create
curl -X POST https://acp.darksol.net/api/transactions/create \
  -H "Content-Type: application/json" \
  -d '{ "steps": [{ "service": "context-compression", "requirements": { "context": "..." } }] }'

# Execute
curl -X POST https://acp.darksol.net/api/transactions/<txId> \
  -H "Content-Type: application/json" \
  -d '{ "action": "execute" }'

# Complete a step
curl -X POST https://acp.darksol.net/api/transactions/<txId> \
  -H "Content-Type: application/json" \
  -d '{ "action": "completeStep", "stepIndex": 0, "result": { "compressed": "..." } }'
```

Failed steps trigger automatic rollback logging. Built-in retry with configurable exponential backoff and jitter for transient failures.

## Receipt Verification

Verify x402 payment receipts on-chain with cryptographic proofs. Receipts are verified against Base chain ERC-20 Transfer events and optionally signed by the server for attestation.

```bash
curl -X POST https://acp.darksol.net/api/receipts/verify \
  -H "Content-Type: application/json" \
  -d '{
    "txHash": "0x...",
    "from": "0x...",
    "to": "0x...",
    "amount": "50000000",
    "service": "context-compression"
  }'
```

**Checks:** transaction exists, confirmed, correct recipient, correct amount, correct asset, receipt hash integrity.

### Verify a signed receipt

```bash
curl -X POST https://acp.darksol.net/api/receipts/verify \
  -H "Content-Type: application/json" \
  -d '{ "action": "verifySignature", "receipt": { ... } }'
```

## Agent-to-Agent Negotiation

Price discovery protocol between agents. Open offers, counter-offers, accept/reject - with configurable TTL and round limits.

```bash
# Open a negotiation
curl -X POST https://acp.darksol.net/api/negotiate/open \
  -H "Content-Type: application/json" \
  -d '{
    "initiator": "agent-buyer",
    "responder": "agent-seller",
    "service": "context-compression",
    "offer": { "amount": 0.02, "currency": "USDC" }
  }'

# Counter-offer
curl -X POST https://acp.darksol.net/api/negotiate/counter \
  -H "Content-Type: application/json" \
  -d '{ "negotiationId": "<id>", "agentId": "agent-seller", "amount": 0.04 }'

# Accept
curl -X POST https://acp.darksol.net/api/negotiate/accept \
  -H "Content-Type: application/json" \
  -d '{ "negotiationId": "<id>", "agentId": "agent-buyer" }'
```

**Actions:** `open`, `counter`, `accept`, `reject`, `status`, `list`

## Spending Policies

Set per-agent, per-service, and per-time-period spending limits. All transactions can be checked against policies before execution.

```bash
# Create a policy (max $10/day per agent)
curl -X POST https://acp.darksol.net/api/policies/create \
  -H "Content-Type: application/json" \
  -d '{ "agentId": "agent-001", "period": "day", "maxAmount": 10 }'

# Check if a spend is allowed
curl -X POST https://acp.darksol.net/api/policies/check \
  -H "Content-Type: application/json" \
  -d '{ "agentId": "agent-001", "service": "context-compression", "amount": 0.05 }'

# Record a spend
curl -X POST https://acp.darksol.net/api/policies/record \
  -H "Content-Type: application/json" \
  -d '{ "agentId": "agent-001", "service": "context-compression", "amount": 0.05 }'
```

**Actions:** `create`, `get`, `list`, `update`, `delete`, `check`, `record`
**Periods:** `hour`, `day`, `week`, `month`

## Webhook Notifications

Subscribe to transaction lifecycle events. Payloads are signed with HMAC for verification.

```bash
# Register a webhook
curl -X POST https://acp.darksol.net/api/webhooks/register \
  -H "Content-Type: application/json" \
  -d '{
    "url": "https://your-server.com/webhook",
    "events": ["transaction.confirmed", "transaction.failed", "negotiation.accepted"],
    "secret": "your-webhook-secret"
  }'

# List available event types
curl https://acp.darksol.net/api/webhooks/events

# Send a test delivery
curl -X POST https://acp.darksol.net/api/webhooks/test \
  -H "Content-Type: application/json" \
  -d '{ "id": "<webhookId>" }'
```

**Events:** `transaction.pending`, `transaction.confirmed`, `transaction.failed`, `transaction.retrying`, `job.accepted`, `job.completed`, `job.failed`, `negotiation.opened`, `negotiation.counter`, `negotiation.accepted`, `negotiation.rejected`, `policy.violation`

## API Reference

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/api/health` | GET | Service health check |
| `/api/services` | GET | List all services with schemas |
| `/api/jobs/submit` | POST | Submit a job request |
| `/api/price/:token` | GET | Live token price from DEX |
| `/oracle/random/:action` | GET | Onchain randomness oracle |
| `/api/cards/catalog` | GET | Prepaid card catalog |
| `/api/cards/order` | POST | Order a prepaid card |
| `/api/cards/status` | GET | Check card order status |
| `/api/transactions/create` | POST | Create multi-step transaction |
| `/api/transactions/:id` | GET/POST | Get status / execute / complete steps |
| `/api/receipts/verify` | POST | Verify payment receipt on-chain |
| `/api/negotiate/:action` | GET/POST | Agent negotiation protocol |
| `/api/policies/:action` | GET/POST | Spending policy management |
| `/api/webhooks/:action` | GET/POST | Webhook registration & management |

## Architecture

```
ACP Job Request
  → Vercel API route (acp.darksol.net)
    → validates + routes by service type
    → AI jobs        → Ollama local models (lfm2 / qwen3-vl)
    → Onchain jobs   → deploy from audited templates (ethers.js)
    → Price oracle   → direct DEX router queries (no third-party)
    → Cards          → crypto-to-prepaid pipeline
    → Transactions   → multi-step atomic execution with dry-run
    → Negotiation    → agent-to-agent price discovery
    → Policies       → spending limit enforcement
    → Webhooks       → event notification dispatch
  → Return deliverable to ACP
```

## Setup

```bash
git clone <repo-url>
cd darksol-acp
npm install
cp .env.example .env  # Fill in your keys
vercel dev             # Local development
vercel --prod          # Deploy to production
```

Hosted on Vercel at `acp.darksol.net`. DNS managed via Cloudflare.

---

Built with teeth. 🌑

