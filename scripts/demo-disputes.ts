// Dispute demo on the local chain (sprint 5 T7). Deploys its own set of
// contracts, then runs three scenarios:
//
//   A. Move-out deductions (US-23, US-24): Tenant B disputes a line charged to
//      them, Tenant C disputes their part of a line spread across all three.
//      Everyone redeems the undisputed rest at day 14. The arbitrator splits B's
//      dispute; the landlord collects the undisputed deductions after the 7-day
//      dispute window; the arbitrator never decides C's, so after 30 days it is
//      released to C. Prints where every dollar of the deposit went.
//   B. Roommate swap (US-17): Tenant A disputes one of two damage claims. At
//      completion the undisputed claim goes to the landlord, the disputed one is
//      locked in the lease, and the arbitrator splits it.
//   C. Emergency pause: the admin pauses the factory, a new lease is refused,
//      and an existing lease carries on.
//
//   npm run demo:disputes                           # throwaway in-process chain
//   npx hardhat run scripts/demo-disputes.ts --network localhost   # against `npm run node`
//
// The windows are constants, so the script moves the chain's clock forward
// (evm_increaseTime). It refuses any chain but the local one.

import { network } from "hardhat";
import { parseUnits, sha256, toUtf8Bytes, ZeroHash } from "ethers";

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

const [admin, landlord, t1, t2, t3, arbitrator, newcomer, anyone] = await ethers.getSigners();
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
const now = async () => BigInt((await ethers.provider.getBlock("latest"))!.timestamp);
const skipTo = async (timestamp: bigint) => {
  const t = await now();
  if (t < timestamp) await skip(timestamp - t);
};
const coins = (who: any) => usdc.balanceOf(who.address);
const evidence = sha256(toUtf8Bytes("move-out photos and invoices"));
const moveInPhotos = sha256(toUtf8Bytes("move-in photos"));

async function leaseParams() {
  const t = await now();
  return {
    monthlyRent: usd("1200"),
    depositTotal: usd("1000"),
    tenants: tenants.map((x) => x.address),
    shares: [usd("333.34"), usd("333.33"), usd("333.33")],
    arbitrator: arbitrator.address,
    fundingDeadline: t + 7n * DAY,
    leaseEnd: t + 365n * DAY,
    moveInReportHash: moveInPhotos,
    moveInReportURI: "",
  };
}

