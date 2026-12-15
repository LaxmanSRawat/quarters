import { describe, expect, it } from "vitest";
import { evidenceItems } from "../Evidence.tsx";

const H = (n: number) => "0x" + String(n).repeat(64).slice(0, 64);
const record = [
  { name: "LeaseCreated", block: 1, time: 100, tx: "0xa", args: {} },
  { name: "MoveInReportSet", block: 2, time: 110, tx: "0xb", args: { hash: H(1), uri: "https://locker/x" } },
  { name: "DeductionFiled", block: 3, time: 300, tx: "0xc", args: { description: "Kitchen drawer", evidenceHash: H(2), evidenceURI: "" } },
  { name: "DeductionDisputed", block: 4, time: 400, tx: "0xd", args: { tenant: "0xabc", reason: "old", evidenceHash: "0x" + "0".repeat(64), evidenceURI: "" } },
  { name: "SwapClaimFiled", block: 5, time: 200, tx: "0xe", args: { description: "Door frame", evidenceHash: H(3), evidenceURI: "" } },
];

describe("evidence on a lease", () => {
  it("lists the move-in report and each item that recorded evidence, skipping empty fingerprints", () => {
    const items = evidenceItems(record, H(1), (a) => (a === "0xabc" ? "Priya" : a));
    expect(items.map((i) => i.label)).toEqual(["Move-in photos and the lease file", "Deduction: Kitchen drawer", "Hand-over claim: Door frame"]);
    expect(items[0]).toMatchObject({ hash: H(1), uri: "https://locker/x", when: 110 });
  });
  it("has nothing to list for a lease with no move-in report and no evidence", () => {
    expect(evidenceItems(record.slice(0, 1), "0x" + "0".repeat(64), (a) => a)).toEqual([]);
  });
});
