import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { network } from "hardhat";
import { deployFactory } from "../test-helpers/deploy.js";
import { parseUnits, ZeroHash } from "ethers";

// Sprint 2, T5: refunds after a missed funding deadline (US-09).
// Anyone can close an expired lease with expireFunding(); a tenant's withdrawRefund()
// also closes it if nobody has yet.

const usd = (amount: string) => parseUnits(amount, 6);
const DAY = 86_400n;
const CENT = 10_000n;
const FUNDING = 0n;
const ACTIVE = 1n;
const CANCELLED = 4n;

describe("Missed funding deadline (US-09)", () => {
  let connection: Awaited<ReturnType<typeof network.create>>;
  let ethers: typeof connection.ethers;
  let admin: any, landlord: any, t1: any, t2: any, t3: any, arbitrator: any, stranger: any, newcomer: any;
  let usdc: any, factory: any;

  before(async () => {
    connection = await network.create();
    ethers = connection.ethers;
    [admin, landlord, t1, t2, t3, arbitrator, stranger, newcomer] = await ethers.getSigners();
    usdc = await ethers.deployContract("MockUSDC");
    factory = await deployFactory(ethers, await usdc.getAddress()); // owner = admin
    for (const who of [t1, t2, t3]) await (await usdc.faucet(who.address, usd("10000"))).wait();
  });

  after(async () => {
    await connection.close();
  });

  // $1,500 split 600 / 450 / 450 between t1, t2, t3; deadline 7 days out.
  async function createLease() {
    const now = BigInt((await ethers.provider.getBlock("latest"))!.timestamp);
    const p = {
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
    const { lease } = await factory.connect(landlord).createLease.staticCall(p);
    await (await factory.connect(landlord).createLease(p)).wait();
    return ethers.getContractAt("LeaseEscrow", lease);
  }

  async function pay(lease: any, tenant: any) {
    await (await usdc.connect(tenant).approve(await lease.getAddress(), await lease.shareOf(tenant.address))).wait();
    await (await lease.connect(tenant).fund()).wait();
  }

  // Mine a block at `timestamp`, so views and the next transaction see that time.
  async function goTo(timestamp: bigint) {
    await ethers.provider.send("evm_setNextBlockTimestamp", [Number(timestamp)]);
    await ethers.provider.send("evm_mine", []);
  }

  async function assertInvariant(lease: any) {
    const funded = await lease.fundedAmount();
    assert.equal(await usdc.balanceOf(await lease.getAddress()), funded, "coins held == fundedAmount");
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
      .filter((e: any) => e?.name === name);
  }

  // ───────── expireFunding ─────────

  it("expireFunding fails before the deadline, even one second before", async () => {
    const lease = await createLease();
    await assert.rejects(lease.connect(stranger).expireFunding(), /FundingStillOpen/);
    // A fixed gas limit skips gas estimation, so the call is mined (and reverts) in a
    // block stamped exactly one second before the deadline.
    await ethers.provider.send("evm_setNextBlockTimestamp", [Number((await lease.fundingDeadline()) - 1n)]);
    await assert.rejects(lease.connect(stranger).expireFunding({ gasLimit: 200_000 }), /FundingStillOpen/);
    const latest = (await ethers.provider.getBlock("latest"))!;
    assert.equal(BigInt(latest.timestamp), (await lease.fundingDeadline()) - 1n);
    assert.equal(await lease.state(), FUNDING);
    assert.equal(await lease.fundingExpired(), false);
  });

  it("the admin, the landlord, a tenant or a stranger can close an expired lease", async () => {
    for (const who of [admin, landlord, t3, stranger]) {
      const lease = await createLease();
      await pay(lease, t1);
      await goTo(await lease.fundingDeadline());
      assert.equal(await lease.fundingExpired(), true);

      const receipt = await (await lease.connect(who).expireFunding()).wait();
      const [ev] = eventsNamed(lease, receipt, "FundingExpired");
      assert.equal(ev.args.fundedAtExpiry, usd("600"));
      assert.equal(await lease.state(), CANCELLED);
      assert.equal(await lease.fundingExpired(), false); // already closed
      assert.equal(await usdc.balanceOf(await lease.getAddress()), usd("600")); // no money moved
    }
  });

  it("expireFunding can't run twice, or on an Active or cancelled lease", async () => {
    const expired = await createLease();
    await goTo(await expired.fundingDeadline());
    await (await expired.connect(stranger).expireFunding()).wait();
    await assert.rejects(expired.connect(stranger).expireFunding(), /WrongState/);

    const active = await createLease();
    for (const who of [t1, t2, t3]) await pay(active, who);
    await goTo(await active.fundingDeadline());
    await assert.rejects(active.connect(stranger).expireFunding(), /WrongState/);
    assert.equal(await active.state(), ACTIVE);

    const cancelled = await createLease();
    await (await cancelled.connect(landlord).cancelLease()).wait();
    await goTo(await cancelled.fundingDeadline());
    await assert.rejects(cancelled.connect(stranger).expireFunding(), /WrongState/);
  });

  it("after expireFunding, each paid tenant gets 100% back", async () => {
    const lease = await createLease();
    await pay(lease, t1);
    await pay(lease, t2);
    await goTo(await lease.fundingDeadline());
    await (await lease.connect(admin).expireFunding()).wait();

    for (const [who, share] of [[t1, usd("600")], [t2, usd("450")]] as const) {
      const before = await usdc.balanceOf(who.address);
      await (await lease.connect(who).withdrawRefund()).wait();
      assert.equal(await usdc.balanceOf(who.address), before + share);
      assert.equal(await lease.balanceOf(who.address), 0n);
      await assertInvariant(lease);
    }
    await assert.rejects(lease.connect(t3).withdrawRefund(), /NothingToRefund/); // never paid
    assert.equal(await lease.fundedAmount(), 0n);
  });

  // ───────── withdrawRefund closes it if nobody has ─────────

  it("the first refund after the deadline closes the lease; the rest refund normally", async () => {
    const lease = await createLease();
    await pay(lease, t1);
    await pay(lease, t2);
    await goTo(await lease.fundingDeadline());

    const first = await (await lease.connect(t2).withdrawRefund()).wait();
    assert.equal(eventsNamed(lease, first, "FundingExpired").length, 1);
    assert.equal(eventsNamed(lease, first, "Refunded")[0].args.amount, usd("450"));
    assert.equal(await lease.state(), CANCELLED);

    const second = await (await lease.connect(t1).withdrawRefund()).wait();
    assert.equal(eventsNamed(lease, second, "FundingExpired").length, 0); // only once
    assert.equal(eventsNamed(lease, second, "Refunded")[0].args.amount, usd("600"));
    assert.equal(await lease.fundedAmount(), 0n);
    await assertInvariant(lease);
  });

  it("a refund request before the deadline still fails", async () => {
    const lease = await createLease();
    await pay(lease, t1);
    await goTo((await lease.fundingDeadline()) - 10n);
    await assert.rejects(lease.connect(t1).withdrawRefund(), /WrongState/);
    assert.equal(await lease.state(), FUNDING);
  });

  it("a failed refund request leaves the lease open for someone else to close", async () => {
    const lease = await createLease();
    await pay(lease, t1);
    await goTo(await lease.fundingDeadline());
    // t3 never paid: the whole call reverts, including the close.
    await assert.rejects(lease.connect(t3).withdrawRefund(), /NothingToRefund/);
    assert.equal(await lease.state(), FUNDING);
    assert.equal(await lease.fundingExpired(), true);
    await (await lease.connect(t1).withdrawRefund()).wait();
    assert.equal(await lease.state(), CANCELLED);
  });

  // ───────── After the deadline, nothing else moves forward ─────────

  it("after the deadline the landlord can't refill a slot", async () => {
    const lease = await createLease();
    await (await lease.connect(t2).walkAway()).wait();
    await goTo(await lease.fundingDeadline());
    await assert.rejects(lease.connect(landlord).fillSlot(1, newcomer.address), /FundingClosed/);
  });

  it("a tenant can still walk away after the deadline and gets 100% back", async () => {
    const lease = await createLease();
    await pay(lease, t1);
    await goTo(await lease.fundingDeadline());
    const before = await usdc.balanceOf(t1.address);
    await (await lease.connect(t1).walkAway()).wait();
    assert.equal(await usdc.balanceOf(t1.address), before + usd("600"));
    await assertInvariant(lease);
  });

  it("the landlord can still cancel after the deadline", async () => {
    const lease = await createLease();
    await pay(lease, t1);
    await goTo(await lease.fundingDeadline());
    await (await lease.connect(landlord).cancelLease()).wait();
    await (await lease.connect(t1).withdrawRefund()).wait();
    assert.equal(await lease.fundedAmount(), 0n);
  });
});
