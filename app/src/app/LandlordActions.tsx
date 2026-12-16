// Landlord and mediator actions (sprint 6 T5). Each form checks what the contract would
// refuse before the wallet opens. Claims and deductions need evidence: the photos become a
// bundle, its hash goes on-chain, and the files go to the locker when it is on.

import { useEffect, useState, type FormEvent } from "react";
import { DRAFT_DEDUCTION } from "./AiReport.tsx";
import { isAddress, getAddress } from "ethers";
import { formatUsd, parseUsd, previewSplit, sameAddress, buildManifest, CENT, type Manifest } from "@quarters/shared";
import { useWallet } from "./wallet.tsx";
import { NETWORK } from "./config.ts";
import { leaseAt, type RecordItem } from "./chain.ts";
import { useSend } from "./TenantActions.tsx";
import { EvidencePicker, toFiles, photoPaths, type Picked } from "./Evidence.tsx";
import { lockerOn, saveEvidence, uploadBundle, getFile, signIn, bundleUri } from "./locker.ts";
import { fmtDate, nowSec } from "./format.ts";
import type { Base, Swap, Dispute } from "./snapshot.ts";
import type { LeaseFile } from "@quarters/shared";

const usd = (text: string): bigint | null => {
  try {
    return text.trim() ? parseUsd(text) : null;
  } catch {
    return null;
  }
};

function Status({ busy, error }: { busy: string | null; error: string | null }) {
  return (
    <>
      {busy && <p className="q-busy" role="status">{busy}</p>}
      {error && <p className="q-err" role="alert">{error}</p>}
    </>
  );
}

export interface LandlordProps {
  address: string;
  base: Base;
  nameOf: (a: string, f?: string) => string;
  leaseFile: LeaseFile | null;
  moveIn: { hash: string; manifest: Manifest } | null;
  onChanged(): void;
}

/** Everything the landlord can do at the lease's current stage. */
export function LandlordActions(props: LandlordProps) {
  const t = props.base.terms!;
  const state = Number(t.state);
  const open = nowSec() < Number(t.fundingDeadline);
  return (
    <section className="q-card q-landlord" aria-labelledby="landlord-actions-h">
      <h2 id="landlord-actions-h" className="q-h3">Landlord actions</h2>
      {state === 0 && open && t.fundedAmount === 0n && <MoveInReport {...props} />}
      {state === 0 && open && props.base.tenants.some((x) => /^0x0{40}$/i.test(x.address)) && <FillSlots {...props} />}
      {state === 1 && (props.base.swaps ?? []).map((sw) => <SwapDecision key={sw.slot} swap={sw} {...props} />)}
      {state === 1 && <MoveOut {...props} />}
      {state === 2 && <Deductions {...props} />}
      {state === 0 && t.fundedAmount > 0n && <p className="q-muted">Waiting for the roommates to pay. The move-in photos are locked now that someone has paid.</p>}
      {state >= 3 && <p className="q-muted">Nothing left to do on this lease.</p>}
    </section>
  );
}

