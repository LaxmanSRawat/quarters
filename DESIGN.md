# Quarters design system

Status: draft 1, 2026-12-14, written before the first build. After the homepage and the lease page are built, update it from the built code (impeccable `document`).

Source: the Dribbble shot "Digital banking & payment web ui design" by Roohi Koohi, which the user pinned as the visual reference. This file keeps its **design language**: palette, type character, pill shapes, line-art-plus-3D-coin illustration and soft green gradients. Its artwork, copy and figures ("4.9", "99.9%", "2M+ users") are not copied. The impeccable skill's craft floor and the taste skill's rules were applied on top, and where they disagreed the reference won (see "How the three sources were reconciled").

## 1. The idea

**Quarters is a window split into shares.** The mark is a four-pane window, and the same idea runs through the product:
- a lease is one window;
- each roommate is a pane;
- the money in each pane is either solid (paid, settled) or hatched (pending, locked, disputed).

The arch-topped panel from the reference's hero becomes the window frame that holds the illustration and the live lease card.

| Element | Means |
| --- | --- |
| Lime fill | Money that is paid, released or yours |
| Diagonal hatch | Money that is waiting: unpaid share, claim window, locked dispute |
| Near-black | Text, outlines, the contract's own records |
| Line art | People and things (hands, keys, doors, cameras) |
| Glossy lime 3D coins | The deposit itself |

## 2. Colour

Restrained on app screens, committed (lime fields) on the homepage hero and the close.

| Token | Hex | Use |
| --- | --- | --- |
| `--q-lime-500` | `#74AE2E` | Brand lime from the reference: fills, the primary button, the paid parts of the share bar, focus rings. **Never as text on white** (2.7:1) |
| `--q-lime-700` | `#467D18` | Green text and links on white (5.0:1) |
| `--q-lime-300` | `#B9DA7E` | Hatch strokes, chart fills next to 500 |
| `--q-lime-100` | `#E6F2D3` | Selected rows, success tints |
| `--q-lime-50` | `#F3F7EC` | Page surface (`--p-surface`), soft panels |
| `--q-ink` | `#1B1B1B` | Text, outlines, dark bands; text on lime (6.5:1) |
| `--q-ink-2` | `#3A3A3A` | Secondary text on lime fields |
| `--q-muted` | `#696969` | Secondary text on white (5.5:1) |
| `--q-line` | `#E2E6DC` | Borders, dividers |
| `--q-white` | `#FFFFFF` | Page ground (`--p-bg`) |
| `--q-amber-600` | `#B45309` | Deadlines under 48 h, the "Funding" state |
| `--q-red-600` | `#C0362C` | Reverts, hash mismatch, a share being charged |
| `--q-blue-700` | `#1F5FA8` | Links to Etherscan and other outside records |

Lease states:

| State | Look |
| --- | --- |
| Funding | Amber dot, hatched bar |
| Active | Lime dot, solid bar |
| Vacated | Ink dot, half-hatched bar |
| Settled | Muted dot, outlined bar |
| Cancelled / Expired | Muted, struck label |

The state always shows a text label as well as the colour.

**Gradient:** the reference's soft green wash, `linear-gradient(180deg, #74AE2E 0%, #B9DA7E 55%, #F3F7EC 100%)`. It goes only on the hero's outer band and on the arch panel. Never on text or buttons.

**No violet anywhere** (taste skill).

## 3. Type

The reference uses SF Pro Display. Apple's licence keeps SF Pro off the open web, so Quarters uses **Geist** (SIL OFL), the closest neo-grotesk the taste skill offers for fintech. It is self-hosted.