// A $1,000 deposit split 333.34 / 333.33 / 333.33, funded by all three tenants.
async function activeLease() {
  const params = await leaseParams();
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

// Runs `fn` and returns how much each of `who` received during it.
async function received(who: any[], fn: () => Promise<unknown>) {
  const before = await Promise.all(who.map(coins));
  await fn();
  return Promise.all(who.map(async (w, i) => (await coins(w)) - before[i]));
}

// ---- A. Disputed move-out deductions ----

console.log("A. Move-out: two tenants dispute deductions");
const a = await activeLease();
const people = [...tenants, landlord];
const totals = [0n, 0n, 0n, 0n]; // A, B, C, landlord
const add = (amounts: bigint[]) => amounts.forEach((x, i) => (totals[i] += x));

await send(a.connect(landlord).vacate());
await send(a.connect(landlord).fileDeduction(usd("120.50"), 0b010, "Hole in bedroom B wall", evidence, ""));
await send(a.connect(landlord).fileDeduction(usd("100"), 0b111, "Repaint shared living room", evidence, ""));
console.log("  Landlord filed line 0: $120.50 on Tenant B; line 1: $100.00 spread over all three");

await send(a.connect(t2).disputeDeduction(0, "The hole is in the move-in photos", moveInPhotos, ""));
await send(a.connect(t3).disputeDeduction(1, "Ordinary wear and tear", ZeroHash, ""));
for (const d of await lens.getDisputes(await a.getAddress())) {
  console.log(`  ${names[Number(d.slot)]} disputes their ${fmt(d.amount)} of line ${d.line}: locked for the arbitrator`);
}

await skipTo(await a.deductionsCloseAt());
add(await received(people, async () => {
  for (const tenant of tenants) await send(a.connect(tenant).redeem());
}));
console.log(`  Day 14: tenants redeem the undisputed rest: A ${fmt(totals[0])}, B ${fmt(totals[1])}, C ${fmt(totals[2])}`);
await assertRejects(a.connect(landlord).collectDeductions(), "the landlord collecting on day 14");

const ruling = await received(people, () => send(a.connect(arbitrator).resolveDispute(0, usd("80.50"), usd("40"))));
add(ruling);
console.log(`  Arbitrator splits B's dispute: ${fmt(ruling[1])} back to B, ${fmt(ruling[3])} to the landlord`);

await skipTo(await a.disputesCloseAt());
const collected = await received(people, () => send(a.connect(landlord).collectDeductions()));
add(collected);
console.log(`  Day 21: landlord collects the undisputed deductions, ${fmt(collected[3])}`);
await assertRejects(a.connect(t1).disputeDeduction(1, "Too late", ZeroHash, ""), "a dispute after day 21");

const deadline = (await a.disputes(1)).openedAt + (await a.ARBITRATION_WINDOW());
await assertRejects(a.connect(anyone).releaseDispute(1), "releasing C's dispute before 30 days");
await skipTo(deadline);
const released = await received(people, () => send(a.connect(anyone).releaseDispute(1)));
add(released);
console.log(`  Day 30 after C's dispute, no ruling: ${fmt(released[2])} released to C`);
await assertRejects(a.connect(arbitrator).resolveDispute(1, 0n, usd("33.33")), "a ruling after the timeout");

console.log("  Where the $1,000.00 went:");
for (const [i, name] of [...names, "Landlord"].entries()) console.log(`    ${name.padEnd(9)} ${fmt(totals[i])}`);
console.log(`  Lease state ${stateName(await a.state())}`);

// ---- B. Disputed swap claim ----

console.log("\nB. Roommate swap: the leaver disputes one claim");
const b = await activeLease();
await send(b.connect(t1).requestSwap(newcomer.address, usd("333.34")));
await send(b.connect(landlord).approveSwap(0));
await send(b.connect(landlord).fileSwapClaim(0, usd("80"), "Scratched floor", evidence, ""));
await send(b.connect(landlord).fileSwapClaim(0, usd("20"), "Lost key", evidence, ""));
await send(b.connect(t1).disputeSwapClaims(0, usd("80"), "The scratch is in the move-in photos", moveInPhotos, ""));
await send(b.connect(landlord).closeClaims(0));
console.log("  Claims: $80.00 scratched floor (disputed), $20.00 lost key");

await send(usdc.faucet(newcomer.address, usd("333.34")));
await send(usdc.connect(newcomer).approve(await b.getAddress(), usd("333.34")));
const atSwap = await received([t1, landlord], () => send(b.connect(newcomer).completeSwap(0)));
console.log(`  Swap completes: Tenant A gets ${fmt(atSwap[0])}, landlord ${fmt(atSwap[1])}, ${fmt(await b.disputesLocked())} locked`);
const swapRuling = await received([t1, landlord], () => send(b.connect(arbitrator).resolveDispute(0, usd("50"), usd("30"))));
console.log(`  Arbitrator splits it: ${fmt(swapRuling[0])} to Tenant A (no longer a tenant), ${fmt(swapRuling[1])} to the landlord`);

// ---- C. Emergency pause ----

console.log("\nC. Emergency pause");
await send(factory.connect(admin).pause());
await assertRejects(factory.connect(landlord).createLease(await leaseParams()), "a new lease while paused");
await send(b.connect(landlord).vacate());
console.log(`  The existing lease still works: vacated, state ${stateName(await b.state())}`);
await send(factory.connect(admin).unpause());
await activeLease();
console.log(`  Unpaused: new leases can be created again (${await factory.leaseCount()} so far)`);

// ---- Checks ----

const checks: [string, unknown, unknown][] = [
  ["A: Tenant A got 333.34 − 33.33", totals[0], usd("300.01")],
  ["A: Tenant B got 179.50 + 80.50 from the ruling", totals[1], usd("260")],
  ["A: Tenant C got 300.00 + 33.33 released", totals[2], usd("333.33")],
  ["A: landlord got 40 from the ruling + 66.66 undisputed", totals[3], usd("106.66")],
  ["A: every cent paid out", totals.reduce((x, y) => x + y, 0n), usd("1000")],
  ["A: lease settled and empty", [await a.state(), await usdc.balanceOf(await a.getAddress())].join(), [3n, 0n].join()],
  ["B: leaver paid price − both claims at the swap", atSwap[0], usd("233.34")],
  ["B: landlord paid the undisputed claim at the swap", atSwap[1], usd("20")],
  ["B: ruling paid both sides", swapRuling.join(), [usd("50"), usd("30")].join()],
  ["B: lease back to the deposit after the ruling", await b.fundedAmount(), usd("1000")],
  ["C: factory unpaused", await factory.paused(), false],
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
