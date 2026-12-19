# Recording walkthrough: one lease from creation to payout

One lease on Sepolia, run with your five MetaMask accounts, from creation to the last payout. It is the same flow as the live test of 2026-12-16, so every step is known to work and the amounts at the end are known in advance. It takes about 30 to 40 minutes to record. Most transactions take about 15 seconds to confirm.

## Before you start

**The "Malicious site" warning:** MetaMask shows it on quarters.pages.dev, because its site scanner (Blockaid) labels every unknown subdomain of the free hosts (`pages.dev`, `netlify.app`, `vercel.app` and others) a "wallet drainer", whatever the site does. Tick **I have acknowledged the risk and still want to proceed** and press **Got it**. It's worth one sentence in the recording: the site is hosted on a free subdomain, and a custom domain would remove the warning. If you'd rather avoid it, `npm run app:local` serves the same build at http://localhost:5173, which MetaMask doesn't scan.

**MetaMask:** set the network to **Sepolia**. If Sepolia isn't listed, turn on *Show test networks* in MetaMask's settings. Each account already has 0.02 Sepolia ETH for gas.

| Role in the lease | MetaMask account | Wallet |
| --- | --- | --- |
| Landlord | Landlord | `0x7E1faf59D977aF9A2C18ACfE84ED16046A504C31` |
| Roommate 1 | your first roommate account | `0x5fa0270F4A7cEd15401e9B9B653503375E9b89C0` |
| Roommate 2 (hands their spot on) | your second roommate account | `0xd1dE78E7360D7fc17FF82b7f9030eaF5D3fBd0F3` |
| New roommate (takes over roommate 2's spot) | New roommate | `0x9EFB52fE90308623d23fA20DEFBf66595857879A` |
| Mediator | your mediator account | `0x35BeFf449630EB182250B2A13a06B3Fe58977D5C` |

**Photos to upload**, all in `scripts/e2e/fixtures/`:
- `wall-move-in.jpg`: the clean bedroom wall
- `wall-move-out.jpg`: the same wall with the gouge
- `room-3.jpg`: any photo, for the hand-over claim

**Switching people:** whenever a step says *Switch to X*, pick that account in MetaMask. The page follows the switch. If it doesn't, reload. The first time each person opens the lease, the page asks them to **sign in** to the evidence locker. That's a signature, not a transaction: it costs nothing.

**Each transaction** opens a MetaMask window: press **Confirm** and wait for the page to update. Paying a share takes two confirmations (allow, then pay). The page says "Step 1 of 2" and "Step 2 of 2".

---

## Scene 1: the landlord creates the lease

1. **Switch to Landlord.** Open https://quarters.pages.dev/app/#create and connect MetaMask.
2. Fill in the form:
   - Street address: `412 Maple Street`. Apartment or unit: `Apt 2B`. City, state and ZIP: `Brooklyn, NY 11216`
   - Your name: `Dana Okafor`
   - Monthly rent: `1500`. Security deposit: `1500`
   - Roommate 1's name: `Priya Nair`, with roommate 1's wallet, share `750`
   - Roommate 2's name: `Jonah Weiss`, with roommate 2's wallet, share `750`
   - Mediator's name: `Ruth Alvarez`, with the mediator's wallet
   - Everyone pays by: a few days from today. Move-in date: after that. Lease ends: a year later.
3. Press **Create the lease** and confirm in MetaMask. The page shows **1. The lease link**. Press **Copy link** and keep the link: everyone opens the lease from it.
4. Press **Open the lease**. Under *Landlord actions*, in **Move-in photos**, type `Bedroom` as the room, press **Add photos of the bedroom**, choose `wall-move-in.jpg`, then press **Record 1 photo on the lease** and confirm.

## Scene 2: the roommates join and pay

5. **Switch to Roommate 1** and open the lease link. Press **Sign in to see the lease details** and sign. The street, the names and the move-in photo appear.
6. Tick **I've looked at the 1 move-in photo…**, then press **Pay $750.00** and confirm twice. The page shows **Paid.**
7. **Switch to Roommate 2** and do the same: sign in, tick the box, **Pay $750.00**, confirm twice. The record shows **Every share paid, the lease started**.

## Scene 3: roommate 2 hands their spot on

8. Still as **Roommate 2**: press **Hand your spot to someone new**. Type the new roommate's name (`Sam Rivera`), paste their wallet, leave the price at `750`, and press **Ask the landlord**. The page first saves the name in the evidence locker (if more than an hour has passed since roommate 2 signed in, MetaMask asks for the sign-in signature again), then MetaMask asks you to confirm the transaction. From then on the lease shows *Sam Rivera* wherever the new roommate appears.
9. **Switch to Landlord.** Press **Approve the hand-over** and confirm. Then file a claim:
   - What: `Bedroom 2, scuffed door frame`. Amount: `50`
   - Add the photo `room-3.jpg`
   - Press **File the claim** and confirm, then **No more claims** and confirm. The claim window closes at once instead of after 3 days.
10. **Switch to Roommate 2.** Press **Dispute the claim**. Amount `20`, reason `The scuff by the hinge was there at move-in.` Press **Dispute $20** and confirm.
11. **Switch to New roommate** and open the lease link. The page shows that you're *taking over* Jonah's spot. Press **Get $750.00 in test USDC** and confirm, then **Pay $750.00 and move in** and confirm twice. Roommate 2 receives $700, the landlord $30, and the disputed $20 waits for the mediator.
12. **Switch to Mediator.** Under **Disputes to decide**, put `10` in *To Jonah Weiss*. The landlord's part shows $10.00. Press **Split $20.00** and confirm.

## Scene 4: move-out, the AI report and deductions

13. **Switch to Landlord.** Press **Mark as moved out** and accept the prompt, then confirm. In **Deductions**:
    - What it's for: `Bedroom, repair the gouge and chipped plaster on the wall`. Amount: `90`
    - Leave *Charge to* on both roommates. The split preview shows each pays $45.00.
    - Room `Bedroom`, add `wall-move-out.jpg`
    - Press **File the deduction** and confirm.
14. In **AI damage report**, press **Run the AI report** and accept the prompt. After about 10 to 30 seconds the findings appear: a new gouge as **Damage**, and the old mark as **Normal wear**. **Printable report** opens it as a page. Don't file **Start a deduction from this**, which would add a second charge and change the amounts below.
15. **Switch to Roommate 1.** In the statement, press **Dispute** next to the bedroom charge, write a reason (and add `wall-move-in.jpg` if you like), press **Send the dispute** and confirm.
16. **Switch to New roommate** and dispute their $45 the same way.
17. **Switch to Mediator.** Two disputes are waiting. For Priya's, put `20` and press **Split $45.00**. For the new roommate's, put `45` and press **Split $45.00**. Confirm each.

## Scene 5: closing and payout

18. **Switch to Landlord.** Press **I'm done itemizing**, accept the prompt and confirm. Roommates can now take their money back without waiting out the 14 days.
19. **Switch to Roommate 1.** Press **Take back $705.00** and confirm.
20. **Switch to New roommate.** Press **Take back $705.00** and confirm. The lease shows **Closed**, and the record ends with *The lease closed*.
21. Optional: under **Evidence on this lease**, press **Check it** on each item. Each re-computes the fingerprint in the browser and confirms it matches the chain.

## What everyone ends with

| Person | Paid in | Got back | Net |
| --- | --- | --- | --- |
| Roommate 1 (Priya) | $750 | $705 + $20 from the mediator | −$25 |
| Roommate 2 (Jonah) | $750 | $700 at the hand-over + $10 from the mediator | −$40 |
| New roommate | $750 | $705 + $45 from the mediator | $0 |
| Landlord | — | $30 from the claim + $10 + $25 from the mediator | +$65 |

The lease ends holding $0. Everything happens on Sepolia with test USDC, and every step has an Etherscan link in the *Public record*.

## If something goes wrong

- **"Malicious site" in MetaMask:** expected on quarters.pages.dev (see the top of this file). Acknowledge it and continue.
- **A button is missing:** check that MetaMask is on the right account for that step. The *Seeing it as* picker at the top shows whose view you're in.
- **"Short of your share":** press **Get $750.00 in test USDC** first.
- **A step seems stuck:** wait one block (about 15 seconds), then reload. Everything is read from the chain, so nothing is lost.
- **The AI report says it can't run:** each wallet can ask for 3 reports a day, and each lease gets 3.
