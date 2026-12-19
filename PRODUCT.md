# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

Vite + React + TypeScript + ethers v6 in `app/`, talking to MetaMask directly (EIP-1193). A small Node locker server in `locker/`, and ABIs, addresses and hashing code in `shared/`. Decided 2026-12-14 (see `docs/plan/sprint-6-dashboard.md`).

## Users

Two audiences, weighted equally on the homepage (decided 2026-12-14):

- **Roommates** who share one lease and one security deposit. Each pays their own share, may leave before the lease ends, and wants their share back at move-out.
- **Landlords** who rent a unit to a group of roommates. They set up the lease, approve who replaces whom, and file itemized deductions at move-out.

Also:
- **The mediator** named in the lease (the contract's `arbitrator`), who decides disputes. Small buildings rarely have one, so the homepage explains the role: one person both sides name when the lease is created, such as a mediator, a building manager or a lawyer they both trust. Named "mediator" by the user on 2026-12-14.
- **The factory owner** (the admin), who can pause new leases.

Everyone arrives as a new user. Most have never used a crypto wallet. The class TA and classmates also review the demo.

## Product Purpose

Quarters runs a shared lease from move-in to move-out:
- It holds the security deposit in a public contract on Ethereum, split into each roommate's share.
- A roommate can pass their spot on mid-lease. The landlord approves the swap, there's a damage check at the handover, and the new roommate buys in.
- At move-out it enforces New York's 14-day itemized-deduction rule (GOL § 7-108).
- A tenant can dispute a deduction or a swap claim. Only the disputed amount is locked, and the arbitrator splits it.

Success for the demo: a new user understands what Quarters does from the homepage, opens the sample lease without a wallet, and with MetaMask can fund, pass on, move out and dispute on Sepolia.

## Positioning

The deposit and the lease are tied to the roommates, not to one person's bank account:
- Each roommate's share is a non-transferable token. It moves only through a landlord-approved swap.
- If the landlord files no itemized deductions within 14 days, every tenant gets 100% back automatically.
- A dispute locks only the disputed amount. If the arbitrator doesn't decide within 30 days, it goes back to the tenant.

Deposit security is not the main selling point. The whole shared-lease lifecycle is, with pass-ons as a key part of it (user, 2026-12-14).

## Operating Context

- **Wallet and network:** MetaMask on Sepolia, or the local Hardhat chain in development. Without a wallet the app is read-only, through a public RPC endpoint.
- **Contracts:** `LeaseFactory`, one `LeaseEscrow` clone per lease, `LeaseLens` for reads, and `MockUSDC` as the test dollar. All are verified on Etherscan (sprint 5 set, `deployments/sepolia.json`).
- **Sample lease:** a $1,500 deposit split $750 / $750 between two tenants, in `Funding` until both tenants fund (deadline 2026-12-27). The lease ends 2027-12-13.
- **Evidence:** condition photos go to the evidence locker (wallet sign-in, on-chain role checks). Only their SHA-256 manifest hash goes on-chain.
- **AI damage report:** Claude Sonnet 5.5 compares move-in and move-out photos per room and keeps wear apart from damage. It is advisory only: a person files every claim.

## Capabilities and Constraints

- **Lease states:** Funding, Active, Vacated, Settled (plus cancel and expire paths).
- **Deposit and share rules:** the deposit is whole cents, at most one month's rent, and the shares must add up to it.
- **Move-out deductions:** the landlord itemizes them within 14 days of move-out. Tenants then have 7 more days to dispute.
- **Arbitration:** the arbitrator has 30 days per dispute. After that, the disputed amount goes back to the tenant.
- **Deduction rounding:** a deduction is split across slots, with each part rounded down (for example 333.34 / 333.33 / 333.33).
- **No contract changes** are planned this sprint, because `LeaseEscrow` has 1,068 bytes left.
- **Terms in use:** lease, share, slot, swap (shown to users as "pass on"), claim, deduction, dispute, arbitrator (shown to users as "mediator"), move-in report, evidence locker. Contract states get plain names in the UI (`shared/src/states.ts`): Funding is "Collecting the deposit", Active is "Lease running", Vacated is "Moved out", Settled is "Closed", Cancelled is "Called off".
- **Testnet only:** a proof of concept on the Sepolia test network with test dollars (MockUSDC). Not legal advice and not a production product.
- **Open:** tenants who never redeem their share (from sprint 4).

## Brand Commitments

- **Name:** Quarters (chosen 2026-12-14). In the nav and the page title, pair it with a descriptor, because a co-living company once used the same name.
- **Mark:** a rounded-square four-pane window split by a cross (logo A, `docs/design/brand/quarters-mark.svg`; app icon `quarters-app-icon.svg`). One pane is filled lime, standing for one roommate's share.
- **Binding visual reference:** the Dribbble shot "Digital banking & payment web ui design" by Roohi Koohi. Its palette (lime `#74AE2E`, white `#FFFFFF`, near-black `#1B1B1B`) and its style are pinned: an SF-Pro-style grotesk, pill buttons, black line-art illustration with glossy 3D lime coins, a 7-point star accent and soft green gradients. Use its design language, never its artwork or copy.
- **Copy:** problem first, in complete sentences (user, 2026-12-14; model: Aurachain's lease-registration use case).
- **Crypto vocabulary:** say plainly that the lease is on-chain and each share is a token, and what that brings. Lead with outcomes in plain words, as consumer crypto sites do now (Coinbase, Rainbow). Name the mechanism once ("held in a public contract on Ethereum"). Wallet, Sepolia, token and gas details go in "How it works", the FAQ and the connect flow.

## Evidence on Hand

- The verified Sepolia contracts and the sample lease (addresses in `README.md` and `deployments/sepolia.json`).
- The `demo:move-out` and `demo:disputes` scripts, whose printed statements can serve as UI sample data.
- No users, testimonials, ratings, usage figures or press exist. Don't invent any. The Dribbble shot's "4.9 rating", "99.9% uptime" and "2M+ users" must not carry over.

## Product Principles

1. **Each party sees the lease from their own side.** That means their share, the timers that bind them, and only the actions the contract would accept.
2. **Rules before trust.** Every deadline and split comes from the contract, and the app shows the date and the amount, never a promise.
3. **Plain words first.** A renter who has never held crypto can follow every screen. Contract terms appear where they help someone check a claim.
4. **Evidence is a hash anyone on the lease can re-check.** The app hashes files in the browser.
5. **AI drafts, people decide.** The AI output is labelled advisory and is never filed automatically.

## Accessibility & Inclusion

WCAG 2.2 AA:
- Lime `#74AE2E` fails as text on white (2.7:1). It is used for fills and marks, with near-black text on lime (6.5:1). Green text uses a darker leaf tone.
- Wallet prompts and reverts are explained in plain words.
