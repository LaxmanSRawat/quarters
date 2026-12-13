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
});
