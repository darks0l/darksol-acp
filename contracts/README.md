# Contract Templates

This directory holds audited smart contract templates for ACP onchain services.

## Structure
- `staking-pool/` — Staking pool contract templates
- `token-locker/` — Time-lock and vesting contract templates
- Additional templates added by Meta as needed

## Adding New Contracts
Drop compiled artifacts (ABI + bytecode) into the appropriate directory.
The API route will use these to deploy via ethers.js with the deployer wallet.

## Security
- All contracts must be audited before going live
- Deployer wallet private key stored in Vercel env vars (never in code)
- Contract source verified on BaseScan post-deployment
