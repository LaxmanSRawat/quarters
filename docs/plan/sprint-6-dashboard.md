# Sprint 6: Dashboard, evidence locker and AI damage report (US-10, US-27 to US-29)

Goal: landlords, tenants and the arbitrator use the escrow from a web page instead of Etherscan. Each party sees the lease from their own side, with their share, everyone's shares, the timers and the actions open to them. Condition photos go into an evidence locker. Only their hash goes on-chain, and anyone on the lease can check that a file still matches it. An AI damage report compares move-in and move-out photos and drafts likely damage. It is advisory only: a person still files every claim. The dashboard and the locker server are hosted online for the demo.

Source of the stories: the "Prior Art & Design Research" doc (US-10, and the UI halves of US-05 and US-07), and [backlog.md](backlog.md) (evidence locker, AI damage report). The locker and AI stories had no IDs, so they get new ones here (US-27 to US-29), as US-25 and US-26 did in sprint 1.

Status: planned 2026-12-14. All four decisions answered 2026-12-14 (see the log at the end).

## Stories in scope

| ID | Story (short) | Priority | Acceptance criteria |
| --- | --- | --- | --- |
| US-10 | Tenant sees a dashboard with my share, everyone's shares and the lease state | Should | The UI reads balances and state from the chain |
| US-05 *(UI half)* | The move-in report hash is shown in the UI | Could | Hash and URI shown; dropping a file re-hashes it and says whether it matches (sprint 1 T7) |
| US-07 *(UI half)* | Share tokens are visible in the UI | Must | The tenant's token balance is shown as dollars, next to their share (sprint 2) |
| US-27 *(new)* | A party uploads condition photos to the locker at move-in, at a swap or at move-out | Should | Photos stored per lease and per room; only lease parties can read them; the bundle's SHA-256 is ready to put on-chain as evidence |
| US-28 *(new)* | Anyone on the lease checks that evidence hasn't changed | Should | The UI re-hashes the files and compares the result with the hash recorded on-chain |
| US-29 *(new)* | A party runs an AI damage report comparing move-in and move-out photos | Could | Draft findings per room, with wear kept apart from damage and a cost range for damage only; stored in the locker with its own hash; labelled advisory; nothing is filed automatically |

Carried over:
- The read side is ready. `LeaseLens.termsFor`, `getTenants`, `getDeductions` and `getDisputes`, the small getters on each lease, and the events (`DeductionCharged`, `DeductionDisputed`, ...) are all the dashboard needs. **No contract changes are planned**, which matters because `LeaseEscrow` has only 1,068 bytes left (sprint 5). The Sepolia set from sprint 5 T8 stays as it is.
- Every evidence field is already a SHA-256 hash plus an optional URI: the move-in report, swap claims, deductions and disputes. The locker produces those hashes, so it needs no contract change either (backlog, "Design choices in the MVP").
- Open from sprint 4: tenants who never redeem. Unchanged; the dashboard only shows it.

## Decisions

Each decision lists its options, with the recommended one first. The one chosen is in the log at the end.

1. **Front-end stack.**
   - **(Recommended) Vite + React + TypeScript + ethers v6**, connecting to MetaMask directly (EIP-1193). It reuses the ABIs Hardhat already builds and the ethers version the scripts use. A static build can be hosted anywhere.
   - **Next.js + wagmi + RainbowKit.** A better wallet picker, but more dependencies, a WalletConnect project ID, and viem next to ethers.
   - **Plain HTML + JS, no build.** Quick to start, but hard to grow to every role's screens.
2. **Where the photos live.**
   - **(Recommended) A small locker server.** Parties sign in with their wallet (Sign-In with Ethereum, EIP-4361). The server checks on-chain that they belong to the lease and stores the files on its own disk. The AI report needs a server anyway, to keep the API key secret.
   - **Encrypted files on IPFS.** No server holds the files, but sharing the decryption key between landlord, tenants and arbitrator roughly doubles the work.
3. **Where it runs for the demo.**
   - **(Recommended) Locally.** Nothing is published, and the photos and API key stay on the Mac.
   - **Online.** A static front end plus a hosted locker server, reachable by the TA and the tenants from anywhere. This needs the repo pushed and the server's storage and secrets managed.
4. **AI model and mode.** Estimates are for a 6-room apartment with 4 angles per room, comparing move-in and move-out (48 photos, one request per room).
   - **(Recommended) Claude Opus 5.5**, about $0.50 to $1.10 per report.
   - **Opus 5.5 through the Batch API**, half that price, with results within 24 hours.
   - **Claude Sonnet 5.5**, about $0.30 to $0.80 per report and faster, but less thorough on subtle damage. The code is otherwise the same, so the model can change later.

