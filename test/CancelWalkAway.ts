import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { network } from "hardhat";
import { deployFactory } from "../test-helpers/deploy.js";
import { parseUnits, ZeroAddress, ZeroHash, sha256, toUtf8Bytes } from "ethers";

// T4b: backing out before full funding, no-money path (US-25, US-26).
// Refunds and token burns are tested in sprint 2, once deposits exist (US-06).

const usd = (amount: string) => parseUnits(amount, 6);
const DAY = 86_400n;
const FUNDING = 0n;
const CANCELLED = 4n;

describe("Cancel and walk-away (US-25, US-26)", () => {
  let connection: Awaited<ReturnType<typeof network.create>>;
  let lens: any; // LeaseLens: termsFor and getTenants (sprint 4 T1)
  let ethers: typeof connection.ethers;
  let landlord: any, t1: any, t2: any, t3: any, arbitrator: any, stranger: any, newcomer: any;
  let factory: any;

  before(async () => {
    connection = await network.create();
    ethers = connection.ethers;
    lens = await ethers.deployContract("LeaseLens");
    [, landlord, t1, t2, t3, arbitrator, stranger, newcomer] = await ethers.getSigners();
    const usdc = await ethers.deployContract("MockUSDC");
    factory = await deployFactory(ethers, await usdc.getAddress());
  });

  after(async () => {
    await connection.close();
  });

  // A fresh lease: $1,500 split 600 / 450 / 450 between t1, t2, t3.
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

  // The single event named `name` in a transaction's receipt.
  async function eventIn(lease: any, tx: any, name: string) {
    const receipt = await (await tx).wait();
    const found = receipt.logs.map((l: any) => lease.interface.parseLog(l)).filter((e: any) => e?.name === name);
    assert.equal(found.length, 1, `exactly one ${name}`);
    return found[0].args;
  }

  // ───────── US-25: landlord cancels ─────────

  it("US-25: the landlord cancels a lease in Funding", async () => {
    const lease = await createLease();
    const ev = await eventIn(lease, lease.connect(landlord).cancelLease(), "LeaseCancelled");
    assert.equal(ev.fundedAtCancel, 0n);
    assert.equal(await lease.state(), CANCELLED);
    assert.equal((await lens.termsFor(lease, t1.address)).state, CANCELLED);
  });

  it("US-25: only the landlord can cancel", async () => {
    const lease = await createLease();
    for (const who of [t1, arbitrator, stranger]) {
      await assert.rejects(lease.connect(who).cancelLease(), /NotLandlord/);
    }
    assert.equal(await lease.state(), FUNDING);
  });

  it("US-25: a cancelled lease can't be cancelled again or changed", async () => {
    const lease = await createLease();
    await (await lease.connect(landlord).cancelLease()).wait();

    await assert.rejects(lease.connect(landlord).cancelLease(), /WrongState/);
    await assert.rejects(lease.connect(landlord).setMoveInReport(sha256(toUtf8Bytes("x")), ""), /ReportLocked/);
    await assert.rejects(lease.connect(t1).walkAway(), /WrongState/);
    await assert.rejects(lease.connect(landlord).fillSlot(0, newcomer.address), /WrongState/);
  });

  // ───────── US-26: tenant walks away ─────────

  it("US-26: a tenant walks away and their slot opens with the share unchanged", async () => {
    const lease = await createLease();
    const ev = await eventIn(lease, lease.connect(t2).walkAway(), "TenantWithdrew");
    assert.equal(ev.tenant, t2.address);
    assert.equal(ev.index, 1n);
    assert.equal(ev.refunded, 0n);

    const [tenants, shares] = await lens.getTenants(lease);
    assert.deepEqual([...tenants], [t1.address, ZeroAddress, t3.address]);
    assert.deepEqual([...shares], [usd("600"), usd("450"), usd("450")]);

    assert.equal(await lease.isTenant(t2.address), false);
    assert.equal(await lease.shareOf(t2.address), 0n);
    assert.equal(await lease.state(), FUNDING); // the lease carries on
  });

  it("US-26: the lens doesn't match an open slot to the zero address or the tenant who left", async () => {
    const lease = await createLease();
    await (await lease.connect(t2).walkAway()).wait();

    for (const who of [ZeroAddress, t2.address]) {
      const t = await lens.termsFor(lease, who);
      assert.equal(t.isTenant, false);
      assert.equal(t.myShare, 0n);
    }
    assert.deepEqual([...(await lease.slotAt(1))], [ZeroAddress, usd("450"), false]);
  });

  it("US-26: a stranger can't walk away, and a tenant can't walk away twice", async () => {
    const lease = await createLease();
    await assert.rejects(lease.connect(stranger).walkAway(), /NotTenant/);
    await assert.rejects(lease.connect(landlord).walkAway(), /NotTenant/);

    await (await lease.connect(t1).walkAway()).wait();
    await assert.rejects(lease.connect(t1).walkAway(), /NotTenant/);
  });

  it("US-26: the landlord fills an open slot with a new tenant", async () => {
    const lease = await createLease();
    await (await lease.connect(t2).walkAway()).wait();

    const ev = await eventIn(lease, lease.connect(landlord).fillSlot(1, newcomer.address), "SlotFilled");
    assert.equal(ev.index, 1n);
    assert.equal(ev.newTenant, newcomer.address);

    const t = await lens.termsFor(lease, newcomer.address);
    assert.equal(t.isTenant, true);
    assert.equal(t.myShare, usd("450"));
    const [tenants] = await lens.getTenants(lease);
    assert.deepEqual([...tenants], [t1.address, newcomer.address, t3.address]);
  });

  it("US-26: a tenant who walked away can be let back in", async () => {
    const lease = await createLease();
    await (await lease.connect(t2).walkAway()).wait();
    await (await lease.connect(landlord).fillSlot(1, t2.address)).wait();
    assert.equal(await lease.shareOf(t2.address), usd("450"));
  });

  it("US-26: fillSlot rejects a slot that isn't open or doesn't exist", async () => {
    const lease = await createLease();
    await assert.rejects(lease.connect(landlord).fillSlot(0, newcomer.address), /SlotNotOpen/);
    await assert.rejects(lease.connect(landlord).fillSlot(3, newcomer.address), /SlotNotOpen/);
  });

  it("US-26: fillSlot rejects an invalid new tenant", async () => {
    const lease = await createLease();
    await (await lease.connect(t2).walkAway()).wait();
    for (const who of [ZeroAddress, landlord.address, arbitrator.address, t1.address]) {
      await assert.rejects(lease.connect(landlord).fillSlot(1, who), /InvalidTenant/);
    }
  });

  it("US-26: only the landlord can fill a slot", async () => {
    const lease = await createLease();
    await (await lease.connect(t2).walkAway()).wait();
    for (const who of [t1, arbitrator, newcomer]) {
      await assert.rejects(lease.connect(who).fillSlot(1, newcomer.address), /NotLandlord/);
    }
  });

  it("US-25 + US-26: the landlord can cancel after a walk-away instead of refilling", async () => {
    const lease = await createLease();
    await (await lease.connect(t3).walkAway()).wait();
    await (await lease.connect(landlord).cancelLease()).wait();
    assert.equal(await lease.state(), CANCELLED);
  });
});
