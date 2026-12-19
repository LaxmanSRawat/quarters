// The lease page (sprint 6 T3): what the chain holds (amounts, wallets, stages, deadlines,
// the dated record) joined with the lease file (address, names, agreement), checked
// against the fingerprint on the lease. One page, seen as a roommate, the landlord or
// the mediator: the connected wallet's role by default, or any party's view to look around.

import { useEffect, useMemo, useRef, useState } from "react";
import { Contract, ZeroAddress } from "ethers";
import { ExternalLink, FileText, ShieldCheck, ShieldAlert, Upload, Copy, Check, Download, Link2, Eye, X, Wallet } from "lucide-react";
import {
  formatUsd,
  shortAddress,
  sameAddress,
  leaseState,
  LEASE_STATES,
  CENT,
  sha256Hex,
  checkLeaseFile,
  parseLeaseFile,
  agreementHash,
  type LeaseFile,
  type LeaseFileCheck,
} from "@quarters/shared";
import { useWallet } from "./wallet.tsx";
import { NETWORK } from "./config.ts";
import { factoryAt, lensAt, leaseAt, loadRecord, loadDeductions, loadSwaps, rolesOf, type RecordItem, type Role } from "./chain.ts";
import { explainError } from "./revert.ts";
import { snapshot, STAGES, type Base, type Stage, type Terms, type Tenant, type View } from "./snapshot.ts";
import { prefillCreate } from "./CreateLease.tsx";
import { PayShare, WalkAway, HandOn, SwapControls, CompleteSwap, DisputeLine, Redeem, ReleaseDispute } from "./TenantActions.tsx";
import { LandlordActions, MediatorActions } from "./LandlordActions.tsx";
import { AiReport } from "./AiReport.tsx";
import { PhotoGrid, leaseFileFromLocker, photoPaths, EvidenceList } from "./Evidence.tsx";
import { lockerOn, cachedToken, signIn, listBundles, getManifest, getFile } from "./locker.ts";
import { HANDOVER_PATH, parseHandover } from "@quarters/shared";
import type { Manifest } from "@quarters/shared";
import usdcAbi from "@quarters/shared/abi/MockUSDC.json";
import { storedLeaseFile, sampleLeaseFile, saveLeaseFile, downloadLeaseFile, placeName } from "./lease-store.ts";
import { fmtDate, fmtDay, relative, daysLeft, nowSec, setChainClock } from "./format.ts";

interface Known {
  file: LeaseFile;
  check: LeaseFileCheck;
  source: "this browser" | "the sample" | "your file" | "the locker";
}

const explorer = (path: string) => (NETWORK.explorer ? `${NETWORK.explorer}/${path}` : null);

