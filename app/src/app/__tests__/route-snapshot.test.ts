import { describe, expect, it } from "vitest";
import { hrefForInput } from "../route.ts";
import { snapshot, INCOMING, type Base } from "../snapshot.ts";

describe("hrefForInput", () => {
  const hash = "0x" + "ab".repeat(32);
  it("sends a fingerprint to the search and an address to its lease", () => {
    expect(hrefForInput(` ${hash.toUpperCase().replace("0X", "0x")} `)).toBe(`/app/?find=${hash}`);
    expect(hrefForInput("0x7d420d720dd53b7388fecfa8b7bacd215ff2a609")).toBe("/app/?lease=0x7d420d720DD53B7388FEcFa8B7BAcD215Ff2A609");
    expect(hrefForInput("hello")).toBeNull();
  });
});

describe("stage snapshots", () => {
  const a = "0x5fa0270F4A7cEd15401e9B9B653503375E9b89C0";
  const b = "0xd1dE78E7360D7fc17FF82b7f9030eaF5D3fBd0F3";
  const base: Base = {
    trusted: true,
    terms: { state: 0, fundedAmount: 0n, depositTotal: 1_500_000_000n, fundingDeadline: 1_798_000_000n, leaseEnd: 1_830_000_000n },
    tenants: [
      { address: a, share: 750_000_000n, paid: false },
      { address: b, share: 750_000_000n, paid: false },
    ],
    disputes: [],
  };
  it("today is the chain's own data", () => {
    const live = { base, record: [], view: null };
    expect(snapshot("live", live, null)).toBe(live);
  });
  it("a closed preview accounts for every dollar of the deposit", () => {
    const s = snapshot("settled", { base, record: [], view: null }, b);
    const r = s.record as { name: string; args: Record<string, bigint> }[];
    const sum = (name: string, key: string) => r.filter((x) => x.name === name).reduce((n, x) => n + x.args[key], 0n);
    const toTenants = sum("Redeemed", "amount") + sum("DisputeResolved", "toTenant");
    const toLandlord = sum("DeductionsCollected", "amount") + sum("DisputeResolved", "toLandlord");
    expect(toTenants + toLandlord).toBe(1_500_000_000n);
    expect(s.base.terms?.state).toBe(3);
    expect(s.view?.terms.myDeducted).toBe(40_000_000n);
    expect(s.base.tenants.every((t) => t.paid)).toBe(true);
  });
  it("a swap preview keeps the lease running and shows the hand-over from the departing roommate's side", () => {
    const s = snapshot("swap", { base, record: [], view: null }, b);
    expect(s.base.terms?.state).toBe(1);
    expect(s.base.swaps).toHaveLength(1);
    expect(s.base.swaps?.[0]).toMatchObject({ slot: 1, departing: b, incoming: INCOMING.wallet, status: 2, price: 750_000_000n });
    expect(s.view?.terms.mySwap?.claimsTotal).toBe(50_000_000n);
    expect(s.names?.[INCOMING.wallet]).toBe(INCOMING.name);
    const names = (s.record as { name: string }[]).map((r) => r.name);
    expect(names.slice(-3)).toEqual(["SwapRequested", "SwapApproved", "SwapClaimFiled"]);
    expect(snapshot("swap", { base, record: [], view: null }, a).view?.terms.mySwap).toBeNull();
  });
});
