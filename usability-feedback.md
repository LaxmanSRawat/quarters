# Quarters (`http://localhost:5173/`) — Landlord & Tenant Usability Feedback

This document captures independent first-time user evaluations of the **Quarters** web interface (`http://localhost:5173/`) from two personas: a **Landlord** and a **Tenant**.

**Review Scope & Constraints Followed:**
- Explored visible pages and interactive UI across `/`, `/start/`, `/questions/`, `/app/`, `/app/#create`, and the interactive sample lease (`/app/?lease=0x7d420d720DD53B7388FEcFa8B7BAcD215Ff2A609`).
- **Did not** connect a wallet.
- **Did not** use the "find a lease" / search lease flow.
- Filled out fields in the **Create a lease** form (`/app/#create`) with sample data to test usability and behavior, **without submitting or creating a lease**.

---

## Executive Summary: Cross-Role Findings

Both personas understood the core value proposition quickly—splitting a shared apartment security deposit into individual, non-transferable shares on Ethereum Sepolia with neutral mediation and clear deadlines—and praised the plain-English, jargon-light copy. However, both reviewers independently surfaced several high-impact usability issues:

1. **No real-time / on-blur validation on `/app/#create`**:
   - Security deposit exceeding monthly rent triggers no inline warning despite *"At most one month's rent"*.
   - Invalid `0x` wallet addresses (e.g., `not-an-address`) and duplicate addresses across landlord/roommates/mediator trigger no inline error.
   - Chronologically invalid dates (`Everyone pays by` after `Move-in date`, or `Lease ends` before `Move-in date`) produce no error and render inverted ranges in **Before you sign**.
   - Over-allocated roommate shares update the counter text without an explicit over-limit error state.
2. **Form layout, navigation, and sticky header issues on `/app/#create`**:
   - **Before you sign** (with the primary `Connect a wallet to sign` CTA) sits above the form on single-column/mobile views, with **no submit/review button at the bottom** of the form.
   - On desktop (`1280x800`), scrolling causes the sticky **Before you sign** card and/or sticky top header pill to clip or overlap form fields.
   - On mobile (`390x844`), top navigation links (`My leases`, `Create a lease`, `Get started`) disappear with no menu fallback.
3. **Marketing vs. live sample lease mismatch**:
   - The `/` homepage mockups show itemized deduction tables with individual `Dispute` buttons, cent-rounding previews, and AI photo-comparison reports, whereas the live Sample Lease states those features arrive in upcoming builds.
4. **Testnet onboarding & token clarity**:
   - `/start/` tells users to get Sepolia ETH from a faucet and pay in `test dollars` / `test USDC`, without linking to a Sepolia ETH faucet or explaining where tenants obtain test USDC.
5. **Visual/responsive polish**:
   - Double dropdown arrow on the Sample Lease `Seeing it as` `<select>` (a `▼` character inside the label alongside the native chevron).
   - Hero `<h1>` clipping at the top on narrower viewports (observed at `649x715`) on `/`.
   - Minor copy/layout details: extra space before period (`Sepolia .`) in the `/app/` read-only banner; uneven divider alignment in `/questions/`; `City, state and ZIP` placeholder (`Brooklyn, NY`) omits a ZIP code.

---

## 1. Landlord Perspective

### What I Understand from the Website

**What the platform does**
- **Quarters** is an Ethereum (Sepolia test network) smart-contract escrow app for shared apartment security deposits (built as a CS-GY 9223 A class project using test dollars / test USDC and Sepolia ETH, with unaudited contracts).
- Instead of the landlord holding one lump-sum deposit in a bank account and roommates sorting out shares in a group chat, the smart contract holds the deposit and tracks each roommate's individual share (up to 5 roommates) as a non-transferable token in their wallet.

