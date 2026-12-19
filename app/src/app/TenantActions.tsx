// Tenant and incoming-tenant actions (sprint 6 T4). Each one sends exactly the call the
// contract would accept, says what it is waiting for, and explains a revert in plain words.

import { useState, type FormEvent } from "react";
import { Contract, ZeroHash, isAddress, getAddress, type ContractTransactionResponse } from "ethers";
import { formatUsd, parseUsd, sameAddress, HANDOVER_PATH, handoverBytes, handoverNameProblem } from "@quarters/shared";
import usdcAbi from "@quarters/shared/abi/MockUSDC.json";
import { useWallet } from "./wallet.tsx";
import { NETWORK } from "./config.ts";
import { leaseAt } from "./chain.ts";
import { explainError } from "./revert.ts";
import { fmtDate, nowSec } from "./format.ts";
import type { Swap, Dispute } from "./snapshot.ts";
import { EvidencePicker, toFiles, type Picked } from "./Evidence.tsx";
import { saveEvidence } from "./locker.ts";

type Step = (signer: Awaited<ReturnType<ReturnType<typeof useWallet>["signer"]>>) => Promise<ContractTransactionResponse | null>;

/** Run one or more transactions in order, with a line of status for each. */
export function useSend(onChanged: () => void) {
  const w = useWallet();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (steps: [label: string, step: Step][]) => {
    setError(null);
    try {
      const signer = await w.signer();
      for (const [label, step] of steps) {
        setBusy(label);
        const tx = await step(signer);
        if (tx) await tx.wait();
      }
      setBusy(null);
      onChanged();
      return true;
    } catch (e) {
      setBusy(null);
      setError(explainError(e));
      return false;
    }
  };
  return { busy, error, run };
}

function Status({ busy, error }: { busy: string | null; error: string | null }) {
  return (
    <>
      {busy && <p className="q-busy" role="status">{busy}</p>}
      {error && <p className="q-err" role="alert">{error}</p>}
    </>
  );
}

/** Approve the lease to pull `amount` of test USDC, unless it already may. */
function approveStep(spender: string, amount: bigint, label: string): [string, Step] {
  return [
    label,
    async (signer) => {
      const usdc = new Contract(NETWORK.deployment.contracts.MockUSDC, usdcAbi, signer);
      const allowed: bigint = await usdc.allowance(await signer.getAddress(), spender);
      return allowed >= amount ? null : usdc.approve(spender, amount);
    },
  ];
}

export function PayShare({ address, share, onChanged, reviewHash, photos = 0 }: { address: string; share: bigint; onChanged(): void; reviewHash?: string; photos?: number }) {
  const { busy, error, run } = useSend(onChanged);
  const [agreed, setAgreed] = useState(false);
  const pay = () =>
    run([
      [
        "Checking the move-in photos haven't changed…",
        async (s) => {
          // Paying accepts the move-in set recorded right now: refuse if it changed since the roommate looked.
          const current = String(await leaseAt(address, s).moveInReportHash()).toLowerCase();
          if (reviewHash && current !== reviewHash.toLowerCase()) throw new Error("The landlord changed the move-in photos since you looked. Reload the page and review them again.");
          return null;
        },
      ],
      approveStep(address, share, `Step 1 of 2: allow the lease to take ${formatUsd(share)}. Confirm in your wallet…`),
      [`Step 2 of 2: pay ${formatUsd(share)} into the lease. Confirm in your wallet…`, (s) => leaseAt(address, s).fund()],
    ]);
  return (
    <div className="q-act">
      {photos > 0 && (
        <label className="q-agree">
          <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
          <span>
            I've looked at the {photos} move-in photo{photos === 1 ? "" : "s"} below and they match the apartment. If one doesn't, don't pay yet: tell the
            landlord, who can retake it until someone pays.
          </span>
        </label>
      )}
      <button className="q-btn q-btn--primary" onClick={pay} disabled={!!busy || (photos > 0 && !agreed)}>Pay {formatUsd(share)}</button>
      <p className="q-muted q-small">Two confirmations: one lets the lease take exactly your share, the second pays it.</p>
      <Status busy={busy} error={error} />
    </div>
  );
}

