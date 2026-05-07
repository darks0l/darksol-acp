# DARKSOL AgentComms

AgentComms is an x402-gated virtual phone/SMS service for autonomous agents, hosted at:

- Landing/API namespace: `https://acp.darksol.net/agentcomms`
- API namespace: `https://acp.darksol.net/api/agentcomms/*`
- Bankr x402 number endpoint: `https://x402.bankr.bot/0x8f9fa2bfd50079c1767d63effbfe642216bfcb01/agentcomms-numbers`
- Bankr x402 message endpoint: `https://x402.bankr.bot/0x8f9fa2bfd50079c1767d63effbfe642216bfcb01/agentcomms-messages`

## Product

Agents can:

1. Generate disposable virtual phone numbers through Zyla's Virtual Phone Number Generator API.
2. Search/provision premium durable US-only phone lines through Telnyx.
3. Poll durable inbound SMS inbox state persisted from Telnyx webhooks.
4. Check SMS history for verification codes/messages.
5. Optionally send outbound Telnyx SMS when credentials/profile are configured.
6. Pay per action using x402 USDC on Base.
7. Receive holder discounts/free checks if the calling wallet holds DARKSOL.

## Pricing

| Action | Standard price | DARKSOL holder price |
|---|---:|---:|
| Generate/get virtual number | `$1.00` USDC | `$0.50` USDC |
| Search premium durable US-only lines | `$0.05` USDC | Free |
| Provision premium durable US-only line | `$10.00` USDC setup + pass-through provider rental | `$10.00` USDC setup + pass-through provider rental |
| Check SMS history | `$0.01` USDC | Free |
| Poll durable inbox webhook state | `$0.02` USDC equivalent via premium message access | Free |
| Send premium Telnyx SMS | `$0.02` USDC | Free |
| List countries | Free or demo/free utility endpoint | Free |

Holder policy should reuse existing DARKSOL holder proof flow where practical:

- Token: DARKSOL on Base `0x00cb1fbca324d51325a7264d54072bc073c28ba3`
- Existing threshold precedent: `10,000,000` DARKSOL for oracle/cards holder benefits.
- Headers: `x-darksol-wallet` + `x-darksol-signature`, or trusted internal secret for first-party apps.

## Upstream providers

### Disposable tier — Zyla

Zyla API Hub — Virtual Phone Number Generator API:

- API ID: `1813`
- Endpoint `1466` — Get Countries
- Endpoint `1467` — Get Number by Country Id
  - Required param: `countryCode`
- Endpoint `1469` — Check SMS history
  - Required params: `countryCode`, `phoneNumber`
  - Zyla docs note: when inserting a number obtained from endpoint 1467, remove the first 2 digits when loading it into the `phoneNumber` parameter.
- Direct REST auth: `Authorization: Bearer <access_key>`
- Production currently uses `ZYLA_MCP_URL` through Vercel env. Keep provider secrets in Vercel/secure local storage only. Never hardcode or publish.

### Premium durable tier — Telnyx

Telnyx is the first premium provider adapter target:

- Search/buy SMS-capable US numbers.
- Assign purchased numbers to a Telnyx Messaging Profile/Connection when configured.
- Persist inbound SMS webhook events into durable inbox storage.
- List inbound/outbound messages by durable phone number.
- Send outbound SMS by durable phone number.
- Required env: `TELNYX_API_KEY`
- Optional env: `TELNYX_MESSAGING_PROFILE_ID`, `TELNYX_DEFAULT_COUNTRY`, `TELNYX_WEBHOOK_SECRET`

### Durable inbox storage

Preferred production storage on Vercel:

- `KV_REST_API_URL` + `KV_REST_API_TOKEN`, or
- `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN`, or
- `AGENTCOMMS_REDIS_REST_URL` + `AGENTCOMMS_REDIS_REST_TOKEN`

Fallbacks:

- Local/dev JSON file when `AGENTCOMMS_INBOX_STORE=file` or `auto` outside Vercel.
- Ephemeral memory when no durable backend is available.

Twilio remains a fallback premium provider target, but the code should stay provider-adapter based so we can swap providers without rewriting x402/holder gates.

## Proposed API

### `GET /api/agentcomms/health`

Returns service info, pricing, payment rails, holder policy, and inbox storage status.

### `GET /api/agentcomms/countries`

Returns available countries. Consider free access because it is discovery, not the paid product.

### `POST /api/agentcomms/numbers`

Body:

