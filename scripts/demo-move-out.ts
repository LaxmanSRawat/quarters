// Move-out demo on the local chain (sprint 4 T6). Deploys its own set of
// contracts, then runs two leases from move-out to settlement:
//
//   A. The landlord files two itemized deductions (one tenant, then one spread
//      across all three by share), the 14-day window runs out, every tenant
//      redeems, and the landlord collects once the tenants' 7-day dispute window
//      has passed (sprint 5). Prints each tenant's itemized statement.
//   B. The landlord files nothing within 14 days, so every tenant redeems 100%
//      (US-21): the NY GOL § 7-108 forfeiture rule.
//
//   npm run demo:move-out                           # throwaway in-process chain
//   npx hardhat run scripts/demo-move-out.ts --network localhost   # against `npm run node`
//
// The 14-day window is a constant, so the script moves the chain's clock
// forward (evm_increaseTime). It refuses any chain but the local one.

import { network } from "hardhat";
import { parseUnits, sha256, toUtf8Bytes } from "ethers";

const LOCAL_CHAIN_ID = 31337n;
const DAY = 86_400n;
const usd = (amount: string) => parseUnits(amount, 6);
const fmt = (amount: bigint) => {
  const cents = amount / 10_000n;
  return `$${cents / 100n}.${(cents % 100n).toString().padStart(2, "0")}`;
};

const connection = await network.create();
const { ethers } = connection;
const { chainId } = await ethers.provider.getNetwork();
if (chainId !== LOCAL_CHAIN_ID) {
  throw new Error(`This demo moves the chain's clock, so it runs only on the local chain (31337), got ${chainId}.`);
}

const [, landlord, t1, t2, t3, arbitrator] = await ethers.getSigners();
const tenants = [t1, t2, t3];
const names = ["Tenant A", "Tenant B", "Tenant C"];

const usdc = await ethers.deployContract("MockUSDC");
const implementation = await ethers.deployContract("LeaseEscrow");
const factory = await ethers.deployContract("LeaseFactory", [await usdc.getAddress(), await implementation.getAddress()]);
const lens = await ethers.deployContract("LeaseLens");

const send = async (tx: Promise<any>) => (await tx).wait();
const skip = async (seconds: bigint) => {
  await ethers.provider.send("evm_increaseTime", [Number(seconds)]);
  await ethers.provider.send("evm_mine", []);
};

// A $1,000 deposit split 333.34 / 333.33 / 333.33, funded by all three tenants.
async function activeLease() {
  const now = BigInt((await ethers.provider.getBlock("latest"))!.timestamp);
  const params = {
    monthlyRent: usd("1200"),
    depositTotal: usd("1000"),
    tenants: tenants.map((t) => t.address),
    shares: [usd("333.34"), usd("333.33"), usd("333.33")],
    arbitrator: arbitrator.address,
    fundingDeadline: now + 7n * DAY,
    leaseEnd: now + 365n * DAY,
    moveInReportHash: sha256(toUtf8Bytes("move-in photos")),
    moveInReportURI: "",
  };
  const { lease: address } = await factory.connect(landlord).createLease.staticCall(params);
  await send(factory.connect(landlord).createLease(params));
  const lease = await ethers.getContractAt("LeaseEscrow", address);
  for (const [i, tenant] of tenants.entries()) {
    await send(usdc.faucet(tenant.address, params.shares[i]));
    await send(usdc.connect(tenant).approve(address, params.shares[i]));
    await send(lease.connect(tenant).fund());
  }
  return lease;
}

// Every tenant redeems, then the landlord collects if anything is owed, after the
// tenants' dispute window (sprint 5). Returns what each tenant was paid.
async function payOut(lease: any) {
  const paid: bigint[] = [];
  for (const tenant of tenants) {
    const before = await usdc.balanceOf(tenant.address);
    if ((await lease.balanceOf(tenant.address)) > 0n) await send(lease.connect(tenant).redeem());
    paid.push((await usdc.balanceOf(tenant.address)) - before);
  }
  const owed = await lease.deductionsOwed();
  if (owed > 0n) {
    const now = BigInt((await ethers.provider.getBlock("latest"))!.timestamp);
    const collectAt = await lease.disputesCloseAt();
    if (now < collectAt) await skip(collectAt - now);
    await send(lease.connect(landlord).collectDeductions());
  }
  return { paid, collected: owed };
}

