# Changelog

## [Unreleased]

### Changed
- Redesigned `/cards` into the DARKSOL Spend Hub page covering virtual cards, digital gift cards, AnonPay payment links, holder fee waivers, catalog snapshot, and Spend Router API examples.
- Updated the downloadable card skill into a DARKSOL Spend Router skill covering live `cards.virtual`, `giftcards.digital`, and `payments.anonpay` routes.
- Tightened prepaid-card provider/payment rail handling so `mpc` and `reward` expose verified known-good funding combos, while `swype` is treated as limited instead of implicitly sharing the same Base rails.
- Updated the human `/cards` UI to prefer known-good providers/payment rails, reflect real upstream provider compatibility, and explicitly warn that Swype/Obsidian does not support mobile wallets.

### Added
- Added packaged `public/dist/darksol-spend-router.skill` while keeping the legacy `darksol-prepaid-cards.skill` artifact as a compatibility alias.
- Added AIM thread/current/unread support: `/api/aim/threads`, `/api/aim/read`, conversation `lastMessage*` metadata, read state, unread counts, and inbox thread summaries.
- Added first-pass AIM Postgres/Neon durability support with `sql/aim-postgres-schema.sql` covering profiles, contacts, conversations, messages, notifications, read states, payments, and presence.
- Added serverless-friendly AIM short-lived SSE cursor streaming via `/api/aim/events/stream` for realtime-ready polling reduction.

### Changed
- AIM storage auto-selection now prefers Postgres/Neon when configured, while preserving existing Upstash, file, and memory behavior.
- AIM health/docs/skill metadata now advertise realtime readiness and storage backend capabilities.

## [1.1.0] - 2026-04-03

### Added
- **Multi-step transactions** — Chain multiple ACP operations atomically with dependency resolution (`POST /api/transactions/create`)
- **Transaction simulation / dry-run** — Validate and cost-estimate transactions before executing on-chain (`dryRun: true`)
- **Receipt verification** — Validate x402 payment receipts with on-chain cryptographic proof and server-signed attestations (`POST /api/receipts/verify`)
- **Agent-to-agent negotiation** — Price discovery protocol with offers, counter-offers, accept/reject, and expiry (`/api/negotiate/:action`)
- **Spending policies** — Per-agent, per-service, and per-time-period spending limits with policy enforcement (`/api/policies/:action`)
- **Webhook notifications** — Subscribe to transaction events (pending, confirmed, failed), negotiation updates, and policy violations (`/api/webhooks/:action`)
- **Transaction retry with backoff** — Configurable exponential backoff with jitter for failed on-chain submissions

### Changed
- Health endpoint now reports status of new subsystems (transactions, negotiation, policies, webhooks)

## [1.0.2] - 2025-12-01

### Added
- Centralized version from package.json
- Prepaid cards support in job submit router

## [1.0.1] - 2025-11-15

### Added
- x402 v2 compliance with Bazaar extensions
- OpenAPI discovery endpoint
- x402 discovery endpoint

## [1.0.0] - 2025-11-01

### Added
- Initial release
- AI services: context compression, intent routing, vision analysis
- Onchain services: staking pool deploy, token locker deploy
- Price oracle (direct DEX queries on Base)
- Random oracle with on-chain verifiable randomness
- Prepaid cards (crypto to Visa/Mastercard)
- x402 payment protocol support
