// Records the sample lease file's fingerprint on lease 0 (sprint 6), so the sample
// lease page shows its street, names and agreement as checked against the chain.
// Run scripts/sample-lease-file.ts first. One Sepolia transaction from the landlord
// (the deployer): setMoveInReport, which the lease accepts only while it is still
// collecting the deposit and before anyone has paid.
//
//   npm run sample:details

import hre from "hardhat";
import { readFile } from "node:fs/promises";
import { manifestHash } from "../shared/src/manifest.ts";

const SEPOLIA_CHAIN_ID = 11155111n;
const record = JSON.parse(await readFile("deployments/sepolia.json", "utf8"));
const sample = record.sampleLease;
const file = JSON.parse(await readFile(`app/public/samples/sepolia-lease-${sample.leaseId}.json`, "utf8"));
const hash = await manifestHash(file.manifest);

const { ethers } = await hre.network.create();
const { chainId } = await ethers.provider.getNetwork();
if (chainId !== SEPOLIA_CHAIN_ID) {
  throw new Error(`Expected Sepolia (11155111), got chain ${chainId}. Run with --network sepolia. No transactions sent.`);
}
const [landlord] = await ethers.getSigners();
const lease = await ethers.getContractAt("LeaseEscrow", sample.address);
if ((await lease.landlord()) !== landlord.address) throw new Error("The deployer isn't this lease's landlord. No transactions sent.");
if ((await lease.moveInReportHash()) === hash) {
  console.log(`Lease ${sample.leaseId} already records ${hash}. Nothing to do.`);
} else {
  if (Number(await lease.state()) !== 0 || (await lease.reportLocked())) {
    throw new Error("The move-in report is locked (someone has paid, or the lease has moved on). No transactions sent.");
  }
  const tx = await lease.setMoveInReport(hash, "");
  await tx.wait(2);
  console.log(`Lease ${sample.leaseId} now records the sample lease file ${hash} (tx ${tx.hash})`);
}