**How leases work & what a landlord is expected to do**
1. **Before creating a lease (`/start/` & `/app/#create`)**: Install MetaMask, obtain Sepolia ETH from a faucet for gas fees, collect each roommate's wallet address, and agree with the roommates on a third-party **mediator** (e.g., a building manager or lawyer) plus their wallet address.
2. **Create the lease**: Enter the apartment address, landlord name, monthly rent, security deposit ("at most one month's rent"), 1–5 roommates with wallet addresses and shares summing to the deposit, mediator name/wallet, three dates (*Move-in date*, *Everyone pays by*, *Lease ends*), and an optional DocuSign link and/or signed lease PDF (which Quarters hashes/fingerprints).
   - **Privacy model**: Amounts, wallet addresses, dates, and cryptographic fingerprints are stored on-chain; names, street address, and the agreement stay off-chain in a private "lease file" whose fingerprint is anchored on-chain.
   - **Distribution**: After signing in MetaMask, the landlord must send each roommate the lease link and the lease file.
3. **Deposit collection**: Roommates pay their own shares directly into the contract by the payment deadline. If anyone misses the deadline, everyone who already paid gets 100% back automatically. Once all shares are paid, the lease becomes active.
4. **Mid-lease roommate replacement**: If a roommate leaves early, they propose a replacement and price. The landlord must approve the hand-over; after approval, the landlord has **3 days** to claim any damage (deducted from what the new roommate pays the departing roommate).
5. **Move-out, itemization, and disputes**:
   - After move-out, the landlord has **14 days** (mirroring NY law) to itemize deductions and assign each charge to specific roommates. If nothing is filed within 14 days, every roommate can withdraw their full share automatically.
   - Roommates can dispute individual charges; only the disputed amount is held back while undisputed shares are returned.
   - The named **mediator** reviews both sides' reasons and fingerprinted condition photos (plus optional AI damage comparison drafts, up to 5 free reports per lease) and has **30 days** to split the disputed amount; if the mediator does not act within 30 days, the held funds return to the roommate automatically.

**What feels unclear or confusing to a landlord**
- **Mismatch between marketing mockups and current live build**: The landing page shows rich landlord deduction-filing screens (selecting which roommates to charge, cent-rounding preview, "Save draft") and AI photo-comparison reports, whereas the live sample lease (`Landlord view`) displays banners noting: *"Replacements, move-out and deductions open here as the lease reaches them, in the next builds"* and *"Move-in and move-out photos join the lease file when the evidence locker is ready."* It is unclear which post-creation landlord tools are functional today.
- **How the "lease file" is exported/shared**: Both `/start/` and Create Lease emphasize sending roommates "the lease link and the lease file," but the form does not explain beforehand whether a JSON/file download is generated immediately after signing or how roommates re-obtain it if lost.
- **Mediator neutrality, compensation, and default-loss risk**: The copy suggests naming a "building manager or a lawyer" as mediator. Roommates may not view a landlord's building manager as neutral, and a lawyer is unlikely to arbitrate a $50–$120 scuff for free. Worse for landlords, if a mediator fails to respond within 30 days, the roommate automatically wins 100% of the disputed amount.
- **Currency clarity ("test dollars")**: Create Lease says *"In test dollars on Sepolia"* without naming the token; `/start/`'s MetaMask preview says `test USDC`, and no faucet link is provided on `/start/` or `/app/#create` for test dollars or Sepolia ETH.
- **What triggers "Moved out"**: It is not clear whether move-out happens automatically on the *Lease ends* date or requires a landlord action—or how early lease termination works.

---

### Interface & Create Lease Form Exploration (Landlord)

