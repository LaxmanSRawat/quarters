import { describe, expect, it } from "vitest";
import { problemsWith, type Form } from "../CreateLease.tsx";

const A = "0x5fa0270F4A7cEd15401e9B9B653503375E9b89C0";
const B = "0xd1dE78E7360D7fc17FF82b7f9030eaF5D3fBd0F3";
const M = "0x35BeFf449630EB182250B2A13a06B3Fe58977D5C";
const ME = "0x6334034E4366D85Aa5A39fdE21C63B177c04133C";
const NOW = Date.UTC(2026, 11, 15) / 1000;

const good: Form = {
  street: "Kent Avenue", unit: "Apt 5C", city: "Brooklyn, NY 11211", landlordName: "Dana Okafor",
  rent: "1500", deposit: "1500",
  tenants: [{ name: "Priya", wallet: A, share: "750" }, { name: "Jonah", wallet: B, share: "750" }],
  mediatorName: "Ruth", mediatorWallet: M, startDate: "2027-01-01", payBy: "2026-12-28", endDate: "2027-12-31", agreementUrl: "",
};
const keys = (f: Form) => problemsWith(f, ME, null, NOW).map((p) => p.key);

describe("create-form checks", () => {
  it("a complete, consistent form has nothing to fix", () => {
    expect(problemsWith(good, ME, null, NOW)).toEqual([]);
  });
  it("puts each problem on its own field", () => {
    expect(keys({ ...good, deposit: "1600" })).toEqual(expect.arrayContaining(["deposit", "shares"]));
    expect(keys({ ...good, tenants: [good.tenants[0], { ...good.tenants[1], wallet: "not-an-address" }] })).toEqual(["t1.wallet"]);
    expect(keys({ ...good, tenants: [good.tenants[0], { ...good.tenants[1], wallet: A }] })).toEqual(["t1.wallet"]);
    expect(keys({ ...good, mediatorWallet: B })).toEqual(["mediatorWallet"]);
    expect(keys({ ...good, mediatorWallet: ME })).toEqual(["mediatorWallet"]);
    expect(keys({ ...good, tenants: [{ ...good.tenants[0], wallet: ME }, good.tenants[1]] })).toEqual(["t0.wallet"]);
  });
  it("catches dates out of order", () => {
    expect(keys({ ...good, payBy: "2027-02-15" })).toEqual(["payBy"]);
    expect(keys({ ...good, endDate: "2026-12-01" })).toEqual(["endDate"]);
    expect(keys({ ...good, payBy: "2026-12-10" })).toEqual(["payBy"]);
  });
  it("says how far the shares are off", () => {
    const over = problemsWith({ ...good, tenants: [good.tenants[0], { ...good.tenants[1], share: "950" }] }, ME, null, NOW);
    expect(over.find((p) => p.key === "shares")?.text).toContain("$200.00 more than the deposit");
  });
});
