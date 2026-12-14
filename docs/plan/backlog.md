# Backlog: after the MVP

Ideas to take up once the MVP (sprints 1–6) is delivered. The evidence locker and the AI damage report were moved into sprint 6 on 2026-12-14, as US-27 to US-29; see [sprint-6-dashboard.md](sprint-6-dashboard.md). The notes below are kept as the reasoning behind them.

## Evidence locker for move-in and move-out photos

Raised 2026-12-11.

A place where landlord and tenants upload condition photos and documents at move-in, at a roommate swap and at move-out, organised per lease and per room.

- **On-chain:** nothing new. The contracts already store a SHA-256 hash for the move-in report (US-05) and for each swap claim (US-14). The locker produces those files, and the UI re-hashes a file to show it hasn't changed since it was recorded.
- **Off-chain:** storage for the files themselves. Photos of someone's home shouldn't sit on public IPFS unencrypted. Either encrypt them before upload, with keys held by the lease's parties and the arbitrator, or use access-controlled storage. Then only the hash is public.
- **Bundles:** one hash per set of photos (a manifest file listing each photo's hash) keeps on-chain cost flat however many photos there are.
- **Timestamps:** the transaction that records a hash fixes when the evidence existed. That matters under NY GOL § 7-108, where move-in condition is the baseline for any deduction.

## AI damage report

Raised 2026-12-11.

Compare move-out photos with the move-in set and draft a list of likely damage, with locations, before/after crops and suggested amounts.

- **Advisory only.** The landlord still files each claim and is responsible for it, and tenants can still dispute it before the arbitrator (US-17, US-23, US-24). The contract never acts on an AI output.
- **Auditable:** the generated report is itself a file in the locker, so its hash can be attached to a claim as evidence. The arbitrator then sees what the AI suggested and what the landlord actually filed.
- **Ordinary wear and tear** can't be deducted under NY law, so the report should separate wear from damage. It must not inflate claims.
- **Depends on:** the evidence locker, and matching photo sets (same rooms and angles) at move-in and move-out.

## Design choices in the MVP that keep these open

- Every piece of evidence is a hash plus an optional URI, as the move-in report already is (sprint 1, decision 7). Sprint 3 swap claims and sprint 4 deductions should follow the same shape.
