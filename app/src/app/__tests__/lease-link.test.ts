import { describe, expect, it } from "vitest";
import { parseLeaseInput } from "../lease-link.ts";

const LEASE = "0x7d420d720DD53B7388FEcFa8B7BAcD215Ff2A609";

describe("parseLeaseInput", () => {
  it("accepts a bare address in any case and returns it checksummed", () => {
    expect(parseLeaseInput(LEASE.toLowerCase())).toBe(LEASE);
    expect(parseLeaseInput(`  ${LEASE}  `)).toBe(LEASE);
  });
  it("reads ?lease= from a Quarters link, with or without the scheme", () => {
    expect(parseLeaseInput(`https://quarters.example/app/?lease=${LEASE}`)).toBe(LEASE);
    expect(parseLeaseInput(`localhost:5173/app/?lease=${LEASE}&x=1`)).toBe(LEASE);
  });
  it("reads an address from an Etherscan page", () => {
    expect(parseLeaseInput(`https://sepolia.etherscan.io/address/${LEASE}#code`)).toBe(LEASE);
  });
  it("refuses anything without a valid address", () => {
    expect(parseLeaseInput("")).toBeNull();
    expect(parseLeaseInput("0x1234")).toBeNull();
    expect(parseLeaseInput("https://quarters.example/app/?lease=nope")).toBeNull();
  });
});
