import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { network } from "hardhat";
import { deployFactory, deployClone, cloneRuntimeCode } from "../test-helpers/deploy.js";
import { parseUnits, ZeroAddress, ZeroHash } from "ethers";

// T2: LeaseFactory creates and registers leases (US-01).

const usd = (amount: string) => parseUnits(amount, 6);
const DAY = 86_400n;
const FUNDING = 0n;

describe("LeaseFactory", () => {
  let connection: Awaited<ReturnType<typeof network.create>>;
  let ethers: typeof connection.ethers;
  let admin: any, landlord: any, landlord2: any, t1: any, t2: any, t3: any, arbitrator: any;
  let usdcAddress: string;
  let factory: any;

  before(async () => {
    connection = await network.create();
    ethers = connection.ethers;
    [admin, landlord, landlord2, t1, t2, t3, arbitrator] = await ethers.getSigners();
    const usdc = await ethers.deployContract("MockUSDC");
    usdcAddress = await usdc.getAddress();
    factory = await deployFactory(ethers, usdcAddress);
  });

  after(async () => {
    await connection.close();
  });

  async function validParams(overrides: Record<string, unknown> = {}) {
    const now = BigInt((await ethers.provider.getBlock("latest"))!.timestamp);
    return {
      monthlyRent: usd("1500"),
      depositTotal: usd("1500"),
      tenants: [t1.address, t2.address, t3.address],
      shares: [usd("600"), usd("450"), usd("450")],
      arbitrator: arbitrator.address,
      fundingDeadline: now + 7n * DAY,
      leaseEnd: now + 365n * DAY,
      moveInReportHash: ZeroHash,
      moveInReportURI: "",
      ...overrides,
    };
  }

  // Sends createLease and returns the decoded LeaseCreated event args.
  async function create(signer: any, params: object) {
    const receipt = await (await factory.connect(signer).createLease(params)).wait();
    const events = receipt.logs
      .map((log: any) => factory.interface.parseLog(log))
      .filter((e: any) => e?.name === "LeaseCreated");
    assert.equal(events.length, 1, "exactly one LeaseCreated");
    return events[0].args;
  }

  it("sets the deployer as owner and stores the stablecoin", async () => {
    assert.equal(await factory.owner(), admin.address);
    assert.equal(await factory.stablecoin(), usdcAddress);
    assert.equal(await factory.leaseCount(), 0n);
  });

  it("rejects a zero stablecoin or implementation", async () => {
    const implementation = await factory.implementation();
    await assert.rejects(ethers.deployContract("LeaseFactory", [ZeroAddress, implementation]), /ZeroAddress/);
    await assert.rejects(ethers.deployContract("LeaseFactory", [usdcAddress, ZeroAddress]), /ZeroAddress/);
  });

  it("US-01: createLease deploys a lease in Funding with the caller as landlord", async () => {
    const p = await validParams();
    const ev = await create(landlord, p);

    assert.equal(ev.leaseId, 0n);
    assert.equal(ev.landlord, landlord.address);
    assert.equal(ev.arbitrator, arbitrator.address);
    assert.equal(ev.monthlyRent, usd("1500"));
    assert.equal(ev.depositTotal, usd("1500"));

    const lease = await ethers.getContractAt("LeaseEscrow", ev.lease);
    assert.equal(await lease.state(), FUNDING);
    assert.equal(await lease.leaseId(), 0n);
    assert.equal(await lease.landlord(), landlord.address);
    assert.equal(await lease.factory(), await factory.getAddress());
    assert.equal(await lease.stablecoin(), usdcAddress);
  });

  it("US-01: registers the lease by ID, address and landlord", async () => {
    const before = await factory.leaseCount();
    const ev = await create(landlord, await validParams());

    assert.equal(ev.leaseId, before);
    assert.equal(await factory.leaseCount(), before + 1n);
    assert.equal(await factory.leaseAt(ev.leaseId), ev.lease);
    assert.equal(await factory.isLease(ev.lease), true);
    assert.deepEqual([...(await factory.leasesOf(landlord.address))], [0n, ev.leaseId]);
  });

  it("US-01: keeps each landlord's leases separate", async () => {
    const ev = await create(landlord2, await validParams());
    assert.deepEqual([...(await factory.leasesOf(landlord2.address))], [ev.leaseId]);
    assert.equal((await factory.leasesOf(landlord.address)).length, 2);
    assert.equal((await factory.leasesOf(t1.address)).length, 0);
  });

  it("US-02: a lease that breaks a rule reverts and is not registered", async () => {
    const count = await factory.leaseCount();
    const p = await validParams({
      depositTotal: usd("1500.01"),
      shares: [usd("600.01"), usd("450"), usd("450")],
    });
    await assert.rejects(factory.connect(landlord).createLease(p), /DepositExceedsRent/);
    assert.equal(await factory.leaseCount(), count);
  });

  it("US-03: an invalid arbitrator reverts through the factory", async () => {
    await assert.rejects(
      factory.connect(landlord).createLease(await validParams({ arbitrator: landlord.address })),
      /InvalidArbitrator/,
    );
  });

  it("isLease is false for addresses the factory didn't create", async () => {
    // A clone made and initialized outside the factory is a working lease, but not trusted.
    const direct = await deployClone(ethers, await factory.implementation(), landlord);
    await (await direct.initialize(99n, landlord.address, usdcAddress, await validParams())).wait();
    assert.equal(await direct.factory(), landlord.address);
    assert.equal(await factory.isLease(await direct.getAddress()), false);
    assert.equal(await factory.isLease(t1.address), false);
  });

  // ───────── Clones (sprint 3 T1) ─────────

  it("each lease is a 45-byte EIP-1167 clone of the implementation", async () => {
    const implementation = await factory.implementation();
    assert.notEqual(implementation, ZeroAddress);
    const ev = await create(landlord, await validParams());
    assert.equal(await ethers.provider.getCode(ev.lease), cloneRuntimeCode(implementation));
  });

  it("the implementation can't be initialized", async () => {
    const implementation = await ethers.getContractAt("LeaseEscrow", await factory.implementation());
    await assert.rejects(
      implementation.initialize(0n, landlord.address, usdcAddress, await validParams()),
      /InvalidInitialization/,
    );
    assert.equal(await implementation.landlord(), ZeroAddress);
  });

  it("a lease can't be initialized a second time", async () => {
    const ev = await create(landlord, await validParams());
    const lease = await ethers.getContractAt("LeaseEscrow", ev.lease);
    await assert.rejects(
      lease.connect(t1).initialize(ev.leaseId, t1.address, usdcAddress, await validParams()),
      /InvalidInitialization/,
    );
    assert.equal(await lease.landlord(), landlord.address);
  });

  it("leases don't share state through the implementation", async () => {
    const a = await create(landlord, await validParams());
    const b = await create(landlord2, await validParams({ monthlyRent: usd("2000") }));
    const leaseA = await ethers.getContractAt("LeaseEscrow", a.lease);
    const leaseB = await ethers.getContractAt("LeaseEscrow", b.lease);
    assert.equal(await leaseA.landlord(), landlord.address);
    assert.equal(await leaseB.landlord(), landlord2.address);
    assert.equal(await leaseA.monthlyRent(), usd("1500"));
    assert.equal(await leaseB.monthlyRent(), usd("2000"));
    assert.equal(await leaseA.symbol(), `DEP${a.leaseId}`);
    assert.equal(await leaseB.symbol(), `DEP${b.leaseId}`);
  });

  it("leaseAt reverts for an unknown ID", async () => {
    const count = await factory.leaseCount();
    await assert.rejects(factory.leaseAt(count), /UnknownLease/);
  });
});
