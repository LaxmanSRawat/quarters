// Stage snapshots for the sample lease: what its page would look like once the lease is
// running, after move-out and once closed, made up from its real terms and dates. They
// are previews only: nothing here is read from the chain, and the page says so.

import { CENT, previewSplit, sameAddress } from "@quarters/shared";
import type { RecordItem } from "./chain.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Terms = Record<string, any>;

export interface Tenant {
  address: string;
  share: bigint;
  paid: boolean;
}

export interface Dispute {
  id: number;
  tenant: string;
  openedAt: number;
  slot: number;
  kind: number;
  status: number;
  amount: bigint;
  toTenant: bigint;
  line?: number; // the deduction line, for a deduction dispute
}

/** An open roommate swap: the departing roommate hands their slot to `incoming`. */
export interface Swap {
  slot: number;
  departing: string;
  incoming: string;
  status: number; // 1 requested, 2 approved
  price: bigint;
  claimsTotal: bigint;
  claimsCloseAt: number;
  disputed?: bigint;
}

/** One itemized move-out deduction and each slot's part of it. */
export interface Deduction {
  id: number;
  description: string;
  amount: bigint;
  parts: bigint[]; // by slot; 0 for slots it doesn't apply to
}

export interface Base {
  trusted: boolean;
  deductions?: Deduction[];
  terms?: Terms;
  tenants: Tenant[];
  disputes: Dispute[];
  swaps?: Swap[];
}

export interface View {
  terms: Terms;
  tokens: bigint;
}

export type Stage = "live" | "active" | "swap" | "vacated" | "settled";

export const STAGES: { key: Stage; label: string }[] = [
  { key: "live", label: "Today" },
  { key: "active", label: "Lease running" },
  { key: "swap", label: "Roommate swap" },
  { key: "vacated", label: "Moved out" },
  { key: "settled", label: "Closed" },
];

const DAY = 86_400;
const DEDUCTION = 80_000_000n; // $80.00
const SWAP_CLAIM = 50_000_000n; // $50.00 claimed at the hand-over
/** The made-up roommate who takes over a spot in the swap preview. */
export const INCOMING = { name: "Alex Kim", wallet: "0x8b3a5c9d2e1f4a6b7c8d9e0f1a2b3c4d5e6f7a8b" };
const item = (name: string, time: number, args: Record<string, unknown>): RecordItem => ({ name, block: 0, time, tx: "", args });

export function snapshot(
  stage: Stage,
  live: { base: Base; record: RecordItem[] | "error" | null; view: View | null },
  perspective: string | null,
): { base: Base; record: RecordItem[] | "error" | null; view: View | null; names?: Record<string, string> } {
  if (stage === "live" || !live.base.terms) return live;
  const t0 = live.base.terms;
  const level = stage === "active" || stage === "swap" ? 1 : stage === "vacated" ? 2 : 3;
  const D = Number(t0.fundingDeadline);
  const E = Number(t0.leaseEnd);
  const shares = live.base.tenants.map((x) => x.share);
  const parts = previewSplit(DEDUCTION, shares);
  const last = live.base.tenants.length - 1;
  const disputed = parts[last];
  const half = (disputed / 2n / CENT) * CENT;

  const terms: Terms = { ...t0, state: level, fundedAmount: t0.depositTotal };
  const tenants = live.base.tenants.map((x) => ({ ...x, paid: true }));
  const real = Array.isArray(live.record) ? live.record.filter((r) => r.name === "LeaseCreated" || r.name === "MoveInReportSet") : [];
  const record: RecordItem[] = [
    ...real,
    ...live.base.tenants.map((x, i) => item("Funded", D - (live.base.tenants.length - i + 1) * DAY, { tenant: x.address, index: i, amount: x.share })),
    item("LeaseActivated", D - DAY, { depositTotal: t0.depositTotal }),
  ];
  let disputes: Dispute[] = [];
  let deductions: Deduction[] = [];
  let swaps: Swap[] = [];
  if (stage === "swap") {
    // Four months in, the last roommate hands their spot on; the landlord approved, filed
    // one damage claim, and the 3-day claim window is still open.
    const S = D + 120 * DAY;
    const x = live.base.tenants[last];
    swaps = [{ slot: last, departing: x.address, incoming: INCOMING.wallet, status: 2, price: x.share, claimsTotal: SWAP_CLAIM, claimsCloseAt: S + 3 * DAY }];
    record.push(
      item("SwapRequested", S - 2 * DAY, { slot: last, departing: x.address, incoming: INCOMING.wallet, price: x.share }),
      item("SwapApproved", S, { slot: last, claimsCloseAt: S + 3 * DAY }),
      item("SwapClaimFiled", S + DAY, { slot: last, amount: SWAP_CLAIM, description: "Scuffed door frame in bedroom 2" }),
    );
  }
  if (level >= 2) {
    Object.assign(terms, {
      vacatedAt: E,
      deductionsCloseAt: E + 14 * DAY,
      disputesCloseAt: E + 21 * DAY,
      deductionCount: 1n,
      deductionsOwed: parts.reduce((a, b) => a + b, 0n),
      disputeCount: 1n,
      disputesLocked: level === 2 ? disputed : 0n,
    });
    const tenant = live.base.tenants[last].address;
    deductions = [{ id: 0, description: "Kitchen, replace cracked drawer front", amount: DEDUCTION, parts }];
    disputes = [{ id: 0, tenant, openedAt: E + 5 * DAY, slot: last, kind: 0, status: level === 2 ? 0 : 1, amount: disputed, toTenant: level === 2 ? 0n : half, line: 0 }];
    record.push(
      item("LeaseVacated", E, {}),
      item("DeductionFiled", E + 3 * DAY, { description: "Kitchen, replace cracked drawer front", amount: DEDUCTION }),
      item("DeductionDisputed", E + 5 * DAY, { tenant, reason: "the drawer was cracked at move-in", amount: disputed }),
    );
  }
  if (level === 3) {
    record.push(
      item("DeductionsClosed", E + 14 * DAY, {}),
      ...live.base.tenants.map((x, i) => item("Redeemed", E + 15 * DAY, { tenant: x.address, amount: x.share - parts[i] })),
      item("DisputeResolved", E + 16 * DAY, { tenant: live.base.tenants[last].address, toTenant: half, toLandlord: disputed - half }),
      item("DeductionsCollected", E + 22 * DAY, { amount: parts.reduce((a, b) => a + b, 0n) - disputed }), // the disputed part went through the split
      item("LeaseSettled", E + 22 * DAY, {}),
    );
  }

  let view: View | null = null;
  const swapOf = (a: string) => swaps.find((w) => sameAddress(w.departing, a));
  if (perspective) {
    const i = live.base.tenants.findIndex((x) => sameAddress(x.address, perspective));
    const mine = i >= 0 ? live.base.tenants[i].share : 0n;
    const part = i >= 0 && level >= 2 ? parts[i] : 0n;
    view = {
      terms: {
        ...terms,
        isTenant: i >= 0,
        myShare: mine,
        myPaid: i >= 0,
        myDeducted: part,
        myRedeemable: level === 2 ? mine - part : 0n,
        mySwap: swapOf(perspective) ?? null,
      },
      tokens: i >= 0 && level < 3 ? mine / CENT : 0n,
    };
  }
  return { base: { ...live.base, terms, tenants, disputes, swaps, deductions }, record, view, names: stage === "swap" ? { [INCOMING.wallet]: INCOMING.name } : undefined };
}
