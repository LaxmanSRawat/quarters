import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { network } from "hardhat";
import { deployFactory, deployClone } from "../test-helpers/deploy.js";
import { parseUnits, ZeroHash, sha256, toUtf8Bytes } from "ethers";

// Sprint 5: disputes.
// T2: a tenant disputes their part of one move-out deduction line, until 7 days after the
//     deduction window; that part is locked and the landlord collects only the rest (US-23).
// T3: the arbitrator splits a locked amount between the landlord and the tenant (US-24).
// T4: a departing tenant disputes part of the swap's damage claims; that part is locked
//     when the swap completes, and the rest pays out as before (US-17).
// T5: if the arbitrator doesn't decide within 30 days, anyone releases it to the tenant.
// T6: LeaseLens shows the disputes.

const usd = (amount: string) => parseUnits(amount, 6);
const DAY = 86_400n;
const CENT = 10_000n;
const VACATED = 2n;
const SETTLED = 3n;
const DEDUCTION = 0n, SWAP_CLAIMS = 1n; // DisputeKind
const OPEN = 0n, RESOLVED = 1n, TIMED_OUT = 2n; // DisputeStatus
const DISPUTE_WINDOW = 7n * DAY;
const ARBITRATION_WINDOW = 30n * DAY;
const GAS = { gasLimit: 500_000 }; // a fixed limit skips estimation, so a revert is mined at the set time
const SLOT0 = 0b001, SLOT1 = 0b010, SLOT2 = 0b100, ALL = 0b111;

