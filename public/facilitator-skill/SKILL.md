---
name: darksol-facilitator
description: "Free on-chain x402 payment facilitator by DARKSOL. Verifies and settles EIP-3009 micropayments on Base and Polygon. Zero fees — gas covered by DARKSOL."
metadata:
  openclaw:
    emoji: "⚡"
---

# DARKSOL Facilitator — x402 Payment Settlement

Free on-chain facilitator for the x402 micropayment protocol. We verify and settle EIP-3009 `transferWithAuthorization` payments. Zero fees — DARKSOL covers all gas costs.

## Base URL

```
https://facilitator.darksol.net
```

## Supported Chains

| Chain   | ID   | USDC Address                                 | Contract                                     |
|---------|------|----------------------------------------------|----------------------------------------------|
| Base    | 8453 | `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` | `0x2c8BcFC4EED3d0F3e25FdAfE084851A19cd59a80` |
| Polygon | 137  | `0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359` | `0x92cc15c774d2Fc2abb7D593702d0cbce94439098` |

## Endpoints

### `GET /api/health`
Public health check and live settlement stats. No auth required.

**Response:**
```json
{
  "service": "DARKSOL Facilitator",
  "protocol": "x402",
  "fee": "0%",
  "chains": [
    { "chain": "Base", "chainId": 8453, "status": "operational", "settlements": 0, "volumeUSDC": "0.00" },
    { "chain": "Polygon", "chainId": 137, "status": "operational", "settlements": 0, "volumeUSDC": "0.00" }
  ]
}
```

### `POST /api/verify`
Off-chain verification of an EIP-3009 payment authorization. Free, instant, no gas.

**Request:**
```json
{
  "chainId": 8453,
  "token": "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  "from": "0x<client_address>",
  "to": "0x<resource_server_address>",
  "value": "10000",
  "validAfter": 0,
  "validBefore": 1709700000,
  "nonce": "0x<unique_nonce>"
}
```

**Response (valid):**
```json
{
  "valid": true,
  "facilitator": "0x2c8BcFC4EED3d0F3e25FdAfE084851A19cd59a80",
  "chain": 8453
}
```

**Response (invalid):**
```json
{
  "valid": false,
  "reason": "insufficient_balance"
}
```

Possible reasons: `unsupported_chain`, `unsupported_token`, `not_yet_valid`, `expired`, `nonce_used`, `insufficient_balance`

### `POST /api/settle`
Submit the payment on-chain. DARKSOL pays gas. Full amount goes to the resource server — zero fees.

**Request:**
```json
{
  "chainId": 8453,
  "token": "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  "from": "0x<client_address>",
  "to": "0x<resource_server_address>",
  "value": "10000",
  "validAfter": 0,
  "validBefore": 1709700000,
  "nonce": "0x<unique_nonce>",
  "v": 27,
  "r": "0x<signature_r>",
  "s": "0x<signature_s>"
}
```

**Response (success):**
```json
{
  "success": true,
  "txHash": "0x...",
  "blockNumber": 12345678,
  "gasUsed": "85000",
  "chain": 8453
}
```

## Integration Guide

### For Resource Servers (x402 Sellers)
Point your x402 middleware facilitator URL to `https://facilitator.darksol.net`. When a client sends a payment:

1. Forward the payment payload to `POST /api/verify` to check validity
2. If valid, forward to `POST /api/settle` to execute on-chain
3. Receive the tx hash and deliver the resource

### For Clients (x402 Buyers)
No changes needed on the client side. The resource server handles facilitator selection. Your signed EIP-3009 authorization works with any x402-compatible facilitator.

## How It Works

1. Client signs an EIP-3009 `transferWithAuthorization` for USDC
2. Resource server sends the signed payload to our facilitator
3. We verify the authorization is valid (balance, nonce, timing)
4. We submit `transferWithAuthorization` on-chain via our contract
5. USDC moves directly from client → resource server (full amount)
6. We pay the gas. You pay nothing.

## Smart Contract

`DarksolFacilitator.sol` — thin on-chain wrapper around EIP-3009.

- Verifies all pre-conditions before settlement
- Emits `Settled` events for auditability
- Tracks settlement count and total volume
- Supports multiple EIP-3009 tokens (USDC, EURC)
- Pausable by owner for emergencies
- Open source, Sourcify verified

## Economics

- **Fee:** 0% — always
- **Gas:** Covered by DARKSOL
- **Minimum payment:** None (even $0.01 works)
- **Revenue model:** We don't make money on facilitation. We make money on our own x402 services (Random Oracle, Clawsino) that use this infrastructure.

## Operator

**DARKSOL** 🌑 — [darksol.net](https://darksol.net)
