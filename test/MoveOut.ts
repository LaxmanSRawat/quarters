import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { network } from "hardhat";
import { deployFactory } from "../test-helpers/deploy.js";
import { parseUnits, ZeroHash, sha256, toUtf8Bytes } from "ethers";

// Sprint 4: move-out and redemption.
// T2: the landlord, or a tenant after the lease ends, marks the lease vacated, which
//     starts the 14-day deduction clock and cancels open swaps (US-19).
// T3: within the window the landlord files itemized deductions against one tenant or
//     spread across several by share, or closes the window early (US-20).

const usd = (amount: string) => parseUnits(amount, 6);
const DAY = 86_400n;
const CENT = 10_000n;
const FUNDING = 0n;
const ACTIVE = 1n;
const VACATED = 2n;
const NONE = 0n; // SwapStatus.None
const DEDUCTION_WINDOW = 14n * DAY;
const GAS = { gasLimit: 500_000 }; // a fixed limit skips estimation, so a revert is mined at the set time

describe("Move-out (US-19 to US-22)", () => {
  let connection: Awaited<ReturnType<typeof network.create>>;
  let ethers: typeof connection.ethers;
  let lens: any;
  let landlord: any, t1: any, t2: any, t3: any, arbitrator: any, stranger: any, newcomer: any, newcomer2: any;
  let usdc: any, factory: any;
  const evidence = sha256(toUtf8Bytes("photos.zip"));

  before(async () => {
    connection = await network.create();
    ethers = connection.ethers;
    lens = await ethers.deployContract("LeaseLens");
    [, landlord, t1, t2, t3, arbitrator, stranger, newcomer, newcomer2] = await ethers.getSigners();
    usdc = await ethers.deployContract("MockUSDC");
    factory = await deployFactory(ethers, await usdc.getAddress());
  });

  after(async () => {
    await connection.close();
  });

  // A lease of $1,500 split 600 / 450 / 450 between t1, t2, t3, still in Funding.
  async function createLease(shares = ["600", "450", "450"]) {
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
    const { lease } = await factory.connect(landlord).createLease.staticCall(params);
    await (await factory.connect(landlord).createLease(params)).wait();
    return ethers.getContractAt("LeaseEscrow", lease);
  }

  // The same lease, fully funded and Active.
  async function activeLease(shares?: string[]) {
    const lease = await createLease(shares);
    for (const tenant of [t1, t2, t3]) {
      const share = await lease.shareOf(tenant.address);
      await (await usdc.faucet(tenant.address, share)).wait();
      await (await usdc.connect(tenant).approve(await lease.getAddress(), share)).wait();
      await (await lease.connect(tenant).fund()).wait();
    }
    return lease;
  }

  // Coins held == fundedAmount == tokens × CENT + deductions charged but not collected.
  async function assertInvariant(lease: any) {
    const held = await usdc.balanceOf(await lease.getAddress());
    const funded = await lease.fundedAmount();
    assert.equal(held, funded, "coins held == fundedAmount");
    assert.equal(
      (await lease.totalSupply()) * CENT + (await lease.deductionsOwed()),
      funded,
      "tokens × CENT + deductionsOwed == fundedAmount",
    );
  }

  // An Active lease, vacated by the landlord: the deduction window is open.
  async function vacatedLease(shares?: string[]) {
    const lease = await activeLease(shares);
    await (await lease.connect(landlord).vacate()).wait();
    return lease;
  }

  const SLOT0 = 0b001, SLOT1 = 0b010, SLOT2 = 0b100, ALL = 0b111;
  const deduct = async (lease: any, amount: bigint, slots: number, description = "Wall repair", uri = "") =>
    (await lease.connect(landlord).fileDeduction(amount, slots, description, evidence, uri)).wait();
  const tokens = (lease: any, who: any) => lease.balanceOf(who.address);

  function eventsNamed(lease: any, receipt: any, name: string) {
    return receipt.logs
      .map((l: any) => {
        try {
          return lease.interface.parseLog(l);
        } catch {
          return null;
        }
      })
      .filter((e: any) => e?.name === name)
      .map((e: any) => e.args);
  }

  // The next transaction is mined at `timestamp`.
  const nextBlockAt = (timestamp: bigint) => ethers.provider.send("evm_setNextBlockTimestamp", [Number(timestamp)]);
  const blockTime = async (receipt: any) => BigInt((await ethers.provider.getBlock(receipt.blockNumber))!.timestamp);

  // ───────── T2, US-19: mark the lease vacated ─────────

  it("US-19: the landlord vacates before the lease ends; the 14-day clock starts", async () => {
    const lease = await activeLease();
    const receipt = await (await lease.connect(landlord).vacate()).wait();
    const at = await blockTime(receipt);

    assert.equal(await lease.state(), VACATED);
    assert.equal(await lease.vacatedAt(), at);
    assert.equal(await lease.deductionsCloseAt(), at + DEDUCTION_WINDOW);
    const [ev] = eventsNamed(lease, receipt, "LeaseVacated");
    assert.equal(ev.by, landlord.address);
    assert.equal(ev.vacatedAt, at);
    assert.equal(ev.deductionsCloseAt, at + DEDUCTION_WINDOW);
    await assertInvariant(lease); // no money moves
  });

  it("US-19: a tenant can vacate at the lease end, not one second before", async () => {
    const lease = await activeLease();
    const leaseEnd = await lease.leaseEnd();
    await assert.rejects(lease.connect(t2).vacate(), /LeaseNotOver/);

    await nextBlockAt(leaseEnd - 1n);
    await assert.rejects(lease.connect(t2).vacate(GAS), /LeaseNotOver/);
    assert.equal(await lease.state(), ACTIVE);

    await nextBlockAt(leaseEnd);
    const receipt = await (await lease.connect(t2).vacate()).wait();
    assert.equal(await lease.state(), VACATED);
    assert.equal(await lease.vacatedAt(), leaseEnd);
    assert.equal(eventsNamed(lease, receipt, "LeaseVacated")[0].by, t2.address);
  });

  it("US-19: a stranger or the arbitrator can't vacate, even after the lease ends", async () => {
    const lease = await activeLease();
    await nextBlockAt(await lease.leaseEnd());
    await ethers.provider.send("evm_mine", []);
    for (const who of [stranger, arbitrator]) {
      await assert.rejects(lease.connect(who).vacate(), /NotTenant/);
    }
    assert.equal(await lease.state(), ACTIVE);
  });

  it("US-19: only an Active lease can be vacated, and only once", async () => {
    const funding = await createLease();
    await assert.rejects(funding.connect(landlord).vacate(), /WrongState/);
    assert.equal(await funding.state(), FUNDING);

    const lease = await activeLease();
    await (await lease.connect(landlord).vacate()).wait();
    await assert.rejects(lease.connect(landlord).vacate(), /WrongState/);
  });

  it("US-19: vacating cancels every open swap, approved ones with claims included", async () => {
    const lease = await activeLease();
    await (await lease.connect(t1).requestSwap(newcomer.address, usd("600"))).wait();
    await (await lease.connect(t3).requestSwap(newcomer2.address, usd("450"))).wait();
    await (await lease.connect(landlord).approveSwap(2)).wait();
    await (await lease.connect(landlord).fileSwapClaim(2, usd("40"), "Broken blind", evidence, "")).wait();

    const receipt = await (await lease.connect(landlord).vacate()).wait();

    const cancelled = eventsNamed(lease, receipt, "SwapCancelled").map((e: any) => e.slot);
    assert.deepEqual(cancelled, [0n, 2n]);
    for (const slot of [0, 1, 2]) {
      const s = await lease.swapOf(slot);
      assert.equal(s.status, NONE);
      assert.equal(s.claimsTotal, 0n);
    }
    for (const who of [newcomer, newcomer2]) {
      const t = await lens.termsFor(lease, who.address);
      assert.equal(t.mySwap.status, NONE);
      assert.equal(t.isIncoming, false);
    }
    // The leavers keep their slots: nobody moved, no money changed hands.
    assert.equal(await lease.isTenant(t1.address), true);
    assert.equal(await lease.balanceOf(t3.address), usd("450") / CENT);
    await assertInvariant(lease);
  });

  it("US-19: after vacating, swaps, funding and walk-away are closed", async () => {
    const lease = await activeLease();
    await (await lease.connect(t1).requestSwap(newcomer.address, usd("600"))).wait();
    await (await lease.connect(landlord).approveSwap(0)).wait();
    await (await lease.connect(landlord).vacate()).wait();

    await assert.rejects(lease.connect(t2).requestSwap(newcomer2.address, usd("450")), /WrongState/);
    await assert.rejects(lease.connect(newcomer).completeSwap(0), /WrongState/);
    await assert.rejects(lease.connect(landlord).fileSwapClaim(0, usd("1"), "x", evidence, ""), /WrongState/);
    await assert.rejects(lease.connect(t1).fund(), /WrongState/);
    await assert.rejects(lease.connect(t1).walkAway(), /WrongState/);
    await assert.rejects(lease.connect(landlord).cancelLease(), /WrongState/);
    await assert.rejects(lease.connect(t1).withdrawRefund(), /WrongState/);
    await assert.rejects(lease.connect(t1).transfer(t2.address, 1n), /TransfersDisabled/);
  });

  // ───────── T3, US-20: itemized deductions ─────────

  it("US-20: a line charged to one tenant burns their tokens and is recorded", async () => {
    const lease = await vacatedLease();
    assert.equal(await lease.connect(landlord).fileDeduction.staticCall(usd("120.50"), SLOT1, "Hole in bedroom wall", evidence, "ipfs://wall"), 0n);
    const receipt = await deduct(lease, usd("120.50"), SLOT1, "Hole in bedroom wall", "ipfs://wall");

    const [filed] = eventsNamed(lease, receipt, "DeductionFiled");
    assert.equal(filed.id, 0n);
    assert.equal(filed.amount, usd("120.50"));
    assert.equal(filed.applied, usd("120.50"));
    assert.equal(filed.slots, BigInt(SLOT1));
    assert.equal(filed.description, "Hole in bedroom wall");
    assert.equal(filed.evidenceHash, evidence);
    assert.equal(filed.evidenceURI, "ipfs://wall");
    const charged = eventsNamed(lease, receipt, "DeductionCharged");
    assert.equal(charged.length, 1);
    assert.deepEqual([charged[0].id, charged[0].slot, charged[0].tenant, charged[0].amount], [0n, 1n, t2.address, usd("120.50")]);

    assert.equal(await lease.deducted(1), usd("120.50"));
    assert.equal(await tokens(lease, t2), (usd("450") - usd("120.50")) / CENT);
    assert.equal(await tokens(lease, t1), usd("600") / CENT); // the others are untouched
    assert.equal(await lease.deducted(0), 0n);
    assert.equal(await lease.deductionsOwed(), usd("120.50"));
    assert.equal(await lease.deductionCount(), 1n);
    const line = await lease.deductions(0);
    assert.deepEqual([line.amount, line.applied, line.slots], [usd("120.50"), usd("120.50"), BigInt(SLOT1)]);
    await assertInvariant(lease);
  });

  it("US-20: $100 spread over 333.34 / 333.33 / 333.33 charges 33.33 each, rounded down", async () => {
    const lease = await vacatedLease(["333.34", "333.33", "333.33"]);
    const receipt = await deduct(lease, usd("100"), ALL, "Repaint living room");

    const [filed] = eventsNamed(lease, receipt, "DeductionFiled");
    assert.equal(filed.amount, usd("100"));
    assert.equal(filed.applied, usd("99.99"));
    const parts = eventsNamed(lease, receipt, "DeductionCharged").map((e: any) => [e.slot, e.amount]);
    assert.deepEqual(parts, [[0n, usd("33.33")], [1n, usd("33.33")], [2n, usd("33.33")]]);
    for (const slot of [0, 1, 2]) assert.equal(await lease.deducted(slot), usd("33.33"));
    assert.equal(await lease.deductionsOwed(), usd("99.99"));
    const line = await lease.deductions(0);
    assert.deepEqual([line.amount, line.applied], [usd("100"), usd("99.99")]);
    await assertInvariant(lease);
  });

  it("US-20: a line naming two of three tenants splits by those two shares only", async () => {
    const lease = await vacatedLease();
    await deduct(lease, usd("10"), SLOT2, "Lost key");
    const receipt = await deduct(lease, usd("105"), SLOT0 | SLOT1, "Kitchen counter burn");

    const [filed] = eventsNamed(lease, receipt, "DeductionFiled");
    assert.equal(filed.id, 1n);
    // 105 × 600/1050 = 60, 105 × 450/1050 = 45: exact, nothing lost to rounding.
    assert.equal(filed.applied, usd("105"));
    assert.equal(await lease.deducted(0), usd("60"));
    assert.equal(await lease.deducted(1), usd("45"));
    assert.equal(await lease.deducted(2), usd("10")); // only its own line
    assert.equal(await lease.deductionsOwed(), usd("115"));
    assert.equal(await lease.deductionCount(), 2n);
    await assertInvariant(lease);
  });

  it("US-20: lines are accepted until one second before day 14, not at it", async () => {
    const lease = await vacatedLease();
    const closeAt = await lease.deductionsCloseAt();
    assert.equal(closeAt, (await lease.vacatedAt()) + DEDUCTION_WINDOW);

    await nextBlockAt(closeAt - 1n);
    await deduct(lease, usd("50"), SLOT0);

    await nextBlockAt(closeAt);
    await assert.rejects(
      lease.connect(landlord).fileDeduction(usd("50"), SLOT0, "Late", evidence, "", GAS),
      /DeductionWindowClosed/,
    );
    assert.equal(await lease.deducted(0), usd("50"));
    await assert.rejects(lease.connect(landlord).closeDeductions(), /DeductionWindowClosed/);
  });

  it("US-20: the landlord can close the window early; nothing can be filed after", async () => {
    const lease = await vacatedLease();
    await deduct(lease, usd("25"), SLOT2);
    const receipt = await (await lease.connect(landlord).closeDeductions()).wait();
    const at = await blockTime(receipt);

    assert.equal(await lease.deductionsCloseAt(), at);
    assert.equal(eventsNamed(lease, receipt, "DeductionsClosed")[0].closedAt, at);
    await assert.rejects(deduct(lease, usd("25"), SLOT2), /DeductionWindowClosed/);
    await assert.rejects(lease.connect(landlord).closeDeductions(), /DeductionWindowClosed/);
  });

  it("US-20: a tenant can be charged up to their whole share, not a cent more", async () => {
    const lease = await vacatedLease();
    await deduct(lease, usd("400"), SLOT1);
    await deduct(lease, usd("50"), SLOT1);
    assert.equal(await lease.deducted(1), usd("450"));
    assert.equal(await tokens(lease, t2), 0n);

    await assert.rejects(deduct(lease, usd("0.01"), SLOT1), /DeductionsExceedShare/);
    await assertInvariant(lease);
  });

  it("US-20: a spread line that would take one tenant over their share is rejected whole", async () => {
    const lease = await vacatedLease();
    await deduct(lease, usd("440"), SLOT2);
    // $105 over slots 0 and 2 is 60 / 45; slot 2 has only 10 left.
    await assert.rejects(deduct(lease, usd("105"), SLOT0 | SLOT2), /DeductionsExceedShare/);
    assert.equal(await lease.deducted(0), 0n);
    assert.equal(await tokens(lease, t1), usd("600") / CENT);
    assert.equal(await lease.deductionCount(), 1n);
  });

  it("US-20: bad amounts, empty descriptions, zero hashes and bad slot masks revert", async () => {
    const lease = await vacatedLease();
    const file = (amount: bigint, slots: number, description = "x", hash = evidence) =>
      lease.connect(landlord).fileDeduction(amount, slots, description, hash, "");
    await assert.rejects(file(0n, SLOT0), /ZeroAmount/);
    await assert.rejects(file(usd("10") + 1n, SLOT0), /NotWholeCents/);
    await assert.rejects(file(usd("10"), SLOT0, ""), /EmptyDescription/);
    await assert.rejects(file(usd("10"), SLOT0, "x", ZeroHash), /ZeroHash/);
    await assert.rejects(file(usd("10"), 0), /BadSlots/);
    await assert.rejects(file(usd("10"), 0b1000), /BadSlots/); // slot 3 doesn't exist
    await assert.rejects(file(usd("10"), 0b1001), /BadSlots/);
    // One cent across three tenants rounds to nothing for each of them.
    await assert.rejects(file(usd("0.01"), ALL), /ZeroAmount/);
    assert.equal(await lease.deductionCount(), 0n);
  });

  it("US-20: only the landlord files or closes, and only on a vacated lease", async () => {
    const active = await activeLease();
    await assert.rejects(deduct(active, usd("10"), SLOT0), /WrongState/);
    await assert.rejects(active.connect(landlord).closeDeductions(), /WrongState/);

    const lease = await vacatedLease();
    for (const who of [t1, stranger, arbitrator]) {
      await assert.rejects(lease.connect(who).fileDeduction(usd("10"), SLOT0, "x", evidence, ""), /NotLandlord/);
      await assert.rejects(lease.connect(who).closeDeductions(), /NotLandlord/);
    }
  });
});
