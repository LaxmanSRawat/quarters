import { describe, expect, it } from "vitest";
import { Interface, makeError } from "ethers";
import escrowAbi from "@quarters/shared/abi/LeaseEscrow.json";
import usdcAbi from "@quarters/shared/abi/MockUSDC.json";
import { explainError } from "../revert.ts";

const escrow = new Interface(escrowAbi);
const usdc = new Interface(usdcAbi);

describe("explainError", () => {
  it("maps a custom error from the lease to plain words", () => {
    const data = escrow.encodeErrorResult("WrongState", [2]);
    const err = makeError("execution reverted", "CALL_EXCEPTION", { data } as never);
    expect(explainError(err)).toBe("This can't be done while the lease is vacated.");
  });
  it("finds revert data nested the way MetaMask wraps it", () => {
    const data = usdc.encodeErrorResult("ERC20InsufficientBalance", ["0x" + "11".repeat(20), 5_000_000n, 750_000_000n]);
    const err = { code: -32603, message: "Internal JSON-RPC error.", data: { code: 3, data } };
    expect(explainError(err)).toBe("Not enough test dollars: you have $5.00 and need $750.00.");
  });
  it("says so when the user cancels in MetaMask", () => {
    expect(explainError({ code: 4001, message: "User rejected the request." })).toMatch(/cancelled/);
  });
  it("never shows a raw error for something unknown", () => {
    expect(explainError(new Error("boom"))).toMatch(/nothing was sent/);
  });
});