export function WalkAway({ address, paid, share, onChanged }: { address: string; paid: boolean; share: bigint; onChanged(): void }) {
  const { busy, error, run } = useSend(onChanged);
  const go = () => {
    const sure = window.confirm(
      paid
        ? `Leave this lease before it starts? You get your ${formatUsd(share)} back now, and the landlord can name someone else for your spot.`
        : "Leave this lease before it starts? The landlord can name someone else for your spot.",
    );
    if (sure) void run([["Leaving the lease. Confirm in your wallet…", (s) => leaseAt(address, s).walkAway()]]);
  };
  return (
    <div className="q-act q-act--quiet">
      <button className="q-linkbtn" onClick={go} disabled={!!busy}>Not moving in after all? Leave before the lease starts</button>
      <Status busy={busy} error={error} />
    </div>
  );
}

/**
 * Ask to hand your spot to someone new: their name, their wallet and what they pay you. The
 * name goes into the evidence locker first (handover.ts), since the contract takes only the
 * wallet and names stay off the chain; then the request goes on the lease.
 */
export function HandOn(props: { address: string; slot: number; share: bigint; others: string[]; onChanged(): void }) {
  const w = useWallet();
  const { busy, error, run } = useSend(props.onChanged);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [wallet, setWallet] = useState("");
  const [price, setPrice] = useState(formatUsd(props.share).slice(1).replace(/,/g, ""));
  const [problem, setProblem] = useState<string | null>(null);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    let amount: bigint;
    try {
      amount = parseUsd(price);
    } catch {
      return setProblem("Write the price in dollars and cents.");
    }
    const nameProblem = handoverNameProblem(name);
    if (nameProblem) return setProblem(nameProblem);
    if (!isAddress(wallet.trim())) return setProblem("That isn't a wallet address. It starts with 0x and has 40 more letters and digits.");
    if (props.others.some((a) => sameAddress(a, wallet.trim()))) return setProblem("That wallet is already on this lease.");
    if (amount < props.share) return setProblem(`The price must be at least your share, ${formatUsd(props.share)}.`);
    setProblem(null);
    const incoming = getAddress(wallet.trim());
    void run([
      [
        "Saving the new roommate's name in the evidence locker…",
        async () => {
          const bytes = handoverBytes({ lease: props.address, slot: props.slot, incoming, name });
          await saveEvidence(w, props.address, "swap", [{ path: HANDOVER_PATH, bytes }]);
          return null;
        },
      ],
      ["Asking the landlord to approve the hand-over. Confirm in your wallet…", (s) => leaseAt(props.address, s).requestSwap(incoming, amount)],
    ]);
  };
  if (!open) {
    return (
      <div className="q-act">
        <button className="q-btn q-btn--small" onClick={() => setOpen(true)}>Hand your spot to someone new</button>
      </div>
    );
  }
  return (
    <form className="q-act q-actform" onSubmit={submit} noValidate>
      <p className="q-small">
        Name your replacement and what they pay you. Once the landlord approves, they have 3 days to claim any damage, and then the new
        roommate pays you directly and takes over your share.
      </p>
      <label className="q-field">
        <span className="q-field__label">The new roommate's name</span>
        <input data-k="handover.name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Sam Rivera" autoComplete="off" maxLength={80} />
        <span className="q-field__hint">Shown to everyone on the lease. It's kept in the evidence locker, not on the public chain.</span>
      </label>
      <label className="q-field">
        <span className="q-field__label">The new roommate's wallet</span>
        <input className="q-mono" value={wallet} onChange={(e) => setWallet(e.target.value)} placeholder="0x…" spellCheck={false} autoComplete="off" />
      </label>
      <label className="q-field">
        <span className="q-field__label">What they pay you</span>
        <span className="q-money"><span aria-hidden="true">$</span><input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} /></span>
        <span className="q-field__hint">At least your share, {formatUsd(props.share)}</span>
      </label>
      {problem && <p className="q-err" role="alert">{problem}</p>}
      <div className="q-next--row">
        <button className="q-btn q-btn--primary" type="submit" disabled={!!busy}>Ask the landlord</button>
        <button className="q-btn q-btn--small" type="button" onClick={() => setOpen(false)}>Not now</button>
      </div>
      <Status busy={busy} error={error} />
    </form>
  );
}

