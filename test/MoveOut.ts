import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { network } from "hardhat";
import { deployFactory } from "../test-helpers/deploy.js";
import { parseUnits, ZeroHash, sha256, toUtf8Bytes } from "ethers";

// Sprint 4: move-out and redemption.
// T2: the landlord, or a tenant after the lease ends, marks the lease vacated, which
//     starts the 14-day deduction clock and cancels open swaps (US-19).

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
  async function createLease() {
    const now = BigInt((await ethers.provider.getBlock("latest"))!.timestamp);
    const params = {
      monthlyRent: usd("1500"),
      depositTotal: usd("1500"),
      tenants: [t1.address, t2.address, t3.address],
      shares: [usd("600"), usd("450"), usd("450")],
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
  async function activeLease() {
    const lease = await createLease();
    for (const tenant of [t1, t2, t3]) {
      const share = await lease.shareOf(tenant.address);
      await (await usdc.faucet(tenant.address, share)).wait();
      await (await usdc.connect(tenant).approve(await lease.getAddress(), share)).wait();
      await (await lease.connect(tenant).fund()).wait();
    }
    return lease;
  }

  // Coins held == fundedAmount == tokens issued × CENT (until deductions, T3).
  async function assertInvariant(lease: any) {
    const held = await usdc.balanceOf(await lease.getAddress());
    const funded = await lease.fundedAmount();
    assert.equal(held, funded, "coins held == fundedAmount");
    assert.equal((await lease.totalSupply()) * CENT, funded, "tokens × CENT == fundedAmount");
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
});
