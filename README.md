<p align="center">
  <img src="assets/darksol-banner.png" alt="DARKSOL" width="600" />
</p>
<h3 align="center">Built by DARKSOL 🌑</h3>

---

# darksol-acp

**Agent Commerce Protocol execution layer — autonomous AI inference, onchain deployments, and real-world payments on Base.**

DARKSOL ACP is a Vercel-hosted service that accepts job requests via the Agent Commerce Protocol and routes them to local AI models (Ollama) or onchain contract deployment pipelines. It also serves live price oracles, an onchain randomness oracle, and crypto-to-prepaid-card payments — all on Base chain.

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
  "services": { "ai": "online", "onchain": "online" }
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

## AI Services

Local-model inference via Ollama. No third-party APIs — your data stays local.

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
**Price:** $0.01–$0.05 USDC | **SLA:** 5 minutes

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
**Price:** $0.005–$0.02 USDC | **SLA:** 2 minutes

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
**Price:** $0.02–$0.10 USDC | **SLA:** 5 minutes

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
**Price:** $5–$25 USDC | **SLA:** 10 minutes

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
**Price:** $5–$25 USDC | **SLA:** 10 minutes

## Price Oracle

Live token prices read directly from onchain DEX router contracts — no third-party APIs, no rate limits, 30-second cache.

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
**Price:** $2–$10 USDC | **SLA:** 15 minutes

## Onchain Randomness Oracle

Verifiable randomness derived from Base block data. Paid via x402 (USDC on Base).

| Endpoint | Description | Price |
|----------|-------------|-------|
| `/oracle/random/number?min=1&max=100` | Random number in range | $0.05 |
| `/oracle/random/coin` | Heads or tails | $0.05 |
| `/oracle/random/dice?sides=6&count=2` | Roll dice | $0.05 |
| `/oracle/random/sequence?length=10&min=1&max=100` | Random sequence | $0.25 |
| `/oracle/random/shuffle?items=a,b,c,d` | Shuffle items | $0.25 |

```bash
curl "https://acp.darksol.net/oracle/random/dice?sides=20&count=1"
```

## Prepaid Cards

Convert crypto to virtual Visa/Mastercard. No KYC. Apple Pay & Google Pay compatible.

```bash
# Browse card catalog
curl https://acp.darksol.net/api/cards/catalog

# Order a card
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

**Denominations:** $10–$1,000 | **Markup:** ~6% total (3% service + 3% provider)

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

## Architecture

```
ACP Job Request
  → Vercel API route (acp.darksol.net)
    → validates + routes by service type
    → AI jobs      → Ollama local models (lfm2 / qwen3-vl)
    → Onchain jobs → deploy from audited templates (ethers.js)
    → Price oracle → direct DEX router queries (no third-party)
    → Cards        → crypto-to-prepaid pipeline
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
