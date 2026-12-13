import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { network } from "hardhat";
import { deployFactory, deployClone } from "../test-helpers/deploy.js";
import { getCreateAddress, parseUnits, ZeroHash } from "ethers";

// Sprint 2, T4: refunds after the landlord cancels (US-25), and refunds can't be re-entered.
// Missed-deadline refunds (US-09) come in T5.

const usd = (amount: string) => parseUnits(amount, 6);
const DAY = 86_400n;
const CENT = 10_000n;
const CANCELLED = 4n;

describe("Refunds after a cancel (US-25)", () => {
  let connection: Awaited<ReturnType<typeof network.create>>;
  let ethers: typeof connection.ethers;
  let landlord: any, t1: any, t2: any, t3: any, arbitrator: any, stranger: any;
  let usdc: any, factory: any;

  before(async () => {
    connection = await network.create();
    ethers = connection.ethers;
    [, landlord, t1, t2, t3, arbitrator, stranger] = await ethers.getSigners();
    usdc = await ethers.deployContract("MockUSDC");
    factory = await deployFactory(ethers, await usdc.getAddress());
    for (const who of [t1, t2, t3]) await (await usdc.faucet(who.address, usd("10000"))).wait();
  });

  after(async () => {
    await connection.close();
  });

  async function params(tenants: string[], shares: bigint[], total: bigint) {
    const now = BigInt((await ethers.provider.getBlock("latest"))!.timestamp);
    return {
      monthlyRent: usd("1500"),
      depositTotal: total,
      tenants,
      shares,
      arbitrator: arbitrator.address,
      fundingDeadline: now + 7n * DAY,
      leaseEnd: now + 365n * DAY,
      moveInReportHash: ZeroHash,
      moveInReportURI: "",
    };
  }

  // $1,500 split 600 / 450 / 450 between t1, t2, t3.
  async function createLease() {
    const p = await params([t1.address, t2.address, t3.address], [usd("600"), usd("450"), usd("450")], usd("1500"));
    const { lease } = await factory.connect(landlord).createLease.staticCall(p);
    await (await factory.connect(landlord).createLease(p)).wait();
    return ethers.getContractAt("LeaseEscrow", lease);
  }

  async function pay(lease: any, tenant: any) {
    await (await usdc.connect(tenant).approve(await lease.getAddress(), await lease.shareOf(tenant.address))).wait();
    await (await lease.connect(tenant).fund()).wait();
  }

  async function assertInvariant(lease: any, coin = usdc) {
    const funded = await lease.fundedAmount();
    assert.equal(await coin.balanceOf(await lease.getAddress()), funded, "coins held == fundedAmount");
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

  it("US-25: after a cancel, each paid tenant gets 100% back and their tokens burn", async () => {
    const lease = await createLease();
    await pay(lease, t1);
    await pay(lease, t2);
    const cancel = await (await lease.connect(landlord).cancelLease()).wait();
    assert.equal(eventsNamed(lease, cancel, "LeaseCancelled")[0].args.fundedAtCancel, usd("1050"));

    for (const [who, share, index] of [[t2, usd("450"), 1n], [t1, usd("600"), 0n]] as const) {
      const before = await usdc.balanceOf(who.address);
      const receipt = await (await lease.connect(who).withdrawRefund()).wait();
      const [ev] = eventsNamed(lease, receipt, "Refunded");
      assert.equal(ev.args.tenant, who.address);
      assert.equal(ev.args.index, index);
      assert.equal(ev.args.amount, share);
      assert.equal(await usdc.balanceOf(who.address), before + share);
      assert.equal(await lease.balanceOf(who.address), 0n);
      await assertInvariant(lease);
    }

    assert.equal(await lease.fundedAmount(), 0n);
    assert.equal(await lease.totalSupply(), 0n);
    assert.equal(await lease.state(), CANCELLED);
  });

  it("US-25: a tenant can't withdraw twice", async () => {
    const lease = await createLease();
    await pay(lease, t1);
    await (await lease.connect(landlord).cancelLease()).wait();
    await (await lease.connect(t1).withdrawRefund()).wait();
    await assert.rejects(lease.connect(t1).withdrawRefund(), /NothingToRefund/);
  });

  it("US-25: an unpaid tenant or a stranger has nothing to withdraw", async () => {
    const lease = await createLease();
    await pay(lease, t1);
    await (await lease.connect(landlord).cancelLease()).wait();
    await assert.rejects(lease.connect(t3).withdrawRefund(), /NothingToRefund/);
    await assert.rejects(lease.connect(stranger).withdrawRefund(), /NothingToRefund/);
    await assert.rejects(lease.connect(landlord).withdrawRefund(), /NothingToRefund/);
    assert.equal(await lease.fundedAmount(), usd("600")); // t1's money is untouched
  });

  it("US-25: refunds are only possible once the lease is cancelled", async () => {
    const lease = await createLease();
    await pay(lease, t1);
    await assert.rejects(lease.connect(t1).withdrawRefund(), /WrongState/); // still Funding
    await pay(lease, t2);
    await pay(lease, t3);
    await assert.rejects(lease.connect(t1).withdrawRefund(), /WrongState/); // Active
  });

  it("US-25: a tenant who walked away before the cancel was already refunded", async () => {
    const lease = await createLease();
    await pay(lease, t1);
    await (await lease.connect(t1).walkAway()).wait();
    await (await lease.connect(landlord).cancelLease()).wait();
    await assert.rejects(lease.connect(t1).withdrawRefund(), /NothingToRefund/);
    await assertInvariant(lease);
  });

  // ───────── Reentrancy ─────────

  describe("a malicious tenant can't take a refund twice", () => {
    let coin: any;

    before(async () => {
      coin = await ethers.deployContract("HookCoin");
    });

    // A lease paid in HookCoin, where slot 0 is an attacker contract and slot 1 is t2.
    async function attackSetup() {
      // The attacker needs the lease address and the lease needs the attacker's, so
      // predict the lease address from the deployer's next nonce. The lease is a clone
      // made outside the factory, because the factory only takes MockUSDC.
      const nonce = await ethers.provider.getTransactionCount(landlord.address);
      const attackerNonce = await ethers.provider.getTransactionCount(t3.address);
      const leaseAddress = getCreateAddress({ from: landlord.address, nonce });
      const attackerAddress = getCreateAddress({ from: t3.address, nonce: attackerNonce });

      const p = await params([attackerAddress, t2.address], [usd("600"), usd("400")], usd("1000"));
      const lease = await deployClone(ethers, await factory.implementation(), landlord);
      assert.equal(await lease.getAddress(), leaseAddress);
      await (await lease.initialize(0n, landlord.address, await coin.getAddress(), p)).wait();
      const attacker = await ethers.deployContract("ReentrantTenant", [leaseAddress, await coin.getAddress()], t3);
      assert.equal(await attacker.getAddress(), attackerAddress);

      await (await coin.faucet(attackerAddress, usd("600"))).wait();
      await (await attacker.fund(usd("600"))).wait();
      await (await coin.setHooked(attackerAddress, true)).wait();
      return { lease, attacker };
    }

    it("re-entering withdrawRefund during a refund is blocked", async () => {
      const { lease, attacker } = await attackSetup();
      await (await lease.connect(landlord).cancelLease()).wait();
      await (await attacker.setAttack(1)).wait(); // Attack.WithdrawRefund

      await assert.rejects(attacker.withdrawRefund(), /ReentrancyGuardReentrantCall/);
      assert.equal(await coin.balanceOf(await attacker.getAddress()), 0n); // nothing paid out
      assert.equal(await lease.fundedAmount(), usd("600"));
      await assertInvariant(lease, coin);
    });

    it("re-entering walkAway during a walk-away refund is blocked", async () => {
      const { lease, attacker } = await attackSetup();
      await (await attacker.setAttack(2)).wait(); // Attack.WalkAway

      await assert.rejects(attacker.walkAway(), /ReentrancyGuardReentrantCall/);
      assert.equal(await coin.balanceOf(await attacker.getAddress()), 0n);
      assert.equal(await lease.fundedAmount(), usd("600"));
      await assertInvariant(lease, coin);
    });

    it("the same contract tenant gets its refund normally when it doesn't attack", async () => {
      const { lease, attacker } = await attackSetup();
      await (await lease.connect(landlord).cancelLease()).wait();
      await (await attacker.withdrawRefund()).wait();
      assert.equal(await coin.balanceOf(await attacker.getAddress()), usd("600"));
      await assertInvariant(lease, coin);
    });
  });
});
