import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { network } from "hardhat";
import { deployFactory } from "../test-helpers/deploy.js";
import { parseUnits, ZeroHash, sha256, toUtf8Bytes } from "ethers";

// T4: the landlord attaches a move-in condition report hash (US-05).
// The "locked after the first deposit" case is tested in sprint 2, once US-06 exists.

const usd = (amount: string) => parseUnits(amount, 6);
const DAY = 86_400n;
const report = (text: string) => sha256(toUtf8Bytes(text)); // stand-in for hashing the file

describe("LeaseEscrow move-in report (US-05)", () => {
  let connection: Awaited<ReturnType<typeof network.create>>;
  let lens: any; // LeaseLens: termsFor and getTenants (sprint 4 T1)
  let ethers: typeof connection.ethers;
  let landlord: any, t1: any, t2: any, arbitrator: any, stranger: any;
  let factory: any;

  before(async () => {
    connection = await network.create();
    ethers = connection.ethers;
    lens = await ethers.deployContract("LeaseLens");
    [, landlord, t1, t2, arbitrator, stranger] = await ethers.getSigners();
    const usdc = await ethers.deployContract("MockUSDC");
    factory = await deployFactory(ethers, await usdc.getAddress());
  });

  after(async () => {
    await connection.close();
  });

  // Creates a lease through the factory; returns the lease and the creation receipt.
  async function createLease(hash = ZeroHash, uri = "") {
    const now = BigInt((await ethers.provider.getBlock("latest"))!.timestamp);
    const params = {
      monthlyRent: usd("1000"),
      depositTotal: usd("1000"),
      tenants: [t1.address, t2.address],
      shares: [usd("500"), usd("500")],
      arbitrator: arbitrator.address,
      fundingDeadline: now + 7n * DAY,
      leaseEnd: now + 365n * DAY,
      moveInReportHash: hash,
      moveInReportURI: uri,
    };
    const { lease: address } = await factory.connect(landlord).createLease.staticCall(params);
    const receipt = await (await factory.connect(landlord).createLease(params)).wait();
    return { lease: await ethers.getContractAt("LeaseEscrow", address), receipt };
  }

  // Decoded MoveInReportSet events in a receipt.
  function reportEvents(lease: any, receipt: any) {
    return receipt.logs
      .map((log: any) => {
        try {
          return lease.interface.parseLog(log);
        } catch {
          return null;
        }
      })
      .filter((e: any) => e?.name === "MoveInReportSet");
  }

  it("a report given at creation is stored and emitted", async () => {
    const hash = report("v1");
    const { lease, receipt } = await createLease(hash, "ipfs://v1");
    assert.equal(await lease.moveInReportHash(), hash);
    assert.equal(await lease.moveInReportURI(), "ipfs://v1");

    const events = reportEvents(lease, receipt);
    assert.equal(events.length, 1);
    assert.equal(events[0].args.hash, hash);
    assert.equal(events[0].args.uri, "ipfs://v1");
  });

  it("no event at creation when no report is given", async () => {
    const { lease, receipt } = await createLease();
    assert.equal(reportEvents(lease, receipt).length, 0);
  });

  it("the landlord can attach a report while Funding", async () => {
    const { lease } = await createLease();
    const hash = report("v1");
    const receipt = await (await lease.connect(landlord).setMoveInReport(hash, "ipfs://v1")).wait();

    const events = reportEvents(lease, receipt);
    assert.equal(events.length, 1);
    assert.equal(events[0].args.hash, hash);

    const t = await lens.termsFor(lease, t1.address);
    assert.equal(t.moveInReportHash, hash);
    assert.equal(t.moveInReportURI, "ipfs://v1");
  });

  it("the landlord can replace the report before any deposit", async () => {
    const { lease } = await createLease(report("v1"), "ipfs://v1");
    await (await lease.connect(landlord).setMoveInReport(report("v2"), "")).wait();
    assert.equal(await lease.moveInReportHash(), report("v2"));
    assert.equal(await lease.moveInReportURI(), ""); // an empty URI is allowed
  });

  it("only the landlord can set the report", async () => {
    const { lease } = await createLease();
    for (const who of [t1, arbitrator, stranger]) {
      await assert.rejects(lease.connect(who).setMoveInReport(report("x"), ""), /NotLandlord/);
    }
  });

  it("a zero hash is rejected", async () => {
    const { lease } = await createLease(report("v1"));
    await assert.rejects(lease.connect(landlord).setMoveInReport(ZeroHash, "ipfs://x"), /ZeroHash/);
    assert.equal(await lease.moveInReportHash(), report("v1"));
  });
});