/** Before anyone pays: add move-in photos to the lease file's bundle and record the new set. */
function MoveInReport({ address, leaseFile, moveIn, onChanged }: LandlordProps) {
  const w = useWallet();
  const { busy, error, run } = useSend(onChanged);
  const [picked, setPicked] = useState<Picked[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const existing = photoPaths(moveIn?.manifest ?? null);
  const record = async () => {
    setNote(null);
    if (!lockerOn) return setNote("Recording photos needs the evidence locker, which isn't set up for this network.");
    if (!moveIn) return setNote("The current move-in bundle couldn't be read from the locker. Sign in and try again.");
    const token = await signIn(w);
    // Keep everything already in the bundle (lease file, agreement, earlier photos), add the new photos.
    const kept = await Promise.all(moveIn.manifest.files.map(async (f) => ({ path: f.path, bytes: await getFile(address, moveIn.hash, f.path, token) })));
    const files = [...kept, ...toFiles(picked).filter((p) => !kept.some((k) => k.path === p.path))];
    const manifest = await buildManifest({ chainId: NETWORK.chainId, lease: address, kind: "move-in", uploader: w.address!, createdAt: Math.floor(Date.now() / 1000), files });
    let hash = "";
    const ok = await run([
      [
        "Uploading the photos to the evidence locker…",
        async () => {
          hash = await uploadBundle(w, manifest, files);
          return null;
        },
      ],
      ["Recording the new move-in set on the lease. Confirm in your wallet…", (s) => leaseAt(address, s).setMoveInReport(hash, bundleUri(address, hash))],
    ]);
    if (ok) setPicked([]);
  };
  return (
    <div className="q-act q-act--block">
      <p className="q-act__title">Move-in photos</p>
      {existing.length === 0 && <img className="q-art" src="/img/empty/photos.webp" alt="" width="160" height="120" />}
      <p className="q-small">
        Photograph each room before you send the lease link. Roommates review these photos and confirm they match before they pay, and the set
        locks at the first payment. {existing.length ? `${existing.length} photo${existing.length === 1 ? "" : "s"} recorded so far.` : "No photos recorded yet."}
      </p>
      {!leaseFile && <p className="q-warn-line">The lease file isn't loaded, so the photos can't be added to it yet.</p>}
      <EvidencePicker value={picked} onChange={setPicked} />
      <button className="q-btn q-btn--primary" disabled={!!busy || picked.length === 0 || !moveIn} onClick={() => void record()}>
        Record {picked.length || ""} photo{picked.length === 1 ? "" : "s"} on the lease
      </button>
      {note && <p className="q-err" role="alert">{note}</p>}
      <Status busy={busy} error={error} />
    </div>
  );
}

/** A roommate walked away before the lease started: name someone for the open slot. */
function FillSlots({ address, base, onChanged }: LandlordProps) {
  const { busy, error, run } = useSend(onChanged);
  const [wallet, setWallet] = useState<Record<number, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const t = base.terms!;
  return (
    <div className="q-act q-act--block">
      <p className="q-act__title">Open spots</p>
      {base.tenants.map((x, i) =>
        /^0x0{40}$/i.test(x.address) ? (
          <form
            key={i}
            className="q-actform"
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              const a = (wallet[i] ?? "").trim();
              if (!isAddress(a)) return setProblem("That isn't a wallet address.");
              if ([t.landlord, t.arbitrator, ...base.tenants.map((y) => y.address)].some((y) => sameAddress(y, a))) return setProblem("That wallet is already on this lease.");
              setProblem(null);
              void run([[`Adding a roommate for the ${formatUsd(x.share)} spot. Confirm in your wallet…`, (s) => leaseAt(address, s).fillSlot(i, getAddress(a))]]);
            }}
          >
            <label className="q-field">
              <span className="q-field__label">New roommate for the {formatUsd(x.share)} spot</span>
              <input className="q-mono" value={wallet[i] ?? ""} onChange={(e) => setWallet({ ...wallet, [i]: e.target.value })} placeholder="0x…" spellCheck={false} />
            </label>
            <button className="q-btn q-btn--small q-btn--primary" type="submit" disabled={!!busy}>Add them</button>
          </form>
        ) : null,
      )}
      {problem && <p className="q-err" role="alert">{problem}</p>}
      <Status busy={busy} error={error} />
    </div>
  );
}