| Role | Face | Size / weight / tracking |
| --- | --- | --- |
| Homepage display (h1) | Geist 500 | `clamp(2.75rem, 5.2vw, 5.25rem)`, line-height 1.02, tracking -0.045em, max 3 lines |
| Homepage h2 | Geist 500 | `clamp(2rem, 3.4vw, 3.25rem)`, tracking -0.035em |
| App title | Geist 600 | 1.75rem fixed |
| App h2 / card title | Geist 600 | 1.25rem / 1.0625rem |
| Body | Geist 400 | 1rem / 1.55, 65-75ch |
| Small, labels | Geist 500 | 0.8125rem, sentence case, no letter-spacing tricks |
| Amounts | Geist 500, `font-variant-numeric: tabular-nums` | `$750.00`: always two decimals, dollar sign, thousands comma |
| Addresses, hashes | Geist Mono 400 | 0.8125rem, shortened as `0x7d42…A609`; the full value goes in a copy button and a title |

Product screens use a fixed rem scale with a ratio of about 1.2: 12, 13, 14, 16, 19, 23, 28 and 34 px. Fluid `clamp()` sizes are for the homepage only.

## 4. Shape and space

- **Radius:**
  - Buttons, chips, inputs, the nav pill and badges: `999px` (pills, from the reference).
  - Cards: `24px`. Inner panels: `16px`. Thumbnails: `12px`.
  - The arch panel: `999px 999px 32px 32px`.
- **Spacing:** a 4 px base, using 4, 8, 12, 16, 24, 32, 48, 64, 96 and 128. Leave more space above a heading than below it.
- **Grid:** a 1280 px wrap with equal 24 px gutters (16 px under 640), and 12 columns.
  - The homepage is one section per screen at 1440x900 (taste rule).
  - App screens: a top bar and a single content column of up to 1120 px. The lease page uses 8/4 columns from 1024 up.
- **Elevation:** one shadow for floating cards over the hero, `0 18px 40px -18px rgb(27 27 27 / .28)`. Everything else is flat with a 1 px `--q-line` border. No glass and no glow.
- **Hatch:** `repeating-linear-gradient(135deg, var(--q-lime-300) 0 2px, transparent 2px 7px)` on lime-50. The ink version is for locked amounts.

## 5. Components

The same vocabulary on every screen (impeccable, Operate mode).

**Buttons**
- **Primary:** a lime pill with ink text (500), 44 px tall. A 32 px ink circle on the right holds a white arrow; this is the reference's "Login" button, used for the one main action per screen.
- **Secondary:** a white pill with a 1.5 px ink outline.
- **Quiet:** ink text with a 2 px underline that draws on hover.
- **Danger:** a red outline pill. It turns into a red fill on the confirm step.
- **Every state:** hover lifts the colour 6% and moves the arrow circle 2 px. Press scales to 0.98. Focus shows a 2 px ink ring with a 2 px offset (a lime ring reads 2.7:1 on white, under the 3:1 a ring needs). Disabled is 40% ink on line, with the reason shown in a tooltip.
- **Loading:** the arrow becomes a 3-dot pulse, and the label changes to "Waiting for MetaMask…" or "Confirming on Sepolia…".

**Nav**
- A white pill bar inset 16 px from the top, with the mark and wordmark on the left and links in the centre.
- On the right: a round search icon button (in the app), then the wallet button. The wallet button is a pill with the short address and a 20 px identicon. Disconnected, it reads "Connect wallet".

**Share bar** (signature component)
- One horizontal bar per lease, split by share. Paid segments are solid lime, unpaid segments hatched.
- The connected tenant's segment has an ink outline and a "You" label.
- Hovering a segment shows the tenant's short address, their share and its status.
- The same bar appears small in "My leases" rows.

**Lease card** (homepage hero and "My leases")
- Lease number, state badge, deposit, share bar, the next deadline (date plus countdown) and the role chip ("Tenant", "Landlord", "Arbitrator").

**Timeline**
- Funding → Active → Vacated → Settled as four connected dots. Done steps are lime, the current one is ink-ringed, and future ones are outlined.
- The swap and dispute sub-timelines branch below it.

**Deadline chip**
- A pill showing "Dec 27, 2026 · 13 days left".
- Under 48 hours it turns amber. Once passed it reads "Closed Dec 27" in muted text.

**Statement table**
- Line items with a description, the evidence link and the amount, and a right-aligned total.
- Disputed lines are hatched and carry the dispute's state.

