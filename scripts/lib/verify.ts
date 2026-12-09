// Etherscan verification shared by deploy-sepolia.ts and verify-sepolia.ts.
// Etherscan indexes new bytecode with a short delay, so each contract is
// retried a few times before giving up.

import type { HardhatRuntimeEnvironment } from "hardhat/types/hre";
import { verifyContract } from "@nomicfoundation/hardhat-verify/verify";

export interface VerifyTarget {
  name: string;
  address: string;
  constructorArgs: unknown[];
}

const ATTEMPTS = 5;
const WAIT_MS = 15_000;

export async function verifyAll(hre: HardhatRuntimeEnvironment, targets: VerifyTarget[]): Promise<boolean> {
  let allOk = true;
  for (const t of targets) {
    for (let attempt = 1; ; attempt++) {
      try {
        await verifyContract({ address: t.address, constructorArgs: t.constructorArgs, provider: "etherscan" }, hre);
        console.log(`✓ ${t.name} verified: https://sepolia.etherscan.io/address/${t.address}#code`);
        break;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (attempt >= ATTEMPTS) {
          console.error(`✗ ${t.name} not verified after ${ATTEMPTS} attempts: ${msg}`);
          allOk = false;
          break;
        }
        console.log(`  ${t.name}: attempt ${attempt} failed (${msg.split("\n")[0]}), retrying in ${WAIT_MS / 1000}s`);
        await new Promise((r) => setTimeout(r, WAIT_MS));
      }
    }
  }
  return allOk;
}
