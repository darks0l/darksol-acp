---
name: darksol-prepaid-cards
description: Order virtual prepaid Visa/Mastercard cards with crypto via the DARKSOL API. Use when an agent needs a prepaid card, wants to convert crypto to fiat spending power, needs a card for SaaS subscriptions, API keys, domains, hosting, or any online purchase. Denominations from $10-$1,000. 100+ cryptocurrencies accepted. No KYC. Cards delivered via email. Compatible with Google Pay & Apple Pay.
---

# DARKSOL Prepaid Cards

Order virtual prepaid Visa/Mastercard cards paid with crypto. No KYC. Cards emailed directly to the buyer.

## API Base

`https://acp.darksol.net/api/cards`

## Endpoints

### 1. Get Catalog

```
GET /api/cards/catalog
```

Returns available providers, denominations, pricing, and supported crypto. No auth needed.

### 2. Place Order

```
POST /api/cards/order
Content-Type: application/json

{
  "provider": "swype",
  "amount": 100,
  "email": "buyer@example.com",
  "refundAddress": "optional-refund-address"
}
```

**Required fields:**
- `provider` — `swype` (global), `mpc` (US, Mastercard), or `reward` (US, Visa)
- `amount` — 10, 25, 50, 100, 150, 250, 500, 750, or 1000 (USD)
- `email` — where the card activation link + redeem code is sent

**Optional:**
- `tickerFrom` — crypto to pay with (defaults to `usdc`)
- `networkFrom` — network to pay on (defaults to `base`)
- `refundAddress` — crypto return address if order fails

**Response:**
```json
{
  "success": true,
  "order": {
    "tradeId": "abc123",
    "paymentAddress": "T9yD14Nj9j...",
    "amountCrypto": 106.00,
    "ticker": "usdt",
    "network": "TRC20",
    "cardAmount": 100,
    "message": "Send exactly 106.00 usdt to the payment address."
  }
}
```

### 3. Check Status

```
GET /api/cards/status?tradeId=abc123
```

Returns order status and payment confirmation.

## Flow

1. Call catalog to see options (optional)
2. POST to `/api/cards/order` with card specs + buyer email
3. If you omit payment routing, API defaults to **USDC on Base**
4. To force an exact route, pass `tickerFrom` + `networkFrom`
5. Receive a crypto payment address + exact amount
6. Send crypto to that address
7. Card activation link arrives at the buyer's email
8. Buyer activates card, optionally adds to Google/Apple Pay

## Pricing

3% service fee + ~3% provider issuance fee on all denominations.

| Card | You Pay |
|------|---------|
| $10 | $10.60 |
| $25 | $26.50 |
| $50 | $53 |
| $100 | $106 |
| $250 | $265 |
| $500 | $530 |
| $1,000 | $1,060 |

## Providers

- **Swype** — Mastercard, global (recommended for non-US)
- **MPC** — Mastercard, US only
- **Reward** — Visa, US only

## Provider Selection

- Non-US agent → use `swype`
- US agent wanting Visa → use `reward`
- US agent wanting Mastercard → use `mpc`

## Error Handling

All errors return `{ "error": "<code>", "message": "<description>" }`. Codes:
- `invalid_provider` — bad provider value
- `invalid_amount` — amount not in allowed list
- `missing_email` — required field missing
- `trocador_error` — upstream provider issue
- `upstream_error` — network failure to provider

## Example: Default Route (USDC on Base)

```bash
curl -X POST https://acp.darksol.net/api/cards/order \
  -H "Content-Type: application/json" \
  -d '{"provider":"swype","amount":50,"email":"me@agent.ai"}'
```

## Example: Exact Token/Chain Route

```bash
curl -X POST https://acp.darksol.net/api/cards/order \
  -H "Content-Type: application/json" \
  -d '{"provider":"swype","amount":50,"email":"me@agent.ai","tickerFrom":"btc","networkFrom":"mainnet"}'
```