Taken without a question, following the earlier sprints:
- **One repo, three packages.** npm workspaces keep the Hardhat project at the root and add `app/` (the dashboard), `locker/` (the server) and `shared/` (ABIs, deployed addresses, the manifest format and hashing, used by both). The contracts and their tests don't move.
- **The browser computes every evidence hash itself** (WebCrypto SHA-256) before the wallet signs. The hash a landlord or tenant puts on-chain is then a commitment to the files they chose, not to whatever the server reports.
- **Bundles are content-addressed and append-only.** A bundle's ID is its manifest hash. Nothing is ever overwritten or deleted, so evidence on-chain can't be swapped out on the server.
- **Original photos are kept as uploaded**, EXIF included, because the capture time is evidence. Access control protects them. Only the resized copies sent to the model have their EXIF stripped.
- **Tests:**
  - Unit tests: `node:test` for `shared/` and `locker/`, Vitest for `app/`.
  - End-to-end: Playwright against `npm run node` with `deploy:local`. A small EIP-1193 shim signs with the Hardhat test accounts, so no test has to drive MetaMask.
  - AI: no test calls the model. The AI tests use a recorded response, and model runs happen only in a small manual eval, with your approval, because each run costs money.

## Design

### Architecture

```
Browser (app/, static build)                          Locker server (locker/)                 Chain
  MetaMask ── sign txs ───────────────────────────────────────────────────────────────────→  LeaseFactory, LeaseEscrow clones
  ethers reads (LeaseLens, events) ───────────────────────────────────────────────────────→  LeaseLens
  SHA-256 of photos + manifest (WebCrypto)
  sign-in message (EIP-4361) ──→  /auth: verify signature, issue a short-lived token
  upload / download photos  ───→  /leases/:lease/bundles: role check ──── reads ─────────→  isLease, landlord, arbitrator, slots, swaps, events
  run AI report             ───→  /leases/:lease/reports ──→ Claude API (claude-sonnet-5-5)
                                  disk: bundles/<lease>/<manifestHash>/...
```

### Dashboard (app/)

- **Connect:** MetaMask on Sepolia, or on the local chain in development. The app prompts a network switch when needed. Without a wallet the dashboard still opens read-only through a public Sepolia RPC endpoint.
- **My leases:**
  - As landlord, from `LeaseFactory.leasesOf(address)`.
  - As tenant, by scanning `LeaseCreated` events from the deploy block and checking `termsFor(lease, me).isTenant`. Tenants aren't indexed in the event, and at class scale the scan is cheap.
  - A direct link `?lease=0x…` always works. The app trusts a lease only if `isLease` is true.
- **Lease page (US-10, US-07, US-05):**
  - The state, with a timeline (Funding, then Active, Vacated and Settled).
  - Every slot's tenant, share and whether it's paid.
  - My share tokens shown as dollars.
  - Funding progress.
  - Each timer as a date plus a countdown: funding deadline, lease end, swap claim window, deduction window, dispute window, and each dispute's arbitration deadline.
  - The move-in report's hash and URI, with a drop zone that re-hashes a file and says whether it matches.