/** The departing roommate's controls on an open hand-over: dispute the claims, or cancel. */
export function SwapControls({ address, swap, onChanged }: { address: string; swap: Swap; onChanged(): void }) {
  const w = useWallet();
  const { busy, error, run } = useSend(onChanged);
  const [picked, setPicked] = useState<Picked[]>([]);
  const [disputing, setDisputing] = useState(false);
  const [amount, setAmount] = useState(formatUsd(swap.claimsTotal).slice(1).replace(/,/g, ""));
  const [reason, setReason] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const approved = swap.status === 2;
  const canDispute = approved && swap.claimsTotal > 0n && !(swap.disputed && swap.disputed > 0n);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    let value: bigint;
    try {
      value = parseUsd(amount);
    } catch {
      return setProblem("Write the amount in dollars and cents.");
    }
    if (value === 0n || value > swap.claimsTotal) return setProblem(`Dispute between $0.01 and the ${formatUsd(swap.claimsTotal)} claimed.`);
    if (!reason.trim()) return setProblem("Say why you disagree. The mediator reads it.");
    setProblem(null);
    let hash: string = ZeroHash;
    let uri = "";
    void run([
      ...(picked.length
        ? [["Saving your photos as evidence…", async () => {
            ({ hash, uri } = await saveEvidence(w, address, "dispute", toFiles(picked)));
            return null;
          }] as [string, Step]]
        : []),
      ["Disputing the claim. Confirm in your wallet…", (s) => leaseAt(address, s).disputeSwapClaims(swap.slot, value, reason.trim(), hash, uri)],
    ]).then((ok) => ok && setDisputing(false));
  };
  return (
    <div className="q-act">
      {swap.disputed && swap.disputed > 0n ? (
        <p className="q-small">You disputed {formatUsd(swap.disputed)} of the claim. It is held for the mediator when the hand-over completes.</p>
      ) : null}
      {disputing ? (
        <form className="q-actform" onSubmit={submit} noValidate>
          <label className="q-field">
            <span className="q-field__label">Amount you dispute</span>
            <span className="q-money"><span aria-hidden="true">$</span><input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></span>
          </label>
          <label className="q-field">
            <span className="q-field__label">Why you disagree</span>
            <textarea className="q-textarea" value={reason} onChange={(e) => setReason(e.target.value)} rows={3} />
          </label>
          <EvidencePicker value={picked} onChange={setPicked} label="Photos (optional)" />
          {problem && <p className="q-err" role="alert">{problem}</p>}
          <div className="q-next--row">
            <button className="q-btn q-btn--primary" type="submit" disabled={!!busy}>Dispute {amount ? `$${amount}` : "the claim"}</button>
            <button className="q-btn q-btn--small" type="button" onClick={() => setDisputing(false)}>Not now</button>
          </div>
        </form>
      ) : (
        <div className="q-next--row">
          {canDispute && <button className="q-btn q-btn--small" onClick={() => setDisputing(true)}>Dispute the claim</button>}
          <button
            className="q-btn q-btn--small q-btn--danger"
            disabled={!!busy}
            onClick={() => window.confirm("Cancel this hand-over? You stay on the lease.") && run([["Cancelling the hand-over. Confirm in your wallet…", (s) => leaseAt(address, s).cancelSwap(swap.slot)]])}
          >
            Cancel the hand-over
          </button>
        </div>
      )}
      <Status busy={busy} error={error} />
    </div>
  );
}

