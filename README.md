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

Deploy locally (MockUSDC, the LeaseEscrow implementation, LeaseFactory, LeaseLens and a sample 3-roommate lease, already funded and Active):

```sh
npm run node           # terminal 1: local chain at http://127.0.0.1:8545
npm run deploy:local   # terminal 2: writes deployments/local.json
```

Move-out demo (a fresh set on a throwaway chain): one lease with itemized deductions, where it prints each tenant's statement, and one where the landlord files nothing within 14 days, so every tenant gets 100% back. The script moves the chain's clock past the 14-day window.

```sh
npm run demo:move-out
```

## Sepolia

Deployed and verified on Etherscan on 2026-12-13 (sprint 4; addresses in `deployments/sepolia.json`). Each lease is an EIP-1167 clone of the `LeaseEscrow` implementation; Etherscan shows it as a proxy of that verified contract. `LeaseLens` holds the read-only views (`termsFor(lease, account)`, `getTenants(lease)`, `getDeductions(lease)`) for any lease.

| Contract | Address |
| --- | --- |
| MockUSDC | [0x6e2Aa37e861228bd3e4C84845b1258A55CdB128F](https://sepolia.etherscan.io/address/0x6e2Aa37e861228bd3e4C84845b1258A55CdB128F#code) |
| LeaseEscrow (implementation) | [0x818a39d1f01025914920eD5E2EC89A7cC791f19D](https://sepolia.etherscan.io/address/0x818a39d1f01025914920eD5E2EC89A7cC791f19D#code) |
| LeaseFactory | [0xBeAd2Bef1b0309E969D6B902C23D40FB30f0d6b7](https://sepolia.etherscan.io/address/0xBeAd2Bef1b0309E969D6B902C23D40FB30f0d6b7#code) |
| LeaseLens | [0xa56A13Cb428E30Ec29Cb5AFb5791194bEA51341a](https://sepolia.etherscan.io/address/0xa56A13Cb428E30Ec29Cb5AFb5791194bEA51341a#code) |
| Sample lease (id 0) | [0xE05384f7deD405FBbd16ca046F6537c1bf7254D0](https://sepolia.etherscan.io/address/0xE05384f7deD405FBbd16ca046F6537c1bf7254D0) |

The sample lease is a $1,500 deposit split $750 / $750 between two tenants, with the deployer as landlord. It stays in `Funding` until each tenant approves their share on the new MockUSDC and calls `fund()` (deadline 2026-12-27). Its lease end is 2027-12-13, so before then only the landlord can start move-out (`vacate()`).

Earlier sets are retired. Sprint 3: MockUSDC `0x12D89f12BB2F34715Abe78f31DFf5BEe8D2aA9a0`, LeaseFactory `0xeA9E585184e10224D2EfDCF1d11435F598f70D18`, whose sample lease `0x889F8EA6474ce7Fe1Bb993E6F60C1876470A74B8` was never funded. Sprint 2: MockUSDC `0xa87fF367777f2Ec79ffbFd53faa0f5026048E981`, LeaseFactory `0x951b0aD27393d2EA0ab419e1f9B85B3510B14993`.

Sepolia runs the Glamsterdam gas rules, which price contract creation and new storage several times higher than the local chain does. Gas figures measured locally understate Sepolia's.

To deploy your own set, copy `.env.example` to `.env` (a test wallet's key, a Sepolia RPC URL and an Etherscan API key; `.env` is git-ignored), then:

```sh
npm run deploy:sepolia   # preflight, deploy, check, write deployments/sepolia.json, verify
npm run verify:sepolia   # retry verification only
```

Sample lease, with the deployer as landlord. Tops each tenant up to 0.02 Sepolia ETH and 2,000 MockUSDC (only the shortfall), then creates the lease if `ARBITRATOR` is set:

```sh
TENANTS=0x...,0x... ARBITRATOR=0x... npm run sample:sepolia
```

The deploy refuses to run if `deployments/sepolia.json` exists; set `REDEPLOY=1` to replace it.

## Layout

| Path | Contents |
| --- | --- |
| `contracts/` | `LeaseFactory`, `LeaseEscrow` (each lease is a clone of one implementation), `LeaseLens` (read-only views such as `termsFor`), shared types, `MockUSDC` test stablecoin |
| `test/` | Hardhat `node:test` tests |
| `test-helpers/` | Deploy helpers shared by the tests |
| `scripts/` | Deploy scripts and the move-out demo |
| `docs/plan/` | Sprint plans per group of user stories |

## Plan

- Sprint 1, lease setup (US-01 to US-05, plus cancel and walk-away US-25/26): [docs/plan/sprint-1-lease-setup.md](docs/plan/sprint-1-lease-setup.md)
- Sprint 2, funding (US-06 to US-09, US-11, refunds): [docs/plan/sprint-2-funding.md](docs/plan/sprint-2-funding.md)
- Sprint 3, roommate swap (US-12 to US-16, US-18): [docs/plan/sprint-3-swap.md](docs/plan/sprint-3-swap.md)
- Sprint 4, move-out and redemption (US-19 to US-22): [docs/plan/sprint-4-move-out.md](docs/plan/sprint-4-move-out.md)
- Sprint 5, disputes and admin (US-17, US-23, US-24, emergency pause): [docs/plan/sprint-5-disputes.md](docs/plan/sprint-5-disputes.md)
- Sprint 5, disputes and admin (US-17, US-23, US-24, emergency pause): [docs/plan/sprint-5-disputes.md](docs/plan/sprint-5-disputes.md)
- Sprint 5, disputes and admin (US-17, US-23, US-24, emergency pause): [docs/plan/sprint-5-disputes.md](docs/plan/sprint-5-disputes.md)
- Sprint 5, disputes and admin (US-17, US-23, US-24, emergency pause): [docs/plan/sprint-5-disputes.md](docs/plan/sprint-5-disputes.md)
- Sprint 5, disputes and admin (US-17, US-23, US-24, emergency pause): [docs/plan/sprint-5-disputes.md](docs/plan/sprint-5-disputes.md)
- Sprint 5, disputes and admin (US-17, US-23, US-24, emergency pause): [docs/plan/sprint-5-disputes.md](docs/plan/sprint-5-disputes.md)
- Sprint 5, disputes and admin (US-17, US-23, US-24, emergency pause): [docs/plan/sprint-5-disputes.md](docs/plan/sprint-5-disputes.md)
- After the MVP (evidence locker, AI damage report): [docs/plan/backlog.md](docs/plan/backlog.md)