**Sections, pages, and controls explored**
- **Landing page (`/`)**: Read all sections (Hero, Problem/Group chat mockup, How Quarters works, Roommate/Landlord/Mediator screen previews, Blockchain guarantees, Photo fingerprinting & AI report, Footer & Etherscan links).
- **Get started (`/start/`)**: Read both *For roommates* and *For landlords* checklists and the MetaMask transaction preview card (skipped the *Find your lease* search box).
- **Questions (`/questions/`)**: Read all 8 Q&As.
- **Sample lease (`/app/?lease=0x7d420d720DD53B7388FEcFa8B7BAcD215Ff2A609`)**: Switched to **As the landlord** (`Dana Okafor`) and cycled through all 5 stage radio buttons (**Today**, **Lease running**, **Roommate swap**, **Moved out**, **Closed**), plus inspected the share table, public record timeline, stage dates, people list, PDF fingerprint checker, and contract details.
- **Create a lease (`/app/#create`)**: Filled out all fields with sample data (`412 Bergen Street, Apt 2B, Brooklyn, NY 11217`, landlord `Dana Okafor`, `$3,000` monthly rent, `$2,500` security deposit, 3 roommates: `Maya Chen` `$1,000` / `Leo Park` `$750` / `Sam Ortiz` `$750`, mediator `Ruth Alvarez`, valid dates, and DocuSign agreement URL) and tested edge cases, leaving the form **unsubmitted**.

**Fields & behaviors observed in Create Lease (`/app/#create`)**
1. **Header & read-only banner**: Top floating pill (`Quarters`, `Connect wallet`) + read-only Sepolia notice. Unlike the sample lease page, the header here omits the `My leases`, `Create a lease`, and `Get started` nav links.
2. **Before you sign (summary card)**: Updates live as you type (`Apartment`, `Landlord`, `Rent and deposit`, `Roommates`, `Mediator`, `Payment deadline`, `Lease period`, `Agreement`: `None attached` → `Linked`). Contains the primary CTA `Connect a wallet to sign`.
3. **The apartment**:
   - `Street address` (placeholder `Bedford Avenue`)
   - `Apartment or unit` (placeholder `Apt 3R`)
   - `City, state and ZIP` (placeholder `Brooklyn, NY` — omits a sample ZIP code)
4. **You, the landlord**:
   - `Your name` (no placeholder)
   - `Your wallet` (`Connect a wallet` button)
5. **Rent and deposit**:
   - `Monthly rent` (helper: `In test dollars on Sepolia`, placeholder `0.00`, plain text input)
   - `Security deposit` (helper: `At most one month's rent`, placeholder `0.00`, plain text input)
6. **Roommates and their shares**:
   - Starts with 2 roommate cards (`Roommate N's name`, `Wallet address` `0x…`, `Share` `0.00`, and trash-icon `Remove roommate N` button).
   - **Add/Remove limits**: `Add a roommate` works up to **5 roommates** and disables at 5. Removing roommates works down to **1 roommate** (at 1, `Remove roommate 1` disables).
   - **Split the deposit evenly**: Starts disabled until a deposit > 0 is entered. Tested with `$2,500.00` across 3 roommates—it assigned `833.34`, `833.33`, `833.33` so the sum equals `$2,500.00`.
   - **Live assignment indicator**: Shows `$X of $Y assigned` with a striped proportional bar (amber/green when partial, segmented green when 100% matched).
7. **The mediator**:
   - `Mediator's name` (no placeholder)
   - `Mediator's wallet address` (`0x…`). Helper states they must be someone other than the landlord and roommates.
8. **Dates**:
   - Native `type="date"` inputs with defaults (`Move-in date`: `2027-01-01`, `Everyone pays by`: `2026-12-29`, `Lease ends`: `2027-12-31`).
9. **The signed agreement**:
   - `Link to the signed agreement` (`Optional`, `type="url"`, placeholder `https://`)
   - `Signed PDF` (`Optional, up to 15 MB`, native `type="file"` input)