/** The incoming roommate pays the price and takes over the spot once claims close. */
export function CompleteSwap({ address, swap, onChanged }: { address: string; swap: Swap; onChanged(): void }) {
  const { busy, error, run } = useSend(onChanged);
  const waiting = swap.status !== 2 || nowSec() < swap.claimsCloseAt;
  const pay = () =>
    run([
      approveStep(address, swap.price, `Step 1 of 2: allow the lease to take ${formatUsd(swap.price)}. Confirm in your wallet…`),
      [`Step 2 of 2: pay ${formatUsd(swap.price)} and take over the spot. Confirm in your wallet…`, (s) => leaseAt(address, s).completeSwap(swap.slot)],
    ]);
  return (
    <div className="q-act">
      <button className="q-btn q-btn--primary" onClick={pay} disabled={!!busy || waiting}>Pay {formatUsd(swap.price)} and move in</button>
      {waiting && (
        <p className="q-muted q-small">
          {swap.status !== 2 ? "You can pay once the landlord approves." : `You can pay once damage claims close on ${fmtDate(swap.claimsCloseAt)}.`}
        </p>
      )}
      <Status busy={busy} error={error} />
    </div>
  );
}

/** Dispute your own part of one deduction line. */
export function DisputeLine({ address, line, part, onChanged }: { address: string; line: number; part: bigint; onChanged(): void }) {
  const w = useWallet();
  const { busy, error, run } = useSend(onChanged);
  const [picked, setPicked] = useState<Picked[]>([]);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  if (!open) return <button className="q-btn q-btn--small" onClick={() => setOpen(true)}>Dispute</button>;
  return (
    <form
      className="q-actform q-actform--inline"
      onSubmit={(e) => {
        e.preventDefault();
        if (!reason.trim()) return;
        let hash: string = ZeroHash;
        let uri = "";
        void run([
          ...(picked.length
            ? [["Saving your photos as evidence…", async () => {
                ({ hash, uri } = await saveEvidence(w, address, "dispute", toFiles(picked)));
                return null;
              }] as [string, Step]]
            : []),
          [`Disputing your ${formatUsd(part)}. Confirm in your wallet…`, (s) => leaseAt(address, s).disputeDeduction(line, reason.trim(), hash, uri)],
        ]);
      }}
    >
      <label className="q-field">
        <span className="q-field__label">Why you disagree with your {formatUsd(part)}</span>
        <textarea className="q-textarea" value={reason} onChange={(e) => setReason(e.target.value)} rows={2} required />
      </label>
      <EvidencePicker value={picked} onChange={setPicked} label="Photos (optional)" />
      <div className="q-next--row">
        <button className="q-btn q-btn--small q-btn--primary" type="submit" disabled={!!busy || !reason.trim()}>Send the dispute</button>
        <button className="q-btn q-btn--small" type="button" onClick={() => setOpen(false)}>Not now</button>
      </div>
      <Status busy={busy} error={error} />
    </form>
  );
}

export function Redeem({ address, amount, onChanged }: { address: string; amount: bigint; onChanged(): void }) {
  const { busy, error, run } = useSend(onChanged);
  return (
    <div className="q-act">
      <button className="q-btn q-btn--primary" disabled={!!busy || amount === 0n} onClick={() => run([["Taking your share back. Confirm in your wallet…", (s) => leaseAt(address, s).redeem()]])}>
        Take back {formatUsd(amount)}
      </button>
      <Status busy={busy} error={error} />
    </div>
  );
}

/** Anyone can return a dispute the mediator didn't decide within 30 days to the roommate. */
export function ReleaseDispute({ address, dispute, who, onChanged }: { address: string; dispute: Dispute; who: string; onChanged(): void }) {
  const { busy, error, run } = useSend(onChanged);
  return (
    <span className="q-act q-act--inline">
      <button className="q-btn q-btn--small" disabled={!!busy} onClick={() => run([["Returning the disputed amount. Confirm in your wallet…", (s) => leaseAt(address, s).releaseDispute(dispute.id)]])}>
        Return {formatUsd(dispute.amount)} to {who}
      </button>
      <Status busy={busy} error={error} />
    </span>
  );
}
