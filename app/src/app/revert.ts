// Turns whatever ethers or MetaMask throws into one plain sentence (sprint 6 T2).

import { Interface, isError, type ErrorDescription } from "ethers";
import factoryAbi from "@quarters/shared/abi/LeaseFactory.json";
import escrowAbi from "@quarters/shared/abi/LeaseEscrow.json";
import lensAbi from "@quarters/shared/abi/LeaseLens.json";
import usdcAbi from "@quarters/shared/abi/MockUSDC.json";
import { revertMessage } from "@quarters/shared";

const interfaces = [escrowAbi, factoryAbi, lensAbi, usdcAbi].map((abi) => new Interface(abi));

function findData(err: unknown, depth = 0): string | undefined {
  if (!err || typeof err !== "object" || depth > 5) return undefined;
  const e = err as Record<string, unknown>;
  if (typeof e.data === "string" && e.data.startsWith("0x") && e.data.length >= 10) return e.data;
  for (const key of ["error", "info", "cause", "data"]) {
    const found = findData(e[key], depth + 1);
    if (found) return found;
  }
  return undefined;
}

export function decodeRevert(err: unknown): ErrorDescription | null {
  const data = findData(err);
  if (!data) return null;
  for (const iface of interfaces) {
    try {
      const parsed = iface.parseError(data);
      if (parsed) return parsed;
    } catch {
      /* try the next ABI */
    }
  }
  return null;
}

export function explainError(err: unknown): string {
  if (isError(err, "ACTION_REJECTED") || (err as { code?: number })?.code === 4001) {
    return "You cancelled this in MetaMask. Nothing was sent.";
  }
  const parsed = decodeRevert(err);
  if (parsed) return revertMessage(parsed.name, parsed.args);
  if (isError(err, "INSUFFICIENT_FUNDS")) return "This wallet doesn't have enough Sepolia ETH to pay the network fee.";
  if (isError(err, "NETWORK_ERROR") || isError(err, "TIMEOUT")) return "Couldn't reach the network. Check your connection and try again.";
  // Our own checks throw plain sentences; pass those through.
  if (err instanceof Error && !("code" in err) && /^[A-Z][^\n]{10,200}[.]$/.test(err.message)) return err.message;
  return "Something went wrong and nothing was sent. Try again, or reload the page.";
}