**UI, layout, and validation quirks observed**
- **Zero real-time field validation on invalid inputs**:
  - Entering `Security deposit` (`$3,500`) greater than `Monthly rent` (`$3,000`) triggered no inline error or warning despite *"At most one month's rent"*.
  - Entering an invalid wallet (`not-an-address`) or the exact same `0x1111...` wallet for multiple roommates and the mediator triggered no inline warning.
  - Over-assigning shares (`$3,200.00 of $2,500.00 assigned`) updated the counter text without an explicit over-limit alert.
  - Setting `Everyone pays by` (`2027-02-15`) *after* `Move-in date` (`2027-02-01`) and `Lease ends` (`2027-01-15`) *before* `Move-in date` triggered no inline error; `Before you sign` rendered `Feb 1, 2027 to Jan 15, 2027`.
  - Inputs lacked `required`, `pattern`, `min`, `max`, or `type="number"` constraints on text/currency/address fields.
- **Summary card placement & missing bottom CTA**: In the single-column view, `Before you sign` (and `Connect a wallet to sign`) sits at the **very top** above the form fields, with **no submit/review button at the bottom** after `Signed PDF`.
- **Sticky header occlusion**: When scrolling down `/app/#create`, the floating `Quarters / Connect wallet` pill sits over form controls (`Your wallet`, `Remove roommate`, `Everyone pays by`), partially covering fields in view.
- **Responsive hero clipping on `/`**: At a narrower `649x715` viewport on the landing page, the main hero `<h1>` (*"A fair way for roommates to share a deposit"*) was clipped at the top until widened to `1280x800`.
- **Double caret on Sample Lease role selector**: On `/app/?lease=...`, the `Seeing it as` `<select>` displays both a custom `▼` character inside the option label and the native dropdown chevron.

---

### Usability Feedback & Suggestions (Landlord)

**What works well**
- **Plain-English explanations**: Crypto terms are thoughtfully translated (*"fingerprint"* instead of hash, *"lease contract"*, *"test dollars"*) with clear helper text explaining *why* each field is needed (e.g., why names stay off-chain).
- **Even-split penny handling & visual bar**: Giving the remainder cent to Roommate 1 (`833.34 / 833.33 / 833.33`) and showing a segmented progress bar makes deposit allocation easy to verify at a glance.
- **Interactive sample lease stages**: Previewing a lease as *Landlord* across *Today*, *Lease running*, *Roommate swap*, *Moved out*, and *Closed* builds intuition before connecting a wallet.

**Pain points & missing landlord features**
- **No bottom action bar on Create Lease**: Finishing a long form and finding no action button at the bottom is disorienting.
- **Late validation feedback**: Waiting until wallet connection/submission to catch a `0x` typo, duplicate wallet, inverted dates, or deposit > rent risks wasted time or on-chain mistakes.
- **Allowing 1-roommate leases**: Letting a landlord remove down to 1 roommate conflicts with the roommate-sharing premise (or needs copy clarifying single-tenant use).
- **Real-world landlord workflows not yet addressed**:
  - **Pre-creation roommate invites / wallet collection**: Collecting `0x` addresses from 2–5 non-crypto tenants upfront is high-friction; invite-by-link or address validation would help.
  - **Unpaid-share partial recovery / grace period**: If 3 of 4 roommates pay and 1 misses the deadline right before move-in, cancelling the entire lease leaves everyone scrambling; landlords may want an option to extend the deadline or swap the non-paying roommate.
  - **Proportional vs. equal charge splits & rounding consistency**: The landing page deduction mockup splits `$80.00` 3 ways as `$26.66` each (`$79.98` total, landlord loses `$0.02`), inconsistent with Create Lease's even-split logic, and lacks custom splits for damage caused by specific roommates.
  - **No draft saving or lease-template reuse**: Multi-unit landlords cannot save a draft or reuse building/mediator details across units.

