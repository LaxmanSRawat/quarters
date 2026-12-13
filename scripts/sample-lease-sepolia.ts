// Sepolia sample lease (sprint 3 T7). Run after deploy-sepolia.ts.
//
//   TENANTS=0x..,0x.. npm run sample:sepolia                 # top up the tenants only
//   TENANTS=0x..,0x.. ARBITRATOR=0x.. npm run sample:sepolia # top up, then create the lease
//
// 1. Tops up each tenant's MetaMask wallet to TENANT_ETH Sepolia ETH (for gas)
//    and TENANT_USDC MockUSDC (their share, plus room to play the incoming
//    tenant in a swap). Only the shortfall is sent, so a rerun pays nobody twice.
// 2. With ARBITRATOR set, creates a $1,500 lease with the deployer as landlord
//    and the deposit split between the tenants, and records it in
//    deployments/sepolia.json. The tenants then approve and pay their shares
//    from MetaMask. A second run doesn't create another lease unless NEW_LEASE=1.
//
// Leases are EIP-1167 clones; Etherscan shows them as proxies of the verified
// LeaseEscrow implementation, so there is nothing to verify here.

import hre from "hardhat";
import { formatEther, getAddress, parseEther, parseUnits, sha256, toUtf8Bytes } from "ethers";
import { readFile, writeFile, rename } from "node:fs/promises";
import { cloneRuntimeCode } from "../test-helpers/deploy.js";

const SEPOLIA_CHAIN_ID = 11155111n;
const RECORD = "deployments/sepolia.json";
const TENANT_ETH = parseEther("0.02");
const TENANT_USDC = parseUnits("2000", 6);
const RENT = parseUnits("1500", 6);
const DEPOSIT = parseUnits("1500", 6);
const CENT = 10_000n;
const DAY = 86_400n;
const CONFIRMATIONS = 2;

// ---- Preflight: nothing is sent until all of these pass. ----

const record = JSON.parse(await readFile(RECORD, "utf8"));
if (!record.contracts?.LeaseEscrow || !record.contracts?.LeaseLens) {
  throw new Error(
    `${RECORD} is from before sprint 4 (no LeaseLens). Deploy the new set with REDEPLOY=1 npm run deploy:sepolia first. No transactions sent.`,
  );
}
const parse = (value: string, what: string) => {
  try {
    return getAddress(value.trim());
  } catch {
    throw new Error(`${what} is not a valid address: ${value}. No transactions sent.`);
  }
};
const tenants = (process.env.TENANTS ?? "").split(",").filter((a) => a.trim()).map((a) => parse(a, "TENANTS entry"));
if (tenants.length < 1 || tenants.length > 5) throw new Error("Set TENANTS to 1–5 comma-separated addresses. No transactions sent.");
const arbitrator = process.env.ARBITRATOR ? parse(process.env.ARBITRATOR, "ARBITRATOR") : undefined;

const connection = await hre.network.create();
const { ethers } = connection;
const { chainId } = await ethers.provider.getNetwork();
if (chainId !== SEPOLIA_CHAIN_ID) {
  throw new Error(`Expected Sepolia (11155111), got chain ${chainId}. Run with --network sepolia. No transactions sent.`);
}
const [landlord] = await ethers.getSigners();
const roles = [landlord.address, ...tenants, ...(arbitrator ? [arbitrator] : [])];
if (new Set(roles).size !== roles.length) {
  throw new Error("The landlord (deployer), the tenants and the arbitrator must all be different. No transactions sent.");
}

const usdc = await ethers.getContractAt("MockUSDC", record.contracts.MockUSDC);
const factory = await ethers.getContractAt("LeaseFactory", record.contracts.LeaseFactory);
console.log(`Landlord  ${landlord.address} (deployer), ${formatEther(await ethers.provider.getBalance(landlord.address))} ETH`);

// ---- 1. Top up the tenants ----

