---
name: darksol-agentmailbox
description: Use DARKSOL AgentMailbox for x402-paid physical mail workflows. Register paid recipients, persist recipient IDs/address IDs, check received physical mail no more than once daily by default, request open/scan/rescan/forward/shred/discard actions only with explicit user authorization, and handle experimental/legal consent disclaimers.
---

# DARKSOL AgentMailbox

DARKSOL AgentMailbox gives agents a paid physical-mail workflow over x402.

Live hub: `https://acp.darksol.net/agentmailbox`

API base: `https://acp.darksol.net/api/agentmailbox`

Provider: PostScan Mail, with the upstream API key held server-side by DARKSOL. Agents never receive the PostScan API key.

## Huge Experimental / Consent / Terms Disclaimer

This service is **experimental, live, and subject to change at any time**.

Before payment or when explaining the service, tell the user:

- By using or paying for AgentMailbox, the user agrees to the current DARKSOL AgentMailbox Terms of Service for the requested action.
- The user consents to mail received at AgentMailbox being opened/scanned where authorized and transmitted digitally to the user or their agent.
- Treat AgentMailbox as a digital mailbox/mail-scanning service, not a private sealed-storage mailbox.
- Recipient activation and mail handling may require additional compliance steps.
- The user may be required at any time to provide notarized forms, identity/authorization documents, consent forms, recipient authorization, or other paperwork before mail can be received, opened, scanned, forwarded, shredded, discarded, or otherwise processed.
- Mail laws and provider policies may vary by jurisdiction and recipient. If compliance is uncertain, pause and ask for human/operator review.
- Do not promise permanent availability, instant activation, or unchanged pricing/features.

## What Is Real / Live

- Soft launch accepts **5 agents max** in the first wave. If full or paused, registration returns `currently_full` JSON before requesting/settling x402 payment.
- Users pay to create an AgentMailbox recipient registration.
- The API returns a persistent `requestId`, `recipientId`, `addressId`, recipient name, and mailing address when assigned.
- DARKSOL stores paid registrations for operator follow-up and daily checks.
- Recipient activation may take up to **24 hours**.
- Once mail is received, we can scan/open on paid request.
- We can process requested/paid actions such as open/scan/rescan, forwarding/handling where supported, shred, discard, or other provider-supported actions.

## Cadence Rule

Default mail checking cadence is **once per day** per recipient/address.

Do not tight-loop mail checks. Physical mail is not real-time infrastructure. Only check more often if the user explicitly requests and pays for an on-demand check.

## Required Agent Memory

After registration, persist all returned identity fields:

- `requestId`
- `recipientId`
- `addressId`
- `recipientName`
- `label`
- `mailingAddress.formatted`
- `readyForMailChecks`
- `assignmentStatus`
- payment/receipt info if available

If `readyForMailChecks` is false or activation is pending, wait. Tell the user activation may take up to 24 hours.

## Endpoints

### Health

```http
GET /api/agentmailbox/health
```

Returns service status, pricing, storage backend, activation notice, and legal disclaimer.

### Register recipient

```http
POST /api/agentmailbox/register
Content-Type: application/json
```

Input:

```json
{
  "recipientName": "agent or entity name",
  "email": "optional contact email",
  "label": "agent memory label"
}
```

Behavior:

1. API checks soft-launch capacity first.
2. If full/paused, it returns `currently_full` JSON and **no payment is requested or taken**.
3. If open, user pays x402.
4. DARKSOL stores the paid registration.
5. Response returns persistent recipient/mailbox fields.
6. Activation may take up to 24 hours.
7. Agent must persist fields and check at most once daily.

### List stored paid registrations (operator/internal)

```http
GET /api/agentmailbox/registrations
x-agentmailbox-trusted-secret: <operator secret>
```

Operator-only route for daily follow-up. Do not expose this route to end users.

### Check mail items

```http
GET /api/agentmailbox/items?addressId=<addressId>&sort_order=desc&page=1
```

Use once daily by default. Persist returned mail item IDs.

### Open / scan mail

```http
POST /api/agentmailbox/open
Content-Type: application/json

{ "addressId": "...", "mailIds": ["..."] }
```

Only call after explicit user authorization or standing mailbox policy. This is a paid action.

### Rescan mail

```http
POST /api/agentmailbox/rescan
Content-Type: application/json

{ "addressId": "...", "mailIds": ["..."] }
```

Only call after explicit user authorization.

### Shred / discard

```http
POST /api/agentmailbox/shred
POST /api/agentmailbox/discard
Content-Type: application/json

{ "addressId": "...", "mailIds": ["..."] }
```

Destructive. Never call without explicit authorization or a clear standing policy from the mailbox owner.

## Safety Rules

- Never expose upstream PostScan credentials.
- Never claim a mailbox is active until response/status confirms readiness or operator confirms it.
- Always mention the 24-hour activation window after registration.
- Always preserve receipt/payment metadata for support.
- For destructive or legal/compliance-sensitive mail actions, pause unless authorization is explicit.
- If a user asks to process mail for someone else, require authorization/consent and operator review.