**Specific recommendations**
1. **Add inline, real-time validation** on Create Lease for `0x` address format/checksum, duplicate addresses (landlord vs. roommates vs. mediator), `deposit <= monthly rent`, exact share sum match, and chronological dates (`payBy <= moveIn < leaseEnds`).
2. **Place a sticky/bottom primary CTA** (e.g., *"Review & connect wallet to create lease"*) at the bottom of `/app/#create`, restore top nav links (`My leases`, `Get started`), and add scroll margin/padding so the sticky header does not cover focused fields.
3. **Clarify build status & off-chain artifacts**: Explicitly label which features on `/` are live vs. coming soon, add direct links to Sepolia ETH and test-USDC faucets on `/start/` and `/app/#create`, and explain how the private "lease file" is downloaded/shared before signing.
4. **Fix minor UI polish**: Fix the hero `<h1>` top clipping around `649px` viewport width, remove the duplicate `▼` character from the Sample Lease `Seeing it as` `<select>`, and include a sample ZIP code in the `City, state and ZIP` placeholder (`Brooklyn, NY 11211`).

---

## 2. Tenant Perspective

### What I Understand from the Website

- **What Quarters does:** Quarters is a roommate security-deposit escrow and lease tracking app running on Ethereum's **Sepolia test network** (using test USDC and Sepolia ETH, with no real money moving, built as a class project). Instead of roommates sending a single lump sum to a landlord and tracking IOUs in a group chat, each roommate pays their own share directly into a smart contract lease escrow (`LeaseEscrow`).
- **How it works for a tenant:**
  1. **Setup (Landlord-initiated):** The landlord creates the lease on-chain, sets monthly rent, total deposit, individual roommate shares, move-in/move-out dates, a payment deadline ("Everyone pays by"), and a mutually trusted **mediator**, plus links/hashes the signed PDF agreement and move-in condition photos.
  2. **Paying my share:** As a roommate/tenant, I need MetaMask installed, a small amount of Sepolia ETH for gas fees, and test USDC. I join the lease my landlord created, pay my assigned share before the deadline, and receive a share token proving my part. If any roommate fails to pay by the deadline, everyone who paid gets 100% refunded automatically.
  3. **Moving out early:** Instead of settling cash informally with a replacement, I can request to hand my spot to a new roommate (subject to landlord approval), with condition/damage checked at hand-over.
  4. **Move-out & disputes:** After move-out, the landlord has **14 days** to itemize deductions (if they fail to itemize within 14 days, roommates can withdraw their full share). Roommates can dispute specific deductions (within the dispute window, shown as 21 days total / 7 days after deductions close in the sample timeline), and the named **mediator** has **30 days** to split any disputed amount between the roommate and landlord using fingerprinted move-in/move-out photos and an optional AI-drafted damage report.
- **What a tenant can and cannot do without connecting a wallet or finding a lease:**
  - **Can do:** Read all marketing/FAQ/onboarding content, browse `http://localhost:5173/app/` in **read-only mode on Sepolia**, open the **See a sample lease** preview (`/app/?lease=0x7d420d720DD53B7388FEcFa8B7BAcD215Ff2A609`) and switch between role perspectives (*Roommate*, *Landlord*, *Mediator*, *Visitor*) and 5 lifecycle stages (*Today*, *Lease running*, *Roommate swap*, *Moved out*, *Closed*), and even view/fill out the **Create a lease** form (though it is explicitly for landlords).
  - **Cannot do:** See "My leases" automatically listed by wallet address, pay a deposit share (`Pay $750.00` also notes *"Paying from Quarters arrives in the next build"*), request a roommate swap, file a dispute, withdraw a refund, or sign/deploy a lease.
- **Clarity & ambiguity for a first-time tenant:**
  - The core value proposition (separate shares, 14-day itemization protection, early move-out hand-over, neutral mediator) is **exceptionally clear** and relatable—especially the iMessage-style group chat illustration on `/`.
  - **Key ambiguity:** Where do I get **test USDC**? `/start/` tells roommates to install MetaMask and *"Get Sepolia ETH for network fees — A free Sepolia faucet sends you enough for every step. Your share is paid in test dollars, which have no value."* It never links to a Sepolia faucet or explains how a tenant gets test USDC to pay their share.
  - **Sample lease vs. homepage mismatch:** In the homepage mockup, the Roommate view shows a line-by-line deduction table with individual `Dispute` / `Disputed` buttons and a `"Coming back to you"` total. In the actual **See a sample lease** `Moved out` view (as Priya Nair), there is only a high-level summary (`Charged so far $40.00`) and a chronological `Public record` log—no itemized deduction list or visible dispute UI preview—and in the `Closed` stage, Jonah disputed the $80 drawer charge ($40 each) and got $20 back while Priya got $0 back because she didn't separately dispute, which isn't explained to a tenant.