// Each tenant's itemized statement, from the DeductionFiled and DeductionCharged events.
async function printStatement(lease: any, paid: bigint[]) {
  const filed = await lease.queryFilter(lease.filters.DeductionFiled());
  const descriptions = new Map(filed.map((e: any) => [e.args.id, e.args.description]));
  for (const [i, tenant] of tenants.entries()) {
    const t = await lens.termsFor(await lease.getAddress(), tenant.address);
    console.log(`  ${names[i]}  share ${fmt(t.myShare)}`);
    const charges = await lease.queryFilter(lease.filters.DeductionCharged(null, null, tenant.address));
    for (const c of charges as any[]) {
      console.log(`    − ${fmt(c.args.amount).padEnd(8)} line ${c.args.id}: ${descriptions.get(c.args.id)}`);
    }
    console.log(`    = refunded ${fmt(paid[i])} (deducted ${fmt(t.myDeducted)})`);
  }
}

// ---- A. Deductions within the window ----

console.log("A. Move-out with itemized deductions");
const a = await activeLease();
await send(a.connect(landlord).vacate());
console.log(`  Vacated; deductions accepted until ${new Date(Number(await a.deductionsCloseAt()) * 1000).toISOString()}`);
await skip(3n * DAY);
const evidence = sha256(toUtf8Bytes("move-out photos and invoices"));
await send(a.connect(landlord).fileDeduction(usd("120.50"), 0b010, "Hole in bedroom B wall", evidence, ""));
await send(a.connect(landlord).fileDeduction(usd("100"), 0b111, "Repaint shared living room", evidence, ""));
for (const [id, line] of (await lens.getDeductions(await a.getAddress())).entries()) {
  console.log(`  Line ${id}: filed ${fmt(line.amount)}, charged ${fmt(line.applied)} (slots 0b${line.slots.toString(2).padStart(3, "0")})`);
}
await assertRejects(a.connect(t1).redeem(), "redeem before day 14");
await skip(11n * DAY);
await assertRejects(a.connect(landlord).fileDeduction(usd("10"), 0b001, "Late item", evidence, ""), "a deduction after day 14");
const resultA = await payOut(a);
await printStatement(a, resultA.paid);
console.log(`  Landlord collected ${fmt(resultA.collected)}; lease state ${stateName(await a.state())}`);

// ---- B. The landlord misses the deadline ----

console.log("\nB. The landlord files nothing within 14 days");
const b = await activeLease();
await send(b.connect(landlord).vacate());
await skip(14n * DAY);
await assertRejects(b.connect(landlord).fileDeduction(usd("50"), 0b001, "Too late", evidence, ""), "a deduction on day 14");
const resultB = await payOut(b);
for (const [i, amount] of resultB.paid.entries()) console.log(`  ${names[i]} refunded ${fmt(amount)} (100%)`);
console.log(`  Lease state ${stateName(await b.state())}`);

// ---- Checks ----

const checks: [string, unknown, unknown][] = [
  ["A: Tenant B refunded 333.33 − 120.50 − 33.33", resultA.paid[1], usd("179.50")],
  ["A: Tenant A refunded 333.34 − 33.33", resultA.paid[0], usd("300.01")],
  ["A: landlord collected 120.50 + 99.99", resultA.collected, usd("220.49")],
  ["A: lease settled and empty", await usdc.balanceOf(await a.getAddress()), 0n],
  ["B: every tenant refunded in full", resultB.paid.join(","), [usd("333.34"), usd("333.33"), usd("333.33")].join(",")],
  ["B: lease settled", await b.state(), 3n],
];
const failed = checks.filter(([, actual, expected]) => actual !== expected);
for (const [name, actual, expected] of failed) console.error(`✗ ${name}: got ${actual}, expected ${expected}`);
if (failed.length > 0) throw new Error("Demo checks failed.");
console.log(`\nAll ${checks.length} demo checks passed.`);

await connection.close();

async function assertRejects(tx: Promise<unknown>, what: string) {
  try {
    await tx;
  } catch (e) {
    const reason = e instanceof Error ? (e.message.match(/reverted with custom error '([^']+)'/)?.[1] ?? "reverted") : "reverted";
    console.log(`  (${what} is refused: ${reason})`);
    return;
  }
  throw new Error(`Expected ${what} to be refused.`);
}

function stateName(state: bigint) {
  return ["Funding", "Active", "Vacated", "Settled", "Cancelled"][Number(state)];
}