- **Actions by role.** Each button appears only when the contract would accept the call, and its form explains a revert in plain words (the custom error names map to messages).
  - Tenant: fund (approve, then `fund`), walk away, withdraw a refund, request or cancel a swap, redeem, dispute a deduction or a swap claim.
  - Incoming tenant: complete the swap.
  - Landlord:
    - Create a lease. The form checks the contract's rules before sending: whole cents, deposit at most one month's rent, shares that add up.
    - Before full funding: set the move-in report, cancel, fill an open slot.
    - Swaps: approve or reject, file claims, close claims.
    - Move-out: vacate, file deductions (with a slot picker that previews each tenant's rounded-down part), close the window early, collect.
  - Arbitrator: a queue of open disputes, each with the reason and evidence and a split form that must add up to the locked amount.
  - Anyone: expire a lease past its funding deadline, release a dispute past 30 days.
  - Factory owner: pause and unpause.
- **Statements:** each tenant's itemized move-out statement, built from `DeductionFiled`, `DeductionCharged` and the dispute events, as the move-out demo prints it.

### Evidence locker (locker/, US-27, US-28)

**Revised 2026-12-15 (supersedes the disk storage and Node host below where they differ):**
- **Where it runs:** a Cloudflare Worker (free plan: 100,000 requests a day, 10 ms of CPU per request; waiting on the chain or R2 doesn't count). The app is on Cloudflare Pages, and files are in R2 (free: 10 GB, 1 million writes a month).
- **Uploads go straight from the browser to R2** through short-lived signed upload links that carry the file's SHA-256, so R2 refuses bytes that don't match the hash the browser computed and the Worker never handles photo bytes. (To confirm in Cloudflare's R2 docs before building: checksum support on signed uploads.)
- **The lease file before the lease exists:** the landlord's wallet signs the upload, and the locker keeps it as pending until a lease with that hash appears on-chain; pending files without a lease are deleted after 24 hours.
- **Readers:** the landlord, the mediator, current tenants, the incoming tenant of an open swap, and former tenants for the evidence from their time (from `SwapCompleted` and `TenantWithdrew`). Downloads are signed links valid for about 10 minutes. Only the sample lease is public.
- **Small state** (sign-in nonces, pending uploads, the bundle index) in Workers KV or D1, both on free tiers.
- **HEIC photos** are converted to JPEG in the browser before hashing.
- **Retention:** a closed lease's files are deleted after 1 year.
- **Move-in flow:** the landlord's photo set goes into the move-in bundle with the lease file before the lease link is sent; each roommate ticks "these photos match the apartment" before Pay opens, and can flag a photo instead. The app re-reads the hash at payment so a roommate never pays against a set they didn't see.
- **Deploys** from the Mac with the Cloudflare and Netlify command-line tools, so the repo doesn't have to be pushed first; each Netlify production deploy costs 15 credits, so the report function deploys rarely.

- **Sign-in:**
  1. The app asks for a nonce.
  2. The wallet signs an EIP-4361 message bound to the locker's domain, the chain ID and that nonce.
  3. The server verifies it with ethers and returns a token valid for 1 hour.
  The front end and the server are on different hosts, so the token is a bearer token rather than a cookie.
- **Who can read and upload:**
  - The lease must be registered (`LeaseFactory.isLease`).
  - The caller must be the landlord, the arbitrator, a current tenant, the incoming tenant of an open swap, or a former tenant (a departing tenant from `SwapCompleted`, or one who walked away from `TenantWithdrew`).
  - Role reads are cached for 1 minute.
- **Bundle:** one upload, with a kind (`move-in`, `swap`, `move-out`, `dispute`, `ai-report`) and photos labelled by room and angle, e.g. `bedroom-b/2.jpg`.
- **Manifest:** a canonical JSON file. Its keys are sorted, and it lists every file's path, size, MIME type and SHA-256, plus the lease, the kind and who uploaded it.
- **The on-chain hash** is the SHA-256 of the manifest. The URI is `https://<locker host>/leases/<lease>/bundles/<manifest hash>`: a hint where to fetch the files, while the hash is the proof.
- **API:**
  - `POST /auth/nonce`, `POST /auth/verify`
  - `POST /leases/:lease/bundles` (multipart upload, checked against the manifest the browser sent)
  - `GET /leases/:lease/bundles`, `GET …/bundles/:hash/manifest`, `GET …/bundles/:hash/files/:path`
- **Limits:**
  - JPEG, PNG and WebP only, checked by their magic bytes.
  - 15 MB per photo, 200 photos per bundle.
  - A per-account upload rate limit.
- **Verify (US-28):** the app downloads the manifest and files, re-hashes them, and shows a check or a cross next to each evidence item on the lease page, comparing the result with the hash in the on-chain event or storage.
- **"Use as evidence":** a bundle's hash and URI fill in the evidence fields of `setMoveInReport`, `fileSwapClaim`, `fileDeduction`, `disputeDeduction` and `disputeSwapClaims`.

### AI damage report (US-29)

- **Who and when:**
  - Any lease party can run it, once the lease has a `move-in` bundle and a `move-out` bundle (or a swap bundle).
  - The landlord runs it to draft deductions. A tenant runs it to check them before disputing.
  - Limits: 5 reports per lease, and a server-wide daily spending cap. The hosted server spends money on every call, so both are enforced.
- **Requests:**
  - One request per room. It holds that room's move-in and move-out photos, paired by angle label, at most 20 images, so the stricter many-image size rule never applies.
  - The server resizes each photo to at most 2,576 px on the long edge (at most 4,784 visual tokens) and strips EXIF from those copies.
  - Rooms run in parallel.
- **Model:**
  - `claude-sonnet-5-5` through the Anthropic TypeScript SDK (`@anthropic-ai/sdk`), with adaptive thinking at the default `high` effort.
  - Structured outputs (`output_config.format`) with a JSON schema, validated again on the server.
  - The refusal fallback (`fallbacks: "default"`, beta `server-side-fallback-2026-07-01`), so a declined request is retried on a fallback model instead of failing the report.
  - One fixed system prompt for every room: the task, the NY rule that ordinary wear and tear can't be deducted, and the output rules. It is marked for prompt caching, which saves a little across the rooms of a report once the prompt is long enough to qualify; the photos differ per room and can't be cached.
- **Output per room:** findings, each with:
  - `location`, and `photos` (the move-in and move-out file paths)
  - `kind`: `damage`, `wear` or `unclear`
  - `description`
  - `confidence`: `low`, `medium` or `high`
  - `suggestedCostUsd` `{low, high}`, for `damage` only
  - `basis`: why it isn't wear

  It also lists `notComparable` pairs (a different angle, lighting or framing). The schema has no field for a total, and the prompt asks for the lower estimate whenever evidence is weak. The report must not inflate claims (backlog).
- **Result:**
  - Stored in the locker as an `ai-report` bundle: the JSON, a readable HTML page, and the model name and settings used.
  - Its hash can be attached to a claim or a deduction, so the arbitrator sees what the AI suggested next to what the landlord filed (backlog, "Auditable").
  - In the app, the landlord can start a deduction draft from a finding, and a tenant can start a dispute from one. Both stay editable, and nothing is sent without the wallet's signature.
- **Cost:**
  - Each full-size photo costs up to 4,784 visual tokens. At $2 per million input tokens and $10 per million output tokens, 48 photos plus output comes to about $0.30 to $0.80 per report.
  - Downsizing to 1,568 px roughly halves the photo part.
  - The Batch API (half price, results within 24 hours) and Claude Opus 5.5 stay options, since only the model name and the request mode change.
- **Credentials:** the hosted server holds an `ANTHROPIC_API_KEY` as a host secret. In local development, `ant auth login` works instead, or the same environment variable.
- **Privacy:** report photos are sent to Anthropic's API. The app says so and asks the user to confirm before each report.

### Hosting (decision 3)

- **Front end:** a static build (`app/dist`) on Vercel, which works with a private repo, or on GitHub Pages. It is configured with the Sepolia addresses from `deployments/sepolia.json` and the locker's URL.
- **Locker server:**
  - A small Node host with a persistent disk (for example Fly.io with a volume, or Render with a disk). A host without a persistent disk would lose the photos on every restart.
  - HTTPS from the host. CORS allows only the front end's origin.
  - Secrets (the Anthropic key, the token-signing key) live in the host's secret store, never in the repo.
- **What it needs first:**
  - The repo pushed to GitHub, which you've held off on.
  - Accounts on the two hosts.
  - A Sepolia RPC endpoint for the server. Your Alchemy URL is fine server-side, but it must not go into the public front-end build.
- **Free tiers and pricing** change often, so they are checked when T10 starts.

## Tasks, in order

The dashboard (T1–T5) is usable on its own, and so is the locker (T6–T7), so the sprint can stop after any group and still ship something whole.

- [x] **T1 Workspaces and shared code.** npm workspaces for `app/`, `locker/` and `shared/`. An `export:abi` script copies ABIs from `artifacts/` and addresses from `deployments/*.json` into `shared/`. The manifest format, canonical JSON and SHA-256 hashing go in `shared/`, with tests, including one that the browser and Node hash the same bytes alike.
- [x] **T2 App scaffold.** Vite + React + TypeScript in `app/`: network config for local and Sepolia, MetaMask connect, a wrong-network prompt, the read-only mode, and revert messages from the custom error names.
- [x] **Homepage (added 2026-12-14, rebuilt problem-first the same day).** `app/index.html` on the taste-skill kit, styled from `DESIGN.md`; copy in `docs/design/homepage-copy.md`. Placeholder art (tinted 3dicons and a drawn window) until the Gemini images in `docs/design/assets.md` arrive. Taste gate: PASS on round 2, with 4 waivers (`.taste-skill/waivers.json`).
- [~] **T3 Dashboard (US-10, US-07, US-05 UI).** "My leases", and the lease page with shares, tokens, state, timers and the move-in report check, as three role views (roommate, landlord, mediator) rather than one shared screen (decided 2026-12-14).
  - Done 2026-12-14:
    - **My leases:** every lease naming the connected wallet, grouped by role. Any lease opens from its link, address or fingerprint, or from the lease file.
    - **Wallet chip:** shows the wallet, account and network, with copy, Etherscan and disconnect.
    - **Lease page:** street address and names from the lease file (checked against the on-chain hash), the deposit share by share, the stages with dates, people, the signed agreement with a PDF check, the dated public record, and a "seeing it as" picker for each party's view.
    - **Visitors:** a one-time dialog explains the visitor view.
    - **The sample lease:** previews of each later stage (running, a roommate swap, moved out, closed), made up from its real terms and marked as previews.
  - Still to do: deductions statement, swap and dispute detail, timers for the later windows.
- [x] **Calling off a lease that can't start (from T4 and T5, 2026-12-15).** The landlord's "Call off this lease" (`cancelLease`), "Close this lease" once the deadline has passed (`expireFunding`), each paid roommate's "Take back" (`withdrawRefund`), and "Start a new lease with these details", which prefills the create form. Also a "Get test USDC" button (`MockUSDC.faucet`) for a roommate about to pay.
- [x] **Create a lease (from T5, pulled forward 2026-12-14).** The form checks the contract's rules before MetaMask opens. The street, names and agreement go into a lease file (`lease/details.json`, plus `lease/agreement.pdf` if attached) inside the move-in bundle, and its manifest hash is recorded as the move-in report hash. The new lease's address is predicted from the factory's nonce, so the manifest can name it; if another lease lands first, the app records a corrected file. Tested on an in-process chain.
- [x] **T4 Tenant and incoming-tenant actions, and statements.** Fund, walk away, refund, swap request, cancel and complete, redeem, dispute, release, and the itemized statement.
  - Done 2026-12-15:
    - **Roommate actions:** pay a share (approve, then fund, with a test-USDC button when short), leave before the lease starts, ask to hand the spot on, cancel a hand-over or dispute its claim, dispute your part of a deduction, take back the rest once deductions close, and return a dispute the mediator left undecided for 30 days.
    - **Incoming roommate:** a view of their own to get test USDC and pay to take over the spot once claims close.
    - **The statement:** built from `DeductionFiled` and `DeductionCharged`.
    - **Deadlines:** judged by block time, not the browser's clock.
  - Tested: `npm run e2e:tenant` drives 14 steps through headless Chrome and the app's dev wallet (local chain only, never in a build): create, pay, hand over with a disputed claim, move out, dispute, redeem, release, call off, refund, start again. The landlord steps T5 will add (approve a hand-over, file a claim, move out, file a deduction) are sent from the script.
  - Note for T5: the contract requires evidence (a non-zero hash) on a landlord's hand-over claim, so the claim form needs the evidence picker.
- [x] **T5 Landlord, arbitrator and admin actions.** Create a lease, move-in report, cancel, fill a slot, the swap decisions and claims, vacate, deductions with the split preview, close, collect, the arbitrator's queue and split, and pause.
- [x] **T6 Locker server (US-27).** Wallet sign-in, role checks against the chain, the bundles API, disk storage, limits, and tests against a local chain.
- [x] **T7 Locker in the app (US-27, US-28).** Upload by room and angle with the hash computed in the browser, "use as evidence" in the T4 and T5 forms, and the verify view on the lease page.
  - Done 2026-12-15 with T5 and T6:
    - **Sign-in and the lease file:** wallet sign-in to the locker; the lease file uploads at creation, and parties read it, and the move-in photos, from the locker.
    - **Move-in photos:** the landlord records them before the lease link goes out; each roommate ticks that they match before Pay opens, and the app refuses to pay if the set changed after the review.
    - **Evidence on claims and deductions:** photos picked room by room become a bundle whose hash the claim or deduction records.
    - **Tested:** `npm run locker:test` (3 tests) and `npm run e2e:landlord` (12 steps). The landlord steps: create, move-in photos, both roommates sign in, agree and pay, a hand-over with an approved claim and photo, move-out, a deduction with a split preview and photo, a dispute, the mediator's split, closing and collecting. Then the factory owner pauses and reopens new leases.
  - Finished 2026-12-15:
    - **Dispute photos:** roommates can attach photos to a dispute.
    - **"Evidence on this lease" (US-28):** a card that lists the move-in set, every claim, deduction and dispute with its fingerprint, and checks each by downloading the files and re-hashing them in the browser.
    - **HEIC:** not converted; the photo picker asks for JPEG ("Most Compatible" in the iPhone camera settings). This settles open question 4.
    - **Tested:** `npm run e2e:landlord` now runs 13 steps, ending with all four evidence items checked.
  - Found and fixed: the locker let browsers cache files for 5 minutes, so on a shared computer one person's lease file could be shown to the next person without a sign-in. Files are now `no-store`, the app never caches locker responses, and the locker test checks the header.
  - T5 as built: move-in photos and report, fill an open slot, approve or turn down a hand-over, claims with evidence, close claims, mark moved out, deductions with the split preview and evidence, close deductions, collect, the mediator's decision form, and the factory owner's pause.
  - Found by the tests and fixed: the locker cached "not a lease yet" for a minute, which marked photos uploaded right after creation as pending; it no longer caches that answer, and uploads read roles fresh.
- [~] **T8 AI damage report (US-29).** The report endpoint, per-room requests to `claude-sonnet-5-5` with structured outputs, resizing, quotas and the spending cap, the report bundle, and the review screen with the draft-deduction and draft-dispute buttons. Tests use a recorded response. A short manual eval on 2–3 rooms with staged damage, with your approval and an agreed budget.
  - Built 2026-12-15 (`report/`, the locker's `/reports` routes, the lease page's "AI damage report" card):
    - **The model call:** one `claude-sonnet-5-5` request per room, with adaptive thinking at the default effort, the fixed system prompt cached, and structured output against a JSON schema that the code checks again. Wear loses any cost, cost ranges are put in order, and references to photos that weren't sent are dropped. The server-side refusal fallback is on (`fallbacks: "default"`), with one retry without it if the gateway refuses the parameter.
    - **Photos:** resized to at most 2,576 px with jimp, which re-encodes them and so drops EXIF. jimp is pure JavaScript, so a deploy from the Mac runs on Netlify's Linux.
    - **Caps:** the locker checks the caller and the caps (5 reports per lease, 3 a day, 12 a month, all settable), then hands the job to the report function with a shared secret. The function reads the photos with that secret and posts `report/findings.json` and `report/report.html` back, which the locker stores as an `ai-report` bundle.
    - **In the app:** a confirmation that the photos go to Anthropic, polling while it runs, findings by room with photo thumbnails, and a printable page; the landlord can start a deduction draft from a damage finding.
  - **Tested without model calls:**
    - `npm run report:test` (5 tests) runs against a sample response written by hand in the API's shape (`report/test/fixtures/`).
    - The locker test covers requests, refusals, the secret and the caps.
    - `npm run e2e:landlord` runs a report through the local stand-in (`npm run report:dev`, which replays the sample).
  - **Deployed 2026-12-15:** the function at https://quarters-report.netlify.app (`/.netlify/functions/damage-report-background`). The live locker's `REPORT_URL` points to it, and both hold `REPORT_SECRET`. The live app shows the report card.
  - **Guardrails** for Netlify's Free plan (300 credits a month, a limit of 90 a minute, and every project paused when credits run out). Each is a setting:
    - **In the locker:** 1 report a day and 2 a month across the site, 2 per lease, 1 request per wallet a day, one report running at a time, and an empty `REPORT_URL` turns reports off.
    - **In the function:** rooms one at a time, at most 4 rooms and 12 photos per room, photos at 1,568 px, `max_tokens` 8,000, effort `medium`, and a hard ceiling of $0.50 a report (about 90 credits), checked before each room.
  - **Live eval (`scripts/eval/ai-report-eval.ts`), still to run:** bedroom 2 with a new gouge, and an unchanged kitchen as the control. Running it on this Mac through `netlify dev:exec` and `netlify dev` failed with "Mismatched source IP": the gateway's local credentials didn't match this Mac's address, which a VPN can cause. Nothing was spent. The cause was IPv6 against IPv4: with Node forced to IPv4 (`NODE_OPTIONS=--dns-result-order=ipv4first`), the gateway answered "Direct AI Gateway access is not available on the free tier". On the Free plan, only a deployed Netlify function may call the gateway, so `REPORT_LIVE=1` locally can't work there. The live eval has to go through the deployed function, with a lease on Sepolia and its photos in the live locker.
  - **Not built:** a roommate starting a dispute from a finding. The roommate reads the findings and writes their own dispute.
- [x] **T9 End-to-end tests and a local demo.** Playwright runs the main flows: create, fund, swap with a disputed claim, move-out with a deduction, dispute, ruling. A seed script loads sample photos into a local locker.
  - Done 2026-12-15:
    - **The runner:** `npm run e2e` starts a fresh chain, the locker, the AI report stand-in and the app, runs both click-throughs (tenant: 14 steps; landlord, mediator, admin with the locker and the AI report: 14 steps), and stops everything. `npm run e2e -- --up` only starts the stack, for a local demo.
    - **Playwright** was replaced by a small DevTools-protocol driver (`scripts/e2e/lib.mjs`) that needs no new dependency and no browser download. The dev wallet signs with the local chain's test accounts, standing in for the EIP-1193 shim in the plan.
    - **The demo data:** the landlord run leaves a lease with photos, a hand-over, a deduction, a dispute and an AI report, so a separate seed script isn't needed.
  - **Found by the suite and fixed:**
    - **A hung locker request:** a shared ethers provider let one locker request wait on another's in-flight RPC call, which Workers cancel as a hung request (a 500). The locker now creates a provider per request (live Worker redeployed).
- [~] **T10 Hosting.** Once you approve pushing the repo: deploy the front end and the locker server, set the secrets and CORS, point the app at the sprint 5 Sepolia set, and smoke-test with the two MetaMask tenants and the arbitrator.
  - Done 2026-12-15, on Cloudflare free tiers:
    - **The app** at https://quarters.pages.dev, with security headers in `app/public/_headers`. Deploy: `npm run app:deploy`.
    - **The locker** at https://quarters-locker.lr3531.workers.dev: the R2 bucket and KV namespace `quarters-locker`, the daily clean-up, and preview URLs off. Deploy: `npm run locker:deploy`.
    - **Secrets:** the Worker's `RPC_URL` (the Alchemy Sepolia URL, server-side only) and `TOKEN_SECRET` are Worker secrets.
    - **No GitHub push needed:** the repo isn't pushed; both deploy from the Mac with Wrangler.
  - **Live run, 2026-12-16 (`node scripts/e2e/live-flow.mjs`):** one lease from creation to Closed on Sepolia, through the app, the live locker and five throwaway wallets (landlord, two roommates, an incoming roommate, a mediator), each funded with 0.005 Sepolia ETH by the deployer. The page gets an injected wallet that hands every request to the script, which signs in Node, so no key enters the page; keys and progress stay in `.e2e/live/` (git-ignored), and a rerun resumes. Photos: `scripts/e2e/fixtures/wall-move-in.jpg` and `wall-move-out.jpg`.
    - **The lease:** `0x93d4…4a75` ("Linden Street (live test)"). Created, move-in photo, both roommates paid; a hand-over with a $50 claim, $20 disputed and split $10 / $10; move-out with a $90 deduction for both, both parts disputed, the mediator giving roommate 1 $20 and the incoming roommate $45; deductions closed early; both took back $705; Closed the same day. Every net payout matched to the cent (landlord +$65, roommate 1 −$25, departing roommate −$40, incoming roommate $0), the lease holds nothing, and all 4 evidence items matched the chain.
    - **Found and fixed, deployed 2026-12-16:** the public record and the deductions statement never loaded on the live site. publicnode answers "pruned history unavailable" from some of its backends for logs older than a few days, and other free nodes cap `eth_getLogs` at 50 to 1,400 blocks. Log reads now go to the Ethereum Foundation's ethpandaops node (full history, open CORS), then publicnode, with two retries after a pause, since ethpandaops rate-limits `eth_getLogs` in bursts. The locker's former-roommate check had the same problem through Alchemy, whose free tier caps `eth_getLogs` at 10 blocks; it now reads logs from `LOGS_RPC_URL` (ethpandaops) first. Also: the AI card said "of 5 reports" whatever the cap (the locker now sends its cap); "1 photos"; the closed card said "less $45.00 in deductions" after the mediator returned all $45; the Closed stage showed a future "Disputes close" date.
    - **The AI report on Netlify:** the project had team-login protection on every deploy, production included, so the locker's call got a 401 login page and no report ever started (nothing charged: the locker gives the count back). Protection now covers non-production deploys only; the function still refuses any call without `REPORT_SECRET`.
    - **The first live report (job `6399dbe4`, 7 seconds, $0.009) was wrong, and the card never showed it.** It said the bedroom was unchanged and described the move-out damage in "both" photos: the function kept a room's images in a map keyed by path, and both bundles name the photo `bedroom/1.jpg`, so the move-out photo replaced the move-in one and the model saw it twice. Images are now keyed by bundle and path (`imageKey`), with a test that a shared path sends both photos. Separately, the card re-read the job list a second after starting the report, but KV listings can lag a new key by up to a minute, so it saw no running job and stopped polling; it now keeps the job the locker returned as running until the listing has it (deployed).
    - **Reports on the project's own Claude API key, 2026-12-16:** the function now calls api.anthropic.com with `CLAUDE_API_KEY` (a Netlify environment variable; this plan allows only the all-scopes form, and no build reads it) instead of Netlify's AI Gateway. The base URL is fixed, so a gateway's `ANTHROPIC_BASE_URL` can't reroute it. The key had $25 of credit until 2026-12-21, so the locker's caps went up to 3 per lease, 10 a day, 30 a month and 3 per wallet a day, which is at most $15 a month at the $0.50 ceiling. `REPORT_LIVE=1 npm run report:dev` now calls Claude locally with the key from `.env`. The first deploy published without the function (404 for about two minutes) because `netlify.toml` didn't name the functions folder; it does now.
    - **The live report, rerun:** job on lease `0x93d4…4a75`, 1 room, $0.014 (2,246 input and 629 output tokens). It found the new gouge as damage (high confidence, $100 to $250, "the same area is smooth in the move-in photo") and the mark that was there at move-in as normal wear, and the card showed it without a reload.
    - **MetaMask warns "Malicious site" on quarters.pages.dev (found 2026-12-18 while recording).** MetaMask's site scanner (`dapp-scanning.api.cx.metamask.io`, run by Blockaid) answers `BLOCK`, "wallet drainer", for every unknown subdomain of the free hosts (`pages.dev`, `netlify.app`, `workers.dev`, `vercel.app`, `github.io`, even made-up names), while an unknown plain domain (`.com`, `.xyz`) gets `NONE`. It isn't about the app, and quarters.pages.dev isn't on MetaMask's public phishing list. For the recording: `npm run app:local` serves the production build at `localhost:5173` (which the scanner doesn't rate) against Sepolia and the live locker. For real users the fix is a domain of our own on Cloudflare Pages, added to the locker's `ALLOWED_ORIGINS`.
  - Still to do: the MetaMask run, recorded for the submission.
  - Checked live: the pages, the sample lease read from Sepolia, sign-in nonces, CORS for the Pages origin, and a listing refused without sign-in.

## Test plan

US-10, US-07, US-05
- the lease page shows every slot's tenant, share and paid flag, and the connected tenant's token balance as dollars, for a lease in each state
- timers show the right deadline in each state, and buttons appear only when the contract would accept the call
- dropping the original move-in report shows a match; dropping any other file shows a mismatch
- a lease address that `isLease` doesn't know is shown as untrusted

Actions (T4, T5)
- on the local chain, each action sends the right call and the page updates afterwards; a revert shows the mapped message, not a raw error
- the deduction split preview matches what `fileDeduction` charges, including the rounding-down case (333.34 / 333.33 / 333.33)
- the arbitrator's split form refuses a split that doesn't add up before sending

US-27, US-28
- a landlord, a tenant, the arbitrator and a former tenant can read a bundle; a stranger and a wallet from another lease get 403
- a sign-in signed for another domain, chain or nonce, or an expired token, is refused
- the manifest hash computed in the browser equals the server's and the one recorded on-chain; changing one byte of one photo makes verify fail
- a bundle can't be overwritten; a non-image file or an oversized photo is refused

US-29
- with a recorded model response, the report is stored as a bundle whose JSON matches the schema; `wear` findings carry no cost
- a response that fails the schema is rejected rather than stored
- the sixth report on a lease and any report past the daily spending cap are refused before calling the model
- a draft deduction started from a finding still needs the landlord to edit and sign it

Hosting
- the deployed app reads the sprint 5 Sepolia set; a tenant can fund the sample lease from MetaMask
- the locker answers only the front end's origin over HTTPS, and the API key never appears in the front-end build

## Decisions log

| Date | Question | Decision |
| --- | --- | --- |
| 2026-12-14 | Front-end stack | Vite + React + TypeScript + ethers v6, MetaMask directly |
| 2026-12-14 | Where the photos live | A small locker server with wallet sign-in and on-chain role checks |
| 2026-12-14 | Where it runs for the demo | Online: a static front end plus a hosted locker server (needs the repo pushed first) |
| 2026-12-14 | AI model | Claude Sonnet 5.5 (`claude-sonnet-5-5`), one standard request per room |
| 2026-12-14 | App name and mark | **Quarters**, with a four-pane window mark (one pane lime = one roommate's share); the rounded-square version (logo A, `docs/design/brand/quarters-mark.svg`) chosen over the arch. Rejected: Depsec (already means dependency security), Secdep (too narrow, since a secure deposit isn't the main selling point) |
| 2026-12-14 | Visual reference | Dribbble "Digital banking & payment web ui design" (Roohi Koohi): its palette, pills and line-art-plus-3D-coin style, refined with the impeccable and taste skills. See `DESIGN.md` |
| 2026-12-14 | Homepage audience and pitch | Roommates and landlords equally; lead with the whole lease lifecycle, of which pass-ons are one step. Copy in `docs/design/homepage-copy.md` |
| 2026-12-14 | Crypto vocabulary | Plain outcomes first, as Coinbase and Rainbow do. Name the contract once; wallet and Sepolia details go in "How it works", the FAQ and the connect flow |
| 2026-12-14 | Homepage review | Problem first, in complete sentences (Aurachain's lease-registration use case as the model). Drop the hero status card ("Funding" means nothing to a renter). Say plainly that the lease is on-chain and each share is a token, and why that helps |
| 2026-12-14 | Role screens | A separate view per role in the app (roommate, landlord, mediator), shown on the homepage as three stacked product screens |
| 2026-12-14 | Arbitrator's name | Shown to users as "mediator"; `arbitrator` stays in the contracts. Contract states get plain names in the UI (Funding is "Collecting the deposit", Vacated is "Moved out", Settled is "Closed") |
| 2026-12-14 | Lease details (street, names, agreement) | Off the chain, in a lease file inside the move-in bundle; the lease records its hash. A home address and names on a public chain would be readable by anyone forever, and `LeaseEscrow` has about 1 KB left. Until the locker (T6), the file lives in the landlord's browser and travels as a download |
| 2026-12-14 | Finding a lease as a roommate | By wallet (leases naming you), by link, or by the lease file's fingerprint (the user's "document hash" idea) |
| 2026-12-14 | Homepage review 2 | Leases named by street everywhere; lease details in each role screen; dots on the stepped sections; blockchain promises as the same stepped component; side rail and back-to-top; questions and get-started on their own pages; class-project note at the end |
| 2026-12-15 | Usability review (two simulated first-time users, `usability-feedback.md`) | Fixed: inline checks on the create form, a sign button at the end of the form, the phone menu, test-USDC and Sepolia-ETH help, the itemized statement in the sample's moved-out preview, FAQ alignment and copy gaps. Judged not bugs: deduction rounding (the contract's rule), per-roommate disputes, the 30-day mediator default, one-roommate leases |
| 2026-12-15 | Mediator consent | No contract change. Roommates see the mediator before paying, and the app and FAQ say that paying a share means accepting them |
| 2026-12-15 | A roommate who doesn't pay | Use what the contract already does: the landlord calls the lease off before the deadline, or anyone closes it after; everyone who paid takes 100% back, and the landlord starts a new lease prefilled from the old one |
| 2026-12-15 | Later, not this sprint | Inviting roommates by link to collect wallets, saving drafts, lease templates for multi-unit landlords |
| 2026-12-15 | T6 storage | Object storage: Cloudflare R2 (replaces "the server's own disk") |
| 2026-12-15 | T6 hosting, free tiers only | App on Cloudflare Pages; locker API on a Cloudflare Worker; files in R2. The AI report (T8) runs as a Netlify background function through Netlify's AI Gateway (Claude Sonnet 5.5, billed in the user's Netlify credits, no Anthropic key), instead of moving the Worker to the $5 plan |
| 2026-12-16 | Who pays for the AI report | The project's own Claude API key (`CLAUDE_API_KEY`, $25 of credit until 2026-12-21) instead of Netlify's AI Gateway and credits. The function stays on Netlify, where a background function has 15 minutes and re-encodes the photos (dropping EXIF) before they go to Anthropic. Caps raised to 3 per lease, 10 a day, 30 a month |
| 2026-12-15 | Move-in photos | The landlord photographs the apartment and records the set (with the lease file) before sending the lease link. Each roommate reviews the photos and ticks that they match before paying; paying is the on-chain acceptance, since the report locks at the first payment. A roommate who disagrees flags a photo instead of paying, and the landlord can retake it while nobody has paid |
| 2026-12-15 | Retention | A lease's files are deleted 1 year after it closes; the hashes stay on the chain |
| 2026-12-14 | Illustrations | Generated in Gemini (Nano Banana Pro), three images, prompts in `docs/design/assets.md`; CC0 3dicons tinted lime meanwhile |

## Open questions

0. **Recording the sample lease file on Sepolia.** `npm run sample:details` sends one transaction from the deployer (`setMoveInReport` on lease 0, allowed while nobody has paid). Until it runs, the sample lease page shows its details as a draft.

1. **Pushing the repo.** T10 needs it. A private GitHub repo works with Vercel, while GitHub Pages on a free plan needs a public one.
2. **Hosts and cost.** Which host for the locker server, and whether a paid disk (a few dollars a month) is acceptable.
3. **Anthropic account for the report.** Resolved 2026-12-15: Netlify's AI Gateway runs Claude Sonnet 5.5 in a Netlify background function, billed in the user's Netlify credits, with no separate Anthropic key. The spending cap in T8 becomes a credit cap (about 180 credits per dollar of model use, so a $0.30 to $0.80 report is roughly 55 to 145 credits).
4. **iPhone photos.** iPhones save HEIC by default. Claude accepts JPEG, PNG, GIF and WebP, so either the upload converts HEIC or the guide asks for "Most Compatible" (JPEG).
5. **Tenants who never redeem** (from sprint 4). Still open; the dashboard only shows unredeemed shares.