---

### Interface & Create Lease Form Exploration (Tenant)

- **Sections/pages explored:**
  - `/` (Homepage): 8-step vertical section rail, problem/solution cards, Roommate/Landlord/Mediator mockups, blockchain guarantees, photo fingerprinting + AI damage draft, footer with Etherscan contract links.
  - `/start/` (Get started): Two-column guide (*For roommates* vs. *For landlords*) + MetaMask confirmation preview.
  - `/questions/` (Questions): 8 plain-language Q&As covering custody, mediator role, 14-day non-itemization refund, spot transfers, missed payment deadlines, off-chain privacy of names/addresses, AI report limits (5 per lease, paid by Quarters server), and Sepolia test tokens.
  - `/app/` & `/app/?lease=0x7d420d720DD53B7388FEcFa8B7BAcD215Ff2A609`: Read-only banner, role-switcher modal + dropdown, 5-stage timeline preview (`Today`, `Lease running`, `Roommate swap`, `Moved out`, `Closed`), deposit share table, public record, stages/dates, people, signed agreement PDF check, lease file/evidence fingerprint, and contract links.
  - `/app/#create` (Create a lease): Tested with sample data (`245 Nostrand Avenue, Apt 4B, Brooklyn, NY 11216`, landlord `Dana Okafor`, rent `$2400`, deposit `$2400` / `$1000` / `$3000`, 1–5 roommates, mediator `Ruth Alvarez`, dates, and agreement URL), without connecting a wallet or submitting.
- **How the Create Lease form behaves:**
  - **Clear structure & helpful touches:** Grouped into clean cards (*The apartment*, *You, the landlord*, *Rent and deposit*, *Roommates and their shares*, *The mediator*, *Dates*, *The signed agreement*) with a live sticky *"Before you sign"* summary sidebar on desktop.
  - **Roommate management & math:** Starts with 2 roommates, allows adding up to **5** (disables `Add a roommate` at 5) and removing down to **1** (disables `Remove roommate 1` at 1). `Split the deposit evenly` stays disabled until a deposit is entered; when tested with `$1,000.00` across 3 roommates, it distributed `333.34`, `333.33`, `333.33` so the sum matched `$1,000.00`. A green/amber striped progress bar gives clear feedback when shares don't match the deposit (`$333.34 of $3,000.00 assigned`).
  - **Live summary updates:** Typing in fields updates `"Before you sign"` immediately, and blurring `Link to the signed agreement` flips `Agreement` from `None attached` to `Linked`. (Minor quirk: adding a 3rd roommate without typing their name yet still only listed the 2 named roommates in the summary rather than noting `+ 1 unnamed`.)
  - **Missing inline validation:** On input and blur, the form did **not** surface inline errors for:
    1. `Security deposit` (`$3,000`) exceeding `Monthly rent` (`$2,400`), despite helper text `"At most one month's rent"`.
    2. An invalid wallet address (`not-an-address`) for Roommate 2.
    3. A duplicate wallet address (setting the Mediator's `0x` address identical to Roommate 1's, despite helper text *"they must be someone other than you and the roommates"*).
    4. Inverted dates (`Lease ends` = `2026-12-01` before `Move-in date` = `2027-01-01`), which the summary displayed verbatim as `Jan 1, 2027 to Dec 1, 2026`.

---

### Usability Feedback & Suggestions (Tenant)