export function LeasePage({ address }: { address: string }) {
  const w = useWallet();
  const [base, setBase] = useState<Base | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [record, setRecord] = useState<RecordItem[] | "error" | null>(null);
  const [known, setKnown] = useState<Known | null>(null);
  const [viewAs, setViewAs] = useState<string | null>(null);
  const [view, setView] = useState<View | null>(null);
  const [stage, setStageState] = useState<Stage>(() => {
    const q = new URLSearchParams(location.search).get("stage");
    return STAGES.some((st) => st.key === q) ? (q as Stage) : "live";
  });
  const setStage = (next: Stage) => {
    setStageState(next);
    const url = new URL(location.href);
    if (next === "live") url.searchParams.delete("stage");
    else url.searchParams.set("stage", next);
    history.replaceState(null, "", url);
  };
  const [fileError, setFileError] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [lockerToken, setLockerToken] = useState<string | null>(() => cachedToken(w.address));
  const [moveIn, setMoveIn] = useState<{ hash: string; manifest: Manifest } | null>(null);
  const [lockerNote, setLockerNote] = useState<string | null>(null);
  useEffect(() => setLockerToken(cachedToken(w.address)), [w.address]);

  // The lease as nobody in particular sees it, plus its record.
  useEffect(() => {
    let live = true;
    setBase(null);
    setError(null);
    setRecord(null);
    (async () => {
      const trusted: boolean = await factoryAt(w.reader).isLease(address);
      if (!trusted) return live && setBase({ trusted, tenants: [], disputes: [] });
      const lens = lensAt(w.reader);
      const [terms, ten, disp] = await Promise.all([lens.termsFor(address, ZeroAddress), lens.getTenants(address), lens.getDisputes(address)]);
      const block = await w.reader.getBlock("latest");
      if (block) setChainClock(block.timestamp);
      const addresses = [...ten[0]] as string[];
      const lifecycle = Number(terms.state);
      const [deductions, swaps] = await Promise.all([
        lifecycle >= 2 ? loadDeductions(w.reader, address, addresses.length).catch(() => []) : [],
        lifecycle === 1 ? loadSwaps(w.reader, address, addresses) : [],
      ]);
      if (!live) return;
      setBase({
        trusted,
        terms: terms.toObject(),
        deductions,
        swaps,
        tenants: addresses.map((a: string, i: number) => ({ address: a, share: ten[1][i], paid: ten[2][i] })),
        disputes: [...disp].map((d, i: number) => ({
          id: i,
          tenant: d.tenant,
          openedAt: Number(d.openedAt),
          slot: Number(d.slot),
          kind: Number(d.kind),
          status: Number(d.status),
          amount: d.amount,
          toTenant: d.toTenant,
          line: Number(d.line),
        })),
      });
      loadRecord(w.reader, address, terms.leaseId)
        .then((r) => live && setRecord(r))
        .catch(() => live && setRecord("error"));
    })().catch((e) => live && setError(explainError(e)));
    return () => {
      live = false;
    };
  }, [address, w.reader, refresh]);

  // The lease file: saved in this browser, or the sample's, checked against the chain.
  const recorded = base?.terms ? String(base.terms.moveInReportHash).toLowerCase() : null;
  useEffect(() => {
    if (!recorded) return;
    let live = true;
    (async () => {
      // 1. this browser's copy, if it still matches the lease
      const stored = storedLeaseFile(address);
      if (stored) {
        const check = await checkLeaseFile(stored, recorded);
        if (check.matchesLease) {
          if (live) setKnown({ file: stored, check, source: "this browser" });
        }
      }
      // 2. the locker: the move-in bundle the lease records (lease file and photos)
      if (lockerOn && !/^0x0{64}$/.test(recorded)) {
        try {
          const got = await leaseFileFromLocker(address, recorded, lockerToken);
          if (!live) return;
          setMoveIn({ hash: recorded, manifest: got.manifest });
          setLockerNote(null);
          if (got.file) {
            saveLeaseFile(address, got.file);
            setKnown({ file: got.file, check: await checkLeaseFile(got.file, recorded), source: "the locker" });
            return;
          }
        } catch (e) {
          const status = (e as { status?: number }).status;
          const unreachable = (e as { unreachable?: boolean }).unreachable;
          if (live) setLockerNote(status === 401 ? "sign-in" : status === 403 ? "not-on-lease" : status === 404 ? null : unreachable ? "unreachable" : (e as Error).message);
        }
      }
      if (stored) {
        if (live) setKnown({ file: stored, check: await checkLeaseFile(stored, recorded), source: "this browser" });
        return;
      }
      // 3. the sample's bundled file
      const file = await sampleLeaseFile(address);
      if (!file || !live) return;
      setKnown({ file, check: await checkLeaseFile(file, recorded), source: "the sample" });
    })();
    return () => {
      live = false;
    };
  }, [address, recorded, lockerToken]);
  const lockerSignIn = async () => {
    try {
      setLockerToken(await signIn(w));
    } catch (e) {
      setLockerNote((e as Error).message);
    }
  };

  // ?as=roommate|landlord|mediator opens that party's view (roommate: the first one).
  useEffect(() => {
    const as = new URLSearchParams(location.search).get("as");
    if (!as || viewAs || !base?.terms) return;
    const pick = as === "landlord" ? base.terms.landlord : as === "mediator" ? base.terms.arbitrator : as === "roommate" ? base.tenants[0]?.address : null;
    if (pick) setViewAs(pick);
  }, [base, viewAs]);

  // Whose view: the connected wallet if it is on the lease, else what the visitor picked.
  const myRoles = base?.terms ? rolesOf({ landlord: base.terms.landlord, arbitrator: base.terms.arbitrator, isTenant: base.tenants.some((t) => sameAddress(t.address, w.address ?? "")) }, w.address) : [];
  if (w.address && base?.swaps?.some((sw) => sameAddress(sw.incoming, w.address!))) myRoles.push("incoming");
  const perspective = viewAs ?? (myRoles.length ? w.address : null);
  useEffect(() => {
    if (!base?.terms || !perspective) return setView(null);
    let live = true;
    Promise.all([lensAt(w.reader).termsFor(address, perspective), leaseAt(address, w.reader).balanceOf(perspective)])
      .then(([terms, tokens]) => live && setView({ terms: terms.toObject(), tokens }))
      .catch(() => live && setView(null));
    return () => {
      live = false;
    };
  }, [address, base, perspective, w.reader]);

  // New roommates' names from hand-overs (handover.ts): a file in a swap bundle, trusted only when
  // its uploader is the roommate whose on-chain SwapRequested names that incoming wallet.
  const [handoverNames, setHandoverNames] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!lockerOn || !lockerToken || !Array.isArray(record)) return;
    const asked = record.filter((r) => r.name === "SwapRequested");
    if (!asked.length) return;
    let live = true;
    (async () => {
      const found: Record<string, string> = {};
      // only bundles with a non-photo file can hold one; bundles from before 2026-12-18 don't say, and can't
      const candidates = (await listBundles(address, lockerToken)).filter((b) => b.kind === "swap" && b.complete && b.photos !== undefined && b.photos < b.files);
      for (const b of candidates) {
        try {
          const manifest = await getManifest(address, b.hash, lockerToken);
          if (!manifest.files.some((f) => f.path === HANDOVER_PATH)) continue;
          const d = parseHandover(await getFile(address, b.hash, HANDOVER_PATH, lockerToken));
          if (!d || !sameAddress(d.lease, address)) continue;
          const vouched = asked.some((r) => sameAddress(String(r.args.departing), manifest.uploader) && sameAddress(String(r.args.incoming), d.incoming));
          if (vouched) found[d.incoming] = d.name; // oldest first, so a later hand-over's name wins
        } catch {
          // a bundle that can't be read just leaves that name unknown
        }
      }
      if (live) setHandoverNames(found);
    })().catch(() => {});
    return () => {
      live = false;
    };
  }, [address, lockerToken, record]);

  const names = useMemo(() => {
    const map = new Map<string, string>();
    for (const [wallet, name] of Object.entries(handoverNames)) map.set(wallet, name);
    const d = known?.check.detailsMatch ? known.file.details : null;
    if (d) {
      map.set(d.landlord.wallet.toLowerCase(), d.landlord.name);
      map.set(d.mediator.wallet.toLowerCase(), d.mediator.name);
      d.tenants.forEach((t) => map.set(t.wallet.toLowerCase(), t.name));
    }
    return map;
  }, [known, handoverNames]);
  const extraNames = useRef<Record<string, string>>({});
  const nameOf = (a: string, fallback?: string) => names.get(a.toLowerCase()) ?? extraNames.current[a.toLowerCase()] ?? fallback ?? shortAddress(a);

  if (error) return <p className="q-card q-card--error" role="alert">{error}</p>;
  if (!base) return <div className="q-card q-skeleton" aria-busy="true" aria-label="Loading the lease" />;
  if (!base.trusted || !base.terms) {
    return (
      <section className="q-card q-card--error" role="alert">
        <h1 className="q-h2">Quarters doesn't know this lease</h1>
        <p>{shortAddress(address)} wasn't created by the Quarters factory on {NETWORK.label}, so its numbers can't be trusted here.</p>
      </section>
    );
  }

  const isSample = NETWORK.name === "sepolia" && sameAddress(address, NETWORK.deployment.sampleLease?.address ?? "");
  const shown = snapshot(isSample ? stage : "live", { base: base as Base, record, view }, perspective);
  extraNames.current = shown.names ?? {};
  const t = shown.base.terms!;
  const state = leaseState(t.state);
  const details = known?.check.detailsMatch ? known.file.details : null;
  const title = placeName(details ? known!.file : null, `Lease ${t.leaseId}`);
  const created = Array.isArray(shown.record) ? shown.record.find((r) => r.name === "LeaseCreated") : undefined;
  const started = Array.isArray(shown.record) ? shown.record.find((r) => r.name === "LeaseActivated") : undefined;
  const settled = Array.isArray(shown.record) ? shown.record.find((r) => r.name === "LeaseSettled") : undefined;
  const paidCount = shown.base.tenants.filter((x) => x.paid).length;
  // the shares paid in, not fundedAmount, which also counts amounts held for the mediator
  const paidTotal = shown.base.tenants.reduce((sum, x) => (x.paid ? sum + x.share : sum), 0n);

  const role: Role | null = !perspective
    ? null
    : sameAddress(perspective, t.landlord)
      ? "landlord"
      : sameAddress(perspective, t.arbitrator)
        ? "mediator"
        : shown.base.tenants.some((x) => sameAddress(x.address, perspective))
          ? "roommate"
          : shown.base.swaps?.some((sw) => sameAddress(sw.incoming, perspective))
            ? "incoming"
            : null;
  const viewingOther = !!perspective && !(w.address && sameAddress(perspective, w.address));

  const parties: { address: string; label: string }[] = [
    ...shown.base.tenants.map((x, i) => ({ address: x.address, label: `${nameOf(x.address, `Roommate ${i + 1}`)} (roommate)` })),
    { address: t.landlord, label: `${nameOf(t.landlord, "Landlord")} (landlord)` },
    { address: t.arbitrator, label: `${nameOf(t.arbitrator, "Mediator")} (mediator)` },
    ...(shown.base.swaps ?? []).map((sw) => ({ address: sw.incoming, label: `${nameOf(sw.incoming, "New roommate")} (taking over a spot)` })),
  ];

  const openFile = async (fileList: FileList | null) => {
    const f = fileList?.[0];
    if (!f) return;
    setFileError(null);
    try {
      const file = parseLeaseFile(await f.text());
      const check = await checkLeaseFile(file, recorded ?? undefined);
      if (check.matchesLease) saveLeaseFile(address, file);
      setKnown({ file, check, source: "your file" });
    } catch (e) {
      setFileError((e as Error).message);
    }
  };

  return (
    <article className={stage !== "live" && isSample ? "q-lease is-preview" : "q-lease"}>
      <VisitorNote
        show={!perspective}
        sample={isSample}
        connected={w.status === "connected"}
        onConnect={w.connect}
        views={[
          { label: "As a roommate", address: shown.base.tenants[0]?.address },
          { label: "As the landlord", address: t.landlord },
          { label: "As the mediator", address: t.arbitrator },
        ]}
        onPick={(a) => setViewAs(a)}
      />
      <header className="q-lease__head">
        <div className="q-lease__title">
          <p className="q-eyebrow">Lease {t.leaseId.toString()} on {NETWORK.label}</p>
          <h1>{title}</h1>
          <p className="q-lease__city">
            {details ? details.property.city : "The address and names are in the lease file, which you can open below."}
          </p>
        </div>
        <div className="q-lease__meta">
          <span className={`q-state q-state--${state.key}`}>{state.label}</span>
          <label className="q-viewas">
            <span>Seeing it as</span>
            <select value={perspective ?? ""} onChange={(e) => setViewAs(e.target.value || null)}>
              <option value="">A visitor</option>
              {parties.map((p) => (
                <option key={p.address} value={p.address}>
                  {w.address && sameAddress(p.address, w.address) ? `You, ${p.label}` : p.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      </header>

      {isSample && (
        <div className="q-snap">
          <div className="q-snap__tabs" role="radiogroup" aria-label="See this lease at each stage">
            <span className="q-snap__label">See it at each stage</span>
            {STAGES.map((st) => (
              <button key={st.key} role="radio" aria-checked={stage === st.key} className={stage === st.key ? "is-on" : ""} onClick={() => setStage(st.key)}>
                {st.label}
              </button>
            ))}
          </div>
          {stage !== "live" && (
            <p className="q-snap__note" role="status">
              <Eye size={16} aria-hidden="true" />
              A preview of this lease {stage === "active" ? "once every share is paid" : stage === "swap" ? "while one roommate hands their spot to someone new" : stage === "vacated" ? "after move-out, with one deduction and one dispute" : "once it has closed"}, made up from its real terms. Nothing in it is on the chain.
            </p>
          )}
        </div>
      )}

      <dl className="q-facts">
        <div><dt>Monthly rent</dt><dd>{formatUsd(t.monthlyRent)}</dd></div>
        <div><dt>Deposit</dt><dd>{formatUsd(t.depositTotal)}</dd></div>
        <div><dt>Lease period</dt><dd>{details ? fmtDay(details.startDate) : "Start in the lease file"} to {fmtDate(t.leaseEnd)}</dd></div>
        <div><dt>Created</dt><dd>{created ? fmtDate(created.time) : shown.record === null ? "Loading…" : "Not found"}</dd></div>
      </dl>

      <div className="q-lease__grid">
        <div className="q-lease__main">
          {stage === "live" && (
            <LeaseActions
              address={address}
              terms={t}
              tenants={shown.base.tenants}
              known={known}
              onChanged={() => setRefresh((n) => n + 1)}
            />
          )}

          <RoleView
            role={role}
            perspective={perspective}
            canAct={stage === "live" && !!w.address && !!perspective && sameAddress(perspective, w.address)}
            onChanged={() => setRefresh((n) => n + 1)}
            moveIn={moveIn}
            viewingOther={viewingOther}
            who={perspective ? nameOf(perspective) : ""}
            terms={shown.view?.terms ?? null}
            tokens={shown.view?.tokens ?? 0n}
            base={shown.base}
            nameOf={nameOf}
            address={address}
            known={known}
          />

          {stage === "live" && role === "landlord" && !viewingOther && (
            <LandlordActions address={address} base={shown.base} nameOf={nameOf} leaseFile={known?.check.matchesLease ? known.file : null} moveIn={moveIn} onChanged={() => setRefresh((n) => n + 1)} />
          )}
          {stage === "live" && role === "mediator" && !viewingOther && (
            <MediatorActions address={address} base={shown.base} nameOf={nameOf} record={Array.isArray(shown.record) ? shown.record : null} onChanged={() => setRefresh((n) => n + 1)} />
          )}

          {moveIn && photoPaths(moveIn.manifest).length > 0 && (
            <section className="q-card" aria-labelledby="photos-h">
              <div className="q-card__head">
                <h2 id="photos-h" className="q-h3">Move-in photos</h2>
                <p className="q-muted">
                  {photoPaths(moveIn.manifest).length} photo{photoPaths(moveIn.manifest).length === 1 ? "" : "s"} the landlord recorded before anyone paid.{" "}
                  {t.fundedAmount === 0n && Number(t.state) === 0 ? "Each roommate confirms they match before paying." : "Each roommate confirmed them by paying."}
                </p>
              </div>
              <PhotoGrid lease={address} hash={moveIn.hash} paths={photoPaths(moveIn.manifest)} token={lockerToken} />
            </section>
          )}

          <section className="q-card" aria-labelledby="deposit-h">
            <div className="q-card__head">
              <h2 id="deposit-h" className="q-h3">The deposit, share by share</h2>
              <p className="q-muted">{formatUsd(paidTotal)} of {formatUsd(t.depositTotal)} paid · {paidCount} of {shown.base.tenants.length} roommates</p>
            </div>
            <div className="q-sharebar q-sharebar--lg" aria-hidden="true">
              {shown.base.tenants.map((x) => (
                <span key={x.address} className={`q-sharebar__seg ${x.paid ? "" : "is-open"} ${perspective && sameAddress(x.address, perspective) ? "is-you" : ""}`} style={{ flex: Number(x.share / CENT) }}>
                  <em>{formatUsd(x.share)}</em>
                </span>
              ))}
            </div>
            <table className="q-table">
              <thead>
                <tr><th>Roommate</th><th>Wallet</th><th className="num">Share</th><th>Paid</th></tr>
              </thead>
              <tbody>
                {shown.base.tenants.map((x, i) => (
                  <tr key={x.address} className={perspective && sameAddress(x.address, perspective) ? "is-you" : undefined}>
                    <td>
                      {nameOf(x.address, `Roommate ${i + 1}`)}
                      {w.address && sameAddress(x.address, w.address) && <span className="q-you">You</span>}
                      {shown.base.swaps?.some((sw) => sw.slot === i) && (
                        <span className="q-swaptag">Handing the spot to {nameOf(shown.base.swaps.find((sw) => sw.slot === i)!.incoming)}</span>
                      )}
                    </td>
                    <td><Addr a={x.address} /></td>
                    <td className="num">{formatUsd(x.share)}</td>
                    <td><span className={x.paid ? "q-chip q-chip--ok" : "q-chip q-chip--wait"}>{x.paid ? "Paid" : "Not yet"}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          {stage === "live" && lockerOn && role && !viewingOther && Number(t.state) >= 2 && recorded && (
            <AiReport lease={address} moveInHash={recorded} isLandlord={role === "landlord"} canDraft={Number(t.state) === 2 && nowSec() < Number(t.deductionsCloseAt)} />
          )}

          {Array.isArray(shown.record) && stage === "live" && (
            <EvidenceList lease={address} record={shown.record} moveInHash={recorded ?? ""} token={lockerToken} nameOf={nameOf} lockerOn={lockerOn} />
          )}

          <section className="q-card" aria-labelledby="record-h">
            <div className="q-card__head">
              <h2 id="record-h" className="q-h3">Public record</h2>
              <p className="q-muted">Everything that happened on this lease, as {NETWORK.label} recorded it.</p>
            </div>
            {shown.record === null && <p className="q-muted">Loading the record…</p>}
            {shown.record === "error" && <p className="q-muted">The record couldn't be loaded from the public node. The numbers above are still current.</p>}
            {Array.isArray(shown.record) && (
              <ol className="q-record">
                {shown.record.map((r) => {
                  const d = describe(r, nameOf);
                  const link = r.tx ? explorer(`tx/${r.tx}`) : null;
                  return (
                    <li key={`${r.tx}-${r.name}-${r.time}-${d.text}`}>
                      <span className="q-record__date">{fmtDate(r.time)}</span>
                      <span>{d.text}</span>
                      <span className="q-record__val">{d.amount !== undefined ? formatUsd(d.amount) : d.hash ? <code>{d.hash.slice(0, 6)}…{d.hash.slice(-4)}</code> : null}</span>
                      {link && (
                        <a className="q-record__tx" href={link} target="_blank" rel="noopener" aria-label={`See this on Etherscan: ${d.text}`}>
                          <ExternalLink size={14} aria-hidden="true" />
                        </a>
                      )}
                    </li>
                  );
                })}
              </ol>
            )}
          </section>
        </div>

        <aside className="q-lease__side">
          <section className="q-card" aria-labelledby="stages-h">
            <h2 id="stages-h" className="q-h3">Stages and dates</h2>
            <ol className="q-stages">
              {LEASE_STATES.filter((s) => s.key !== "cancelled").map((s, i) => {
                const now = Number(t.state);
                // Closed is the last stage: once there, it is done, not in progress
                const cls = now === 4 ? "" : i < now || (now === 3 && i === 3) ? "is-done" : i === now ? "is-now" : "";
                const when =
                  s.key === "funding" ? `Created ${created ? fmtDate(created.time) : "…"}; everyone pays by ${fmtDate(t.fundingDeadline)}`
                  : s.key === "active" ? (started ? `Started ${fmtDate(started.time)}` : "Starts when every share is paid")
                  : s.key === "vacated" ? (Number(t.vacatedAt) ? `Moved out ${fmtDate(t.vacatedAt)}; deductions close ${fmtDate(t.deductionsCloseAt)}` : `The lease ends ${fmtDate(t.leaseEnd)}`)
                  : now === 3 ? (settled ? `Closed ${fmtDate(settled.time)}; everything has been paid out` : "Everything has been paid out")
                  : Number(t.disputesCloseAt) ? `Disputes close ${fmtDate(t.disputesCloseAt)}` : "After move-out, deductions and any disputes";
                return (
                  <li key={s.key} className={cls}>
                    <b>{s.label}</b>
                    <span>{when}</span>
                  </li>
                );
              })}
            </ol>
            {Number(t.state) === 0 && daysLeft(t.fundingDeadline) >= 0 && (
              <p className="q-deadline"><span className={daysLeft(t.fundingDeadline) <= 5 ? "q-chip q-chip--soon" : "q-chip"}>{relative(t.fundingDeadline)}</span> payment deadline</p>
            )}
            {Number(t.state) === 4 && <p className="q-muted">This lease was called off, and everyone who paid could take their share back.</p>}
          </section>

          <section className="q-card" aria-labelledby="people-h">
            <h2 id="people-h" className="q-h3">People on the lease</h2>
            <dl className="q-people">
              <div><dt>Landlord</dt><dd>{nameOf(t.landlord, "Not named in a lease file")}<Addr a={t.landlord} /></dd></div>
              <div><dt>Mediator</dt><dd>{nameOf(t.arbitrator, "Not named in a lease file")}<Addr a={t.arbitrator} /></dd></div>
              <div><dt>Roommates</dt><dd>{shown.base.tenants.length} named, {paidCount} paid</dd></div>
            </dl>
          </section>

          <section className="q-card" aria-labelledby="agreement-h">
            <h2 id="agreement-h" className="q-h3">Signed agreement</h2>
            <Agreement known={known} />
          </section>

          <section className="q-card" aria-labelledby="evidence-h">
            <h2 id="evidence-h" className="q-h3">Lease file and evidence</h2>
            <FileStatus known={known} recorded={recorded ?? ""} />
            {lockerOn && !known?.check.matchesLease && lockerNote === "sign-in" && w.status === "connected" && (
              <button className="q-btn q-btn--small q-btn--primary" onClick={() => void lockerSignIn()}>Sign in to see the lease details</button>
            )}
            {lockerNote === "sign-in" && w.status !== "connected" && <p className="q-small">Connect the wallet named on this lease and sign in to see its details and photos.</p>}
            {lockerNote === "not-on-lease" && <p className="q-small">This wallet isn't on the lease, so the locker keeps its details private.</p>}
            {lockerNote === "unreachable" && <p className="q-warn-line">The evidence locker can't be reached right now.</p>}
            {lockerNote && !["sign-in", "not-on-lease", "unreachable"].includes(lockerNote) && <p className="q-warn-line">{lockerNote}</p>}
            {fileError && <p className="q-err" role="alert">{fileError}</p>}
            <label className="q-btn q-btn--small q-filebtn">
              <Upload size={16} aria-hidden="true" />
              {known ? "Open another lease file" : "Open the lease file"}
              <input type="file" accept="application/json,.json" onChange={(e) => void openFile(e.target.files)} />
            </label>
            {known?.check.matchesLease && (
              <button className="q-linkbtn" onClick={() => downloadLeaseFile(address, known.file)}>
                <Download size={16} aria-hidden="true" />
                Download a copy to send
              </button>
            )}
            {!lockerOn && <p className="q-muted q-small">Photos need the evidence locker, which isn't set up for this network yet.</p>}
          </section>

          <section className="q-card" aria-labelledby="contract-h">
            <h2 id="contract-h" className="q-h3">The contract</h2>
            <p className="q-ok-line"><ShieldCheck size={16} aria-hidden="true" />Created by the Quarters factory</p>
            <p className="q-small"><Addr a={address} long /></p>
            {explorer(`address/${address}`) && (
              <a className="q-linkbtn" href={explorer(`address/${address}`)!} target="_blank" rel="noopener">
                <ExternalLink size={16} aria-hidden="true" />
                See the lease on Etherscan
              </a>
            )}
          </section>
        </aside>
      </div>
    </article>
  );
}

/** What the chosen party sees first: their part and their next step. */
function RoleView(props: {
  moveIn: { hash: string; manifest: Manifest } | null;
  role: Role | null;
  perspective: string | null;
  canAct: boolean;
  onChanged(): void;
  viewingOther: boolean;
  who: string;
  terms: Terms | null;
  tokens: bigint;
  base: Base;
  nameOf: (a: string, f?: string) => string;
  address: string;
  known: Known | null;
}) {
  const { role, terms, base } = props;
  const t = base.terms!;
  const [copied, setCopied] = useState(false);
  const banner = props.viewingOther && role ? <p className="q-viewing">You're seeing what {props.who} sees. Only their wallet can act on it.</p> : null;

  if (!role) return null;

  if (role === "incoming") {
    const swap = base.swaps?.find((sw) => props.perspective && sameAddress(sw.incoming, props.perspective));
    if (!swap) return null;
    return (
      <section className="q-card q-role">
        {banner}
        <p className="q-eyebrow">New roommate view</p>
        <p className="q-h3">You're taking over {props.nameOf(swap.departing, "a roommate")}'s spot for {formatUsd(swap.price)}</p>
        <p>
          You pay the price and receive the share of the deposit, clean of any earlier claims. {formatUsd(swap.claimsTotal)} of it goes to the
          landlord for damage claimed at the hand-over, and the rest to {props.nameOf(swap.departing, "the roommate leaving")}.
        </p>
        {props.canAct ? (
          <>
            <TestFunds need={swap.price} onChanged={props.onChanged} />
            <CompleteSwap address={props.address} swap={swap} onChanged={props.onChanged} />
          </>
        ) : (
          <p className="q-muted q-small">Only {props.who}'s wallet can pay.</p>
        )}
      </section>
    );
  }

  if (role === "roommate" && terms) {
    const share = terms.myShare as bigint;
    const state = Number(t.state);
    const open = nowSec() < Number(t.fundingDeadline);
    const mySwap = base.swaps?.find((sw) => props.perspective && sameAddress(sw.departing, props.perspective));
    return (
      <section className="q-card q-role q-role--roommate">
        {banner}
        <p className="q-eyebrow">Roommate view</p>
        <div className="q-role__big">
          <div><p className="q-muted">Share of the deposit</p><p className="q-big">{formatUsd(share)}</p></div>
          <div><p className="q-muted">Share token in the wallet</p><p className="q-big">{formatUsd(props.tokens * CENT)}</p></div>
          <div><p className="q-muted">Charged so far</p><p className="q-big">{formatUsd(terms.myDeducted)}</p></div>
        </div>
        {state === 0 && !terms.myPaid && (
          <div className="q-next">
            <p><b>Next: pay this share by {fmtDate(t.fundingDeadline)}</b> ({relative(t.fundingDeadline)}). The lease starts once every roommate has paid; if someone doesn't, everyone who paid gets it all back.</p>
            <p className="q-small">
              The mediator on this lease is <b>{props.nameOf(t.arbitrator, shortAddress(t.arbitrator))}</b>. Paying your share means
              you accept them to decide any disputed charge.
            </p>
            {props.canAct && open ? (
              <>
                <TestFunds need={share} onChanged={props.onChanged} />
                <PayShare address={props.address} share={share} onChanged={props.onChanged} reviewHash={props.moveIn?.hash} photos={photoPaths(props.moveIn?.manifest ?? null).length} />
              </>
            ) : (
              <p className="q-muted q-small">{open ? `Only ${props.who}'s wallet can pay this share, in test USDC on ${NETWORK.label}.` : "The payment deadline has passed."}</p>
            )}
            {props.canAct && open && <WalkAway address={props.address} paid={false} share={share} onChanged={props.onChanged} />}
          </div>
        )}
        {state === 0 && terms.myPaid && (
          <div className="q-next">
            <p><b>Paid.</b> Waiting for the other roommates before {fmtDate(t.fundingDeadline)}.</p>
            {props.canAct && open && <WalkAway address={props.address} paid share={share} onChanged={props.onChanged} />}
          </div>
        )}
        {state === 1 && mySwap ? (
          <>
            <SwapPanel swap={mySwap} nameOf={props.nameOf} side="roommate" />
            {props.canAct && <SwapControls address={props.address} swap={mySwap} onChanged={props.onChanged} />}
          </>
        ) : (
          state === 1 && (
            <div className="q-next">
              <p>The share is held by the lease until move-out on or after {fmtDate(t.leaseEnd)}. To leave early, hand the spot to a new roommate.</p>
              {props.canAct && (
                <HandOn
                  address={props.address}
                  slot={base.tenants.findIndex((x) => !!props.perspective && sameAddress(x.address, props.perspective))}
                  share={share}
                  others={[...base.tenants.map((x) => x.address), t.landlord, t.arbitrator]}
                  onChanged={props.onChanged}
                />
              )}
            </div>
          )
        )}
        {state === 2 && <p className="q-next">Moved out. The landlord can itemize deductions until {fmtDate(t.deductionsCloseAt)}, and any charge can be disputed until {fmtDate(t.disputesCloseAt)}.</p>}
        {state >= 2 && base.deductions && base.deductions.length > 0 && props.perspective && (
          <Statement base={base} perspective={props.perspective} state={state} canAct={props.canAct} address={props.address} onChanged={props.onChanged} />
        )}
        {state === 2 && props.canAct && nowSec() >= Number(t.deductionsCloseAt) && props.tokens > 0n && (
          <div className="q-next">
            <p>Deductions are closed. Take back what is left of your share; any part you disputed stays with the mediator.</p>
            <Redeem address={props.address} amount={terms.myRedeemable} onChanged={props.onChanged} />
          </div>
        )}
        {state === 3 && (() => {
          // what the mediator gave back of this roommate's disputed deductions (kind 0), so "less $X" is what was really kept
          const returned = base.disputes
            .filter((d) => d.kind === 0 && d.status !== 0 && !!props.perspective && sameAddress(d.tenant, props.perspective))
            .reduce((sum, d) => sum + d.toTenant, 0n);
          const kept = terms.myDeducted > returned ? terms.myDeducted - returned : 0n;
          return (
            <p className="q-next">
              {terms.myRedeemable > 0n
                ? `Closed. ${formatUsd(terms.myRedeemable)} can still be taken back.`
                : `Closed. The share came back${kept > 0n ? `, less ${formatUsd(kept)} in deductions` : " in full"}${returned > 0n ? `, after the mediator returned ${formatUsd(returned)} of the ${formatUsd(terms.myDeducted)} deducted` : ""}.`}
            </p>
          );
        })()}
      </section>
    );
  }

  if (role === "landlord") {
    const unpaid = base.tenants.filter((x) => !x.paid);
    const link = `${location.origin}/app/?lease=${props.address}`;
    return (
      <section className="q-card q-role q-role--landlord">
        {banner}
        <p className="q-eyebrow">Landlord view</p>
        {Number(t.state) === 0 ? (
          <>
            <p className="q-h3">{unpaid.length === 0 ? "Every share is paid" : `Waiting for ${unpaid.length} of ${base.tenants.length} roommates to pay`}</p>
            <p>Everyone pays by {fmtDate(t.fundingDeadline)} ({relative(t.fundingDeadline)}). {unpaid.length > 0 && `Still to pay: ${unpaid.map((x) => props.nameOf(x.address)).join(", ")}.`}</p>
            <div className="q-next q-next--row">
              <button className="q-btn q-btn--small" onClick={async () => { await navigator.clipboard?.writeText(link); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>
                {copied ? <Check size={16} aria-hidden="true" /> : <Link2 size={16} aria-hidden="true" />}
                {copied ? "Copied" : "Copy the lease link"}
              </button>
              {props.known?.check.matchesLease && (
                <button className="q-btn q-btn--small" onClick={() => downloadLeaseFile(props.address, props.known!.file)}>
                  <Download size={16} aria-hidden="true" />
                  Download the lease file
                </button>
              )}
            </div>
          </>
        ) : (
          <>
            <p className="q-h3">{leaseState(t.state).label}{Number(t.state) === 1 ? ` until ${fmtDate(t.leaseEnd)}` : ""}</p>
            {base.swaps?.map((sw) => <SwapPanel key={sw.slot} swap={sw} nameOf={props.nameOf} side="landlord" />)}
          </>
        )}
        <p className="q-muted q-small">Move-in photos, hand-overs, move-out and deductions are in Landlord actions below as the lease reaches them.</p>
      </section>
    );
  }

  // mediator
  const open = base.disputes.filter((d) => d.status === 0);
  return (
    <section className="q-card q-role q-role--mediator">
      {banner}
      <p className="q-eyebrow">Mediator view</p>
      {base.disputes.length === 0 ? (
        <>
          <img className="q-art" src="/img/empty/disputes.webp" alt="" width="160" height="120" />
          <p className="q-h3">No disputes on this lease</p>
          <p>The mediator only steps in if a roommate disputes a charge. Each dispute then appears here with both sides' reasons and photos, and is decided within 30 days.</p>
        </>
      ) : (
        <>
          <p className="q-h3">{open.length ? `${open.length} dispute${open.length === 1 ? "" : "s"} to decide` : "No disputes waiting for a decision"}</p>
          <ul className="q-disputes">
            {base.disputes.map((d) => (
              <li key={d.id}>
                <span>{d.kind === 0 ? "Deduction" : "Damage claim at hand-over"} · {props.nameOf(d.tenant)}</span>
                <b>{formatUsd(d.amount)}</b>
                {d.status === 0 && nowSec() >= d.openedAt + Number(t.arbitrationWindow) && props.canAct ? (
                  <ReleaseDispute address={props.address} dispute={d} who={props.nameOf(d.tenant)} onChanged={props.onChanged} />
                ) : (
                  <span className={d.status === 0 ? "q-chip q-chip--soon" : "q-chip q-chip--ok"}>
                    {d.status === 0 ? `Decide by ${fmtDate(d.openedAt + Number(t.arbitrationWindow))}` : d.status === 1 ? "Split" : "Returned to the roommate"}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function Agreement({ known }: { known: Known | null }) {
  const [check, setCheck] = useState<null | boolean>(null);
  if (!known?.check.detailsMatch) return <p className="q-muted">The agreement is listed in the lease file. Open it below to see the link.</p>;
  const { url, fileName } = known.file.details.agreement;
  const fp = agreementHash(known.file);
  const verify = async (f: File | undefined) => {
    if (!f || !fp) return;
    setCheck((await sha256Hex(new Uint8Array(await f.arrayBuffer()))) === fp);
  };
  if (!url && !fp) return <p className="q-muted">No agreement was attached to this lease.</p>;
  return (
    <div className="q-agreement">
      {url && (
        <a className="q-doc" href={url} target="_blank" rel="noopener">
          <FileText size={20} strokeWidth={1.75} aria-hidden="true" />
          <span><b>{fileName || "Signed lease agreement"}</b><span className="q-muted">{new URL(url, location.origin).hostname}</span></span>
          <ExternalLink size={16} aria-hidden="true" />
        </a>
      )}
      {fp && (
        <>
          <p className="q-small">The signed PDF's fingerprint is <code title={fp}>{fp.slice(0, 8)}…{fp.slice(-6)}</code>.</p>
          <label className="q-linkbtn q-filebtn">
            <Upload size={16} aria-hidden="true" />
            Check a copy of the PDF
            <input type="file" accept="application/pdf" onChange={(e) => void verify(e.target.files?.[0])} />
          </label>
          {check === true && <p className="q-ok-line" role="status"><ShieldCheck size={16} aria-hidden="true" />This copy is the one that was signed.</p>}
          {check === false && <p className="q-err" role="status"><ShieldAlert size={16} aria-hidden="true" />This copy differs from the signed agreement.</p>}
        </>
      )}
    </div>
  );
}

function FileStatus({ known, recorded }: { known: Known | null; recorded: string }) {
  const [copied, setCopied] = useState(false);
  const fp = (
    <p className="q-small">
      Fingerprint on the lease: <code title={recorded}>{recorded.slice(0, 8)}…{recorded.slice(-6)}</code>{" "}
      <button className="q-iconbtn q-iconbtn--sm" aria-label="Copy the fingerprint" onClick={async () => { await navigator.clipboard?.writeText(recorded); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>
        {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
      </button>
    </p>
  );
  if (!known) return <>{fp}<p>Open the lease file your landlord sent to see the address, names and agreement. Quarters checks it against this fingerprint.</p></>;
  if (known.check.matchesLease) {
    return <>{fp}<p className="q-ok-line"><ShieldCheck size={16} aria-hidden="true" />The lease file from {known.source} matches the lease.</p></>;
  }
  if (known.source === "the sample" && known.check.detailsMatch) {
    return <>{fp}<p className="q-warn-line"><ShieldAlert size={16} aria-hidden="true" />The sample's details aren't recorded on this lease yet, so they are shown as a draft.</p></>;
  }
  return <>{fp}<p className="q-err"><ShieldAlert size={16} aria-hidden="true" />This lease file doesn't match the lease. Ask your landlord for the file they recorded.</p></>;
}

function Addr({ a, long }: { a: string; long?: boolean }) {
  const href = explorer(`address/${a}`);
  const text = long ? a : shortAddress(a);
  return href ? <a className="q-addr" href={href} target="_blank" rel="noopener" title={a}>{text}</a> : <code className="q-addr" title={a}>{text}</code>;
}

/** One record line in plain words. */
function describe(r: RecordItem, nameOf: (a: string, f?: string) => string): { text: string; amount?: bigint; hash?: string } {
  const a = r.args as Record<string, never>;
  switch (r.name) {
    case "LeaseCreated": return { text: `${nameOf(a.landlord, "The landlord")} created the lease`, amount: a.depositTotal };
    case "MoveInReportSet": return { text: "Lease file and move-in report fingerprinted", hash: a.hash };
    case "Funded": return { text: `${nameOf(a.tenant)} paid their share`, amount: a.amount };
    case "LeaseActivated": return { text: "Every share paid, the lease started", amount: a.depositTotal };
    case "LeaseCancelled": return { text: "The landlord called the lease off" };
    case "FundingExpired": return { text: "The payment deadline passed, the lease was called off" };
    case "TenantWithdrew": return { text: `${nameOf(a.tenant)} left before the lease started`, amount: a.refunded };
    case "Refunded": return { text: `${nameOf(a.tenant)} took their share back`, amount: a.amount };
    case "SlotFilled": return { text: `${nameOf(a.newTenant)} was added as a roommate` };
    case "SwapRequested": return { text: `${nameOf(a.departing)} asked to hand their spot to ${nameOf(a.incoming)}`, amount: a.price };
    case "SwapApproved": return { text: "The landlord approved the hand-over" };
    case "SwapRejected": return { text: "The landlord turned down the hand-over" };
    case "SwapCancelled": return { text: "A hand-over was cancelled" };
    case "SwapClaimFiled": return { text: `Damage claimed at hand-over: ${a.description}`, amount: a.amount };
    case "SwapClaimsClosed": return { text: "Hand-over claims closed" };
    case "SwapCompleted": return { text: `${nameOf(a.incoming)} took over ${nameOf(a.departing)}'s spot`, amount: a.paidToDeparting };
    case "LeaseVacated": return { text: "Moved out, 14 days to itemize deductions" };
    case "DeductionFiled": return { text: `Deduction: ${a.description}`, amount: a.amount };
    case "DeductionsClosed": return { text: "Deductions closed" };
    case "Redeemed": return { text: `${nameOf(a.tenant)} took back their share`, amount: a.amount };
    case "DeductionsCollected": return { text: "The landlord collected the deductions", amount: a.amount };
    case "LeaseSettled": return { text: "The lease closed" };
    case "DeductionDisputed": return { text: `${nameOf(a.tenant)} disputed a deduction: ${a.reason}`, amount: a.amount };
    case "SwapClaimsDisputed": return { text: `Hand-over claims disputed: ${a.reason}`, amount: a.amount };
    case "SwapDisputeLocked": return { text: "The disputed claim was held for the mediator", amount: a.amount };
    case "DisputeResolved": return { text: `The mediator split a dispute, ${formatUsd(a.toTenant)} to ${nameOf(a.tenant)}`, amount: (a.toTenant as bigint) + (a.toLandlord as bigint) };
    case "DisputeTimedOut": return { text: `Not decided in 30 days, returned to ${nameOf(a.tenant)}`, amount: a.amount };
    default: return { text: r.name };
  }
}

/** Shown once per visit to someone who isn't on the lease (or hasn't connected): read, then close. */
function VisitorNote(props: {
  show: boolean;
  sample: boolean;
  connected: boolean;
  onConnect(): void;
  views: { label: string; address?: string }[];
  onPick(address: string): void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const KEY = "quarters:visitor-note";
  const { show } = props;
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (!show) {
      if (d.open) d.close(); // a view was picked some other way (?as=, the select)
      return;
    }
    if (sessionStorage.getItem(KEY)) return;
    if (!d.open) d.showModal();
    d.querySelector<HTMLButtonElement>("[data-first]")?.focus();
  }, [show]);
  const close = () => {
    sessionStorage.setItem(KEY, "1");
    ref.current?.close();
  };
  return (
    <dialog ref={ref} className="q-dialog" aria-labelledby="visitor-h" onCancel={close}>
      <button className="q-iconbtn q-dialog__x" aria-label="Close" onClick={close}>
        <X size={18} aria-hidden="true" />
      </button>
      <img src="/img/3d/key.webp" alt="" width="72" height="72" />
      {props.sample ? (
        <>
          <h2 id="visitor-h" className="q-h2">This is a sample lease</h2>
          <p>Its landlord, roommates and mediator are made up, so you're looking at it as a visitor. Pick whose screen to see: each person on a lease gets a view made for their part.</p>
          <div className="q-dialog__actions">
            {props.views.filter((v) => v.address).map((v, i) => (
              <button key={v.label} className={i === 0 ? "q-btn q-btn--primary" : "q-btn"} data-first={i === 0 ? "" : undefined} onClick={() => { close(); props.onPick(v.address!); }}>
                {v.label}
              </button>
            ))}
          </div>
          <button className="q-linkbtn" onClick={close}>Stay as a visitor</button>
        </>
      ) : (
        <>
          <h2 id="visitor-h" className="q-h2">You're looking at this lease as a visitor</h2>
          <p>Anyone can read a lease's amounts, stages and record. If your wallet is named on this lease, connect it to see your own part and your next step.</p>
          <p className="q-muted">To look around, pick a roommate, the landlord or the mediator under "Seeing it as" and the page shows what they see.</p>
          <div className="q-dialog__actions">
            {!props.connected && (
              <button className="q-btn q-btn--primary" onClick={() => { close(); props.onConnect(); }}>
                <Wallet size={18} aria-hidden="true" />
                Connect wallet
              </button>
            )}
            <button className={props.connected ? "q-btn q-btn--primary" : "q-btn"} onClick={close} data-first>Look around</button>
          </div>
        </>
      )}
    </dialog>
  );
}

/** One open hand-over, from the departing roommate's side or the landlord's. */
function SwapPanel({ swap, nameOf, side }: { swap: { departing?: string; incoming: string; status: number | bigint; price: bigint; claimsTotal: bigint; claimsCloseAt: number | bigint }; nameOf: (a: string, f?: string) => string; side: "roommate" | "landlord" }) {
  const incoming = nameOf(swap.incoming, "the new roommate");
  const Incoming = incoming.charAt(0).toUpperCase() + incoming.slice(1);
  const approved = Number(swap.status) === 2;
  const open = Number(swap.claimsCloseAt) > nowSec();
  return (
    <div className="q-next q-swap">
      <p className="q-swap__title">
        {side === "roommate" ? `Handing your spot to ${incoming}` : `${nameOf(swap.departing ?? "", "A roommate")} is handing their spot to ${incoming}`}
      </p>
      <ol className="q-swap__steps">
        <li className="is-done">Asked for {formatUsd(swap.price)}</li>
        <li className={approved ? "is-done" : "is-now"}>{approved ? "Landlord approved" : "Waiting for the landlord"}</li>
        <li className={approved ? "is-now" : ""}>Damage claims {approved ? `close ${fmtDate(swap.claimsCloseAt)}` : "for 3 days"}</li>
        <li>{Incoming} pays and moves in</li>
      </ol>
      <dl className="q-swap__nums">
        <div><dt>{Incoming} pays</dt><dd>{formatUsd(swap.price)}</dd></div>
        <div><dt>Claimed for damage</dt><dd>{formatUsd(swap.claimsTotal)}</dd></div>
        <div><dt>{side === "roommate" ? "Comes to you" : "Goes to the roommate"}</dt><dd>{formatUsd(swap.price - swap.claimsTotal)}</dd></div>
      </dl>
      {side === "roommate" && approved && open && <p className="q-muted q-small">You can dispute the claim before {incoming} pays. Only the disputed amount is held for the mediator.</p>}
      {side === "landlord" && approved && open && <p className="q-muted q-small">You can file more damage claims until {fmtDate(swap.claimsCloseAt)}, up to the roommate's share.</p>}
    </div>
  );
}

/** The roommate's itemized statement: each deduction, their part of it, and its dispute. */
function Statement({ base, perspective, state, canAct, address, onChanged }: { base: Base; perspective: string; state: number; canAct: boolean; address: string; onChanged(): void }) {
  const windowOpen = nowSec() < Number(base.terms?.disputesCloseAt ?? 0);
  const slot = base.tenants.findIndex((x) => sameAddress(x.address, perspective));
  if (slot < 0) return null;
  const share = base.tenants[slot].share;
  let total = 0n;
  const rows = base.deductions!.map((d) => {
    const part = d.parts[slot] ?? 0n;
    const dispute = base.disputes.find((x) => x.kind === 0 && (x.line ?? 0) === d.id && sameAddress(x.tenant, perspective));
    const charged = dispute && dispute.status !== 0 ? part - dispute.toTenant : part;
    total += charged;
    return { d, part, dispute };
  });
  return (
    <div className="q-statement">
      <table className="q-table">
        <thead><tr><th>Deduction</th><th className="num">Your part</th><th></th></tr></thead>
        <tbody>
          {rows.map(({ d, part, dispute }) => (
            <tr key={d.id}>
              <td>{d.description}<span className="q-muted q-small"> · {formatUsd(d.amount)} in all</span></td>
              <td className="num">{formatUsd(part)}</td>
              <td className="num">
                {dispute && dispute.status === 0 && canAct && nowSec() >= dispute.openedAt + Number(base.terms?.arbitrationWindow ?? 0) ? (
                  <ReleaseDispute address={address} dispute={dispute} who="you" onChanged={onChanged} />
                ) : dispute ? (
                  <span className={dispute.status === 0 ? "q-chip q-chip--soon" : "q-chip q-chip--ok"}>
                    {dispute.status === 0 ? "Disputed" : dispute.status === 1 ? `Split, ${formatUsd(dispute.toTenant)} back` : "Returned"}
                  </span>
                ) : state === 2 && part > 0n && windowOpen ? (
                  canAct ? (
                    <DisputeLine address={address} line={d.id} part={part} onChanged={onChanged} />
                  ) : (
                    <button className="q-btn q-btn--small" disabled title="Only this roommate's wallet can dispute">Dispute</button>
                  )
                ) : (
                  <span className="q-chip">Charged</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot><tr><td>Coming back to you</td><td className="num">{formatUsd(share - total)}</td><td></td></tr></tfoot>
      </table>
      <p className="q-muted q-small">
        A dispute covers only your own part of a charge. If several roommates disagree with the same charge, each disputes their own part.
      </p>
    </div>
  );
}

const SEPOLIA_FAUCET = "https://cloud.google.com/application/web3/faucet/ethereum/sepolia";

/** Test money for a roommate who is about to pay: test USDC from the open faucet, and a link for Sepolia ETH. */
function TestFunds({ need, onChanged }: { need: bigint; onChanged(): void }) {
  const w = useWallet();
  const [balance, setBalance] = useState<bigint | null>(null);
  const [state, setState] = useState<{ busy?: boolean; error?: string }>({});
  const usdc = NETWORK.deployment.contracts.MockUSDC;
  useEffect(() => {
    if (!w.address) return;
    new Contract(usdc, usdcAbi, w.reader).balanceOf(w.address).then(setBalance).catch(() => setBalance(null));
  }, [w.address, w.reader, usdc, state.busy]);
  if (!usdc) return null;
  const short = balance !== null && balance < need;
  const get = async () => {
    setState({ busy: true });
    try {
      const tx = await new Contract(usdc, usdcAbi, await w.signer()).faucet(w.address, need);
      await tx.wait();
      setState({});
      onChanged();
    } catch (e) {
      setState({ error: explainError(e) });
    }
  };
  return (
    <div className="q-funds">
      <p className="q-small">
        Your wallet holds <b>{balance === null ? "…" : formatUsd(balance)}</b> in test USDC{short ? `, ${formatUsd(need - balance!)} short of your share` : ""}.
      </p>
      <div className="q-next--row">
        {short && (
          <button className="q-btn q-btn--small" onClick={get} disabled={state.busy}>
            {state.busy ? "Confirm in MetaMask…" : `Get ${formatUsd(need)} in test USDC`}
          </button>
        )}
        <a className="q-linkbtn" href={SEPOLIA_FAUCET} target="_blank" rel="noopener">
          <ExternalLink size={16} aria-hidden="true" />
          Get Sepolia ETH for network fees
        </a>
      </div>
      {state.error && <p className="q-err" role="alert">{state.error}</p>}
    </div>
  );
}

/** What anyone on the lease can do when it can't start: call it off, close it, take shares back, start again. */
function LeaseActions(props: { address: string; terms: Terms; tenants: Tenant[]; known: Known | null; onChanged(): void }) {
  const w = useWallet();
  const [state, setState] = useState<{ busy?: string; error?: string }>({});
  const t = props.terms;
  const lifecycle = Number(t.state);
  const me = w.address;
  const isLandlord = !!me && sameAddress(me, t.landlord);
  const mine = me ? props.tenants.find((x) => sameAddress(x.address, me)) : undefined;
  const expired = lifecycle === 0 && nowSec() >= Number(t.fundingDeadline);
  const calledOff = lifecycle === 4;
  const connected = w.status === "connected" && !w.wrongNetwork;

  const send = async (label: string, run: (lease: Contract) => Promise<{ wait(): Promise<unknown> }>) => {
    setState({ busy: label });
    try {
      await (await run(leaseAt(props.address, await w.signer()))).wait();
      setState({});
      props.onChanged();
    } catch (e) {
      setState({ error: explainError(e) });
    }
  };
  const startAgain = () => {
    if (props.known?.check.detailsMatch) prefillCreate(props.known.file, { monthlyRent: t.monthlyRent, depositTotal: t.depositTotal }, props.tenants.map((x) => x.share));
    location.href = "/app/#create";
  };

  // Before the deadline the landlord may call the lease off; nothing to show otherwise.
  if (!expired && !calledOff) {
    if (lifecycle !== 0 || !isLandlord || !connected) return null;
    return (
      <section className="q-card q-actions-card">
        <p className="q-small">
          If a roommate won't pay, you can call this lease off before {fmtDate(t.fundingDeadline)}. Everyone who paid takes their share back,
          and you can create a new lease with the right roommates.
        </p>
        <button
          className="q-btn q-btn--small q-btn--danger"
          disabled={!!state.busy}
          onClick={() => window.confirm("Call off this lease? Everyone who paid takes their share back, and this can't be undone.") && send("Calling the lease off…", (l) => l.cancelLease())}
        >
          {state.busy ?? "Call off this lease"}
        </button>
        {state.error && <p className="q-err" role="alert">{state.error}</p>}
      </section>
    );
  }

  return (
    <section className="q-card q-actions-card q-actions-card--off" role="status">
      <p className="q-h3">{calledOff ? "This lease was called off" : "The payment deadline passed before every share was paid"}</p>
      <p>
        {calledOff ? "It never started." : "The lease can't start now."} Everyone who paid takes their full share back, and the landlord can
        create a new lease with the roommates who are staying.
      </p>
      {connected && (
        <div className="q-next--row">
          {mine?.paid && (
            <button className="q-btn q-btn--primary" disabled={!!state.busy} onClick={() => send("Taking your share back…", (l) => l.withdrawRefund())}>
              {state.busy ?? `Take back ${formatUsd(mine.share)}`}
            </button>
          )}
          {expired && !mine?.paid && (isLandlord || mine) && (
            <button className="q-btn q-btn--small" disabled={!!state.busy} onClick={() => send("Closing the lease…", (l) => l.expireFunding())}>
              {state.busy ?? "Close this lease"}
            </button>
          )}
          {isLandlord && (
            <button className="q-btn q-btn--small" onClick={startAgain}>
              Start a new lease with these details
            </button>
          )}
        </div>
      )}
      {state.error && <p className="q-err" role="alert">{state.error}</p>}
    </section>
  );
}
