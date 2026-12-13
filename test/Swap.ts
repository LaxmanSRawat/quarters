import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { network } from "hardhat";
import { deployFactory, deployClone } from "../test-helpers/deploy.js";
import { getCreateAddress, parseUnits, ZeroAddress, ZeroHash, sha256, toUtf8Bytes } from "ethers";

// Sprint 3: roommate swap. T2: a tenant requests a swap (US-12) and can cancel it (US-18).
// T3: the landlord approves or rejects it (US-13); approval opens the claim window.
// T4: the landlord files damage claims during the window, or closes it early (US-14).
// T5: the incoming tenant pays and takes over the slot in one transaction (US-15, US-16).
// T6: termsFor shows each account the swap it is part of, so the dashboard can show it.

const usd = (amount: string) => parseUnits(amount, 6);
const DAY = 86_400n;
const CENT = 10_000n;
const NONE = 0n; // SwapStatus.None
const REQUESTED = 1n; // SwapStatus.Requested
const APPROVED = 2n; // SwapStatus.Approved
const CLAIM_WINDOW = 3n * DAY;

describe("Roommate swap (US-12 to US-16, US-18)", () => {
  let connection: Awaited<ReturnType<typeof network.create>>;
  let lens: any; // LeaseLens: termsFor and getTenants (sprint 4 T1)
  let ethers: typeof connection.ethers;
  let landlord: any, t1: any, t2: any, t3: any, arbitrator: any, stranger: any, newcomer: any, newcomer2: any;
  let usdc: any, factory: any;

  before(async () => {
    connection = await network.create();
    ethers = connection.ethers;
    lens = await ethers.deployContract("LeaseLens");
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

  // ───────── US-14: damage claims during the window ─────────

  const evidence = sha256(toUtf8Bytes("photos of the bedroom wall"));

  // t1's slot (share $600) swapping to newcomer, approved, so the window is open.
  async function approvedSwap() {
    const lease = await activeLease();
    await request(lease, t1, newcomer, usd("600"));
    await approve(lease, 0);
    return lease;
  }

  const claim = async (lease: any, amount: bigint, description = "Hole in bedroom wall", hash = evidence, uri = "ipfs://wall") =>
    (await lease.connect(landlord).fileSwapClaim(0, amount, description, hash, uri)).wait();

  it("US-14: the landlord files a claim; the total is stored and the event itemizes it", async () => {
    const lease = await approvedSwap();
    const receipt = await claim(lease, usd("120.50"));

    assert.equal((await lease.swapOf(0)).claimsTotal, usd("120.50"));
    const [ev] = eventsNamed(lease, receipt, "SwapClaimFiled");
    assert.equal(ev.slot, 0n);
    assert.equal(ev.amount, usd("120.50"));
    assert.equal(ev.description, "Hole in bedroom wall");
    assert.equal(ev.evidenceHash, evidence);
    assert.equal(ev.evidenceURI, "ipfs://wall");
  });

  it("US-14: claims add up to at most the departing share", async () => {
    const lease = await approvedSwap();
    await claim(lease, usd("400"));
    await claim(lease, usd("199.99"));
    await assert.rejects(claim(lease, usd("0.02")), /ClaimsExceedShare/);
    await claim(lease, usd("0.01")); // exactly the $600 share
    assert.equal((await lease.swapOf(0)).claimsTotal, usd("600"));
    await assert.rejects(claim(lease, usd("0.01")), /ClaimsExceedShare/);
  });

  it("US-14: a claim needs a whole-cent amount, a description and an evidence hash; the URI is optional", async () => {
    const lease = await approvedSwap();
    await assert.rejects(claim(lease, 0n), /ZeroAmount/);
    await assert.rejects(claim(lease, usd("10") + 1n), /NotWholeCents/);
    await assert.rejects(claim(lease, usd("10"), ""), /EmptyDescription/);
    await assert.rejects(claim(lease, usd("10"), "Stained carpet", ZeroHash), /ZeroHash/);

    const receipt = await claim(lease, usd("10"), "Stained carpet", evidence, "");
    assert.equal(eventsNamed(lease, receipt, "SwapClaimFiled")[0].evidenceURI, "");
    assert.equal((await lease.swapOf(0)).claimsTotal, usd("10"));
  });

  it("US-14: claims are accepted up to one second before the window closes, not at it", async () => {
    const lease = await approvedSwap();
    const closeAt = (await lease.swapOf(0)).claimsCloseAt;

    await ethers.provider.send("evm_setNextBlockTimestamp", [Number(closeAt - 1n)]);
    await claim(lease, usd("50"));

    // A fixed gas limit skips estimation, so the call is mined (and reverts) at closeAt.
    await ethers.provider.send("evm_setNextBlockTimestamp", [Number(closeAt)]);
    await assert.rejects(
      lease.connect(landlord).fileSwapClaim(0, usd("50"), "Late claim", evidence, "", { gasLimit: 300_000 }),
      /ClaimWindowClosed/,
    );
    assert.equal(BigInt((await ethers.provider.getBlock("latest"))!.timestamp), closeAt);
    assert.equal((await lease.swapOf(0)).claimsTotal, usd("50"));
  });

  it("US-14: the landlord can close the window early; no claims after that", async () => {
    const lease = await approvedSwap();
    await claim(lease, usd("75"));
    const receipt = await (await lease.connect(landlord).closeClaims(0)).wait();
    const closedAt = BigInt((await ethers.provider.getBlock(receipt.blockNumber))!.timestamp);

    assert.equal((await lease.swapOf(0)).claimsCloseAt, closedAt);
    const [ev] = eventsNamed(lease, receipt, "SwapClaimsClosed");
    assert.equal(ev.slot, 0n);
    assert.equal(ev.closedAt, closedAt);

    await assert.rejects(claim(lease, usd("1")), /ClaimWindowClosed/);
    await assert.rejects(lease.connect(landlord).closeClaims(0), /ClaimWindowClosed/);
    assert.equal((await lease.swapOf(0)).claimsTotal, usd("75"));
  });

  it("US-14: the window can't be closed once it has run out", async () => {
    const lease = await approvedSwap();
    await goTo((await lease.swapOf(0)).claimsCloseAt);
    await assert.rejects(lease.connect(landlord).closeClaims(0), /ClaimWindowClosed/);
  });

  it("US-14: only the landlord can file claims or close the window", async () => {
    const lease = await approvedSwap();
    for (const who of [t1, t2, newcomer, arbitrator, stranger]) {
      await assert.rejects(lease.connect(who).fileSwapClaim(0, usd("10"), "x", evidence, ""), /NotLandlord/);
      await assert.rejects(lease.connect(who).closeClaims(0), /NotLandlord/);
    }
  });

  it("US-14: claims need an approved swap", async () => {
    const lease = await activeLease();
    await assert.rejects(claim(lease, usd("10")), /WrongSwapStatus/); // no swap
    await assert.rejects(lease.connect(landlord).closeClaims(0), /WrongSwapStatus/);
    await request(lease, t1, newcomer, usd("600"));
    await assert.rejects(claim(lease, usd("10")), /WrongSwapStatus/); // not yet approved
    await assert.rejects(lease.connect(landlord).closeClaims(0), /WrongSwapStatus/);
  });

  it("US-14: filing claims moves no money and no tokens", async () => {
    const lease = await approvedSwap();
    const landlordBefore = await usdc.balanceOf(landlord.address);
    const t1Before = await usdc.balanceOf(t1.address);
    await claim(lease, usd("300"));
    assert.equal(await usdc.balanceOf(landlord.address), landlordBefore);
    assert.equal(await usdc.balanceOf(t1.address), t1Before);
    assert.equal(await lease.balanceOf(t1.address), 60_000n);
    await assertInvariant(lease);
  });

  it("US-18: cancelling drops the claims; a new swap on the slot starts clean", async () => {
    const lease = await approvedSwap();
    await claim(lease, usd("250"));
    await (await lease.connect(t1).cancelSwap(0)).wait();

    await request(lease, t1, newcomer2, usd("600"));
    await approve(lease, 0);
    const s = await lease.swapOf(0);
    assert.equal(s.claimsTotal, 0n);
    assert.equal(s.incoming, newcomer2.address);
  });

  // ───────── US-15: atomic completion ─────────

  // t1's slot (share $600) swapping to newcomer at `price`, approved, with `claims` filed
  // and the window closed. The newcomer has the price and has approved the lease for it.
  async function readySwap(price = usd("600"), claims: bigint[] = []) {
    const lease = await activeLease();
    await request(lease, t1, newcomer, price);
    await approve(lease, 0);
    for (const amount of claims) await claim(lease, amount);
    await goTo((await lease.swapOf(0)).claimsCloseAt);
    await (await usdc.faucet(newcomer.address, price)).wait();
    await (await usdc.connect(newcomer).approve(await lease.getAddress(), price)).wait();
    return lease;
  }

  const complete = async (lease: any, who = newcomer) => (await lease.connect(who).completeSwap(0)).wait();

  it("US-15: the newcomer pays; the leaver gets price minus claims, the landlord gets the claims", async () => {
    const lease = await readySwap(usd("650"), [usd("100"), usd("20.50")]);
    const [t1Before, landlordBefore, newcomerBefore] = await Promise.all(
      [t1, landlord, newcomer].map((w) => usdc.balanceOf(w.address)),
    );
    const receipt = await complete(lease);

    assert.equal(await usdc.balanceOf(t1.address), t1Before + usd("529.50"));
    assert.equal(await usdc.balanceOf(landlord.address), landlordBefore + usd("120.50"));
    assert.equal(await usdc.balanceOf(newcomer.address), newcomerBefore - usd("650"));

    const [ev] = eventsNamed(lease, receipt, "SwapCompleted");
    assert.equal(ev.slot, 0n);
    assert.equal(ev.departing, t1.address);
    assert.equal(ev.incoming, newcomer.address);
    assert.equal(ev.paidToDeparting, usd("529.50"));
    assert.equal(ev.paidToLandlord, usd("120.50"));
  });

  it("US-15: the share tokens and the slot move to the newcomer in the same transaction", async () => {
    const lease = await readySwap();
    await complete(lease);

    assert.equal(await lease.balanceOf(t1.address), 0n);
    assert.equal(await lease.balanceOf(newcomer.address), 60_000n);
    assert.equal(await lease.totalSupply(), 150_000n);
    const [tenants, shares, paid] = await lens.getTenants(lease);
    assert.deepEqual([...tenants], [newcomer.address, t2.address, t3.address]);
    assert.deepEqual([...shares], [usd("600"), usd("450"), usd("450")]);
    assert.deepEqual([...paid], [true, true, true]);
    assert.equal(await lease.isTenant(t1.address), false);
    assert.equal(await lease.isTenant(newcomer.address), true);
    assert.equal(await lease.hasPaid(newcomer.address), true);
    assert.equal(await lease.shareOf(newcomer.address), usd("600"));
    assert.equal((await lens.termsFor(lease, t1.address)).isTenant, false);
  });

  it("US-15: the deposit stays in the lease and the invariant holds", async () => {
    const lease = await readySwap(usd("700"), [usd("250")]);
    const held = await usdc.balanceOf(await lease.getAddress());
    await assertInvariant(lease);
    await complete(lease);
    assert.equal(await usdc.balanceOf(await lease.getAddress()), held);
    assert.equal(await lease.fundedAmount(), usd("1500"));
    await assertInvariant(lease);
    assert.equal(await lease.state(), 1n); // still Active
  });

  it("US-15: with no claims the leaver gets the whole price; with claims equal to the share the landlord gets them", async () => {
    const clean = await readySwap(usd("640"));
    const t1Before = await usdc.balanceOf(t1.address);
    const landlordBefore = await usdc.balanceOf(landlord.address);
    await complete(clean);
    assert.equal(await usdc.balanceOf(t1.address), t1Before + usd("640"));
    assert.equal(await usdc.balanceOf(landlord.address), landlordBefore);

    // Claims take the whole $600 share at a $600 price: the leaver gets nothing.
    const full = await readySwap(usd("600"), [usd("600")]);
    const t1Before2 = await usdc.balanceOf(t1.address);
    const landlordBefore2 = await usdc.balanceOf(landlord.address);
    const receipt = await complete(full);
    assert.equal(await usdc.balanceOf(t1.address), t1Before2);
    assert.equal(await usdc.balanceOf(landlord.address), landlordBefore2 + usd("600"));
    assert.equal(eventsNamed(full, receipt, "SwapCompleted")[0].paidToDeparting, 0n);
  });

  it("US-15: only the named newcomer can complete", async () => {
    const lease = await readySwap();
    for (const who of [t1, t2, landlord, arbitrator, stranger, newcomer2]) {
      await assert.rejects(lease.connect(who).completeSwap(0), /NotIncoming/);
    }
  });

  it("US-15: the swap must be approved and its window closed", async () => {
    const lease = await activeLease();
    await assert.rejects(lease.connect(newcomer).completeSwap(0), /WrongSwapStatus/); // no swap
    await request(lease, t1, newcomer, usd("600"));
    await assert.rejects(lease.connect(newcomer).completeSwap(0), /WrongSwapStatus/); // not approved
    await approve(lease, 0);
    await (await usdc.faucet(newcomer.address, usd("600"))).wait();
    await (await usdc.connect(newcomer).approve(await lease.getAddress(), usd("600"))).wait();

    // One second before the close it is refused; at the close it goes through.
    const closeAt = (await lease.swapOf(0)).claimsCloseAt;
    await ethers.provider.send("evm_setNextBlockTimestamp", [Number(closeAt - 1n)]);
    await assert.rejects(lease.connect(newcomer).completeSwap(0, { gasLimit: 500_000 }), /ClaimWindowOpen/);
    await ethers.provider.send("evm_setNextBlockTimestamp", [Number(closeAt)]);
    await complete(lease);
    assert.equal(await lease.isTenant(newcomer.address), true);
  });

  it("US-15: after the landlord closes the window early, the newcomer can complete at once", async () => {
    const lease = await activeLease();
    await request(lease, t1, newcomer, usd("600"));
    await approve(lease, 0);
    await claim(lease, usd("30"));
    await (await lease.connect(landlord).closeClaims(0)).wait();
    await (await usdc.faucet(newcomer.address, usd("600"))).wait();
    await (await usdc.connect(newcomer).approve(await lease.getAddress(), usd("600"))).wait();
    await complete(lease);
    assert.equal(await lease.isTenant(newcomer.address), true);
  });

  it("US-15: a short allowance or balance reverts and nothing moves", async () => {
    const lease = await readySwap(usd("600"), [usd("100")]);
    await (await usdc.connect(newcomer).approve(await lease.getAddress(), usd("599.99"))).wait();
    await assert.rejects(lease.connect(newcomer).completeSwap(0), /ERC20InsufficientAllowance/);

    // Enough allowance, but the newcomer moved most of the money away.
    await (await usdc.connect(newcomer).approve(await lease.getAddress(), usd("600"))).wait();
    const balance = await usdc.balanceOf(newcomer.address);
    await (await usdc.connect(newcomer).transfer(stranger.address, balance - usd("10"))).wait();
    await assert.rejects(lease.connect(newcomer).completeSwap(0), /ERC20InsufficientBalance/);

    assert.equal(await lease.isTenant(t1.address), true);
    assert.equal(await lease.balanceOf(t1.address), 60_000n);
    assert.equal((await lease.swapOf(0)).status, APPROVED);
    assert.equal((await lease.swapOf(0)).claimsTotal, usd("100"));
  });

  // ───────── US-16: the newcomer starts clean ─────────

  it("US-16: the swap is gone; no claims against the old share after completion", async () => {
    const lease = await readySwap(usd("600"), [usd("80")]);
    await complete(lease);
    const s = await lease.swapOf(0);
    assert.equal(s.status, NONE);
    assert.equal(s.claimsTotal, 0n);
    await assert.rejects(claim(lease, usd("10")), /WrongSwapStatus/);
    await assert.rejects(lease.connect(landlord).closeClaims(0), /WrongSwapStatus/);
  });

  it("US-16: the newcomer can swap again like any tenant; the leaver no longer can", async () => {
    const lease = await readySwap();
    await complete(lease);

    await assert.rejects(lease.connect(t1).requestSwap(stranger.address, usd("600")), /NotTenant/);
    await assert.rejects(lease.connect(t1).cancelSwap(0), /NotTenant/);

    // A fresh swap on the same slot starts with no claims. The leaver is no longer a
    // tenant, so it could even be named as a replacement.
    await request(lease, newcomer, t1, usd("600"));
    await approve(lease, 0);
    const s = await lease.swapOf(0);
    assert.equal(s.incoming, t1.address);
    assert.equal(s.claimsTotal, 0n);
  });

  it("US-16: the newcomer's share tokens still can't be transferred (US-11)", async () => {
    const lease = await readySwap();
    await complete(lease);
    await assert.rejects(lease.connect(newcomer).transfer(t1.address, 1n), /TransfersDisabled/);
    await assert.rejects(lease.connect(t1).transfer(newcomer.address, 0n), /TransfersDisabled/);
  });

  // ───────── T6: termsFor shows the account's swap ─────────

  it("T6: with no swap, termsFor shows status None for tenants and outsiders", async () => {
    const lease = await activeLease();
    for (const who of [t1, newcomer, stranger]) {
      const t = await lens.termsFor(lease, who.address);
      assert.equal(t.mySwap.status, NONE);
      assert.equal(t.mySwapSlot, 0n);
      assert.equal(t.isIncoming, false);
    }
  });

  it("T6: the departing and the incoming tenant both see the swap, from their side", async () => {
    const lease = await activeLease();
    await request(lease, t2, newcomer, usd("475")); // slot 1

    const leaver = await lens.termsFor(lease, t2.address);
    assert.equal(leaver.mySwap.status, REQUESTED);
    assert.equal(leaver.mySwap.incoming, newcomer.address);
    assert.equal(leaver.mySwap.price, usd("475"));
    assert.equal(leaver.mySwapSlot, 1n);
    assert.equal(leaver.isIncoming, false);

    const incoming = await lens.termsFor(lease, newcomer.address);
    assert.equal(incoming.isTenant, false);
    assert.equal(incoming.myShare, 0n);
    assert.equal(incoming.mySwap.status, REQUESTED);
    assert.equal(incoming.mySwap.price, usd("475"));
    assert.equal(incoming.mySwapSlot, 1n);
    assert.equal(incoming.isIncoming, true);

    // Other tenants and outsiders aren't part of it.
    for (const who of [t1, t3, stranger, landlord]) {
      assert.equal((await lens.termsFor(lease, who.address)).mySwap.status, NONE);
    }
  });

  it("T6: termsFor follows the swap through approval and claims", async () => {
    const lease = await activeLease();
    await request(lease, t2, newcomer, usd("450"));
    const receipt = await approve(lease, 1);
    const approvedAt = BigInt((await ethers.provider.getBlock(receipt.blockNumber))!.timestamp);
    await (await lease.connect(landlord).fileSwapClaim(1, usd("45"), "Broken blind", evidence, "")).wait();

    for (const who of [t2, newcomer]) {
      const t = await lens.termsFor(lease, who.address);
      assert.equal(t.mySwap.status, APPROVED);
      assert.equal(t.mySwap.claimsCloseAt, approvedAt + CLAIM_WINDOW);
      assert.equal(t.mySwap.claimsTotal, usd("45"));
    }
  });

  it("T6: after a cancel or a completion, nobody sees the swap any more", async () => {
    const cancelled = await activeLease();
    await request(cancelled, t2, newcomer, usd("450"));
    await (await cancelled.connect(t2).cancelSwap(1)).wait();
    for (const who of [t2, newcomer]) {
      const t = await lens.termsFor(cancelled, who.address);
      assert.equal(t.mySwap.status, NONE);
      assert.equal(t.isIncoming, false);
    }

    const completed = await readySwap();
    await complete(completed);
    const newTenant = await lens.termsFor(completed, newcomer.address);
    assert.equal(newTenant.isTenant, true);
    assert.equal(newTenant.myShare, usd("600"));
    assert.equal(newTenant.mySwap.status, NONE);
    assert.equal(newTenant.isIncoming, false);
    assert.equal((await lens.termsFor(completed, t1.address)).mySwap.status, NONE);
  });

  // ───────── Reentrancy ─────────

  describe("a departing tenant can't re-enter while being paid", () => {
    let coin: any;
    const COMPLETE_SWAP = 3; // ReentrantTenant.Attack
    const REQUEST_SWAP = 4;

    before(async () => {
      coin = await ethers.deployContract("HookCoin");
    });

    // A HookCoin lease where slot 0 is an attacker contract and slot 1 is t2, both paid.
    // The attacker asks to swap to newcomer at $600, the landlord approves and closes the
    // window, and the newcomer is ready to pay. The coin calls the attacker back when paid.
    async function attackSetup() {
      const nonce = await ethers.provider.getTransactionCount(landlord.address);
      const attackerNonce = await ethers.provider.getTransactionCount(t3.address);
      const leaseAddress = getCreateAddress({ from: landlord.address, nonce });
      const attackerAddress = getCreateAddress({ from: t3.address, nonce: attackerNonce });

      const now = BigInt((await ethers.provider.getBlock("latest"))!.timestamp);
      const p = {
        monthlyRent: usd("1500"),
        depositTotal: usd("1000"),
        tenants: [attackerAddress, t2.address],
        shares: [usd("600"), usd("400")],
        arbitrator: arbitrator.address,
        fundingDeadline: now + 7n * DAY,
        leaseEnd: now + 365n * DAY,
        moveInReportHash: ZeroHash,
        moveInReportURI: "",
      };
      const lease = await deployClone(ethers, await factory.implementation(), landlord);
      assert.equal(await lease.getAddress(), leaseAddress);
      await (await lease.initialize(0n, landlord.address, await coin.getAddress(), p)).wait();
      const attacker = await ethers.deployContract("ReentrantTenant", [leaseAddress, await coin.getAddress()], t3);
      assert.equal(await attacker.getAddress(), attackerAddress);

      await (await coin.faucet(attackerAddress, usd("600"))).wait();
      await (await attacker.fund(usd("600"))).wait();
      await (await coin.faucet(t2.address, usd("400"))).wait();
      await (await coin.connect(t2).approve(leaseAddress, usd("400"))).wait();
      await (await lease.connect(t2).fund()).wait();

      await (await attacker.requestSwap(newcomer.address, usd("600"))).wait();
      await (await lease.connect(landlord).approveSwap(0)).wait();
      await (await lease.connect(landlord).closeClaims(0)).wait();
      await (await coin.faucet(newcomer.address, usd("600"))).wait();
      await (await coin.connect(newcomer).approve(leaseAddress, usd("600"))).wait();
      await (await coin.setHooked(attackerAddress, true)).wait();
      return { lease, attacker, newcomerBalance: await coin.balanceOf(newcomer.address) };
    }

    async function assertNothingMoved(lease: any, attacker: any, newcomerBalance: bigint) {
      const attackerAddress = await attacker.getAddress();
      assert.equal(await lease.isTenant(attackerAddress), true);
      assert.equal(await lease.isTenant(newcomer.address), false);
      assert.equal(await lease.balanceOf(attackerAddress), 60_000n);
      assert.equal(await coin.balanceOf(attackerAddress), 0n);
      assert.equal(await coin.balanceOf(newcomer.address), newcomerBalance);
      assert.equal((await lease.swapOf(0)).status, APPROVED);
    }

    it("re-entering completeSwap is blocked", async () => {
      const { lease, attacker, newcomerBalance } = await attackSetup();
      await (await attacker.setAttack(COMPLETE_SWAP)).wait();
      await assert.rejects(lease.connect(newcomer).completeSwap(0), /ReentrancyGuardReentrantCall/);
      await assertNothingMoved(lease, attacker, newcomerBalance);
    });

    it("selling the slot again from inside the payment fails: it has already changed hands", async () => {
      const { lease, attacker, newcomerBalance } = await attackSetup();
      await (await attacker.setAttack(REQUEST_SWAP)).wait();
      await assert.rejects(lease.connect(newcomer).completeSwap(0), /NotTenant/);
      await assertNothingMoved(lease, attacker, newcomerBalance);
    });

    it("the same contract tenant is paid normally when it doesn't attack", async () => {
      const { lease, attacker } = await attackSetup();
      await (await lease.connect(newcomer).completeSwap(0)).wait();
      assert.equal(await coin.balanceOf(await attacker.getAddress()), usd("600"));
      assert.equal(await lease.isTenant(newcomer.address), true);
    });
  });
});