- **What works well:**
  - **Plain, human-first language:** Avoiding heavy crypto jargon on the surface (saying *"fingerprint"* instead of cryptographic hash, *"lease file"* instead of off-chain JSON metadata, *"share of the deposit"* instead of ERC token) makes it far less intimidating for a normal renter.
  - **Interactive sample lease:** Letting a first-time tenant explore a real lease across 5 lifecycle stages as a roommate—before installing MetaMask—is great for building understanding and trust.
  - **Smart odd-cent splitting & deposit assignment bar:** Handling `$1,000 / 3` cleanly to the exact cent prevents rounding mismatches.
- **Pain points, confusion & layout bugs observed:**
  1. **Tenant vs. Landlord navigation confusion on `/app/`:** `Create a lease` sits prominently in the top nav of `/app/` right next to `My leases`. A first-time tenant clicking it lands on a full form before seeing the small `"For landlords"` eyebrow, and could accidentally try to create a lease with their own wallet as the landlord.
  2. **Mobile navigation trap on `/app/#create` (tested at `390x844`):** On mobile viewports, the top nav links (`My leases`, `Create a lease`, `Get started`) disappear with no hamburger/menu button, leaving only `Quarters` and `Connect wallet`. `"Before you sign"` stacks at the very top above `"The apartment"`, forcing mobile users to scroll all the way back up to review the summary or reach the sign button.
  3. **Sticky sidebar clipping on desktop (`1280x800`):** Scrolling down `/app/#create` causes the top of the sticky `"Before you sign"` card to tuck/clip slightly behind the sticky top navbar.
  4. **Dropdown styling glitch on Sample Lease:** In the `Seeing it as` selector on `/app/?lease=...`, the selected text (`Priya Nair (roommate)`) sits high with two dropdown arrows visible (`▼` inside the text and the native `<select>` chevron on the right).
  5. **Minor polish & FAQ grid:** On `/app/`, the read-only banner has an extra space before the period (`Sepolia .`). On `/questions/`, bottom divider lines align to each item's text height rather than row bottom, making left/right dividers uneven.
  6. **Tenant trust & clarity gaps:**
     - **How to get test USDC / Sepolia ETH:** `/start/` explains MetaMask and mentions a Sepolia faucet without linking one, and doesn't tell tenants where to mint/obtain test USDC.
     - **Mediator neutrality & recourse:** Seeing *"Landlord names the mediator"* raises a natural worry for tenants about bias, since the Create Lease form only asks the landlord to type any `0x` address without requiring roommate approval of the mediator.
     - **Shared vs. individual disputes:** In the sample lease, only one roommate disputed a shared kitchen drawer deduction and only that roommate got half back. Tenants need clear guidance on whether a dispute applies to one share or the whole charge.
     - **Unfinished preview states:** Notices like *"Paying from Quarters arrives in the next build"* and *"when the evidence locker is ready"* on the sample lease could confuse a first-time visitor expecting to test paying or uploading move-in photos.

- **Top concrete recommendations:**
  1. Add **real-time / on-blur inline validation** in Create Lease for `deposit <= monthly rent`, valid `0x` checksum/40-hex addresses, distinct wallets (landlord ≠ roommates ≠ mediator), and chronological dates (`everyone pays by <= move-in < lease ends`).
  2. Fix **mobile navigation** on `/app/` (add a mobile menu for `My leases` / `Create a lease` / `Get started`), place a sticky bottom bar or bottom CTA on mobile for `"Before you sign"`, and add `top` offset on desktop sticky `"Before you sign"` so it clears the header cleanly.
  3. Clarify on `/app/#create` (or in the nav) that **only landlords** should create leases—and consider letting tenants invite/share a link with their landlord instead.
  4. In `/start/` and the Sample Lease `Today` view, add clear instructions/links for getting **Sepolia ETH** and **test USDC**, and make the Sample Lease `Moved out` Roommate view show the itemized deduction + disabled `"Dispute"` preview shown on the homepage mockup.
