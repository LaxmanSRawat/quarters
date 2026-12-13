import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { network } from "hardhat";
import { parseUnits, ZeroAddress, ZeroHash, keccak256, toUtf8Bytes } from "ethers";
import { deployClone } from "../test-helpers/deploy.js";

// Sprint 1 T1: LeaseEscrow setup validation (US-01, US-02, US-03, US-05 at creation).
// Each test initializes its own clone of the implementation directly, so it can pass
// any landlord or coin; the factory path is tested in LeaseFactory.ts.

const usd = (amount: string) => parseUnits(amount, 6); // "333.34" → 333_340_000n
const DAY = 86_400n;
const FUNDING = 0n; // LeaseState.Funding

describe("LeaseEscrow initialize", () => {
  let connection: Awaited<ReturnType<typeof network.create>>;
  let ethers: typeof connection.ethers;
  let landlord: any, t1: any, t2: any, t3: any, arbitrator: any, stranger: any;
  let usdcAddress: string;
  let implementation: string;

  before(async () => {
    connection = await network.create();
    ethers = connection.ethers;
    [landlord, t1, t2, t3, arbitrator, stranger] = await ethers.getSigners();
    const usdc = await ethers.deployContract("MockUSDC");
    usdcAddress = await usdc.getAddress();
    implementation = await (await ethers.deployContract("LeaseEscrow")).getAddress();
  });

  after(async () => {
    await connection.close();
  });

  // $1,500 rent, $1,500 deposit split 600 / 450 / 450.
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

  const deploy = async (params: object, leaseId = 1n, owner = landlord.address, coin = usdcAddress) => {
    const lease = await deployClone(ethers, implementation, landlord);
    await (await lease.initialize(leaseId, owner, coin, params)).wait();
    return lease;
  };

  // ───────── US-01: create a lease ─────────

  it("US-01: stores the terms and starts in Funding", async () => {
    const reportHash = keccak256(toUtf8Bytes("move-in report"));
    const p = await validParams({ moveInReportHash: reportHash, moveInReportURI: "ipfs://report" });
    const lease = await deploy(p, 7n);

    assert.equal(await lease.state(), FUNDING);
    assert.equal(await lease.leaseId(), 7n);
    assert.equal(await lease.landlord(), landlord.address);
    assert.equal(await lease.factory(), landlord.address); // initialized directly: the caller is the factory
    assert.equal(await lease.stablecoin(), usdcAddress);
    assert.equal(await lease.monthlyRent(), usd("1500"));
    assert.equal(await lease.depositTotal(), usd("1500"));
    assert.equal(await lease.fundingDeadline(), p.fundingDeadline);
    assert.equal(await lease.leaseEnd(), p.leaseEnd);
    assert.equal(await lease.fundedAmount(), 0n);
    assert.equal(await lease.moveInReportHash(), reportHash);
    assert.equal(await lease.moveInReportURI(), "ipfs://report");
  });

  it("US-01: exposes the timer constants", async () => {
    const lease = await deploy(await validParams());
    assert.equal(await lease.SWAP_CLAIM_WINDOW(), 3n * DAY);
    assert.equal(await lease.DEDUCTION_WINDOW(), 14n * DAY);
    assert.equal(await lease.MAX_TENANTS(), 5n);
  });

  it("US-01: accepts an uneven split with the extra cent on one roommate", async () => {
    const p = await validParams({
      monthlyRent: usd("1000"),
      depositTotal: usd("1000"),
      shares: [usd("333.34"), usd("333.33"), usd("333.33")],
    });
    const lease = await deploy(p);
    assert.equal(await lease.depositTotal(), usd("1000"));
  });

  it("US-01: accepts the 5-tenant maximum and rejects 6", async () => {
    const s = await ethers.getSigners();
    const five = s.slice(6, 11).map((x: any) => x.address);
    await deploy(await validParams({ tenants: five, shares: five.map(() => usd("300")) }));

    const six = s.slice(6, 12).map((x: any) => x.address);
    await assert.rejects(
      deploy(await validParams({ tenants: six, shares: six.map(() => usd("250")) })),
      /BadTenantList/,
    );
  });

  it("US-01: rejects shares that don't sum to the deposit", async () => {
    const p = await validParams({ shares: [usd("600"), usd("450"), usd("449.99")] });
    await assert.rejects(deploy(p), /SharesMismatch/);
  });

  it("US-01: rejects an empty tenant list and mismatched lengths", async () => {
    await assert.rejects(deploy(await validParams({ tenants: [], shares: [] })), /BadTenantList/);
    await assert.rejects(
      deploy(await validParams({ shares: [usd("750"), usd("750")] })),
      /BadTenantList/,
    );
  });

  it("US-01: rejects a zero, duplicate or landlord tenant", async () => {
    const shares = [usd("600"), usd("450"), usd("450")];
    for (const tenants of [
      [t1.address, ZeroAddress, t3.address],
      [t1.address, t1.address, t3.address],
      [t1.address, landlord.address, t3.address],
    ]) {
      await assert.rejects(deploy(await validParams({ tenants, shares })), /InvalidTenant/);
    }
  });

  it("US-01: rejects zero amounts", async () => {
    await assert.rejects(deploy(await validParams({ monthlyRent: 0n })), /ZeroAmount/);
    await assert.rejects(
      deploy(await validParams({ shares: [usd("1050"), usd("450"), 0n] })),
      /ZeroAmount/,
    );
  });

  it("US-01: rejects amounts that aren't whole cents", async () => {
    const oneUnit = 1n;
    await assert.rejects(deploy(await validParams({ monthlyRent: usd("1500") + oneUnit })), /NotWholeCents/);
    await assert.rejects(
      deploy(await validParams({ depositTotal: usd("1500") - oneUnit })),
      /NotWholeCents/,
    );
    await assert.rejects(
      deploy(await validParams({ shares: [usd("600") + oneUnit, usd("450"), usd("450") - oneUnit] })),
      /NotWholeCents/,
    );
  });

  it("US-01: rejects a past funding deadline or a lease end before it", async () => {
    const now = BigInt((await ethers.provider.getBlock("latest"))!.timestamp);
    await assert.rejects(deploy(await validParams({ fundingDeadline: now })), /BadDates/);
    await assert.rejects(
      deploy(await validParams({ fundingDeadline: now + 7n * DAY, leaseEnd: now + 7n * DAY })),
      /BadDates/,
    );
  });

  it("US-01: rejects a zero landlord or stablecoin, and a non-6-decimal coin", async () => {
    const p = await validParams();
    await assert.rejects(deploy(p, 1n, ZeroAddress), /ZeroAddress/);
    await assert.rejects(deploy(p, 1n, landlord.address, ZeroAddress), /ZeroAddress/);
    const coin18 = await ethers.deployContract("Mock18Token");
    await assert.rejects(deploy(p, 1n, landlord.address, await coin18.getAddress()), /UnsupportedStablecoin/);
  });

  // ───────── US-02: deposit cap ─────────

  it("US-02: allows a deposit equal to one month's rent", async () => {
    const lease = await deploy(await validParams());
    assert.equal(await lease.depositTotal(), await lease.monthlyRent());
  });

  it("US-02: rejects a deposit one cent above the rent", async () => {
    const p = await validParams({
      depositTotal: usd("1500.01"),
      shares: [usd("600.01"), usd("450"), usd("450")],
    });
    await assert.rejects(deploy(p), /DepositExceedsRent/);
  });

  // ───────── US-03: arbitrator ─────────

  it("US-03: stores the arbitrator", async () => {
    const lease = await deploy(await validParams());
    assert.equal(await lease.arbitrator(), arbitrator.address);
  });

  it("US-03: rejects a zero, landlord or tenant arbitrator", async () => {
    for (const a of [ZeroAddress, landlord.address, t2.address]) {
      await assert.rejects(deploy(await validParams({ arbitrator: a })), /InvalidArbitrator/);
    }
    // A stranger is fine.
    await deploy(await validParams({ arbitrator: stranger.address }));
  });
});
