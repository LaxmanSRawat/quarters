import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { network } from "hardhat";
import { deployFactory } from "../test-helpers/deploy.js";
import { parseUnits, ZeroHash } from "ethers";

// Sprint 2, T1: the lease contract is its own share token (US-07), and it can't be
// transferred or approved (US-11). Minting comes with fund() in T2.

const usd = (amount: string) => parseUnits(amount, 6);
const DAY = 86_400n;

describe("Share token (US-07, US-11)", () => {
  let connection: Awaited<ReturnType<typeof network.create>>;
  let ethers: typeof connection.ethers;
  let landlord: any, t1: any, t2: any, arbitrator: any, stranger: any;
  let factory: any;

  before(async () => {
    connection = await network.create();
    ethers = connection.ethers;
    [, landlord, t1, t2, arbitrator, stranger] = await ethers.getSigners();
    const usdc = await ethers.deployContract("MockUSDC");
    factory = await deployFactory(ethers, await usdc.getAddress());
  });

  after(async () => {
    await connection.close();
  });

  async function createLease() {
    const now = BigInt((await ethers.provider.getBlock("latest"))!.timestamp);
    const params = {
      monthlyRent: usd("1000"),
      depositTotal: usd("1000"),
      tenants: [t1.address, t2.address],
      shares: [usd("600"), usd("400")],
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

  it("US-07: names the token after the lease ID, with 2 decimals", async () => {
    const first = await createLease(); // lease 0
    const second = await createLease(); // lease 1
    assert.equal(await first.name(), "Lease #0 Deposit Share");
    assert.equal(await first.symbol(), "DEP0");
    assert.equal(await second.name(), "Lease #1 Deposit Share");
    assert.equal(await second.symbol(), "DEP1");
    assert.equal(await first.decimals(), 2n);
  });

  it("US-07: no tokens exist before anyone pays", async () => {
    const lease = await createLease();
    assert.equal(await lease.totalSupply(), 0n);
    assert.equal(await lease.balanceOf(t1.address), 0n);
  });

  it("US-11: transfer, transferFrom and approve always revert", async () => {
    const lease = await createLease();
    await assert.rejects(lease.connect(t1).transfer(stranger.address, 1n), /TransfersDisabled/);
    await assert.rejects(lease.connect(stranger).transferFrom(t1.address, stranger.address, 1n), /TransfersDisabled/);
    await assert.rejects(lease.connect(t1).approve(stranger.address, 1n), /TransfersDisabled/);
    assert.equal(await lease.allowance(t1.address, stranger.address), 0n);
  });

  it("the token's decimals don't change the stablecoin check", async () => {
    const lease = await createLease();
    assert.equal(await lease.STABLECOIN_DECIMALS(), 6n);
    assert.equal(await lease.CENT(), 10_000n);
  });
});