**Hash check**
- A dashed lime drop zone. After a drop it shows the computed hash next to the recorded one, with a check (lime) or a cross (red) and the words "Matches the hash on the lease" or "Does not match".

**Forms**
- Visible labels above pill inputs, and helper text in muted.
- Errors under the field, in red, saying what to type.
- Amounts take dollars and convert to base units in the app, and the form shows the split preview live.

**Empty states**
- One spot illustration (line art), one sentence that teaches, and one action. For example: "No leases yet. Landlords create one; roommates open the link their landlord sends."

**Toasts**
- Bottom-left, ink background. A transaction toast links to the transaction on Etherscan.

**Icons**
- UI icons come from Lucide (`lucide-react` in the app, the taste kit's `ui:` set on the homepage), 2 px stroke at 24 px, 1.75 px at 20 px.
- Feature icons on the homepage are 3dicons clay renders tinted lime (CC0).
- Real logos keep their own colours: MetaMask, Ethereum, Etherscan, Claude. No emoji or unicode glyphs as icons.

## 6. Illustration

- **Line art:** black lines of about 1.5 px at display size, round caps, no fill except white, plus sparkle diamonds and plus signs as sparse accents. It is drawn for Quarters (Gemini, see `docs/design/assets.md`), never traced from the reference.
- **3D coins:** glossy lime (`#74AE2E` body, `#D6F07A` highlight, `#2E5A0C` shadow), stacked or split into quarters.
- **Composition:** one subject per plate on white or lime-50, placed inside the arch or a 24 px card.
- **Where it goes:**
  - the homepage hero (the large plate);
  - the four lifecycle steps (small spot plates);
  - empty states;
  - the 404 page.

## 7. Motion

- **App:** 150-220 ms with `cubic-bezier(.2,.8,.2,1)`, for state changes, feedback and reveals only. Skeleton rows while chain reads load. No page-load choreography.
- **Homepage:**
  - The hero enters once (headline, then the arch, then the lease card sliding up 12 px).
  - The share bar's hatched segment fills to lime once, showing a roommate funding.
  - One dealt moment from the taste skill, chosen at build time.
- **Reduced motion:** everything rests in its final state.

## 8. Voice in the UI

From `PRODUCT.md`, with the homepage copy in `docs/design/homepage-copy.md`.
- Plain words first. "Pass your spot on" is the user-facing name for a swap.
- Every number carries its unit and a date.
- Reverts become sentences. For example, `ShareNotPaid` becomes "This share hasn't been paid yet, so it can't be passed on."
- No eyebrow labels above headings. No exclamation marks.

## How the three sources were reconciled

| Question | Dribbble reference | impeccable | taste skill | Decision |
| --- | --- | --- | --- | --- |
| Palette | lime / white / #1B1B1B | Restrained in the app, bolder on persuade pages | Dealt palettes, or the client's own through `start.mjs brand` | The reference's palette through `brand`, extended with leaf, amber, red and blue for app states |
| Text on lime buttons | White (2.7:1, fails) | ≥4.5:1 | `--p-action-ink #111` | Ink on lime |
| Display face | SF Pro Display | No Inter-as-display | Pairing deal: Onest, Geist, Funnel | Geist, the nearest licensable face to SF Pro |
| Corners | Pills, 24 px cards | One radius scale | `sharp` for fintech | The reference's pills; the scale is fixed above |
| Hero | Illustration plus stats strip | First viewport proves the mechanism | Software shows its real UI in the hero | The illustration inside the arch, **plus the live sample lease card** over it, with no stats strip |
| Proof figures | "4.9", "99.9%", "2M+" | Claims stay uninventable | No invented proof | Dropped; plain facts from the contract instead (14 days, 3 days, 30 days) |
| Eyebrows, 01/02/03 | — | Banned | 1-2 allowed | None; the lifecycle uses step numbers because order is the content |
| Star accent | 7-point star | Ornament must carry meaning | No copied signature | Replaced by the window pane and the hatch, which carry meaning |