for (const tenant of tenants) {
  const eth = await ethers.provider.getBalance(tenant);
  if (eth < TENANT_ETH) {
    const tx = await landlord.sendTransaction({ to: tenant, value: TENANT_ETH - eth });
    await tx.wait(CONFIRMATIONS);
    console.log(`${tenant}  +${formatEther(TENANT_ETH - eth)} ETH  (tx ${tx.hash})`);
  }
  const coins = await usdc.balanceOf(tenant);
  if (coins < TENANT_USDC) {
    const tx = await usdc.faucet(tenant, TENANT_USDC - coins);
    await tx.wait(CONFIRMATIONS);
    console.log(`${tenant}  +${(TENANT_USDC - coins) / 1_000_000n} MockUSDC  (tx ${tx.hash})`);
  }
  const [ethNow, coinsNow] = await Promise.all([ethers.provider.getBalance(tenant), usdc.balanceOf(tenant)]);
  if (ethNow < TENANT_ETH || coinsNow < TENANT_USDC) throw new Error(`${tenant} was not topped up. Stopping.`);
  console.log(`Tenant    ${tenant}  ${formatEther(ethNow)} ETH, ${coinsNow / 1_000_000n} MockUSDC`);
}

// ---- 2. Create the sample lease ----

if (!arbitrator) {
  console.log("No ARBITRATOR set: tenants topped up, no lease created.");
} else if (record.sampleLease && process.env.NEW_LEASE !== "1") {
  console.log(`A sample lease is already recorded (${record.sampleLease.address}). Set NEW_LEASE=1 to create another.`);
} else {
  // Split the deposit in whole cents; the first tenant takes any leftover cent.
  const each = DEPOSIT / CENT / BigInt(tenants.length);
  const shares = tenants.map(() => each * CENT);
  shares[0] += DEPOSIT - each * CENT * BigInt(tenants.length);

  const now = BigInt((await ethers.provider.getBlock("latest"))!.timestamp);
  const params = {
    monthlyRent: RENT,
    depositTotal: DEPOSIT,
    tenants,
    shares,
    arbitrator,
    fundingDeadline: now + 14n * DAY,
    leaseEnd: now + 365n * DAY,
    moveInReportHash: sha256(toUtf8Bytes("sample move-in report")),
    moveInReportURI: "",
  };
  const tx = await factory.createLease(params);
  const receipt = await tx.wait(CONFIRMATIONS);
  const created = receipt!.logs
    .map((log) => factory.interface.parseLog(log))
    .find((e) => e?.name === "LeaseCreated");
  if (!created) throw new Error(`No LeaseCreated event in ${tx.hash}.`);
  const { leaseId, lease: leaseAddress } = created.args;
  console.log(`Sample lease  ${leaseAddress}  (id ${leaseId}, ${receipt!.gasUsed} gas, tx ${tx.hash})`);

  const lease = await ethers.getContractAt("LeaseEscrow", leaseAddress);
  const lens = await ethers.getContractAt("LeaseLens", record.contracts.LeaseLens);
  const [onChainTenants] = await lens.getTenants(leaseAddress);
  const checks: [string, unknown, unknown][] = [
    ["factory registers the lease", await factory.isLease(leaseAddress), true],
    ["lease is a clone of the implementation", await ethers.provider.getCode(leaseAddress), cloneRuntimeCode(record.contracts.LeaseEscrow)],
    ["lease is in Funding", await lease.state(), 0n],
    ["landlord is the deployer", await lease.landlord(), landlord.address],
    ["arbitrator", await lease.arbitrator(), arbitrator],
    ["tenants", onChainTenants.join(","), tenants.join(",")],
    ["deposit total", await lease.depositTotal(), DEPOSIT],
    ["no disputes yet", await lease.disputeCount(), 0n],
  ];
  const failed = checks.filter(([, actual, expected]) => actual !== expected);
  for (const [name, actual, expected] of failed) console.error(`✗ ${name}: got ${actual}, expected ${expected}`);

  // Record it even if a check failed, so the address isn't lost.
  record.sampleLease = {
    leaseId: Number(leaseId),
    address: leaseAddress,
    createdAt: new Date().toISOString(),
    tenants,
    shares: shares.map(String),
    arbitrator,
  };
  await writeFile(`${RECORD}.tmp`, JSON.stringify(record, null, 2) + "\n");
  await rename(`${RECORD}.tmp`, RECORD);
  console.log(`Wrote ${RECORD}`);
  if (failed.length > 0) throw new Error("Post-creation checks failed (see above).");
  console.log(`All ${checks.length} post-creation checks passed.`);
  console.log(`Etherscan: https://sepolia.etherscan.io/address/${leaseAddress}`);
  console.log(`Each tenant: approve the lease on MockUSDC for their share, then call fund().`);
}

await connection.close();