describe("Disputes (US-17, US-23, US-24)", () => {
  let connection: Awaited<ReturnType<typeof network.create>>;
  let ethers: typeof connection.ethers;
  let lens: any;
  let landlord: any, t1: any, t2: any, t3: any, arbitrator: any, stranger: any, newcomer: any;
  let usdc: any, factory: any;
  const evidence = sha256(toUtf8Bytes("photos.zip"));
  const tenantEvidence = sha256(toUtf8Bytes("move-in-photos.zip"));

  before(async () => {
    connection = await network.create();
    ethers = connection.ethers;
    lens = await ethers.deployContract("LeaseLens");
    [, landlord, t1, t2, t3, arbitrator, stranger, newcomer] = await ethers.getSigners();
    usdc = await ethers.deployContract("MockUSDC");
    factory = await deployFactory(ethers, await usdc.getAddress());
  });

  after(async () => {
    await connection.close();
  });

  // A funded, Active lease of $1,500 split 600 / 450 / 450 between t1, t2, t3.
  async function activeLease(shares = ["600", "450", "450"]) {
    const now = BigInt((await ethers.provider.getBlock("latest"))!.timestamp);
    const amounts = shares.map(usd);
    const params = {
      monthlyRent: usd("1500"),
      depositTotal: amounts.reduce((a, b) => a + b, 0n),
      tenants: [t1.address, t2.address, t3.address],
      shares: amounts,
      arbitrator: arbitrator.address,
      fundingDeadline: now + 7n * DAY,
      leaseEnd: now + 365n * DAY,
      moveInReportHash: ZeroHash,
      moveInReportURI: "",
    };
    const { lease: address } = await factory.connect(landlord).createLease.staticCall(params);
    await (await factory.connect(landlord).createLease(params)).wait();
    const lease = await ethers.getContractAt("LeaseEscrow", address);
    for (const tenant of [t1, t2, t3]) {
      const share = await lease.shareOf(tenant.address);
      await (await usdc.faucet(tenant.address, share)).wait();
      await (await usdc.connect(tenant).approve(address, share)).wait();
      await (await lease.connect(tenant).fund()).wait();
    }
    return lease;
  }

  async function vacatedLease(shares?: string[]) {
    const lease = await activeLease(shares);
    await (await lease.connect(landlord).vacate()).wait();
    return lease;
  }

  // Coins held == fundedAmount == tokens × CENT + deductions owed + amounts in open disputes.
  async function assertInvariant(lease: any) {
    const held = await usdc.balanceOf(await lease.getAddress());
    const funded = await lease.fundedAmount();
    assert.equal(held, funded, "coins held == fundedAmount");
    assert.equal(
      (await lease.totalSupply()) * CENT + (await lease.deductionsOwed()) + (await lease.disputesLocked()),
      funded,
      "tokens × CENT + deductionsOwed + disputesLocked == fundedAmount",
    );
  }

  const deduct = async (lease: any, amount: bigint, slots: number) =>
    (await lease.connect(landlord).fileDeduction(amount, slots, "Wall repair", evidence, "ipfs://invoice")).wait();
  const dispute = async (lease: any, tenant: any, line: number, reason = "It was like that at move-in") =>
    (await lease.connect(tenant).disputeDeduction(line, reason, tenantEvidence, "ipfs://move-in")).wait();
  const coins = (who: any) => usdc.balanceOf(who.address);
  const nextBlockAt = (timestamp: bigint) => ethers.provider.send("evm_setNextBlockTimestamp", [Number(timestamp)]);
  const mineAt = async (timestamp: bigint) => {
    await nextBlockAt(timestamp);
    await ethers.provider.send("evm_mine", []);
  };
  const blockTime = async (receipt: any) => BigInt((await ethers.provider.getBlock(receipt.blockNumber))!.timestamp);

  function eventsNamed(contract: any, receipt: any, name: string) {
    return receipt.logs
      .map((l: any) => {
        try {
          return contract.interface.parseLog(l);
        } catch {
          return null;
        }
      })
      .filter((e: any) => e?.name === name)
      .map((e: any) => e.args);
  }

  async function redeemAll(lease: any, tenants = [t1, t2, t3]) {
    for (const tenant of tenants) {
      if ((await lease.balanceOf(tenant.address)) > 0n) await (await lease.connect(tenant).redeem()).wait();
    }
  }

  // ───────── T2, US-23: dispute a deduction ─────────

  describe("US-23: dispute a deduction", () => {
    it("a tenant disputes their part of a line: it moves from deductionsOwed to disputesLocked", async () => {
      const lease = await vacatedLease();
      await deduct(lease, usd("120.50"), SLOT1);
      await assertInvariant(lease);

      assert.equal(await lease.connect(t2).disputeDeduction.staticCall(0, "x", ZeroHash, ""), 0n);
      const receipt = await dispute(lease, t2, 0);
      const [ev] = eventsNamed(lease, receipt, "DeductionDisputed");
      assert.deepEqual(
        [ev.id, ev.line, ev.slot, ev.tenant, ev.amount, ev.reason, ev.evidenceHash, ev.evidenceURI],
        [0n, 0n, 1n, t2.address, usd("120.50"), "It was like that at move-in", tenantEvidence, "ipfs://move-in"],
      );
      assert.equal(await lease.deductionsOwed(), 0n);
      assert.equal(await lease.disputesLocked(), usd("120.50"));
      assert.equal(await lease.disputedSlots(0), BigInt(SLOT1));
      assert.equal(await lease.disputeCount(), 1n);

      const d = await lease.disputes(0);
      assert.deepEqual(
        [d.tenant, d.openedAt, d.slot, d.kind, d.status, d.amount, d.toTenant, d.line],
        [t2.address, await blockTime(receipt), 1n, DEDUCTION, OPEN, usd("120.50"), 0n, 0n],
      );
      await assertInvariant(lease);
    });

    it("on a spread line each tenant locks only their own part; the rest stays collectable", async () => {
      const lease = await vacatedLease(["333.34", "333.33", "333.33"]);
      await deduct(lease, usd("100"), ALL); // 33.33 each, 99.99 applied
      await dispute(lease, t1, 0);
      assert.equal((await lease.disputes(0)).amount, usd("33.33"));
      assert.equal(await lease.deductionsOwed(), usd("66.66"));

      await assert.rejects(dispute(lease, t1, 0), /AlreadyDisputed/);
      await dispute(lease, t3, 0);
      assert.equal(await lease.disputedSlots(0), BigInt(SLOT0 | SLOT2));
      assert.equal(await lease.deductionsOwed(), usd("33.33"));
      assert.equal(await lease.disputesLocked(), usd("66.66"));
      await assertInvariant(lease);
    });

    it("a line over two slots splits by those two shares; each dispute locks that slot's part", async () => {
      const lease = await vacatedLease();
      await deduct(lease, usd("105"), SLOT0 | SLOT1); // 60 / 45
      await dispute(lease, t2, 0);
      assert.equal((await lease.disputes(0)).amount, usd("45"));
      await assert.rejects(dispute(lease, t3, 0), /NothingToDispute/); // t3 isn't named
    });

    it("the disputing tenant still redeems their share minus their deductions", async () => {
      const lease = await vacatedLease();
      await deduct(lease, usd("120.50"), SLOT1);
      const tokensBefore = await lease.balanceOf(t2.address);
      await dispute(lease, t2, 0);
      assert.equal(await lease.balanceOf(t2.address), tokensBefore);

      await (await lease.connect(landlord).closeDeductions()).wait();
      const before = await coins(t2);
      await (await lease.connect(t2).redeem()).wait();
      assert.equal((await coins(t2)) - before, usd("329.50"));
      await assertInvariant(lease);
    });

    it("an unnamed slot, an unknown line, a part rounded to 0, a non-tenant and an empty reason revert", async () => {
      const lease = await vacatedLease();
      await deduct(lease, usd("50"), SLOT0);
      await deduct(lease, usd("0.02"), SLOT0 | SLOT1); // 0.01 to t1; t2's part rounds to 0
      await assert.rejects(dispute(lease, t2, 0), /NothingToDispute/);
      await assert.rejects(dispute(lease, t1, 2), /NothingToDispute/);
      await assert.rejects(dispute(lease, t2, 1), /NothingToDispute/);
      for (const who of [landlord, arbitrator, stranger]) {
        await assert.rejects(dispute(lease, who, 0), /NotTenant/);
      }
      await assert.rejects(dispute(lease, t1, 0, ""), /EmptyDescription/);

      // Evidence is optional for the tenant.
      await (await lease.connect(t1).disputeDeduction(0, "Normal wear and tear", ZeroHash, "")).wait();
      assert.equal(await lease.disputeCount(), 1n);
    });

    it("disputes are open until 7 days after the deduction window closes", async () => {
      const lease = await vacatedLease();
      await deduct(lease, usd("50"), SLOT0);
      await deduct(lease, usd("50"), SLOT1);
      const closeAt = await lease.disputesCloseAt();
      assert.equal(closeAt, (await lease.deductionsCloseAt()) + DISPUTE_WINDOW);

      await nextBlockAt(closeAt - 1n);
      const ok = await (await lease.connect(t1).disputeDeduction(0, "No", ZeroHash, "", GAS)).wait();
      assert.equal(await blockTime(ok), closeAt - 1n);
      await nextBlockAt(closeAt);
      await assert.rejects(lease.connect(t2).disputeDeduction(1, "No", ZeroHash, "", GAS), /DisputeWindowClosed/);
    });

    it("an early close of the deduction window brings the dispute window forward with it", async () => {
      const lease = await vacatedLease();
      await deduct(lease, usd("50"), SLOT0);
      const receipt = await (await lease.connect(landlord).closeDeductions()).wait();
      assert.equal(await lease.disputesCloseAt(), (await blockTime(receipt)) + DISPUTE_WINDOW);
    });

    it("only a vacated lease takes disputes", async () => {
      const lease = await activeLease();
      await assert.rejects(dispute(lease, t1, 0), /WrongState/);
      assert.equal(await lease.disputesCloseAt(), 0n);
    });

    it("the landlord collects only the undisputed deductions, after the dispute window", async () => {
      const lease = await vacatedLease(["333.34", "333.33", "333.33"]);
      await deduct(lease, usd("100"), ALL);
      await deduct(lease, usd("50"), SLOT1);
      await dispute(lease, t2, 0); // 33.33 locked
      await mineAt(await lease.disputesCloseAt());

      const before = await coins(landlord);
      await (await lease.connect(landlord).collectDeductions()).wait();
      assert.equal((await coins(landlord)) - before, usd("116.66")); // 66.66 + 50
      await redeemAll(lease);
      await assertInvariant(lease);
      assert.equal(await lease.state(), VACATED, "the disputed 33.33 is still in the lease");
      assert.equal(await usdc.balanceOf(await lease.getAddress()), usd("33.33"));
    });
  });

  // ───────── T3, US-24: the arbitrator's ruling ─────────

  describe("US-24: the arbitrator splits a dispute", () => {
    // A vacated lease with t2's part of a $120.50 line locked as dispute 0.
    async function disputedLease() {
      const lease = await vacatedLease();
      await deduct(lease, usd("120.50"), SLOT1);
      const receipt = await dispute(lease, t2, 0);
      return { lease, openedAt: await blockTime(receipt) };
    }

    it("only the arbitrator can resolve", async () => {
      const { lease } = await disputedLease();
      for (const who of [landlord, t2, t1, stranger]) {
        await assert.rejects(lease.connect(who).resolveDispute(0, usd("60.50"), usd("60")), /NotArbitrator/);
      }
    });

    it("the split must add up to the locked amount, in whole cents", async () => {
      const { lease } = await disputedLease();
      const resolve = (toTenant: bigint, toLandlord: bigint) =>
        lease.connect(arbitrator).resolveDispute(0, toTenant, toLandlord);
      await assert.rejects(resolve(usd("100"), usd("20")), /SplitMismatch/);
      await assert.rejects(resolve(usd("100"), usd("20.51")), /SplitMismatch/);
      await assert.rejects(resolve(usd("60.255"), usd("60.245")), /NotWholeCents/);
      await assert.rejects(lease.connect(arbitrator).resolveDispute(1, 0n, 0n), /DisputeNotOpen/);
    });

    it("a ruling pays each side its part at once and can't be repeated", async () => {
      const { lease } = await disputedLease();
      const fundedBefore = await lease.fundedAmount();
      const [tenantBefore, landlordBefore] = [await coins(t2), await coins(landlord)];

      const receipt = await (await lease.connect(arbitrator).resolveDispute(0, usd("70.50"), usd("50"))).wait();
      const [ev] = eventsNamed(lease, receipt, "DisputeResolved");
      assert.deepEqual([ev.id, ev.tenant, ev.toTenant, ev.toLandlord], [0n, t2.address, usd("70.50"), usd("50")]);
      assert.equal((await coins(t2)) - tenantBefore, usd("70.50"));
      assert.equal((await coins(landlord)) - landlordBefore, usd("50"));

      const d = await lease.disputes(0);
      assert.deepEqual([d.status, d.toTenant, d.amount], [RESOLVED, usd("70.50"), usd("120.50")]);
      assert.equal(await lease.disputesLocked(), 0n);
      assert.equal(await lease.fundedAmount(), fundedBefore - usd("120.50"));
      await assertInvariant(lease);

      await assert.rejects(lease.connect(arbitrator).resolveDispute(0, usd("70.50"), usd("50")), /DisputeNotOpen/);
      await assert.rejects(lease.connect(stranger).releaseDispute(0), /DisputeNotOpen/);
    });

    it("the whole amount can go to either side", async () => {
      const lease = await vacatedLease();
      await deduct(lease, usd("40"), SLOT0);
      await deduct(lease, usd("30"), SLOT1);
      await dispute(lease, t1, 0);
      await dispute(lease, t2, 1);

      const before = [await coins(t1), await coins(t2), await coins(landlord)];
      await (await lease.connect(arbitrator).resolveDispute(0, usd("40"), 0n)).wait();
      await (await lease.connect(arbitrator).resolveDispute(1, 0n, usd("30"))).wait();
      assert.equal((await coins(t1)) - before[0], usd("40"));
      assert.equal((await coins(t2)) - before[1], 0n);
      assert.equal((await coins(landlord)) - before[2], usd("30"));
      await assertInvariant(lease);
    });

    it("an open dispute keeps the lease from settling; the ruling that empties it settles it", async () => {
      const { lease } = await disputedLease();
      await mineAt(await lease.disputesCloseAt());
      await redeemAll(lease);
      await assert.rejects(lease.connect(landlord).collectDeductions(), /NothingToCollect/);
      assert.equal(await lease.state(), VACATED);

      const receipt = await (await lease.connect(arbitrator).resolveDispute(0, usd("20.50"), usd("100"))).wait();
      assert.equal(eventsNamed(lease, receipt, "LeaseSettled").length, 1);
      assert.equal(await lease.state(), SETTLED);
      assert.equal(await usdc.balanceOf(await lease.getAddress()), 0n);
      assert.equal(await lease.fundedAmount(), 0n);
    });

    it("the arbitrator decides within 30 days of the lock: one second before works, at 30 days it reverts", async () => {
      const a = await disputedLease();
      await nextBlockAt(a.openedAt + ARBITRATION_WINDOW);
      await assert.rejects(
        a.lease.connect(arbitrator).resolveDispute(0, usd("120.50"), 0n, GAS),
        /ArbitrationClosed/,
      );

      const b = await disputedLease();
      await nextBlockAt(b.openedAt + ARBITRATION_WINDOW - 1n);
      await (await b.lease.connect(arbitrator).resolveDispute(0, usd("120.50"), 0n, GAS)).wait();
      assert.equal((await b.lease.disputes(0)).status, RESOLVED);
    });
  });

  // ───────── T4, US-17: dispute swap-time claims ─────────

  describe("US-17: dispute swap claims", () => {
    // t1 hands slot 0 to the newcomer for $650; the landlord claims $100 + $50.
    async function claimedSwap() {
      const lease = await activeLease();
      await (await lease.connect(t1).requestSwap(newcomer.address, usd("650"))).wait();
      await (await lease.connect(landlord).approveSwap(0)).wait();
      await (await lease.connect(landlord).fileSwapClaim(0, usd("100"), "Scratched floor", evidence, "")).wait();
      await (await lease.connect(landlord).fileSwapClaim(0, usd("50"), "Broken blind", evidence, "")).wait();
      return lease;
    }

    async function complete(lease: any) {
      await (await usdc.faucet(newcomer.address, usd("650"))).wait();
      await (await usdc.connect(newcomer).approve(await lease.getAddress(), usd("650"))).wait();
      return (await lease.connect(newcomer).completeSwap(0)).wait();
    }

    it("the leaver disputes part of the claims; at completion that part is locked and the rest pays out", async () => {
      const lease = await claimedSwap();
      const receipt = await (
        await lease.connect(t1).disputeSwapClaims(0, usd("100"), "The scratch is in the move-in report", tenantEvidence, "ipfs://m")
      ).wait();
      const [ev] = eventsNamed(lease, receipt, "SwapClaimsDisputed");
      assert.deepEqual(
        [ev.slot, ev.amount, ev.reason, ev.evidenceHash, ev.evidenceURI],
        [0n, usd("100"), "The scratch is in the move-in report", tenantEvidence, "ipfs://m"],
      );
      assert.equal((await lease.swapOf(0)).disputed, usd("100"));

      await (await lease.connect(landlord).closeClaims(0)).wait();
      const [leaver, owner, held] = [await coins(t1), await coins(landlord), await usdc.balanceOf(await lease.getAddress())];
      const done = await complete(lease);
      assert.equal((await coins(t1)) - leaver, usd("500")); // 650 − 150 in claims
      assert.equal((await coins(landlord)) - owner, usd("50")); // the undisputed claim
      assert.equal((await usdc.balanceOf(await lease.getAddress())) - held, usd("100"));

      const [completed] = eventsNamed(lease, done, "SwapCompleted");
      assert.deepEqual([completed.paidToDeparting, completed.paidToLandlord], [usd("500"), usd("50")]);
      const [locked] = eventsNamed(lease, done, "SwapDisputeLocked");
      assert.deepEqual([locked.id, locked.slot, locked.departing, locked.amount], [0n, 0n, t1.address, usd("100")]);
      const d = await lease.disputes(0);
      assert.deepEqual(
        [d.tenant, d.slot, d.kind, d.status, d.amount, d.line],
        [t1.address, 0n, SWAP_CLAIMS, OPEN, usd("100"), 0n],
      );
      assert.equal(await lease.fundedAmount(), usd("1600"));
      assert.equal(await lease.disputesLocked(), usd("100"));
      await assertInvariant(lease);
    });

    it("the ruling pays the leaver, who is no longer a tenant", async () => {
      const lease = await claimedSwap();
      await (await lease.connect(t1).disputeSwapClaims(0, usd("100"), "Was there before", ZeroHash, "")).wait();
      await (await lease.connect(landlord).closeClaims(0)).wait();
      await complete(lease);
      assert.equal(await lease.isTenant(t1.address), false);

      const [leaver, owner] = [await coins(t1), await coins(landlord)];
      await (await lease.connect(arbitrator).resolveDispute(0, usd("40"), usd("60"))).wait();
      assert.equal((await coins(t1)) - leaver, usd("40"));
      assert.equal((await coins(landlord)) - owner, usd("60"));
      assert.equal(await lease.fundedAmount(), usd("1500"));
      await assertInvariant(lease);
    });

    it("too much, zero, non-cent, no reason, the wrong caller or the wrong swap status revert", async () => {
      const lease = await claimedSwap();
      const disputeAs = (who: any, amount: bigint, reason = "No", slot = 0) =>
        lease.connect(who).disputeSwapClaims(slot, amount, reason, ZeroHash, "");
      await assert.rejects(disputeAs(t1, usd("150.01")), /DisputeExceedsClaims/);
      await assert.rejects(disputeAs(t1, 0n), /ZeroAmount/);
      await assert.rejects(disputeAs(t1, usd("10.005")), /NotWholeCents/);
      await assert.rejects(disputeAs(t1, usd("10"), ""), /EmptyDescription/);
      for (const who of [newcomer, t2, landlord, arbitrator]) {
        await assert.rejects(disputeAs(who, usd("10")), /NotTenant/);
      }
      await assert.rejects(disputeAs(t2, usd("10"), "No", 1), /WrongSwapStatus/); // t2 has no swap
      await assert.rejects(disputeAs(t1, usd("10"), "No", 7), /NotTenant/); // no such slot

      await (await disputeAs(t1, usd("150"))).wait(); // all of it is fine
      await (await lease.connect(t3).requestSwap(stranger.address, usd("450"))).wait();
      await assert.rejects(disputeAs(t3, usd("10"), "No", 2), /WrongSwapStatus/); // not approved yet
      await (await lease.connect(landlord).approveSwap(2)).wait();
      await assert.rejects(disputeAs(t3, usd("10"), "No", 2), /DisputeExceedsClaims/); // no claims
    });

    it("a second call replaces the amount; cancelling the swap drops the dispute", async () => {
      const lease = await claimedSwap();
      await (await lease.connect(t1).disputeSwapClaims(0, usd("100"), "No", ZeroHash, "")).wait();
      await (await lease.connect(t1).disputeSwapClaims(0, usd("30"), "Only the blind", ZeroHash, "")).wait();
      assert.equal((await lease.swapOf(0)).disputed, usd("30"));

      await (await lease.connect(t1).cancelSwap(0)).wait();
      assert.equal((await lease.swapOf(0)).disputed, 0n);
      assert.equal(await lease.disputeCount(), 0n);
      await assertInvariant(lease);
    });

    it("without a dispute the swap pays out exactly as before and opens none", async () => {
      const lease = await claimedSwap();
      await (await lease.connect(landlord).closeClaims(0)).wait();
      const owner = await coins(landlord);
      await complete(lease);
      assert.equal((await coins(landlord)) - owner, usd("150"));
      assert.equal(await lease.disputeCount(), 0n);
      assert.equal(await lease.fundedAmount(), usd("1500"));
    });

    it("a swap dispute left open through move-out keeps the lease from settling", async () => {
      const lease = await claimedSwap();
      await (await lease.connect(t1).disputeSwapClaims(0, usd("100"), "No", ZeroHash, "")).wait();
      await (await lease.connect(landlord).closeClaims(0)).wait();
      await complete(lease);

      await (await lease.connect(landlord).vacate()).wait();
      await (await lease.connect(landlord).closeDeductions()).wait();
      await redeemAll(lease, [newcomer, t2, t3]);
      assert.equal(await lease.state(), VACATED);
      assert.equal(await usdc.balanceOf(await lease.getAddress()), usd("100"));

      await (await lease.connect(arbitrator).resolveDispute(0, usd("100"), 0n)).wait();
      assert.equal(await lease.state(), SETTLED);
      assert.equal(await usdc.balanceOf(await lease.getAddress()), 0n);
    });
  });

  // ───────── T5: the arbitrator doesn't decide ─────────

  describe("Timeout: no ruling within 30 days", () => {
    async function disputedLease() {
      const lease = await vacatedLease();
      await deduct(lease, usd("120.50"), SLOT1);
      const receipt = await dispute(lease, t2, 0);
      return { lease, deadline: (await blockTime(receipt)) + ARBITRATION_WINDOW };
    }

    it("before 30 days releaseDispute reverts; at 30 days anyone releases all of it to the tenant", async () => {
      const { lease, deadline } = await disputedLease();
      await nextBlockAt(deadline - 1n);
      await assert.rejects(lease.connect(stranger).releaseDispute(0, GAS), /ArbitrationOpen/);

      await nextBlockAt(deadline);
      const before = await coins(t2);
      const receipt = await (await lease.connect(stranger).releaseDispute(0)).wait();
      assert.equal(await blockTime(receipt), deadline);
      assert.equal((await coins(t2)) - before, usd("120.50"));
      const [ev] = eventsNamed(lease, receipt, "DisputeTimedOut");
      assert.deepEqual([ev.id, ev.tenant, ev.amount], [0n, t2.address, usd("120.50")]);

      const d = await lease.disputes(0);
      assert.deepEqual([d.status, d.toTenant], [TIMED_OUT, usd("120.50")]);
      assert.equal(await lease.disputesLocked(), 0n);
      await assertInvariant(lease);
    });

    it("a released dispute can't be resolved or released again", async () => {
      const { lease, deadline } = await disputedLease();
      await mineAt(deadline);
      await (await lease.connect(t2).releaseDispute(0)).wait();
      await assert.rejects(lease.connect(arbitrator).resolveDispute(0, usd("120.50"), 0n), /DisputeNotOpen/);
      await assert.rejects(lease.connect(t2).releaseDispute(0), /DisputeNotOpen/);
      await assert.rejects(lease.connect(t2).releaseDispute(1), /DisputeNotOpen/);
    });

    it("a timeout that empties the lease settles it", async () => {
      const { lease, deadline } = await disputedLease();
      await mineAt(deadline);
      await redeemAll(lease); // nothing else is left to collect: the only line is disputed
      assert.equal(await lease.state(), VACATED);
      const receipt = await (await lease.connect(stranger).releaseDispute(0)).wait();
      assert.equal(eventsNamed(lease, receipt, "LeaseSettled").length, 1);
      assert.equal(await lease.state(), SETTLED);
    });
  });

  // ───────── T6: reads ─────────

  describe("Reads", () => {
    it("termsFor shows the dispute windows, the totals and the account's own locked amount", async () => {
      const lease = await activeLease();
      let t = await lens.termsFor(lease, t2.address);
      assert.deepEqual(
        [t.disputeWindow, t.arbitrationWindow, t.disputesCloseAt, t.disputeCount, t.disputesLocked, t.myDisputed],
        [DISPUTE_WINDOW, ARBITRATION_WINDOW, 0n, 0n, 0n, 0n],
      );

      await (await lease.connect(landlord).vacate()).wait();
      await deduct(lease, usd("120.50"), SLOT1);
      await dispute(lease, t2, 0);
      t = await lens.termsFor(lease, t2.address);
      assert.equal(t.disputesCloseAt, (await lease.deductionsCloseAt()) + DISPUTE_WINDOW);
      assert.deepEqual([t.disputeCount, t.disputesLocked, t.myDisputed], [1n, usd("120.50"), usd("120.50")]);
      assert.equal((await lens.termsFor(lease, t1.address)).myDisputed, 0n);
      assert.equal((await lens.termsFor(lease, ethers.ZeroAddress)).myDisputed, 0n);

      await (await lease.connect(arbitrator).resolveDispute(0, usd("20.50"), usd("100"))).wait();
      t = await lens.termsFor(lease, t2.address);
      assert.deepEqual([t.disputeCount, t.disputesLocked, t.myDisputed], [1n, 0n, 0n]);
    });

    it("getDisputes lists every dispute, and a leaver still sees their swap dispute", async () => {
      const lease = await activeLease();
      await (await lease.connect(t1).requestSwap(newcomer.address, usd("600"))).wait();
      await (await lease.connect(landlord).approveSwap(0)).wait();
      await (await lease.connect(landlord).fileSwapClaim(0, usd("80"), "Door", evidence, "")).wait();
      await (await lease.connect(t1).disputeSwapClaims(0, usd("80"), "No", ZeroHash, "")).wait();
      assert.equal((await lens.termsFor(lease, t1.address)).mySwap.disputed, usd("80"));
      await (await lease.connect(landlord).closeClaims(0)).wait();
      await (await usdc.faucet(newcomer.address, usd("600"))).wait();
      await (await usdc.connect(newcomer).approve(await lease.getAddress(), usd("600"))).wait();
      await (await lease.connect(newcomer).completeSwap(0)).wait();

      await (await lease.connect(landlord).vacate()).wait();
      await deduct(lease, usd("45"), SLOT2);
      await dispute(lease, t3, 0);

      const list = await lens.getDisputes(lease);
      assert.equal(list.length, 2);
      assert.deepEqual(
        [list[0].tenant, list[0].kind, list[0].slot, list[0].amount, list[0].status],
        [t1.address, SWAP_CLAIMS, 0n, usd("80"), OPEN],
      );
      assert.deepEqual(
        [list[1].tenant, list[1].kind, list[1].slot, list[1].line, list[1].amount],
        [t3.address, DEDUCTION, 2n, 0n, usd("45")],
      );
      const leaver = await lens.termsFor(lease, t1.address);
      assert.deepEqual([leaver.isTenant, leaver.myDisputed], [false, usd("80")]);
      assert.equal((await lens.termsFor(lease, newcomer.address)).myDisputed, 0n);
    });
  });

  // ───────── Reentrancy on dispute payouts ─────────

  describe("a tenant contract can't re-enter while a dispute pays it", () => {
    const REDEEM = 5, RELEASE_DISPUTE = 7; // ReentrantTenant.Attack

    // A lease on a hooked coin with the attacker contract as tenant 0 and $100 of its
    // share disputed as dispute 0.
    async function attackSetup() {
      const coin = await ethers.deployContract("HookCoin");
      const implementation = await ethers.deployContract("LeaseEscrow");
      const lease = await deployClone(ethers, await implementation.getAddress(), landlord);
      const leaseAddress = await lease.getAddress();
      const attacker = await ethers.deployContract("ReentrantTenant", [leaseAddress, await coin.getAddress()]);
      const attackerAddress = await attacker.getAddress();
      const now = BigInt((await ethers.provider.getBlock("latest"))!.timestamp);
      await (
        await lease.initialize(0n, landlord.address, await coin.getAddress(), {
          monthlyRent: usd("1500"),
          depositTotal: usd("1000"),
          tenants: [attackerAddress, t2.address],
          shares: [usd("600"), usd("400")],
          arbitrator: arbitrator.address,
          fundingDeadline: now + 7n * DAY,
          leaseEnd: now + 365n * DAY,
          moveInReportHash: ZeroHash,
          moveInReportURI: "",
        })
      ).wait();
      await (await coin.faucet(attackerAddress, usd("600"))).wait();
      await (await attacker.fund(usd("600"))).wait();
      await (await coin.faucet(t2.address, usd("400"))).wait();
      await (await coin.connect(t2).approve(leaseAddress, usd("400"))).wait();
      await (await lease.connect(t2).fund()).wait();

      await (await lease.connect(landlord).vacate()).wait();
      await (await lease.connect(landlord).fileDeduction(usd("100"), SLOT0, "Broken door", evidence, "")).wait();
      await (await lease.connect(landlord).closeDeductions()).wait();
      await (
        await attacker.exec(lease.interface.encodeFunctionData("disputeDeduction", [0, "No", ZeroHash, ""]))
      ).wait();
      await (await coin.setHooked(attackerAddress, true)).wait();
      return { lease, attacker, attackerAddress, coin };
    }

    it("re-entering releaseDispute while a timeout pays it is blocked", async () => {
      const { lease, attacker, attackerAddress, coin } = await attackSetup();
      await mineAt((await lease.disputes(0)).openedAt + ARBITRATION_WINDOW);
      await (await attacker.setAttack(RELEASE_DISPUTE)).wait();
      await assert.rejects(lease.connect(stranger).releaseDispute(0), /ReentrancyGuardReentrantCall/);
      assert.equal((await lease.disputes(0)).status, OPEN);
      assert.equal(await coin.balanceOf(attackerAddress), 0n);
    });

    it("re-entering redeem while a ruling pays it is blocked", async () => {
      const { lease, attacker } = await attackSetup();
      await (await attacker.setAttack(REDEEM)).wait();
      await assert.rejects(
        lease.connect(arbitrator).resolveDispute(0, usd("100"), 0n),
        /ReentrancyGuardReentrantCall/,
      );
      assert.equal(await lease.disputesLocked(), usd("100"));
    });

    it("the same contract is paid normally when it doesn't attack", async () => {
      const { lease, attackerAddress, coin } = await attackSetup();
      await (await lease.connect(arbitrator).resolveDispute(0, usd("100"), 0n)).wait();
      assert.equal(await coin.balanceOf(attackerAddress), usd("100"));
    });
  });
});
