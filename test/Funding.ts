import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { network } from "hardhat";
import { deployFactory } from "../test-helpers/deploy.js";
import { parseUnits, ZeroAddress, ZeroHash, sha256, toUtf8Bytes } from "ethers";

// Sprint 2, T2: tenants pay their shares and receive share tokens (US-06, US-07).
// Also: the move-in report locks for good at the first deposit (US-05 carry-over), and a
// paid tenant who walks away gets 100% back (US-26).

const usd = (amount: string) => parseUnits(amount, 6);
const DAY = 86_400n;
const CENT = 10_000n;
const FUNDING = 0n;
const ACTIVE = 1n;

describe("Funding (US-06, US-07, US-08)", () => {
  let connection: Awaited<ReturnType<typeof network.create>>;
  let lens: any; // LeaseLens: termsFor and getTenants (sprint 4 T1)
  let ethers: typeof connection.ethers;
  let landlord: any, t1: any, t2: any, t3: any, arbitrator: any, stranger: any, newcomer: any;
  let usdc: any, factory: any;

  before(async () => {
    connection = await network.create();
    ethers = connection.ethers;
    lens = await ethers.deployContract("LeaseLens");
    [, landlord, t1, t2, t3, arbitrator, stranger, newcomer] = await ethers.getSigners();
    usdc = await ethers.deployContract("MockUSDC");
    factory = await deployFactory(ethers, await usdc.getAddress());
    for (const who of [t1, t2, t3, stranger, newcomer, landlord, arbitrator]) {
      await (await usdc.faucet(who.address, usd("10000"))).wait();
    }
  });

  after(async () => {
    await connection.close();
  });

  // A fresh lease: $1,500 split 600 / 450 / 450 between t1, t2, t3.
  async function createLease(shares = [usd("600"), usd("450"), usd("450")], total = usd("1500")) {
    const now = BigInt((await ethers.provider.getBlock("latest"))!.timestamp);
    const params = {
      monthlyRent: usd("1500"),
      depositTotal: total,
      tenants: [t1.address, t2.address, t3.address],
      shares,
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

  // Approve then fund, as the UI will.
  async function pay(lease: any, tenant: any) {
    const share = await lease.shareOf(tenant.address);
    await (await usdc.connect(tenant).approve(await lease.getAddress(), share)).wait();
    return (await lease.connect(tenant).fund()).wait();
  }

  // Coins held == fundedAmount == tokens issued × CENT.
  async function assertInvariant(lease: any) {
    const held = await usdc.balanceOf(await lease.getAddress());
    const funded = await lease.fundedAmount();
    const supply = await lease.totalSupply();
    assert.equal(held, funded, "coins held == fundedAmount");
    assert.equal(supply * CENT, funded, "tokens × CENT == fundedAmount");
  }

  function eventsNamed(lease: any, receipt: any, name: string) {
    return receipt.logs
      .map((l: any) => {
        try {
          return lease.interface.parseLog(l);
        } catch {
          return null; // the coin's own Transfer/Approval logs
        }
      })
      .filter((e: any) => e?.name === name);
  }

  // ───────── US-06: pay your share ─────────

  it("US-06: a tenant pays exactly their share into the lease", async () => {
    const lease = await createLease();
    const before = await usdc.balanceOf(t1.address);
    const receipt = await pay(lease, t1);

    assert.equal(await usdc.balanceOf(t1.address), before - usd("600"));
    assert.equal(await usdc.balanceOf(await lease.getAddress()), usd("600"));
    assert.equal(await lease.fundedAmount(), usd("600"));
    assert.equal(await lease.hasPaid(t1.address), true);
    assert.equal(await lease.hasPaid(t2.address), false);
    assert.equal((await lens.termsFor(lease, t1.address)).myPaid, true);

    const [ev] = eventsNamed(lease, receipt, "Funded");
    assert.equal(ev.args.tenant, t1.address);
    assert.equal(ev.args.index, 0n);
    assert.equal(ev.args.amount, usd("600"));
    await assertInvariant(lease);
  });

  it("US-06: a second payment from the same tenant is rejected", async () => {
    const lease = await createLease();
    await pay(lease, t1);
    await (await usdc.connect(t1).approve(await lease.getAddress(), usd("600"))).wait();
    await assert.rejects(lease.connect(t1).fund(), /AlreadyPaid/);
    assert.equal(await lease.fundedAmount(), usd("600"));
  });

  it("US-06: only a tenant on the lease can pay", async () => {
    const lease = await createLease();
    for (const who of [stranger, landlord, arbitrator]) {
      await (await usdc.connect(who).approve(await lease.getAddress(), usd("600"))).wait();
      await assert.rejects(lease.connect(who).fund(), /NotTenant/);
    }
    assert.equal(await lease.fundedAmount(), 0n);
  });

  it("US-06: paying without enough allowance fails and changes nothing", async () => {
    const lease = await createLease();
    await (await usdc.connect(t1).approve(await lease.getAddress(), usd("599.99"))).wait();
    await assert.rejects(lease.connect(t1).fund(), /ERC20InsufficientAllowance/);
    assert.equal(await lease.fundedAmount(), 0n);
    assert.equal(await lease.hasPaid(t1.address), false);
    assert.equal(await lease.reportLocked(), false);
    await assertInvariant(lease);
  });

  it("US-06: paying without enough balance fails", async () => {
    const lease = await createLease();
    const balance = await usdc.balanceOf(t2.address);
    await (await usdc.connect(t2).transfer(stranger.address, balance - usd("100"))).wait(); // leave $100
    await (await usdc.connect(t2).approve(await lease.getAddress(), usd("450"))).wait();
    await assert.rejects(lease.connect(t2).fund(), /ERC20InsufficientBalance/);
    await (await usdc.faucet(t2.address, usd("5000"))).wait(); // top back up for later tests
  });

  it("US-06: paying works one second before the deadline, not at it", async () => {
    const lease = await createLease();
    const deadline = await lease.fundingDeadline();
    for (const who of [t1, t2]) {
      await (await usdc.connect(who).approve(await lease.getAddress(), await lease.shareOf(who.address))).wait();
    }
    await ethers.provider.send("evm_setNextBlockTimestamp", [Number(deadline - 1n)]);
    await (await lease.connect(t1).fund()).wait();

    await ethers.provider.send("evm_setNextBlockTimestamp", [Number(deadline)]);
    await assert.rejects(lease.connect(t2).fund(), /FundingClosed/);
  });

  it("US-06: a cancelled lease takes no payments", async () => {
    const lease = await createLease();
    await (await lease.connect(landlord).cancelLease()).wait();
    await (await usdc.connect(t1).approve(await lease.getAddress(), usd("600"))).wait();
    await assert.rejects(lease.connect(t1).fund(), /WrongState/);
  });

  // ───────── US-07: share tokens ─────────

  it("US-07: tokens are minted 1:1 with cents paid", async () => {
    const lease = await createLease();
    await pay(lease, t1);
    await pay(lease, t2);
    assert.equal(await lease.balanceOf(t1.address), 60_000n); // shows as 600.00
    assert.equal(await lease.balanceOf(t2.address), 45_000n); // 450.00
    assert.equal(await lease.balanceOf(t3.address), 0n);
    assert.equal(await lease.totalSupply(), 105_000n);
    await assertInvariant(lease);
  });

  it("US-07: an uneven split mints the extra cent to the right tenant", async () => {
    const lease = await createLease([usd("333.34"), usd("333.33"), usd("333.33")], usd("1000"));
    await pay(lease, t1);
    await pay(lease, t2);
    assert.equal(await lease.balanceOf(t1.address), 33_334n);
    assert.equal(await lease.balanceOf(t2.address), 33_333n);
    await assertInvariant(lease);
  });

  it("US-07: getTenants shows which slots have paid", async () => {
    const lease = await createLease();
    await pay(lease, t2);
    const [tenants, shares, paid] = await lens.getTenants(lease);
    assert.deepEqual([...tenants], [t1.address, t2.address, t3.address]);
    assert.deepEqual([...shares], [usd("600"), usd("450"), usd("450")]);
    assert.deepEqual([...paid], [false, true, false]);
  });

  // ───────── US-08: activation ─────────

  it("US-08: the lease stays in Funding until the last share arrives, then activates", async () => {
    const lease = await createLease();
    const r1 = await pay(lease, t1);
    const r2 = await pay(lease, t2);
    assert.equal(await lease.state(), FUNDING);
    assert.equal(eventsNamed(lease, r1, "LeaseActivated").length, 0);
    assert.equal(eventsNamed(lease, r2, "LeaseActivated").length, 0);

    const r3 = await pay(lease, t3);
    assert.equal(await lease.state(), ACTIVE);
    const [ev] = eventsNamed(lease, r3, "LeaseActivated");
    assert.equal(ev.args.depositTotal, usd("1500"));
    assert.equal(eventsNamed(lease, r3, "Funded").length, 1); // the last payment is still recorded
    assert.equal((await lens.termsFor(lease, t1.address)).state, ACTIVE);

    assert.equal(await lease.fundedAmount(), usd("1500"));
    assert.equal(await lease.totalSupply(), 150_000n);
    await assertInvariant(lease);
  });

  it("US-08: an uneven split activates on the exact total", async () => {
    const lease = await createLease([usd("333.34"), usd("333.33"), usd("333.33")], usd("1000"));
    for (const who of [t3, t1, t2]) await pay(lease, who); // order doesn't matter
    assert.equal(await lease.state(), ACTIVE);
    await assertInvariant(lease);
  });

  it("US-08: once Active, nobody can pay, walk away, cancel, refill or change the report", async () => {
    const lease = await createLease();
    for (const who of [t1, t2, t3]) await pay(lease, who);

    await (await usdc.connect(t1).approve(await lease.getAddress(), usd("600"))).wait();
    await assert.rejects(lease.connect(t1).fund(), /WrongState/);
    await assert.rejects(lease.connect(t2).walkAway(), /WrongState/);
    await assert.rejects(lease.connect(landlord).cancelLease(), /WrongState/);
    await assert.rejects(lease.connect(landlord).fillSlot(0, newcomer.address), /WrongState/);
    await assert.rejects(lease.connect(landlord).setMoveInReport(sha256(toUtf8Bytes("v2")), ""), /ReportLocked/);
    await assertInvariant(lease);
  });

  it("US-08: a refilled slot must be paid before the lease activates", async () => {
    const lease = await createLease();
    await pay(lease, t2);
    await (await lease.connect(t2).walkAway()).wait();
    await pay(lease, t1);
    await pay(lease, t3);
    assert.equal(await lease.state(), FUNDING); // slot 1 is open and unpaid

    await (await lease.connect(landlord).fillSlot(1, newcomer.address)).wait();
    assert.equal(await lease.state(), FUNDING);
    await pay(lease, newcomer);
    assert.equal(await lease.state(), ACTIVE);
    assert.equal(await lease.balanceOf(t2.address), 0n);
    await assertInvariant(lease);
  });

  // ───────── US-05 carry-over: the report locks at the first deposit ─────────

  it("US-05: the move-in report locks at the first deposit", async () => {
    const lease = await createLease();
    await (await lease.connect(landlord).setMoveInReport(sha256(toUtf8Bytes("v1")), "")).wait();
    await pay(lease, t1);
    assert.equal(await lease.reportLocked(), true);
    await assert.rejects(lease.connect(landlord).setMoveInReport(sha256(toUtf8Bytes("v2")), ""), /ReportLocked/);
  });

  it("US-05: the report stays locked even after that payer walks away", async () => {
    const lease = await createLease();
    await pay(lease, t1);
    await (await lease.connect(t1).walkAway()).wait();
    assert.equal(await lease.fundedAmount(), 0n);
    await assert.rejects(lease.connect(landlord).setMoveInReport(sha256(toUtf8Bytes("v2")), ""), /ReportLocked/);
  });

  // ───────── US-26: a paid tenant walks away ─────────

  it("US-26: a paid tenant who walks away gets 100% back and their tokens burn", async () => {
    const lease = await createLease();
    await pay(lease, t1);
    await pay(lease, t2);
    const before = await usdc.balanceOf(t2.address);

    const receipt = await (await lease.connect(t2).walkAway()).wait();
    const [ev] = eventsNamed(lease, receipt, "TenantWithdrew");
    assert.equal(ev.args.refunded, usd("450"));

    assert.equal(await usdc.balanceOf(t2.address), before + usd("450"));
    assert.equal(await lease.balanceOf(t2.address), 0n);
    assert.equal(await lease.fundedAmount(), usd("600"));
    const [tenants, , paid] = await lens.getTenants(lease);
    assert.equal(tenants[1], ZeroAddress);
    assert.equal(paid[1], false);
    await assertInvariant(lease);
  });

  it("US-26: a refilled slot starts unpaid and the new tenant pays it", async () => {
    const lease = await createLease();
    await pay(lease, t2);
    await (await lease.connect(t2).walkAway()).wait();
    await (await lease.connect(landlord).fillSlot(1, newcomer.address)).wait();

    assert.equal(await lease.hasPaid(newcomer.address), false);
    await pay(lease, newcomer);
    assert.equal(await lease.balanceOf(newcomer.address), 45_000n);
    assert.equal(await lease.fundedAmount(), usd("450"));
    await assertInvariant(lease);
  });
});
