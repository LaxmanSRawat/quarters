// Re-run Etherscan verification for the contracts in deployments/sepolia.json.
//
//   npm run verify:sepolia
//
// Leases are EIP-1167 clones of the LeaseEscrow implementation (sprint 3 T1).
// Etherscan shows each one as a proxy of the verified implementation, so there
// is no per-lease verification.

import hre from "hardhat";
import { readFile } from "node:fs/promises";
import { verifyAll, type VerifyTarget } from "./lib/verify.js";

const record = JSON.parse(await readFile("deployments/sepolia.json", "utf8"));
const { MockUSDC, LeaseEscrow, LeaseFactory, LeaseLens } = record.contracts;
if (!LeaseEscrow) {
  throw new Error(
    "deployments/sepolia.json is from before the clones refactor (no LeaseEscrow implementation). " +
      "Those contracts are already verified; deploy the new set with REDEPLOY=1 npm run deploy:sepolia.",
  );
}
const targets: VerifyTarget[] = [
  { name: "MockUSDC", address: MockUSDC, constructorArgs: [] },
  { name: "LeaseEscrow (implementation)", address: LeaseEscrow, constructorArgs: [] },
  { name: "LeaseFactory", address: LeaseFactory, constructorArgs: [MockUSDC, LeaseEscrow] },
];
// Sets deployed before sprint 4 T1 have no LeaseLens.
if (LeaseLens) targets.push({ name: "LeaseLens", address: LeaseLens, constructorArgs: [] });

const connection = await hre.network.create();
const ok = await verifyAll(hre, targets);
await connection.close();
if (!ok) process.exitCode = 1;
