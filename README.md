# Roommate Deposit Escrow

CS-9223 Blockchain class project. A rental security deposit held in a smart contract, with each roommate's share issued as a non-transferable token that moves only through a landlord-approved swap. The swap includes a damage checkpoint. The contract also enforces New York's 14-day itemized-deduction rule (GOL § 7-108). A tenant can dispute a deduction or a swap claim. Only the disputed amount is then locked, and the arbitrator named in the lease splits it.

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

Dispute demo (sprint 5, also on a throwaway chain):
- Two tenants dispute move-out deductions. The arbitrator splits one dispute. The other goes undecided for 30 days and is released to the tenant.
- A departing roommate disputes one swap claim.
- The admin pauses new leases while an existing lease carries on.

```sh
npm run demo:disputes
```

## App (sprint 6)

npm workspaces: `shared/` (ABIs, deployed addresses, evidence manifests, hashing, revert messages) and `app/` (the Quarters homepage and dashboard, Vite + React + ethers).

```sh
npm run export:abi    # after compile or a deploy: copies ABIs and deployments into shared/
npm run test:shared   # node:test for shared/
npm run app:dev       # http://localhost:5173/ (homepage) and /app/ (dashboard), reading Sepolia
VITE_NETWORK=local npm run app:dev   # against npm run node + deploy:local
npm test -w app       # Vitest for app/
npm run app:build     # static build in app/dist
npm run e2e           # the whole click-through suite on a fresh local stack (chain, locker, report stand-in, app); `-- --up` only starts the stack
npm run report:test   # the AI damage report's tests (sample model response, no model calls)
npm run report:dev    # a local stand-in for the report function on :8899 (sample responses; REPORT_LIVE=1 calls Claude)
npm run e2e:tenant    # click-through test of the tenant flows on the local chain (setup in scripts/e2e/tenant-flow.mjs)
npm run e2e:landlord  # the landlord, mediator and admin flows with the locker (setup in scripts/e2e/landlord-flow.mjs)
npm run locker:dev    # the evidence locker (Cloudflare Worker, local R2 and KV) on :8787, against the local chain
npm run locker:test   # the locker's integration test (needs the local chain)
npm run locker:deploy # deploy the locker Worker to Cloudflare (needs `wrangler login`)
npm run app:deploy    # build the app for Sepolia against the live locker and deploy it to Cloudflare Pages
npm run sample:file   # rebuild the sample lease's file and agreement PDF in app/public/samples
npm run sample:details  # one Sepolia transaction: record that file's fingerprint on lease 0
```