/** One hand-over: approve or turn it down; once approved, claim damage within 3 days. */
function SwapDecision({ address, swap, base, nameOf, onChanged }: LandlordProps & { swap: Swap }) {
  const w = useWallet();
  const { busy, error, run } = useSend(onChanged);
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  const [picked, setPicked] = useState<Picked[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const share = base.tenants[swap.slot]?.share ?? 0n;
  const who = nameOf(swap.departing, `Roommate ${swap.slot + 1}`);
  const claimsOpen = swap.status === 2 && nowSec() < swap.claimsCloseAt;
  const room = share - swap.claimsTotal;
  const claim = async (e: FormEvent) => {
    e.preventDefault();
    const value = usd(amount);
    if (!value || value === 0n) return setProblem("Write the amount in dollars and cents.");
    if (value > room) return setProblem(`Claims can add up to at most ${formatUsd(share)}, so ${formatUsd(room)} is left.`);
    if (!description.trim()) return setProblem("Describe the damage.");
    if (!picked.length) return setProblem("Add at least one photo of the damage.");
    setProblem(null);
    let hash = "";
    let uri = "";
    const ok = await run([
      [
        "Saving the photos as evidence…",
        async () => {
          ({ hash, uri } = await saveEvidence(w, address, "swap", toFiles(picked)));
          return null;
        },
      ],
      [`Filing a ${formatUsd(value)} claim. Confirm in your wallet…`, (s) => leaseAt(address, s).fileSwapClaim(swap.slot, value, description.trim(), hash, uri)],
    ]);
    if (ok) {
      setAmount("");
      setDescription("");
      setPicked([]);
    }
  };
  return (
    <div className="q-act q-act--block">
      <p className="q-act__title">
        {who} wants to hand their spot to {nameOf(swap.incoming, "a new roommate")} for {formatUsd(swap.price)}
      </p>
      {swap.status === 1 && (
        <div className="q-next--row">
          <button className="q-btn q-btn--primary" disabled={!!busy} onClick={() => run([["Approving the hand-over. Confirm in your wallet…", (s) => leaseAt(address, s).approveSwap(swap.slot)]])}>
            Approve the hand-over
          </button>
          <button
            className="q-btn q-btn--small q-btn--danger"
            disabled={!!busy}
            onClick={() => window.confirm(`Turn down ${who}'s hand-over?`) && run([["Turning it down. Confirm in your wallet…", (s) => leaseAt(address, s).rejectSwap(swap.slot)]])}
          >
            Turn it down
          </button>
        </div>
      )}
      {swap.status === 2 && (
        <p className="q-small">
          Approved. {claimsOpen ? `You can claim damage against ${who}'s ${formatUsd(share)} until ${fmtDate(swap.claimsCloseAt)}.` : "The claim window has closed."}{" "}
          {swap.claimsTotal > 0n && `${formatUsd(swap.claimsTotal)} claimed so far.`}
        </p>
      )}
      {claimsOpen && (
        <form className="q-actform" onSubmit={claim} noValidate>
          <label className="q-field">
            <span className="q-field__label">What was damaged</span>
            <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Bedroom 2, gouge in the wall by the desk" />
          </label>
          <label className="q-field">
            <span className="q-field__label">Amount</span>
            <span className="q-money"><span aria-hidden="true">$</span><input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" /></span>
            <span className="q-field__hint">At most {formatUsd(room)}</span>
          </label>
          <EvidencePicker value={picked} onChange={setPicked} />
          {problem && <p className="q-err" role="alert">{problem}</p>}
          <div className="q-next--row">
            <button className="q-btn q-btn--primary" type="submit" disabled={!!busy}>File the claim</button>
            <button type="button" className="q-btn q-btn--small" disabled={!!busy} onClick={() => run([["Closing the claim window. Confirm in your wallet…", (s) => leaseAt(address, s).closeClaims(swap.slot)]])}>
              No more claims: let them pay now
            </button>
          </div>
        </form>
      )}
      <Status busy={busy} error={error} />
    </div>
  );
}

function MoveOut({ address, onChanged }: LandlordProps) {
  const { busy, error, run } = useSend(onChanged);
  return (
    <div className="q-act q-act--block">
      <p className="q-act__title">Move-out</p>
      <p className="q-small">When everyone has moved out, mark the lease as moved out. You then have 14 days to itemize deductions, or every roommate takes their full share back.</p>
      <button
        className="q-btn q-btn--small"
        disabled={!!busy}
        onClick={() => window.confirm("Mark this lease as moved out? The 14 days for deductions start now.") && run([["Marking the lease as moved out. Confirm in your wallet…", (s) => leaseAt(address, s).vacate()]])}
      >
        Mark as moved out
      </button>
      <Status busy={busy} error={error} />
    </div>
  );
}

/** After move-out: file itemized deductions with a split preview, close early, then collect. */
function Deductions({ address, base, nameOf, onChanged }: LandlordProps) {
  const w = useWallet();
  const { busy, error, run } = useSend(onChanged);
  const t = base.terms!;
  const [description, setDescription] = useState("");
  const [amount, setAmount] = useState("");
  const [slots, setSlots] = useState<boolean[]>(() => base.tenants.map(() => true));
  const [picked, setPicked] = useState<Picked[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  // a draft started from an AI report finding: filled in, still edited and signed by the landlord
  useEffect(() => {
    const take = (e: Event) => {
      const d = (e as CustomEvent<{ description: string; amount: string }>).detail;
      setDescription(d.description);
      setAmount(d.amount);
    };
    window.addEventListener(DRAFT_DEDUCTION, take);
    return () => window.removeEventListener(DRAFT_DEDUCTION, take);
  }, []);
  const windowOpen = nowSec() < Number(t.deductionsCloseAt);
  const canCollect = nowSec() >= Number(t.disputesCloseAt) && t.deductionsOwed > 0n;
  const value = usd(amount);
  const chosen = base.tenants.map((x, i) => (slots[i] ? x.share : 0n));
  const split = value ? previewSplit(value, chosen.filter((s) => s > 0n)) : [];
  let k = 0;
  const parts = chosen.map((s) => (s > 0n ? split[k++] ?? 0n : 0n));
  const charged = parts.reduce((a, b) => a + b, 0n);
  const file = async (e: FormEvent) => {
    e.preventDefault();
    if (!description.trim()) return setProblem("Describe the charge, like “Kitchen, replace cracked drawer front”.");
    if (!value || value === 0n) return setProblem("Write the amount in dollars and cents.");
    if (!slots.some(Boolean)) return setProblem("Choose at least one roommate to charge.");
    if (!picked.length) return setProblem("Add at least one move-out photo as evidence.");
    setProblem(null);
    const mask = slots.reduce((m, on, i) => (on ? m | (1 << i) : m), 0);
    let hash = "";
    let uri = "";
    const ok = await run([
      [
        "Saving the move-out photos as evidence…",
        async () => {
          ({ hash, uri } = await saveEvidence(w, address, "move-out", toFiles(picked)));
          return null;
        },
      ],
      [`Filing ${formatUsd(value)}. Confirm in your wallet…`, (s) => leaseAt(address, s).fileDeduction(value, mask, description.trim(), hash, uri)],
    ]);
    if (ok) {
      setDescription("");
      setAmount("");
      setPicked([]);
    }
  };
  return (
    <div className="q-act q-act--block">
      <p className="q-act__title">Deductions</p>
      {windowOpen ? (
        <>
          <p className="q-small">Itemize each charge by {fmtDate(t.deductionsCloseAt)} and choose which roommates it applies to. Each part is rounded down to the cent.</p>
          <form className="q-actform q-actform--wide" onSubmit={file} noValidate>
            <label className="q-field">
              <span className="q-field__label">What it's for</span>
              <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Kitchen, replace cracked drawer front" />
            </label>
            <label className="q-field">
              <span className="q-field__label">Amount</span>
              <span className="q-money"><span aria-hidden="true">$</span><input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" /></span>
            </label>
            <fieldset className="q-field q-checkrow">
              <legend className="q-field__label">Charge to</legend>
              {base.tenants.map((x, i) => (
                <label key={i}>
                  <input type="checkbox" checked={slots[i]} onChange={(e) => setSlots(slots.map((v, n) => (n === i ? e.target.checked : v)))} />
                  {nameOf(x.address, `Roommate ${i + 1}`)}
                </label>
              ))}
            </fieldset>
            {value !== null && value > 0n && (
              <div className="q-splitpreview">
                {base.tenants.map((x, i) => (slots[i] ? <span key={i}>{nameOf(x.address, `Roommate ${i + 1}`)} pays <b>{formatUsd(parts[i])}</b></span> : null))}
                <span className="q-muted">{formatUsd(charged)} charged in all{charged < value ? `, ${formatUsd(value - charged)} lost to rounding` : ""}.</span>
              </div>
            )}
            <EvidencePicker value={picked} onChange={setPicked} label="Move-out photos" />
            {problem && <p className="q-err" role="alert">{problem}</p>}
            <div className="q-next--row">
              <button className="q-btn q-btn--primary" type="submit" disabled={!!busy}>File the deduction</button>
              <button
                type="button"
                className="q-btn q-btn--small"
                disabled={!!busy}
                onClick={() => window.confirm("Close deductions now? You can't add more, and the roommates can take back the rest of their shares.") && run([["Closing deductions. Confirm in your wallet…", (s) => leaseAt(address, s).closeDeductions()]])}
              >
                I'm done itemizing
              </button>
            </div>
          </form>
        </>
      ) : (
        <p className="q-small">
          Deductions closed on {fmtDate(t.deductionsCloseAt)}. {formatUsd(t.deductionsOwed)} is owed to you
          {nowSec() < Number(t.disputesCloseAt) ? `, collectable once disputes close on ${fmtDate(t.disputesCloseAt)}.` : "."}
        </p>
      )}
      {canCollect && (
        <button className="q-btn q-btn--primary" disabled={!!busy} onClick={() => run([["Collecting the deductions. Confirm in your wallet…", (s) => leaseAt(address, s).collectDeductions()]])}>
          Collect {formatUsd(t.deductionsOwed)}
        </button>
      )}
      <Status busy={busy} error={error} />
    </div>
  );
}

/** The mediator's queue: each open dispute with both sides, and a split that must add up. */
export function MediatorActions({ address, base, nameOf, record, onChanged }: { address: string; base: Base; nameOf: LandlordProps["nameOf"]; record: RecordItem[] | null; onChanged(): void }) {
  const open = base.disputes.filter((d) => d.status === 0 && nowSec() < d.openedAt + Number(base.terms!.arbitrationWindow));
  if (!open.length) return null;
  return (
    <section className="q-card" aria-labelledby="mediator-actions-h">
      <h2 id="mediator-actions-h" className="q-h3">Disputes to decide</h2>
      {open.map((d) => <Decide key={d.id} dispute={d} address={address} base={base} nameOf={nameOf} record={record} onChanged={onChanged} />)}
    </section>
  );
}

function Decide({ dispute, address, base, nameOf, record, onChanged }: { dispute: Dispute; address: string; base: Base; nameOf: LandlordProps["nameOf"]; record: RecordItem[] | null; onChanged(): void }) {
  const { busy, error, run } = useSend(onChanged);
  const [toTenant, setToTenant] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const tenantPart = usd(toTenant);
  const landlordPart = tenantPart !== null && tenantPart <= dispute.amount ? dispute.amount - tenantPart : null;
  const line = dispute.kind === 0 ? base.deductions?.find((x) => x.id === dispute.line) : undefined;
  const reason = record?.find((r) => (r.name === "DeductionDisputed" && Number(r.args.id) === dispute.id) || (r.name === "SwapClaimsDisputed" && Number(r.args.slot) === dispute.slot));
  const claim = dispute.kind === 1 ? record?.filter((r) => r.name === "SwapClaimFiled" && Number(r.args.slot) === dispute.slot) : [];
  const decide = (e: FormEvent) => {
    e.preventDefault();
    if (tenantPart === null || tenantPart > dispute.amount) return setProblem(`Give the roommate between $0.00 and ${formatUsd(dispute.amount)}.`);
    if (tenantPart % CENT !== 0n) return setProblem("Use whole cents.");
    setProblem(null);
    void run([[`Splitting ${formatUsd(dispute.amount)}. Confirm in your wallet…`, (s) => leaseAt(address, s).resolveDispute(dispute.id, tenantPart, dispute.amount - tenantPart)]]);
  };
  return (
    <form className="q-act q-act--block" onSubmit={decide} noValidate>
      <p className="q-act__title">
        {line ? line.description : claim?.length ? `Damage claimed at hand-over: ${claim.map((c) => String(c.args.description)).join("; ")}` : "Disputed charge"} · {formatUsd(dispute.amount)} held
      </p>
      <p className="q-small">
        <b>{nameOf(dispute.tenant)}</b> says: “{reason ? String(reason.args.reason) : "…"}” Decide by {fmtDate(dispute.openedAt + Number(base.terms!.arbitrationWindow))}; if you don't, it goes back to them.
      </p>
      <div className="q-form__pair">
        <label className="q-field">
          <span className="q-field__label">To {nameOf(dispute.tenant)}</span>
          <span className="q-money"><span aria-hidden="true">$</span><input inputMode="decimal" value={toTenant} onChange={(e) => setToTenant(e.target.value)} placeholder="0.00" /></span>
        </label>
        <p className="q-field">
          <span className="q-field__label">To the landlord</span>
          <span className="q-big q-big--sm">{landlordPart !== null ? formatUsd(landlordPart) : "—"}</span>
        </p>
      </div>
      {problem && <p className="q-err" role="alert">{problem}</p>}
      <button className="q-btn q-btn--primary" type="submit" disabled={!!busy || landlordPart === null}>Split {formatUsd(dispute.amount)}</button>
      <Status busy={busy} error={error} />
    </form>
  );
}
