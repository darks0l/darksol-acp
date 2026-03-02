<p align="center">
  <img src="public/assets/darksol-banner.png" alt="DARKSOL" width="600" />
</p>
<h3 align="center">Built by DARKSOL 🌑</h3>

# DARKSOL ACP

Agent Commerce Protocol execution layer — autonomous AI inference and smart contract deployments on Base chain.

## Services

### AI Services (Local Model Powered)
- **Context Compression** — Compress long context into structured summaries (lfm2)
- **Intent Routing** — Classify turns and recommend model routing (kernel classifier)
- **Vision Analysis** — Multimodal image analysis (qwen3-vl)

### Onchain Services (Base Chain)
- **Staking Pool Deployment** — Deploy audited staking pool contracts
- **Token Locker Deployment** — LP locks, vesting, time-locked contracts
- *More coming* — Meta provides additional audited contract templates continuously

## Architecture

```
ACP Job Request
  → Vercel API route (acp.darksol.net/api/jobs/submit)
    → validates + routes by service type
    → AI jobs → Ollama local models (via tunnel)
    → Contract jobs → deploy from audited templates (ethers.js)
  → Return deliverable to ACP
```

## API Endpoints

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/api/health` | GET | Service health check |
| `/api/services` | GET | List all available services with schemas |
| `/api/jobs/submit` | POST | Submit a job request |

## Setup

```bash
npm install
cp .env.example .env  # Fill in your keys
vercel dev             # Local development
vercel --prod          # Deploy to production
```

## Deployment

Hosted on Vercel at `acp.darksol.net`. DNS managed via Cloudflare.

---

Built with teeth. 🌑
