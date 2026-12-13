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

Deploy locally (MockUSDC, the LeaseEscrow implementation, LeaseFactory and a sample 3-roommate lease, already funded and Active):

```sh
npm run node           # terminal 1: local chain at http://127.0.0.1:8545
npm run deploy:local   # terminal 2: writes deployments/local.json
```

## Sepolia

Deployed and verified on Etherscan (addresses in `deployments/sepolia.json`). This is the set from before sprint 3 made leases EIP-1167 clones; it is replaced in sprint 3 T7.

| Contract | Address |
| --- | --- |
| MockUSDC | [0xa87fF367777f2Ec79ffbFd53faa0f5026048E981](https://sepolia.etherscan.io/address/0xa87fF367777f2Ec79ffbFd53faa0f5026048E981#code) |
| LeaseFactory | [0x951b0aD27393d2EA0ab419e1f9B85B3510B14993](https://sepolia.etherscan.io/address/0x951b0aD27393d2EA0ab419e1f9B85B3510B14993#code) |

To deploy your own set, copy `.env.example` to `.env` (a test wallet's key, a Sepolia RPC URL and an Etherscan API key; `.env` is git-ignored), then:

```sh
npm run deploy:sepolia   # preflight, deploy, check, write deployments/sepolia.json, verify
npm run verify:sepolia   # retry verification only
```

The deploy refuses to run if `deployments/sepolia.json` exists; set `REDEPLOY=1` to replace it.

## Layout

| Path | Contents |
| --- | --- |
| `contracts/` | `LeaseFactory`, `LeaseEscrow` (each lease is a clone of one implementation), shared types, `MockUSDC` test stablecoin |
| `test/` | Hardhat `node:test` tests |
| `test-helpers/` | Deploy helpers shared by the tests |
| `scripts/` | Deploy scripts |
| `docs/plan/` | Sprint plans per group of user stories |

## Plan

- Sprint 1, lease setup (US-01 to US-05, plus cancel and walk-away US-25/26): [docs/plan/sprint-1-lease-setup.md](docs/plan/sprint-1-lease-setup.md)
- Sprint 2, funding (US-06 to US-09, US-11, refunds): [docs/plan/sprint-2-funding.md](docs/plan/sprint-2-funding.md)
- Sprint 3, roommate swap (US-12 to US-16, US-18): [docs/plan/sprint-3-swap.md](docs/plan/sprint-3-swap.md)
- After the MVP (evidence locker, AI damage report): [docs/plan/backlog.md](docs/plan/backlog.md)
