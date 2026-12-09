# Roommate Deposit Escrow

CS-9223 Blockchain class project. A rental security deposit held in a smart contract, with each roommate's share issued as a non-transferable token that moves only through a landlord-approved swap. The swap includes a damage checkpoint. The contract also enforces New York's 14-day itemized-deduction rule (GOL § 7-108).

Proof of concept on a testnet. Not legal advice and not a production product.

## Setup

Requires Node 22.13+ (see `.nvmrc`).

```sh
npm install
npm run compile
npm test
```

Deploy locally (MockUSDC, LeaseFactory and a sample 3-roommate lease):

```sh
npm run node           # terminal 1: local chain at http://127.0.0.1:8545
npm run deploy:local   # terminal 2: writes deployments/local.json
```

For Sepolia deploys later, copy `.env.example` to `.env` and fill in a test-wallet key and RPC URL. `.env` is git-ignored.

## Layout

| Path | Contents |
| --- | --- |
| `contracts/` | `LeaseFactory`, `LeaseEscrow`, shared types, `MockUSDC` test stablecoin |
| `test/` | Hardhat `node:test` tests |
| `scripts/` | Deploy scripts |
| `docs/plan/` | Sprint plans per group of user stories |

## Plan

- Sprint 1, lease setup (US-01 to US-05, plus cancel and walk-away US-25/26): [docs/plan/sprint-1-lease-setup.md](docs/plan/sprint-1-lease-setup.md)
- Sprint 2, funding (US-06 to US-09, US-11, refunds), draft: [docs/plan/sprint-2-funding.md](docs/plan/sprint-2-funding.md)
