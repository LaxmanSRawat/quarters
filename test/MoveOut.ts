import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { network } from "hardhat";
import { deployFactory, deployClone } from "../test-helpers/deploy.js";
import { parseUnits, ZeroHash, sha256, toUtf8Bytes } from "ethers";

// Sprint 4: move-out and redemption.
// T2: the landlord, or a tenant after the lease ends, marks the lease vacated, which
//     starts the 14-day deduction clock and cancels open swaps (US-19).
// T3: within the window the landlord files itemized deductions against one tenant or
//     spread across several by share, or closes the window early (US-20).
// T4: after the window each tenant redeems their share minus their deductions (100% if
//     none were filed), and the landlord collects the deductions (US-21, US-22).
// T5: LeaseLens shows the move-out from each account's side, and the itemized lines.

const usd = (amount: string) => parseUnits(amount, 6);
const DAY = 86_400n;
const CENT = 10_000n;
const FUNDING = 0n;
const ACTIVE = 1n;
const VACATED = 2n;
const SETTLED = 3n;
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
  const coins = (who: any) => usdc.balanceOf(who.address);

  // Mine a block at the end of the tenants' dispute window (sprint 5: 7 days after the
  // deduction window), so redeem and collect are both open.
  async function closeWindow(lease: any) {
    await nextBlockAt(await lease.disputesCloseAt());
    await ethers.provider.send("evm_mine", []);
  }

  // Redeem as `tenant`; returns what they were paid.
  async function redeem(lease: any, tenant: any) {
    const before = await coins(tenant);
    await (await lease.connect(tenant).redeem()).wait();
    return (await coins(tenant)) - before;
  }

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

  // ───────── T4, US-21 / US-22: redeem and collect ─────────

  it("US-21: with no deductions, every tenant redeems 100% after day 14 and the lease settles", async () => {
    const lease = await vacatedLease();
    await closeWindow(lease);

    for (const [tenant, share] of [[t1, "600"], [t2, "450"], [t3, "450"]] as const) {
      const before = await coins(tenant);
      const receipt = await (await lease.connect(tenant).redeem()).wait();
      assert.equal((await coins(tenant)) - before, usd(share));
      assert.equal(await tokens(lease, tenant), 0n);
      const [ev] = eventsNamed(lease, receipt, "Redeemed");
      assert.equal(ev.tenant, tenant.address);
      assert.equal(ev.amount, usd(share));
      assert.equal(ev.deducted, 0n);
      await assertInvariant(lease);
      assert.equal(eventsNamed(lease, receipt, "LeaseSettled").length, tenant === t3 ? 1 : 0);
    }
    assert.equal(await lease.state(), SETTLED);
    assert.equal(await usdc.balanceOf(await lease.getAddress()), 0n);
    await assert.rejects(lease.connect(landlord).collectDeductions(), /WrongState/);
  });

  it("US-21: tenants redeem from the window's close; the landlord collects 7 days later (sprint 5)", async () => {
    const lease = await vacatedLease();
    await deduct(lease, usd("50"), SLOT0);
    const closeAt = await lease.deductionsCloseAt();
    const collectAt = await lease.disputesCloseAt();
    assert.equal(collectAt, closeAt + 7n * DAY);
    await assert.rejects(lease.connect(t1).redeem(), /DeductionWindowOpen/);
    await assert.rejects(lease.connect(landlord).collectDeductions(), /DisputeWindowOpen/);

    await nextBlockAt(closeAt - 1n);
    await assert.rejects(lease.connect(t2).redeem(GAS), /DeductionWindowOpen/);
    assert.equal(await tokens(lease, t2), usd("450") / CENT);

    await nextBlockAt(closeAt);
    const receipt = await (await lease.connect(t2).redeem()).wait();
    assert.equal(await blockTime(receipt), closeAt);
    await assert.rejects(lease.connect(landlord).collectDeductions(), /DisputeWindowOpen/);

    await nextBlockAt(collectAt - 1n);
    await assert.rejects(lease.connect(landlord).collectDeductions(GAS), /DisputeWindowOpen/);
    await nextBlockAt(collectAt);
    const collect = await (await lease.connect(landlord).collectDeductions()).wait();
    assert.equal(await blockTime(collect), collectAt);
    assert.equal(eventsNamed(lease, collect, "DeductionsCollected")[0].amount, usd("50"));
  });

  it("US-21: if the landlord closes the window early, tenants redeem at once", async () => {
    const lease = await vacatedLease();
    await (await lease.connect(landlord).closeDeductions()).wait();
    assert.equal(await redeem(lease, t2), usd("450"));
  });

  it("US-22: a tenant redeems their share minus their deductions; the landlord collects them", async () => {
    const lease = await vacatedLease();
    await deduct(lease, usd("120.50"), SLOT1);
    await deduct(lease, usd("105"), SLOT0 | SLOT1); // 60 / 45
    await closeWindow(lease);

    const receipt = await (await lease.connect(t2).redeem()).wait();
    const [ev] = eventsNamed(lease, receipt, "Redeemed");
    assert.equal(ev.slot, 1n);
    assert.equal(ev.amount, usd("284.50")); // 450 − 120.50 − 45
    assert.equal(ev.deducted, usd("165.50"));
    await assertInvariant(lease);
    await assert.rejects(lease.connect(t2).redeem(), /NothingToRedeem/);
    await assert.rejects(lease.connect(stranger).redeem(), /NothingToRedeem/);

    for (const who of [t1, stranger, arbitrator]) {
      await assert.rejects(lease.connect(who).collectDeductions(), /NotLandlord/);
    }
    const before = await coins(landlord);
    const collect = await (await lease.connect(landlord).collectDeductions()).wait();
    assert.equal((await coins(landlord)) - before, usd("225.50"));
    assert.equal(eventsNamed(lease, collect, "DeductionsCollected")[0].amount, usd("225.50"));
    assert.equal(await lease.deductionsOwed(), 0n);
    await assertInvariant(lease);
    await assert.rejects(lease.connect(landlord).collectDeductions(), /NothingToCollect/);

    assert.equal(await redeem(lease, t1), usd("540"));
    assert.equal(await lease.state(), VACATED);
    assert.equal(await redeem(lease, t3), usd("450"));
    assert.equal(await lease.state(), SETTLED);
    assert.equal(await usdc.balanceOf(await lease.getAddress()), 0n);
  });

  it("US-22: a tenant charged their whole share has nothing to redeem; the lease still settles", async () => {
    const lease = await vacatedLease();
    await deduct(lease, usd("600"), SLOT0, "Flood damage");
    await closeWindow(lease);

    await assert.rejects(lease.connect(t1).redeem(), /NothingToRedeem/);
    await redeem(lease, t2);
    await redeem(lease, t3);
    assert.equal(await lease.state(), VACATED); // the landlord's $600 is still in it
    await (await lease.connect(landlord).collectDeductions()).wait();
    assert.equal(await lease.state(), SETTLED);
  });

  it("US-22: the order of redeems and the collect doesn't matter; the lease always ends empty", async () => {
    const orders = [
      ["landlord", "t1", "t2", "t3"],
      ["t1", "landlord", "t3", "t2"],
      ["t3", "t2", "t1", "landlord"],
    ];
    for (const order of orders) {
      const lease = await vacatedLease(["333.34", "333.33", "333.33"]);
      await deduct(lease, usd("100"), ALL);
      await deduct(lease, usd("33"), SLOT2);
      await closeWindow(lease);
      const who: Record<string, any> = { t1, t2, t3 };
      for (const step of order) {
        if (step === "landlord") await (await lease.connect(landlord).collectDeductions()).wait();
        else await (await lease.connect(who[step]).redeem()).wait();
        await assertInvariant(lease);
      }
      assert.equal(await lease.state(), SETTLED, order.join(", "));
      assert.equal(await usdc.balanceOf(await lease.getAddress()), 0n);
      assert.equal(await lease.fundedAmount(), 0n);
    }
  });

  it("US-22: with no deductions there is nothing to collect", async () => {
    const lease = await vacatedLease();
    await closeWindow(lease);
    await assert.rejects(lease.connect(landlord).collectDeductions(), /NothingToCollect/);
  });

  it("US-16 carry-over: after a swap the newcomer is charged and redeems the slot, not the leaver", async () => {
    const lease = await activeLease();
    await (await lease.connect(t1).requestSwap(newcomer.address, usd("600"))).wait();
    await (await lease.connect(landlord).approveSwap(0)).wait();
    await (await lease.connect(landlord).closeClaims(0)).wait();
    await (await usdc.faucet(newcomer.address, usd("600"))).wait();
    await (await usdc.connect(newcomer).approve(await lease.getAddress(), usd("600"))).wait();
    await (await lease.connect(newcomer).completeSwap(0)).wait();

    await (await lease.connect(landlord).vacate()).wait();
    const receipt = await deduct(lease, usd("75"), SLOT0, "Carpet stain");
    assert.equal(eventsNamed(lease, receipt, "DeductionCharged")[0].tenant, newcomer.address);
    await closeWindow(lease);

    await assert.rejects(lease.connect(t1).redeem(), /NothingToRedeem/);
    assert.equal(await redeem(lease, newcomer), usd("525"));
  });

  it("US-22: once settled, nothing more can be filed, redeemed or collected", async () => {
    const lease = await vacatedLease();
    await (await lease.connect(landlord).closeDeductions()).wait();
    for (const tenant of [t1, t2, t3]) await redeem(lease, tenant);
    assert.equal(await lease.state(), SETTLED);
    await assert.rejects(lease.connect(t1).redeem(), /WrongState/);
    await assert.rejects(deduct(lease, usd("1"), SLOT0), /WrongState/);
    await assert.rejects(lease.connect(landlord).vacate(), /WrongState/);
  });

  // ───────── T5: reads ─────────

  it("T5: before move-out, termsFor shows no window and the full share as redeemable", async () => {
    const lease = await activeLease();
    const t = await lens.termsFor(lease, t2.address);
    assert.equal(t.vacatedAt, 0n);
    assert.equal(t.deductionsCloseAt, 0n);
    assert.equal(t.deductionCount, 0n);
    assert.equal(t.deductionsOwed, 0n);
    assert.equal(t.myDeducted, 0n);
    assert.equal(t.myRedeemable, usd("450"));
    assert.deepEqual([...(await lens.getDeductions(lease))], []);
  });

  it("T5: termsFor follows a tenant's deductions and redeem; getDeductions lists the lines", async () => {
    const lease = await vacatedLease();
    await deduct(lease, usd("120.50"), SLOT1);
    await deduct(lease, usd("105"), SLOT0 | SLOT1); // 60 / 45

    const t = await lens.termsFor(lease, t2.address);
    assert.equal(t.state, VACATED);
    assert.equal(t.vacatedAt, await lease.vacatedAt());
    assert.equal(t.deductionsCloseAt, (await lease.vacatedAt()) + DEDUCTION_WINDOW);
    assert.equal(t.deductionCount, 2n);
    assert.equal(t.deductionsOwed, usd("225.50"));
    assert.equal(t.myDeducted, usd("165.50"));
    assert.equal(t.myRedeemable, usd("284.50"));
    assert.equal((await lens.termsFor(lease, t1.address)).myDeducted, usd("60"));
    assert.equal((await lens.termsFor(lease, t3.address)).myDeducted, 0n);
    const outsider = await lens.termsFor(lease, stranger.address);
    assert.deepEqual([outsider.myDeducted, outsider.myRedeemable, outsider.deductionCount], [0n, 0n, 2n]);

    const lines = (await lens.getDeductions(lease)).map((d: any) => [d.amount, d.applied, d.slots]);
    assert.deepEqual(lines, [
      [usd("120.50"), usd("120.50"), BigInt(SLOT1)],
      [usd("105"), usd("105"), BigInt(SLOT0 | SLOT1)],
    ]);

    await closeWindow(lease);
    await redeem(lease, t2);
    const after = await lens.termsFor(lease, t2.address);
    assert.equal(after.myRedeemable, 0n);
    assert.equal(after.myDeducted, usd("165.50")); // the statement stays
  });

  // ───────── Reentrancy ─────────

  describe("nobody can re-enter while being paid at move-out", () => {
    let coin: any;
    const REDEEM = 5; // ReentrantTenant.Attack
    const COLLECT = 6;

    before(async () => {
      coin = await ethers.deployContract("HookCoin");
    });

    // A vacated HookCoin lease of $1,000 split 600 / 400, with $100 charged to slot 0 and
    // the window closed. The attacker contract is the tenant in slot 0 or the landlord,
    // and the coin calls it back when it is paid.
    async function attackSetup(role: "tenant" | "landlord") {
      const lease = await deployClone(ethers, await factory.implementation(), landlord);
      const leaseAddress = await lease.getAddress();
      const attacker = await ethers.deployContract("ReentrantTenant", [leaseAddress, await coin.getAddress()], t3);
      const attackerAddress = await attacker.getAddress();
      const tenant0 = role === "tenant" ? attackerAddress : t1.address;
      const owner = role === "landlord" ? attackerAddress : landlord.address;

      const now = BigInt((await ethers.provider.getBlock("latest"))!.timestamp);
      const p = {
        monthlyRent: usd("1500"),
        depositTotal: usd("1000"),
        tenants: [tenant0, t2.address],
        shares: [usd("600"), usd("400")],
        arbitrator: arbitrator.address,
        fundingDeadline: now + 7n * DAY,
        leaseEnd: now + 365n * DAY,
        moveInReportHash: ZeroHash,
        moveInReportURI: "",
      };
      await (await lease.initialize(0n, owner, await coin.getAddress(), p)).wait();

      if (role === "tenant") {
        await (await coin.faucet(attackerAddress, usd("600"))).wait();
        await (await attacker.fund(usd("600"))).wait();
      } else {
        await (await coin.faucet(t1.address, usd("600"))).wait();
        await (await coin.connect(t1).approve(leaseAddress, usd("600"))).wait();
        await (await lease.connect(t1).fund()).wait();
      }
      await (await coin.faucet(t2.address, usd("400"))).wait();
      await (await coin.connect(t2).approve(leaseAddress, usd("400"))).wait();
      await (await lease.connect(t2).fund()).wait();

      const asLandlord = async (fn: string, args: unknown[] = []) => {
        if (role === "landlord") {
          await (await attacker.exec(lease.interface.encodeFunctionData(fn, args))).wait();
        } else {
          await (await lease.connect(landlord).getFunction(fn)(...args)).wait();
        }
      };
      await asLandlord("vacate");
      await asLandlord("fileDeduction", [usd("100"), SLOT0, "Broken door", evidence, ""]);
      await asLandlord("closeDeductions");
      await closeWindow(lease); // the landlord collects after the dispute window (sprint 5)
      await (await coin.setHooked(attackerAddress, true)).wait();
      return { lease, attacker, attackerAddress };
    }

    it("a tenant re-entering redeem is blocked", async () => {
      const { lease, attacker, attackerAddress } = await attackSetup("tenant");
      await (await attacker.setAttack(REDEEM)).wait();
      await assert.rejects(attacker.exec(lease.interface.encodeFunctionData("redeem")), /ReentrancyGuardReentrantCall/);
      assert.equal(await lease.balanceOf(attackerAddress), usd("500") / CENT);
      assert.equal(await coin.balanceOf(attackerAddress), 0n);
      assert.equal(await lease.fundedAmount(), usd("1000"));
    });

    it("a tenant re-entering collectDeductions from redeem is blocked", async () => {
      const { lease, attacker } = await attackSetup("tenant");
      await (await attacker.setAttack(COLLECT)).wait();
      await assert.rejects(attacker.exec(lease.interface.encodeFunctionData("redeem")), /ReentrancyGuardReentrantCall/);
      assert.equal(await lease.deductionsOwed(), usd("100"));
    });

    it("a landlord re-entering collectDeductions is blocked", async () => {
      const { lease, attacker, attackerAddress } = await attackSetup("landlord");
      await (await attacker.setAttack(COLLECT)).wait();
      await assert.rejects(
        attacker.exec(lease.interface.encodeFunctionData("collectDeductions")),
        /ReentrancyGuardReentrantCall/,
      );
      assert.equal(await lease.deductionsOwed(), usd("100"));
      assert.equal(await coin.balanceOf(attackerAddress), 0n);
    });

    it("the same contracts are paid normally when they don't attack", async () => {
      const t = await attackSetup("tenant");
      await (await t.attacker.exec(t.lease.interface.encodeFunctionData("redeem"))).wait();
      assert.equal(await coin.balanceOf(t.attackerAddress), usd("500"));

      const l = await attackSetup("landlord");
      await (await l.attacker.exec(l.lease.interface.encodeFunctionData("collectDeductions"))).wait();
      assert.equal(await coin.balanceOf(l.attackerAddress), usd("100"));
    });
  });
});