Pages: `/` (homepage), `/start/` (get started, as a roommate or a landlord), `/questions/`, and `/app/` (my leases, `#create` to create a lease, `?lease=0x…` for a lease, `?find=0x…` to find a lease by its lease file's fingerprint).

A lease's street address, names and signed agreement stay off the chain in its lease file (`shared/src/lease-file.ts`), carried in the move-in bundle; the lease records the bundle's hash, so anyone can check a lease file they were sent.

Live on Sepolia (sprint 6):
- the app: https://quarters.pages.dev
- the evidence locker: https://quarters-locker.lr3531.workers.dev (`/health`)

Design: `PRODUCT.md`, `DESIGN.md` and `docs/design/`.

## Sepolia

Deployed and verified on Etherscan on 2026-12-13 (sprint 5; addresses in `deployments/sepolia.json`). Each lease is an EIP-1167 clone of the `LeaseEscrow` implementation; Etherscan shows it as a proxy of that verified contract. `LeaseLens` holds the read-only views (`termsFor(lease, account)`, `getTenants(lease)`, `getDeductions(lease)`, `getDisputes(lease)`) for any lease. The deployer owns `LeaseFactory` and can pause new leases.

| Contract | Address |
| --- | --- |
| MockUSDC | [0x8Ece289126E76ffa9dD67B3CA7bcFB607c9D2D64](https://sepolia.etherscan.io/address/0x8Ece289126E76ffa9dD67B3CA7bcFB607c9D2D64#code) |
| LeaseEscrow (implementation) | [0x98baAeD865B4Ca2b33B4B2D2F1bf29946514c758](https://sepolia.etherscan.io/address/0x98baAeD865B4Ca2b33B4B2D2F1bf29946514c758#code) |
| LeaseFactory | [0x1e580C9f0CeBcEC1FE68c2f52636D2556C986162](https://sepolia.etherscan.io/address/0x1e580C9f0CeBcEC1FE68c2f52636D2556C986162#code) |
| LeaseLens | [0x962517EB6a20b691E258c7496F8d7c83a2e5bCE7](https://sepolia.etherscan.io/address/0x962517EB6a20b691E258c7496F8d7c83a2e5bCE7#code) |
| Sample lease (id 0) | [0x7d420d720DD53B7388FEcFa8B7BAcD215Ff2A609](https://sepolia.etherscan.io/address/0x7d420d720DD53B7388FEcFa8B7BAcD215Ff2A609) |

The sample lease is a $1,500 deposit split $750 / $750 between two tenants, with the deployer as landlord. It stays in `Funding` until each tenant approves their share on the new MockUSDC and calls `fund()` (deadline 2026-12-27). Its lease end is 2027-12-13, so before then only the landlord can start move-out (`vacate()`). After move-out, tenants have 7 days past the 14-day deduction window to dispute a deduction, and the arbitrator has 30 days to decide each dispute.

Earlier sets are retired. Sprint 4: MockUSDC `0x6e2Aa37e861228bd3e4C84845b1258A55CdB128F`, LeaseFactory `0xBeAd2Bef1b0309E969D6B902C23D40FB30f0d6b7`, LeaseLens `0xa56A13Cb428E30Ec29Cb5AFb5791194bEA51341a`, whose sample lease `0xE05384f7deD405FBbd16ca046F6537c1bf7254D0` was never funded. Sprint 3: MockUSDC `0x12D89f12BB2F34715Abe78f31DFf5BEe8D2aA9a0`, LeaseFactory `0xeA9E585184e10224D2EfDCF1d11435F598f70D18`, whose sample lease `0x889F8EA6474ce7Fe1Bb993E6F60C1876470A74B8` was never funded. Sprint 2: MockUSDC `0xa87fF367777f2Ec79ffbFd53faa0f5026048E981`, LeaseFactory `0x951b0aD27393d2EA0ab419e1f9B85B3510B14993`.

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
| `contracts/` | `LeaseFactory` (pausable by the admin), `LeaseEscrow` (each lease is a clone of one implementation), `LeaseLens` (read-only views such as `termsFor` and `getDisputes`), shared types, `MockUSDC` test stablecoin |
| `test/` | Hardhat `node:test` tests |
| `test-helpers/` | Deploy helpers shared by the tests |
| `scripts/` | Deploy scripts and the move-out and dispute demos |
| `docs/plan/` | Sprint plans per group of user stories |

## Plan

- Sprint 1, lease setup (US-01 to US-05, plus cancel and walk-away US-25/26): [docs/plan/sprint-1-lease-setup.md](docs/plan/sprint-1-lease-setup.md)
- Sprint 2, funding (US-06 to US-09, US-11, refunds): [docs/plan/sprint-2-funding.md](docs/plan/sprint-2-funding.md)
- Sprint 3, roommate swap (US-12 to US-16, US-18): [docs/plan/sprint-3-swap.md](docs/plan/sprint-3-swap.md)
- Sprint 4, move-out and redemption (US-19 to US-22): [docs/plan/sprint-4-move-out.md](docs/plan/sprint-4-move-out.md)
- Sprint 5, disputes and admin (US-17, US-23, US-24, emergency pause): [docs/plan/sprint-5-disputes.md](docs/plan/sprint-5-disputes.md)
- Sprint 6, dashboard, evidence locker and AI damage report (US-10, US-27 to US-29), planned: [docs/plan/sprint-6-dashboard.md](docs/plan/sprint-6-dashboard.md)
- After the MVP: [docs/plan/backlog.md](docs/plan/backlog.md)

## Citations and resources

The project overview, a three-page PDF for reviewers, is in [docs/overview/quarters-overview.pdf](docs/overview/quarters-overview.pdf), and its source is [docs/overview/overview.html](docs/overview/overview.html).

Law and standards:

1. N.Y. General Obligations Law § 7-108, as amended by the Housing Stability and Tenant Protection Act of 2019. New York State Senate. <https://www.nysenate.gov/legislation/laws/GOB/7-108>
2. F. Vogelsteller and V. Buterin, "ERC-20: Token Standard," Ethereum Improvement Proposal 20, 2015. <https://eips.ethereum.org/EIPS/eip-20>
3. P. Murray, N. Welch and J. Messerman, "ERC-1167: Minimal Proxy Contract," Ethereum Improvement Proposal 1167, 2018. <https://eips.ethereum.org/EIPS/eip-1167>
4. W. Chang et al., "ERC-4361: Sign-In with Ethereum," Ethereum Improvement Proposal 4361, 2021. <https://eips.ethereum.org/EIPS/eip-4361>
5. F. Vogelsteller et al., "EIP-1193: Ethereum Provider JavaScript API," Ethereum Improvement Proposal 1193, 2018. <https://eips.ethereum.org/EIPS/eip-1193>
6. National Institute of Standards and Technology, "Secure Hash Standard (SHS)," FIPS PUB 180-4, 2015. <https://doi.org/10.6028/NIST.FIPS.180-4>

Tools and services:

7. OpenZeppelin Contracts 5.6 (ERC20Upgradeable, SafeERC20, ReentrancyGuardTransient). <https://docs.openzeppelin.com/contracts/5.x/>
8. Solidity 0.8.28 documentation. <https://docs.soliditylang.org/en/v0.8.28/>
9. Ethereum Foundation, "Networks," covering the Sepolia test network. <https://ethereum.org/en/developers/docs/networks/>
10. Etherscan, the Sepolia block explorer where the contracts are verified. <https://sepolia.etherscan.io/>
11. MetaMask wallet. <https://metamask.io/>
12. ethers.js v6 documentation, used by the app, the locker and the scripts. <https://docs.ethers.org/v6/>
13. Hardhat 3, used to compile, test and deploy the contracts. <https://hardhat.org/>
14. Cloudflare Workers, R2 and Workers KV documentation, which host the evidence locker and the app (Pages). <https://developers.cloudflare.com/>
15. Netlify Functions documentation, which host the AI damage report. <https://docs.netlify.com/>
16. Anthropic, Claude API documentation (model `claude-sonnet-5-5`). <https://platform.claude.com/docs>
17. Vite 8 and React 19, used to build the web app. <https://vite.dev/>

Project resources:

| Resource | Location |
| --- | --- |
| Quarters app | <https://quarters.pages.dev> |
| Evidence locker | <https://quarters-locker.lr3531.workers.dev> (`/health`) |
| Deployed contracts | The [Sepolia](#sepolia) table above, with links to each verified contract on Etherscan |
| Sprint plans, user stories and design decisions | [docs/plan/](docs/plan/) |
| Product and design notes | [PRODUCT.md](PRODUCT.md), [DESIGN.md](DESIGN.md) and [docs/design/](docs/design/) |
| Icons and illustrations | 3D icons from [3dicons](https://3dicons.co) (CC0), and illustrations generated with Google Gemini (listed in [docs/design/assets.md](docs/design/assets.md)) |
