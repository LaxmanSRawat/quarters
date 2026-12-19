# Quarters homepage copy (draft 4, problem first; as shipped 2026-12-14)

Draft 3 follows the user's 2026-12-14 review:
- Explain the problem before the features, with Aurachain's lease-registration page as the model: problem, then outcome, then how it works, then benefits.
- Use complete statements in place of punchy fragments.
- Drop the "Funding" card.
- Explain the arbitrator, shown to users as the mediator.
- Give each role its own screen, stacked one after another (user, 2026-12-14).
- Say plainly what being on-chain and tokenized brings.

Draft 4 follows the user's second review the same day:
- Every lease is named by its street and apartment, never "Lease 3". Each role screen shows the lease's details: period, landlord, mediator and agreement.
- The roommate list nests each lease's history under the lease.
- The blockchain section's line leads into the benefits, and the four promises use the same stepped component as "How it works", with a dot per step.
- The class-project note moves to the very end. The questions and "what you need" move to their own pages (/questions/ and /start/, under Get started). The closing sample-lease block is gone.
- The top navigation keeps Get started, Questions and My leases. Section links move to a rail on the left, with a back-to-top arrow.

Voice: plain-civic, a tenants' guide written by an engineer.
- Person: "you" for the reader. Quarters is the subject in feature lines; no "we".
- Sentences: complete, mostly 12 to 24 words. Headings are full statements.
- House words: lease, deposit, share, roommate, landlord, pass your spot on, move-out, deduction, dispute, mediator (the contract's "arbitrator"; chosen by the user 2026-12-14), lease contract, token, test dollars.
- Never: "Funding" or other contract state names on the homepage, virtue words, invented numbers, "trustless", "web3", "decentralized".

## Fact sheet (sources)

- **The contracts** (`contracts/`):
  - Shares are tokens that can't be transferred.
  - A share moves only through a landlord-approved pass-on.
  - There is a 3-day damage-claim window at a pass-on and 14 days to itemize deductions.
  - Tenants get 7 more days to dispute, and the mediator has 30 days to decide.
  - A lease has up to 5 roommates.
  - The move-in report locks at the first deposit.
  - If the funding deadline is missed, everyone who paid gets 100% back.
- **New York law:** GOL § 7-108(1-a)(e) says a landlord who misses the 14-day itemized statement forfeits any right to keep any part of the deposit (nysenate.gov; Cohen v Abruzzo, 2024).
- **Today's practice (general):** the deposit is paid to the landlord as one sum, and disputes go to small claims court. No figures are claimed.
- **Limit:** Sepolia test network, test dollars, contracts not audited, not legal advice.

---

## 1. Hero

**h1:** A fair way for roommates to share a deposit

**Sub-line:** Most roommates pay one security deposit that the landlord holds as a lump sum. Quarters keeps each person's part separate, from the first payment to the last refund.

**Buttons:** See a sample lease · Get started

**Facts (desktop):**
- Each roommate's part · kept separate
- Leaving early · hand your spot on
- Move-out · every charge itemized within 14 days

**Visual:** the window illustration (four panes, one lime) in the arch, with no status card.

## 2. The problem

**h2:** Today, a shared deposit is one lump sum that is hard to keep track of

**Line:** The landlord holds the money, and the record of who paid what usually lives in a group chat. That works until someone needs their part back.

- **Leaving early usually means leaving your money behind.** The landlord keeps the whole deposit until the lease ends, so a roommate who moves out often settles up with their replacement in cash, with no record of the apartment's condition on the day they left.
- **Deductions often arrive as one number for all the roommates.** New York gives landlords 14 days after move-out to itemize what they keep, or they must return the entire deposit. The roommates are then left to split each charge among themselves.
- **Challenging a charge on your deposit means going to small claims court.** For a $120 charge on a scuffed wall, a court date is rarely worth the time, even when the charge is wrong.

## 3. How Quarters works

**h2:** Quarters keeps each roommate's part separate from move-in to move-out

**Line:** Every step below is a rule in the lease contract, so it happens the same way for everyone and shows the date it applies.

1. **Each roommate pays their own share into the lease.** The landlord sets the deposit and each person's share. The money is paid into the lease contract itself, and the lease starts once every share is paid.
2. **You can hand your spot to a new roommate before the lease ends.** Name your replacement and the price. Once the landlord approves, they have 3 days to claim any damage, and then the new roommate pays you directly.
3. **At move-out, every deduction is itemized within 14 days.** The landlord lists each charge and which roommates it applies to. If nothing is filed within 14 days, every roommate gets their full share back automatically.
4. **A mediator named in the lease decides any disputed charge.** Only the amount you dispute is held back. The mediator splits it within 30 days, and if they don't, the money comes back to you, with no court date needed.

## 4. A screen for each person on the lease (three stacked sections, one screen each)

The idea "each person on the lease gets a screen made for their part" opens the roommate section's line.

- **Roommate screen.** h2: Roommates see their own share and every charge against it. Line: Each person on the lease gets a screen made for their part. As a roommate, you see your share, the date it is due back, and every charge against it, line by line, with a button to dispute any one of them.
- **Landlord screen.** h2: Landlords set up the lease and see each charge split before filing it. Line: Create a lease, approve a roommate's replacement and file deductions, with a preview of exactly what each roommate will pay.
- **Mediator screen.** h2: The mediator sees only the deposit charges that were disputed. Line: Each dispute shows the charge, the roommate's reason and the photos from both sides. The mediator splits the amount within 30 days, and the two parts must add up to what is held.

The three screens follow one made-up lease: Bedford Avenue, Apt 3R, Williamsburg, rent $2,400.00, roommates Maya Chen, Leo Park ("you") and Sam Ortiz, landlord Dana Okafor, mediator Ruth Alvarez. The mediator screen shows the move-in and move-out photos of the wall (placeholders until real photos or a Gemini image replace them).

## 5. Why it runs on a blockchain

**h2:** The deposit is held on a blockchain so the rules hold for everyone

**Line:** Quarters keeps every lease on Ethereum. That gives roommates and landlords four guarantees that a bank account or a group chat can't.

- **The lease rules can't be changed after everyone signs.** The lease is a smart contract, a program that holds the money and follows its own rules. Neither the landlord, the roommates nor Quarters can change them later.
- **Your share of the deposit is a token that proves what is yours.** Each roommate's part is recorded as a token in their own wallet. It can't be sold or sent to anyone else, and it only moves to a new roommate through a pass-on the landlord approved.
- **Every payment and charge on the lease leaves a permanent, dated record.** Payments, deductions, disputes and the fingerprints of condition photos are stored with the date they happened, and anyone on the lease can check them.
- **The deposit is kept apart from everyone's own accounts.** It stays in the lease contract, not in a personal or business bank account, until the rules say who gets it.

Each promise has its own screen beside it: the lease's rules marked "Can't be edited", the share token in a wallet, the lease's public record, and where the deposit is (all in the lease contract, none in a bank account or with Quarters).

## 6. Evidence

**h2:** Condition photos are fingerprinted, so nobody can swap them later

**Line:** Upload photos room by room at move-in and move-out. Quarters keeps them private and writes one fingerprint of the set to the lease, so anyone on it can check later that nothing changed.

- **Your browser checks any photo set against the lease.** Drop the photos in and your browser recomputes the fingerprint, then shows whether it matches the one recorded on the lease.
- **An AI report drafts the damage for the lease, and a person decides.** It compares move-in and move-out photos, keeps normal wear apart from damage and suggests a cost range, but every charge is still filed by a person.

## 7. Questions (moved to /questions/)

**h2:** Questions people ask before using Quarters

- **Who holds the deposit?** The lease contract does. Neither the landlord nor Quarters can move the money outside the rules above.
- **Who is the mediator on a lease, and does a small building need one?** It is one person both sides name when the lease is created, such as a mediator, a building manager or a lawyer they both trust. They only step in if a roommate disputes a charge.
- **What happens if my landlord never itemizes deductions?** After 14 days, every roommate can withdraw their full share without asking anyone.
- **Can my roommate sell their spot to anyone they like?** No. The landlord approves every replacement, and a share can't move any other way.
- **What if one roommate never pays their share?** If the payment deadline passes before everyone has paid, the lease is called off and everyone who paid gets 100% back.
- **Does the AI damage report cost roommates anything?** No. The Quarters server pays for it, up to 5 reports per lease.

## 8. Get started (moved to /start/: one path for roommates, one for landlords)

**h2:** What you need to open or create a lease

- **A wallet for signing each step.** MetaMask asks you to approve every payment before it happens. You can look around any lease without one.
- **Test dollars on Sepolia.** Quarters runs on Ethereum's test network with a test stablecoin, so nothing here costs real money.
- **The link to your lease.** Your landlord sends it to each roommate once the lease is created.

**Form:** label "Lease link or address", button "Open lease". Error: "Paste the lease link your landlord sent, or a lease address starting with 0x."

**Visual:** the MetaMask confirmation mock ("Pay your share of lease 0", 750.00 test USDC).

Phones hide a few secondary lines to keep each section within two screens: the problem section's lead, the first chat exchange, two photo rows, the fingerprint row, the AI finding's text and three rows of the public record.

**Small print:** A CS-9223 class project, not legal advice. The contracts are public and verified on Etherscan. Link: Read the contracts on Etherscan

## 9. Close

Removed (user, 2026-12-14). The evidence section ends with a Get started button, and the footer opens with the name set large.

## Footer

Quarters · Shared leases and deposits onchain.
Contracts on Etherscan.

At the very end:
- Quarters was built as a class project for CS-GY 9223 A, Introduction to Blockchain and Distributed Ledger Technology.
- It runs on Ethereum's Sepolia test network with test dollars, so no real money moves. The contracts have not been audited, and nothing on this site is legal or financial advice.

3D icons from 3dicons (CC0). Product names and logos are trademarks of their owners.
