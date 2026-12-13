import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { network } from "hardhat";
import { deployFactory } from "../test-helpers/deploy.js";
import { parseUnits, ZeroAddress, ZeroHash } from "ethers";

// Sprint 3: roommate swap. T2: a tenant requests a swap (US-12) and can cancel it (US-18).
// T3: the landlord approves or rejects it (US-13); approval opens the claim window.

const usd = (amount: string) => parseUnits(amount, 6);
const DAY = 86_400n;
const CENT = 10_000n;
const NONE = 0n; // SwapStatus.None
const REQUESTED = 1n; // SwapStatus.Requested
const APPROVED = 2n; // SwapStatus.Approved
const CLAIM_WINDOW = 3n * DAY;

describe("Roommate swap (US-12, US-13, US-18)", () => {
  let connection: Awaited<ReturnType<typeof network.create>>;
  let ethers: typeof connection.ethers;
  let landlord: any, t1: any, t2: any, t3: any, arbitrator: any, stranger: any, newcomer: any, newcomer2: any;
  let usdc: any, factory: any;

  before(async () => {
    connection = await network.create();
    ethers = connection.ethers;
    [, landlord, t1, t2, t3, arbitrator, stranger, newcomer, newcomer2] = await ethers.getSigners();
    usdc = await ethers.deployContract("MockUSDC");
    factory = await deployFactory(ethers, await usdc.getAddress());
  });

  after(async () => {
    await connection.close();
  });

  // A lease of $1,500 split 600 / 450 / 450 between t1, t2, t3, still in Funding.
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

  // The same lease, fully funded, so it is Active and swaps are open. Each tenant gets
  // their share from the faucet first, since every test pays into a new lease.
  async function activeLease() {
    const lease = await createLease();
    for (const tenant of [t1, t2, t3]) {
      const share = await lease.shareOf(tenant.address);
      await (await usdc.faucet(tenant.address, share)).wait();
      await (await usdc.connect(tenant).approve(await lease.getAddress(), share)).wait();
      await (await lease.connect(tenant).fund()).wait();
    }
    return lease;
  }

  // Coins held == fundedAmount == tokens issued × CENT.
  async function assertInvariant(lease: any) {
    const held = await usdc.balanceOf(await lease.getAddress());
    const funded = await lease.fundedAmount();
    assert.equal(held, funded, "coins held == fundedAmount");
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
      .filter((e: any) => e?.name === name)
      .map((e: any) => e.args);
  }

  // Mine a block at `timestamp`, so views and the next transaction see that time.
  async function goTo(timestamp: bigint) {
    await ethers.provider.send("evm_setNextBlockTimestamp", [Number(timestamp)]);
    await ethers.provider.send("evm_mine", []);
  }

  const request = async (lease: any, tenant: any, incoming: any, price: bigint) =>
    (await lease.connect(tenant).requestSwap(incoming.address, price)).wait();

  // ───────── US-12: request a swap ─────────

  it("US-12: a tenant requests a swap at face value; it is stored and announced", async () => {
    const lease = await activeLease();
    assert.equal(await lease.connect(t1).requestSwap.staticCall(newcomer.address, usd("600")), 0n);
    const receipt = await request(lease, t1, newcomer, usd("600"));

    const s = await lease.swapOf(0);
    assert.equal(s.incoming, newcomer.address);
    assert.equal(s.status, REQUESTED);
    assert.equal(s.price, usd("600"));
    assert.equal(s.claimsCloseAt, 0n);
    assert.equal(s.claimsTotal, 0n);

    const [ev] = eventsNamed(lease, receipt, "SwapRequested");
    assert.equal(ev.slot, 0n);
    assert.equal(ev.departing, t1.address);
    assert.equal(ev.incoming, newcomer.address);
    assert.equal(ev.price, usd("600"));
  });

  it("US-12: the price can be above the share", async () => {
    const lease = await activeLease();
    await request(lease, t2, newcomer, usd("500.25"));
    assert.equal((await lease.swapOf(1)).price, usd("500.25"));
  });

  it("US-12: the price can't be below the share or a fraction of a cent", async () => {
    const lease = await activeLease();
    await assert.rejects(lease.connect(t1).requestSwap(newcomer.address, usd("599.99")), /PriceTooLow/);
    await assert.rejects(lease.connect(t1).requestSwap(newcomer.address, 0n), /PriceTooLow/);
    await assert.rejects(lease.connect(t1).requestSwap(newcomer.address, usd("600") + 1n), /NotWholeCents/);
  });

  it("US-12: only a current tenant can request, once per slot", async () => {
    const lease = await activeLease();
    for (const who of [stranger, landlord, arbitrator]) {
      await assert.rejects(lease.connect(who).requestSwap(newcomer.address, usd("600")), /NotTenant/);
    }
    await request(lease, t1, newcomer, usd("600"));
    await assert.rejects(lease.connect(t1).requestSwap(newcomer2.address, usd("600")), /SwapExists/);
  });

  it("US-12: the incoming wallet can't be zero, the landlord, the arbitrator or a tenant", async () => {
    const lease = await activeLease();
    for (const who of [ZeroAddress, landlord.address, arbitrator.address, t1.address, t2.address]) {
      await assert.rejects(lease.connect(t1).requestSwap(who, usd("600")), /InvalidTenant/);
    }
  });

  it("US-12: a wallet can be the incoming tenant of only one open swap", async () => {
    const lease = await activeLease();
    await request(lease, t1, newcomer, usd("600"));
    await assert.rejects(lease.connect(t2).requestSwap(newcomer.address, usd("450")), /InvalidTenant/);
    // Two slots can swap at the same time with different replacements.
    await request(lease, t2, newcomer2, usd("450"));
    assert.equal((await lease.swapOf(0)).incoming, newcomer.address);
    assert.equal((await lease.swapOf(1)).incoming, newcomer2.address);
  });

  it("US-12: swaps are only possible once the lease is Active", async () => {
    const funding = await createLease();
    await assert.rejects(funding.connect(t1).requestSwap(newcomer.address, usd("600")), /WrongState/);

    const cancelled = await createLease();
    await (await cancelled.connect(landlord).cancelLease()).wait();
    await assert.rejects(cancelled.connect(t1).requestSwap(newcomer.address, usd("600")), /WrongState/);
  });

  it("US-12: a request moves no money and no tokens, and the tenant list is unchanged", async () => {
    const lease = await activeLease();
    const before = await usdc.balanceOf(t1.address);
    await request(lease, t1, newcomer, usd("700"));

    assert.equal(await usdc.balanceOf(t1.address), before);
    assert.equal(await lease.balanceOf(t1.address), 60_000n);
    assert.equal(await lease.balanceOf(newcomer.address), 0n);
    assert.equal(await lease.isTenant(t1.address), true);
    assert.equal(await lease.isTenant(newcomer.address), false);
    await assertInvariant(lease);
  });

  it("US-12: swapOf shows None for a slot with no swap", async () => {
    const lease = await activeLease();
    const s = await lease.swapOf(2);
    assert.equal(s.status, NONE);
    assert.equal(s.incoming, ZeroAddress);
  });

  // ───────── US-18: cancel a swap ─────────

  it("US-18: the departing tenant cancels a requested swap; the slot and wallet are free again", async () => {
    const lease = await activeLease();
    await request(lease, t1, newcomer, usd("600"));
    const receipt = await (await lease.connect(t1).cancelSwap(0)).wait();

    assert.deepEqual(
      eventsNamed(lease, receipt, "SwapCancelled").map((e: any) => e.slot),
      [0n],
    );
    const s = await lease.swapOf(0);
    assert.equal(s.status, NONE);
    assert.equal(s.incoming, ZeroAddress);
    assert.equal(s.price, 0n);

    // The slot can request again, and the freed wallet can be named by another slot.
    await request(lease, t2, newcomer, usd("450"));
    await request(lease, t1, newcomer2, usd("650"));
    assert.equal((await lease.swapOf(0)).price, usd("650"));
    await assertInvariant(lease);
  });

  it("US-18: only the departing tenant can cancel", async () => {
    const lease = await activeLease();
    await request(lease, t1, newcomer, usd("600"));
    for (const who of [t2, landlord, arbitrator, newcomer, stranger]) {
      await assert.rejects(lease.connect(who).cancelSwap(0), /NotTenant/);
    }
    await assert.rejects(lease.connect(t1).cancelSwap(3), /NotTenant/); // no such slot
    assert.equal((await lease.swapOf(0)).status, REQUESTED);
  });

  it("US-18: there must be an open swap to cancel", async () => {
    const lease = await activeLease();
    await assert.rejects(lease.connect(t1).cancelSwap(0), /WrongSwapStatus/);
    await request(lease, t1, newcomer, usd("600"));
    await (await lease.connect(t1).cancelSwap(0)).wait();
    await assert.rejects(lease.connect(t1).cancelSwap(0), /WrongSwapStatus/);
  });

  // ───────── US-13: landlord approves or rejects ─────────

  const approve = async (lease: any, slot: number) => (await lease.connect(landlord).approveSwap(slot)).wait();

  it("US-13: the landlord approves; the claim window opens for 3 days", async () => {
    const lease = await activeLease();
    await request(lease, t1, newcomer, usd("600"));
    const receipt = await approve(lease, 0);
    const approvedAt = BigInt((await ethers.provider.getBlock(receipt.blockNumber))!.timestamp);

    const s = await lease.swapOf(0);
    assert.equal(s.status, APPROVED);
    assert.equal(s.claimsCloseAt, approvedAt + CLAIM_WINDOW);
    assert.equal(s.incoming, newcomer.address);
    assert.equal(s.price, usd("600"));

    const [ev] = eventsNamed(lease, receipt, "SwapApproved");
    assert.equal(ev.slot, 0n);
    assert.equal(ev.claimsCloseAt, approvedAt + CLAIM_WINDOW);
  });

  it("US-13: approval moves no money and no tokens; the departing tenant is still the tenant", async () => {
    const lease = await activeLease();
    await request(lease, t1, newcomer, usd("600"));
    await approve(lease, 0);
    assert.equal(await lease.isTenant(t1.address), true);
    assert.equal(await lease.isTenant(newcomer.address), false);
    assert.equal(await lease.balanceOf(t1.address), 60_000n);
    await assertInvariant(lease);
  });

  it("US-13: only the landlord can approve or reject", async () => {
    const lease = await activeLease();
    await request(lease, t1, newcomer, usd("600"));
    for (const who of [t1, t2, newcomer, arbitrator, stranger]) {
      await assert.rejects(lease.connect(who).approveSwap(0), /NotLandlord/);
      await assert.rejects(lease.connect(who).rejectSwap(0), /NotLandlord/);
    }
    assert.equal((await lease.swapOf(0)).status, REQUESTED);
  });

  it("US-13: the landlord rejects; the request is gone and the tenant can ask again", async () => {
    const lease = await activeLease();
    await request(lease, t1, newcomer, usd("600"));
    const receipt = await (await lease.connect(landlord).rejectSwap(0)).wait();

    assert.deepEqual(
      eventsNamed(lease, receipt, "SwapRejected").map((e: any) => e.slot),
      [0n],
    );
    assert.equal((await lease.swapOf(0)).status, NONE);
    // The same replacement can be named again, by this slot or another.
    await request(lease, t1, newcomer, usd("625"));
    assert.equal((await lease.swapOf(0)).price, usd("625"));
  });

  it("US-13: only a requested swap can be approved or rejected", async () => {
    const lease = await activeLease();
    // No swap on the slot (and no such slot).
    await assert.rejects(lease.connect(landlord).approveSwap(0), /WrongSwapStatus/);
    await assert.rejects(lease.connect(landlord).rejectSwap(0), /WrongSwapStatus/);
    await assert.rejects(lease.connect(landlord).approveSwap(9), /WrongSwapStatus/);

    // Already approved: no second approval, and no rejection after approval.
    await request(lease, t1, newcomer, usd("600"));
    await approve(lease, 0);
    await assert.rejects(lease.connect(landlord).approveSwap(0), /WrongSwapStatus/);
    await assert.rejects(lease.connect(landlord).rejectSwap(0), /WrongSwapStatus/);
    assert.equal((await lease.swapOf(0)).status, APPROVED);
  });

  it("US-18: the departing tenant can still cancel after approval, during or after the window", async () => {
    const lease = await activeLease();
    await request(lease, t1, newcomer, usd("600"));
    await request(lease, t2, newcomer2, usd("450"));
    await approve(lease, 0);
    await approve(lease, 1);

    // During the window.
    await (await lease.connect(t1).cancelSwap(0)).wait();
    assert.equal((await lease.swapOf(0)).status, NONE);
    assert.equal((await lease.swapOf(0)).claimsCloseAt, 0n);

    // After it closes (the newcomer hasn't paid yet).
    await goTo((await lease.swapOf(1)).claimsCloseAt);
    await (await lease.connect(t2).cancelSwap(1)).wait();
    assert.equal((await lease.swapOf(1)).status, NONE);

    // Both wallets are free again.
    await request(lease, t3, newcomer, usd("450"));
  });
});
