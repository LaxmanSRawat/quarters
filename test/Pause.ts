import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { network } from "hardhat";
import { deployFactory } from "../test-helpers/deploy.js";
import { parseUnits, ZeroHash } from "ethers";

// Sprint 5 T1: the platform admin (the factory owner) can pause new lease creation in an
// emergency. The pause reaches only the factory: existing leases have no admin, so they
// and their deposits carry on as before.

const usd = (amount: string) => parseUnits(amount, 6);
const DAY = 86_400n;
const ACTIVE = 1n;
const VACATED = 2n;

describe("Emergency pause (admin)", () => {
  let connection: Awaited<ReturnType<typeof network.create>>;
  let ethers: typeof connection.ethers;
  let admin: any, landlord: any, t1: any, t2: any, arbitrator: any, stranger: any;
  let usdc: any, factory: any;

  before(async () => {
    connection = await network.create();
    ethers = connection.ethers;
    [admin, landlord, t1, t2, arbitrator, stranger] = await ethers.getSigners();
    usdc = await ethers.deployContract("MockUSDC");
    factory = await deployFactory(ethers, await usdc.getAddress());
  });

  after(async () => {
    await connection.close();
  });

  async function params() {
    const now = BigInt((await ethers.provider.getBlock("latest"))!.timestamp);
    return {
      monthlyRent: usd("1000"),
      depositTotal: usd("1000"),
      tenants: [t1.address, t2.address],
      shares: [usd("500"), usd("500")],
      arbitrator: arbitrator.address,
      fundingDeadline: now + 7n * DAY,
      leaseEnd: now + 365n * DAY,
      moveInReportHash: ZeroHash,
      moveInReportURI: "",
    };
  }

  async function createLease() {
    const p = await params();
    const { lease } = await factory.connect(landlord).createLease.staticCall(p);
    await (await factory.connect(landlord).createLease(p)).wait();
    return ethers.getContractAt("LeaseEscrow", lease);
  }

  async function fund(lease: any, tenant: any) {
    const share = await lease.shareOf(tenant.address);
    await (await usdc.faucet(tenant.address, share)).wait();
    await (await usdc.connect(tenant).approve(await lease.getAddress(), share)).wait();
    await (await lease.connect(tenant).fund()).wait();
  }

  async function unpaused() {
    if (await factory.paused()) await (await factory.connect(admin).unpause()).wait();
  }

  it("starts unpaused", async () => {
    assert.equal(await factory.paused(), false);
  });

  it("only the owner can pause and unpause", async () => {
    for (const who of [landlord, t1, arbitrator, stranger]) {
      await assert.rejects(factory.connect(who).pause(), /OwnableUnauthorizedAccount/);
    }
    await (await factory.connect(admin).pause()).wait();
    for (const who of [landlord, stranger]) {
      await assert.rejects(factory.connect(who).unpause(), /OwnableUnauthorizedAccount/);
    }
    await (await factory.connect(admin).unpause()).wait();
  });

  it("pause and unpause emit Paused and Unpaused", async () => {
    const paused = await (await factory.connect(admin).pause()).wait();
    assert.equal(factory.interface.parseLog(paused.logs[0])!.name, "Paused");
    const resumed = await (await factory.connect(admin).unpause()).wait();
    assert.equal(factory.interface.parseLog(resumed.logs[0])!.name, "Unpaused");
  });

  it("createLease reverts while paused and works again after unpause", async () => {
    const count = await factory.leaseCount();
    await (await factory.connect(admin).pause()).wait();
    await assert.rejects(factory.connect(landlord).createLease(await params()), /EnforcedPause/);
    assert.equal(await factory.leaseCount(), count);

    await (await factory.connect(admin).unpause()).wait();
    await createLease();
    assert.equal(await factory.leaseCount(), count + 1n);
  });

  it("pausing twice, or unpausing an unpaused factory, reverts", async () => {
    await unpaused();
    await assert.rejects(factory.connect(admin).unpause(), /ExpectedPause/);
    await (await factory.connect(admin).pause()).wait();
    await assert.rejects(factory.connect(admin).pause(), /EnforcedPause/);
    await unpaused();
  });

  it("an existing lease keeps working while paused: funding, move-out and redemption", async () => {
    await unpaused();
    const lease = await createLease();
    await fund(lease, t1);
    await (await factory.connect(admin).pause()).wait();

    await fund(lease, t2);
    assert.equal(await lease.state(), ACTIVE);
    await (await lease.connect(landlord).vacate()).wait();
    assert.equal(await lease.state(), VACATED);
    await (await lease.connect(landlord).closeDeductions()).wait();
    const before = await usdc.balanceOf(t1.address);
    await (await lease.connect(t1).redeem()).wait();
    assert.equal((await usdc.balanceOf(t1.address)) - before, usd("500"));
    assert.equal(await factory.isLease(await lease.getAddress()), true);
    await unpaused();
  });
});
