// Local deploy: MockUSDC, the LeaseEscrow implementation, LeaseFactory,
// LeaseLens (read-only views) and one sample lease (a clone of the
// implementation), fully funded by its three tenants so it starts Active
// (sprint 1 T6, sprint 2 T9, sprint 3 T1, sprint 4 T1).
//
//   npm run node            # terminal 1: local chain on http://127.0.0.1:8545
//   npm run deploy:local    # terminal 2: deploy and write deployments/local.json
//
// `npx hardhat run scripts/deploy.ts` with no --network also works, against a
// throwaway in-process chain (useful as a smoke test). For Sepolia see
// scripts/deploy-sepolia.ts.

import { network } from "hardhat";
import { parseUnits, sha256, toUtf8Bytes } from "ethers";
import { mkdir, writeFile, rename } from "node:fs/promises";

const LOCAL_CHAIN_ID = 31337n;
const DAY = 86_400n;
const usd = (amount: string) => parseUnits(amount, 6);

const connection = await network.create();
const { ethers } = connection;
const { chainId } = await ethers.provider.getNetwork();
if (chainId !== LOCAL_CHAIN_ID) {
  throw new Error(`This script is for the local chain (31337), got ${chainId}. No transactions sent.`);
}

// Hardhat's default funded accounts, one per role.
const [admin, landlord, t1, t2, t3, arbitrator] = await ethers.getSigners();

const usdc = await ethers.deployContract("MockUSDC");
await usdc.waitForDeployment();
const implementation = await ethers.deployContract("LeaseEscrow");
await implementation.waitForDeployment();
const implementationAddress = await implementation.getAddress();
const factory = await ethers.deployContract("LeaseFactory", [await usdc.getAddress(), implementationAddress]);
await factory.waitForDeployment();
const lens = await ethers.deployContract("LeaseLens");
await lens.waitForDeployment();
console.log(`MockUSDC      ${await usdc.getAddress()}`);
console.log(`LeaseEscrow   ${implementationAddress}  (implementation)`);
console.log(`LeaseFactory  ${await factory.getAddress()}  (owner ${admin.address})`);
console.log(`LeaseLens     ${await lens.getAddress()}`);

// Test funds for the tenants to pay their shares from.
for (const tenant of [t1, t2, t3]) {
  await (await usdc.faucet(tenant.address, usd("1000"))).wait();
}

// Sample lease: $1,500 rent, $1,500 deposit split 600 / 450 / 450.
const now = BigInt((await ethers.provider.getBlock("latest"))!.timestamp);
const params = {
  monthlyRent: usd("1500"),
  depositTotal: usd("1500"),
  tenants: [t1.address, t2.address, t3.address],
  shares: [usd("600"), usd("450"), usd("450")],
  arbitrator: arbitrator.address,
  fundingDeadline: now + 7n * DAY,
  leaseEnd: now + 365n * DAY,
  moveInReportHash: sha256(toUtf8Bytes("sample move-in report")),
  moveInReportURI: "",
};
const { leaseId, lease: leaseAddress } = await factory.connect(landlord).createLease.staticCall(params);
const createReceipt = await (await factory.connect(landlord).createLease(params)).wait();
const lease = await ethers.getContractAt("LeaseEscrow", leaseAddress);
console.log(`Sample lease  ${leaseAddress}  (id ${leaseId}, ${createReceipt!.gasUsed} gas to create)`);

// Each tenant approves the lease for their share, then pays it (US-06). The
// last payment activates the lease (US-08).
for (const [i, tenant] of [t1, t2, t3].entries()) {
  await (await usdc.connect(tenant).approve(leaseAddress, params.shares[i])).wait();
  await (await lease.connect(tenant).fund()).wait();
}
console.log("Sample lease  funded by all 3 tenants");

// Check the deployment before writing anything.
const terms = await lens.termsFor(leaseAddress, t1.address);
const checks: [string, unknown, unknown][] = [
  ["factory registers the lease", await factory.isLease(leaseAddress), true],
  ["factory clones the implementation", await factory.implementation(), implementationAddress],
  ["sample lease is a 45-byte clone", (await ethers.provider.getCode(leaseAddress)).length, 2 + 45 * 2],
  ["lease is Active", terms.state, 1n],
  ["lease holds the full deposit", await usdc.balanceOf(leaseAddress), usd("1500")],
  ["funded amount", terms.fundedAmount, usd("1500")],
  ["t1 holds 600.00 share tokens", await lease.balanceOf(t1.address), 60_000n],
  ["landlord", terms.landlord, landlord.address],
  ["arbitrator", terms.arbitrator, arbitrator.address],
  ["t1's share", terms.myShare, usd("600")],
  ["deposit total", terms.depositTotal, usd("1500")],
  ["t3's test funds after paying", await usdc.balanceOf(t3.address), usd("550")],
];
const failed = checks.filter(([, actual, expected]) => actual !== expected);
if (failed.length > 0) {
  for (const [name, actual, expected] of failed) console.error(`✗ ${name}: got ${actual}, expected ${expected}`);
  throw new Error("Post-deployment checks failed. deployments/local.json not written.");
}
console.log(`All ${checks.length} post-deployment checks passed.`);

const record = {
  chainId: Number(chainId),
  deployedAt: new Date().toISOString(),
  contracts: {
    MockUSDC: await usdc.getAddress(),
    LeaseEscrow: implementationAddress,
    LeaseFactory: await factory.getAddress(),
    LeaseLens: await lens.getAddress(),
  },
  sampleLease: { leaseId: Number(leaseId), address: leaseAddress },
  accounts: {
    admin: admin.address,
    landlord: landlord.address,
    tenants: [t1.address, t2.address, t3.address],
    arbitrator: arbitrator.address,
  },
};
await mkdir("deployments", { recursive: true });
await writeFile("deployments/local.json.tmp", JSON.stringify(record, null, 2) + "\n");
await rename("deployments/local.json.tmp", "deployments/local.json");
console.log("Wrote deployments/local.json");

await connection.close();