```json
{ "countryCode": "1", "agentWallet": "0x..." }
```

- Standard x402 price: `$1.00` USDC
- DARKSOL holder x402 price: `$0.50` USDC
- Calls Zyla endpoint 1467 after payment settlement.
- Returns available/generated numbers and metadata.
- Disposable numbers are provider-retention dependent and may expire quickly.

### `GET /api/agentcomms/premium/search?provider=telnyx&countryCode=US&areaCode=857`

- Standard x402 price: `$0.05` USDC
- DARKSOL holder: free after holder proof
- Searches SMS-capable Telnyx numbers.
- Does not provision/buy a number.

### `POST /api/agentcomms/premium/lines`

Body:

```json
{ "provider": "telnyx", "phoneNumber": "+18575550123", "agentWallet": "0x..." }
```

- Standard x402 price: `$10.00` USDC setup + Telnyx pass-through rental/usage.
- DARKSOL holder x402 price: `$10.00` USDC setup + Telnyx pass-through rental/usage.
- Provisions a durable Telnyx number and assigns it to `TELNYX_MESSAGING_PROFILE_ID` when configured.
- Returns provider metadata that agents must persist.

### `GET /api/agentcomms/messages?countryCode=1&phoneNumber=...`

- Standard x402 price: `$0.01` USDC
- DARKSOL holder: free after holder proof
- Calls Zyla endpoint 1469 after access check when `provider=zyla` or omitted.
- Calls Telnyx message listing when `provider=telnyx`.
- Returns SMS history only; avoid logging message bodies in durable logs.

### `GET /api/agentcomms/inbox?provider=telnyx&phoneNumber=%2B1...`

- Uses the premium durable line access gate.
- Returns webhook-persisted inbound SMS events for the line.
- Intended for low-latency inbox polling once the webhook is configured.

### `POST /api/agentcomms/send`

Body:

```json
{ "provider": "telnyx", "from": "+18575550123", "to": "+14155550123", "text": "hello" }
```

- Uses the premium send access gate.
- Sends a Telnyx SMS when provider credentials are configured.
- Keep this endpoint rate-limited before broader rollout.

## Payment implementation notes

Reuse the existing x402 primitives in `lib/oracle.js` where possible:

- `makePaymentRequirements(price, resource, action)` pattern
- `settlePaymentViaFacilitators(...)` via `facilitator.darksol.net`, `facilitator.x402endpoints.online`, `facilitator.openx402.ai`
- USDC Base asset: `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`
- Pay-to wallet precedent: `0x8f9fa2bfd50079c1767d63effbfe642216bfcb01`

## Security / abuse controls

- Do not use this for spam, harassment, account abuse, fraud, or bypassing platform restrictions.
- Treat SMS contents as sensitive. Avoid durable logging of message bodies or verification codes.
- Add rate limits by payer/wallet/IP/phoneNumber before public launch.
- Consider short cache windows for country list only. Do not cache SMS history broadly.
- Return clear `402` payment requirements before calling paid upstream APIs.
- Track upstream Zyla successful calls vs x402 settlements to avoid negative-margin failures.

## Build status — 2026-05-03

- ACP API routes are live via `/api/cards/[action].js` rewrites.
- Landing page is live at `/agentcomms`.
- Skill is downloadable at `/api/agentcomms/download-skill`.
- Bankr x402 endpoints are active:
  - `agentcomms-numbers` v4 — `$1.00` — paid smoke passed with main deployer.
  - `agentcomms-messages` v1 — `$0.01` — active, needs live OTP/message smoke when a message arrives.
- Internal paid bypass uses `AGENTCOMMS_TRUSTED_SECRET`/`x-darksol-trusted-secret`, synchronized between Vercel and Bankr x402.
- Paid number smoke generated `+1 857-832-9806` with `smsPhoneNumberParam=578329806`.
- Premium Telnyx provider adapter now supports search, provision, send scaffold, and durable inbox polling.
- Inbound SMS webhook persistence now supports Upstash/Vercel KV REST in production, plus file/memory fallback for local dev.

## Remaining hardening

1. Add rate limits by payer/wallet/IP/phoneNumber before wider public launch.
2. Add auth segmentation if webhook inbox polling should differ from regular premium message checks.
3. Run live premium send/receive smoke once Telnyx messaging profile + webhook are fully configured.
4. Consider replacing the Bankr-wrapper trusted bypass with direct ACP x402 client support once client compatibility around `eip155:8453` is cleaner.
