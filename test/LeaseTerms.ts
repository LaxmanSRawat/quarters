import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { network } from "hardhat";
import { deployFactory, deployClone } from "../test-helpers/deploy.js";
import { parseUnits, ZeroHash, keccak256, toUtf8Bytes } from "ethers";

// T3: a tenant can review the lease terms before paying (US-04).

const usd = (amount: string) => parseUnits(amount, 6);
const DAY = 86_400n;
const FUNDING = 0n;

describe("LeaseEscrow terms (US-04)", () => {
  let connection: Awaited<ReturnType<typeof network.create>>;
  let lens: any; // LeaseLens: termsFor and getTenants (sprint 4 T1)
  let ethers: typeof connection.ethers;
  let landlord: any, t1: any, t2: any, t3: any, arbitrator: any, stranger: any;
  let usdcAddress: string;
  let implementation: string;
  let lease: any;
  let params: any;
  const reportHash = keccak256(toUtf8Bytes("move-in report v1"));

  before(async () => {
    connection = await network.create();
    ethers = connection.ethers;
    lens = await ethers.deployContract("LeaseLens");
    [, landlord, t1, t2, t3, arbitrator, stranger] = await ethers.getSigners();
    const usdc = await ethers.deployContract("MockUSDC");
    usdcAddress = await usdc.getAddress();
    const factory = await deployFactory(ethers, usdcAddress);
    implementation = await factory.implementation();

    // $1,000 split 333.34 / 333.33 / 333.33, with a move-in report attached.
    const now = BigInt((await ethers.provider.getBlock("latest"))!.timestamp);
    params = {
      monthlyRent: usd("1200"),
      depositTotal: usd("1000"),
      tenants: [t1.address, t2.address, t3.address],
      shares: [usd("333.34"), usd("333.33"), usd("333.33")],
      arbitrator: arbitrator.address,
      fundingDeadline: now + 7n * DAY,
      leaseEnd: now + 365n * DAY,
      moveInReportHash: reportHash,
      moveInReportURI: "ipfs://move-in-report",
    };
    const leaseAddress = await factory.connect(landlord).createLease.staticCall(params).then((r: any) => r.lease);
    await (await factory.connect(landlord).createLease(params)).wait();
    lease = await ethers.getContractAt("LeaseEscrow", leaseAddress);
  });

  after(async () => {
    await connection.close();
  });

  it("termsFor(tenant) returns rent, their share, arbitrator and timer lengths", async () => {
    const t = await lens.termsFor(lease, t1.address);

    assert.equal(t.leaseId, 0n);
    assert.equal(t.landlord, landlord.address);
    assert.equal(t.arbitrator, arbitrator.address);
    assert.equal(t.stablecoin, usdcAddress);
    assert.equal(t.monthlyRent, usd("1200"));
    assert.equal(t.depositTotal, usd("1000"));
    assert.equal(t.fundedAmount, 0n);
    assert.equal(t.myShare, usd("333.34"));
    assert.equal(t.isTenant, true);
    assert.equal(t.state, FUNDING);
    assert.equal(t.fundingDeadline, params.fundingDeadline);
    assert.equal(t.leaseEnd, params.leaseEnd);
    assert.equal(t.swapClaimWindow, 3n * DAY);
    assert.equal(t.deductionWindow, 14n * DAY);
    assert.equal(t.moveInReportHash, reportHash);
    assert.equal(t.moveInReportURI, "ipfs://move-in-report");
  });

  it("termsFor shows each tenant their own share", async () => {
    assert.equal((await lens.termsFor(lease, t2.address)).myShare, usd("333.33"));
    assert.equal((await lens.termsFor(lease, t3.address)).myShare, usd("333.33"));
  });

  it("termsFor(non-tenant) returns the shared terms with no share", async () => {
    for (const who of [stranger, landlord, arbitrator]) {
      const t = await lens.termsFor(lease, who.address);
      assert.equal(t.isTenant, false);
      assert.equal(t.myShare, 0n);
      assert.equal(t.monthlyRent, usd("1200"));
      assert.equal(t.arbitrator, arbitrator.address);
    }
  });

  it("getTenants returns tenants and shares in creation order", async () => {
    const [tenants, shares] = await lens.getTenants(lease);
    assert.deepEqual([...tenants], [t1.address, t2.address, t3.address]);
    assert.deepEqual([...shares], [usd("333.34"), usd("333.33"), usd("333.33")]);
  });

  it("tenantCount and slotAt give each slot's tenant, share and paid flag; past the end reverts", async () => {
    assert.equal(await lease.tenantCount(), 3n);
    assert.deepEqual([...(await lease.slotAt(0))], [t1.address, usd("333.34"), false]);
    assert.deepEqual([...(await lease.slotAt(2))], [t3.address, usd("333.33"), false]);
    await assert.rejects(lease.slotAt(3));
  });

  it("shareOf and isTenant agree with termsFor", async () => {
    assert.equal(await lease.shareOf(t1.address), usd("333.34"));
    assert.equal(await lease.shareOf(stranger.address), 0n);
    assert.equal(await lease.isTenant(t2.address), true);
    assert.equal(await lease.isTenant(landlord.address), false);
  });

  it("a lease created without a report shows an empty hash and URI", async () => {
    const direct = await deployClone(ethers, implementation, landlord);
    await (
      await direct.initialize(5n, landlord.address, usdcAddress, { ...params, moveInReportHash: ZeroHash, moveInReportURI: "" })
    ).wait();
    const t = await lens.termsFor(direct, t1.address);
    assert.equal(t.moveInReportHash, ZeroHash);
    assert.equal(t.moveInReportURI, "");
  });
});
