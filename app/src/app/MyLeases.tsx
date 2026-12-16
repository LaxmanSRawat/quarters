// My leases: every lease that names the connected wallet, grouped by role, plus a way
// to open any lease by its link, address or fingerprint, or from the lease file itself.

import { useEffect, useState, type FormEvent } from "react";
import { ArrowRight, Upload, Search, FileJson, Home, KeyRound, Scale } from "lucide-react";
import { formatUsd, leaseState, checkLeaseFile, parseLeaseFile, sameAddress } from "@quarters/shared";
import { useWallet } from "./wallet.tsx";
import { NETWORK } from "./config.ts";
import { scanLeases, findByFingerprint, factoryAt, type LeaseSummary, type Role } from "./chain.ts";
import { useSend } from "./TenantActions.tsx";
import { explainError } from "./revert.ts";
import { storedLeaseFile, saveLeaseFile, placeName } from "./lease-store.ts";
import { hrefForInput } from "./route.ts";
import { fmtDate } from "./format.ts";
import { Empty } from "./Empty.tsx";

const GROUPS: { role: Role; title: string }[] = [
  { role: "roommate", title: "Leases you're a roommate on" },
  { role: "landlord", title: "Leases you created as the landlord" },
  { role: "mediator", title: "Leases you mediate" },
];

export function MyLeases() {
  const w = useWallet();
  const [leases, setLeases] = useState<LeaseSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (w.status !== "connected" || !w.address) return setLeases(null);
    let live = true;
    setError(null);
    scanLeases(w.reader, w.address)
      .then((all) => live && setLeases(all.filter((l) => l.roles.length)))
      .catch((e) => live && setError(explainError(e)));
    return () => {
      live = false;
    };
  }, [w.status, w.address, w.reader]);

  const sample = NETWORK.deployment.sampleLease?.address;
  return (
    <div className="q-home">
      {w.status !== "connected" ? (
        <section className="q-connect" aria-labelledby="connect-h">
          <div className="q-connect__text">
            <p className="q-eyebrow">My leases</p>
            <h1 id="connect-h">Connect your wallet to see every lease that names you</h1>
            <p>Quarters reads the chain for leases with your wallet on them and sorts them by your part in each.</p>
            <ul className="q-connect__roles">
              <li><KeyRound size={18} aria-hidden="true" />As a roommate</li>
              <li><Home size={18} aria-hidden="true" />As the landlord</li>
              <li><Scale size={18} aria-hidden="true" />As the mediator</li>
            </ul>
            <div className="q-connect__actions">
              {w.status === "no-wallet" ? (
                <a className="q-btn q-btn--primary q-btn--lg" href="https://metamask.io/download/" target="_blank" rel="noopener">
                  <img src="/img/icons/metamask.svg" alt="" width="22" height="21" />
                  Install MetaMask
                </a>
              ) : (
                <button className="q-btn q-btn--primary q-btn--lg" onClick={w.connect} disabled={w.status === "connecting"}>
                  <img src="/img/icons/metamask.svg" alt="" width="22" height="21" />
                  {w.status === "connecting" ? "Waiting for MetaMask…" : "Connect MetaMask"}
                </button>
              )}
              {sample && <a className="q-btn q-btn--lg" href={`/app/?lease=${sample}`}>See a sample lease</a>}
            </div>
            <p className="q-muted q-small">Connecting only shares your wallet address with this page. Nothing is sent until you confirm a step in MetaMask.</p>
          </div>
          <div className="q-connect__art" aria-hidden="true">
            <img className="q-connect__wallet" src="/img/3d/wallet.webp" alt="" width="220" height="220" />
            <img className="q-connect__key" src="/img/3d/key.webp" alt="" width="120" height="120" />
            <img className="q-connect__coin" src="/img/3d/coin.webp" alt="" width="110" height="110" />
          </div>
        </section>
      ) : error ? (
        <p className="q-card q-card--error" role="alert">{error}</p>
      ) : leases === null ? (
        <div className="q-card q-skeleton" aria-busy="true" aria-label="Finding your leases" />
      ) : leases.length === 0 ? (
        <Empty
          img="/img/empty/leases.webp"
          title="No lease names this wallet yet"
          body="If your landlord has created your lease, they may have used another wallet address for you. Open the link or the lease file they sent, or create a lease if you're the landlord."
          action={{ href: "/app/#create", label: "Create a lease" }}
        />
      ) : (
        <div className="q-groups">
          <h1 className="q-h1">Your leases</h1>
          {GROUPS.map((g) => {
            const list = leases.filter((l) => l.roles.includes(g.role));
            return list.length ? (
              <section key={g.role} aria-label={g.title}>
                <h2 className="q-h3">{g.title}</h2>
                <ul className="q-leaselist">{list.map((l) => <LeaseRow key={l.address} lease={l} role={g.role} />)}</ul>
              </section>
            ) : null;
          })}
        </div>
      )}
      <FindLease />
      <FactoryControls />
    </div>
  );
}

/** Only for the factory's owner: pause new leases in an emergency (existing leases keep working). */
function FactoryControls() {
  const w = useWallet();
  const [state, setState] = useState<{ owner: string; paused: boolean } | null>(null);
  const [refresh, setRefresh] = useState(0);
  const { busy, error, run } = useSend(() => setRefresh((n) => n + 1));
  useEffect(() => {
    if (!w.address) return;
    const f = factoryAt(w.reader);
    Promise.all([f.owner(), f.paused()]).then(([owner, paused]) => setState({ owner, paused })).catch(() => setState(null));
  }, [w.address, w.reader, refresh]);
  if (!state || !w.address || !sameAddress(state.owner, w.address)) return null;
  return (
    <section className="q-card q-find" aria-labelledby="factory-h">
      <h2 id="factory-h" className="q-h3">Factory controls</h2>
      <p className="q-small">
        {state.paused ? "New leases are paused. Existing leases keep working, and nobody can pause those." : "New leases are open. Pause them only in an emergency, such as a bug found in the lease contract; existing leases keep working either way."}
      </p>
      <button
        className={state.paused ? "q-btn q-btn--primary" : "q-btn q-btn--small q-btn--danger"}
        disabled={!!busy}
        onClick={() => run([[state.paused ? "Reopening new leases. Confirm in your wallet…" : "Pausing new leases. Confirm in your wallet…", async (s) => (state.paused ? factoryAt(s).unpause() : factoryAt(s).pause())]])}
      >
        {state.paused ? "Reopen new leases" : "Pause new leases"}
      </button>
      {busy && <p className="q-busy" role="status">{busy}</p>}
      {error && <p className="q-err" role="alert">{error}</p>}
    </section>
  );
}

function LeaseRow({ lease, role }: { lease: LeaseSummary; role: Role }) {
  const file = storedLeaseFile(lease.address);
  const state = leaseState(lease.state);
  const next = lease.state === 0 ? `Everyone pays by ${fmtDate(lease.fundingDeadline)}` : lease.state === 1 ? `Ends ${fmtDate(lease.leaseEnd)}` : state.label;
  return (
    <li>
      <a className="q-leaserow" href={`/app/?lease=${lease.address}`}>
        <span className="q-leaserow__name">
          <b>{placeName(file, `Lease ${lease.id}`)}</b>
          <span className="q-muted">{file ? file.details.property.city : "Open the lease file to show the address"}</span>
        </span>
        <span className="q-leaserow__num">{role === "roommate" ? `Your share ${formatUsd(lease.myShare)}` : `Deposit ${formatUsd(lease.deposit)}`}</span>
        <span className={`q-state q-state--${state.key}`}>{state.short}</span>
        <span className="q-leaserow__next">{next}</span>
        <ArrowRight size={18} aria-hidden="true" />
      </a>
    </li>
  );
}

/** Open a lease from a link, an address or a fingerprint, or from its lease file. */
function FindLease() {
  const w = useWallet();
  const [text, setText] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const go = (e: FormEvent) => {
    e.preventDefault();
    const href = hrefForInput(text);
    if (!href) return setErr("Paste the lease link, the lease address (0x and 40 characters) or its fingerprint (0x and 64 characters).");
    location.href = href;
  };
  const openFile = async (f: File | undefined) => {
    if (!f) return;
    setErr(null);
    setBusy(true);
    try {
      const file = parseLeaseFile(await f.text());
      const check = await checkLeaseFile(file);
      const found = await findByFingerprint(w.reader, check.hash);
      if (!found.length) return setErr(`No lease on ${NETWORK.label} has this lease file's fingerprint. Ask your landlord for the file they recorded.`);
      saveLeaseFile(found[0].address, file);
      location.href = `/app/?lease=${found[0].address}`;
    } catch (e) {
      setErr((e as Error).message || explainError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="q-card q-find" aria-labelledby="find-h">
      <div className="q-find__head">
        <h2 id="find-h" className="q-h3">Open a lease you were sent</h2>
        <p className="q-muted">Paste the link or the fingerprint from your landlord, or open the lease file itself.</p>
      </div>
      <form className="q-search" onSubmit={go} noValidate>
        <Search className="q-search__icon" size={20} strokeWidth={1.75} aria-hidden="true" />
        <label className="q-sr" htmlFor="find-input">Lease link, address or fingerprint</label>
        <input id="find-input" value={text} onChange={(e) => { setText(e.target.value); setErr(null); }} placeholder="Lease link, 0x address or fingerprint" spellCheck={false} autoComplete="off" aria-invalid={err ? true : undefined} aria-describedby={err ? "find-err" : undefined} />
        <button className="q-btn q-btn--ink" type="submit">
          Open lease
          <ArrowRight size={18} aria-hidden="true" />
        </button>
      </form>
      <label
        className={over ? "q-drop is-over" : "q-drop"}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); void openFile(e.dataTransfer.files?.[0]); }}
      >
        <span className="q-drop__icon"><FileJson size={22} strokeWidth={1.75} aria-hidden="true" /></span>
        <span className="q-drop__text">
          <b>{busy ? "Looking for the lease…" : "Drop the lease file here"}</b>
          <span className="q-muted">or <u>choose it</u>. Quarters finds the lease whose fingerprint matches.</span>
        </span>
        <Upload size={18} aria-hidden="true" />
        <input type="file" accept="application/json,.json" onChange={(e) => void openFile(e.target.files?.[0])} />
      </label>
      {err && <p className="q-err" id="find-err" role="alert">{err}</p>}
    </section>
  );
}

export function FindResults({ hash }: { hash: string }) {
  const w = useWallet();
  const [found, setFound] = useState<LeaseSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    findByFingerprint(w.reader, hash)
      .then((list) => {
        if (!live) return;
        if (list.length === 1) location.replace(`/app/?lease=${list[0].address}`);
        else setFound(list);
      })
      .catch((e) => live && setError(explainError(e)));
    return () => {
      live = false;
    };
  }, [hash, w.reader]);
  if (error) return <p className="q-card q-card--error" role="alert">{error}</p>;
  if (!found) return <div className="q-card q-skeleton" aria-busy="true" aria-label="Looking for the lease" />;
  if (!found.length) {
    return (
      <Empty
        img="/img/empty/not-found.webp"
        title="No lease has this fingerprint"
        body={`Nothing on ${NETWORK.label} records ${hash.slice(0, 10)}…${hash.slice(-6)}. Check that you copied the whole fingerprint, or ask your landlord for the lease link.`}
        action={{ href: "/app/", label: "Go to my leases" }}
      />
    );
  }
  return (
    <div className="q-groups">
      <h1 className="q-h1">{found.length} leases share this fingerprint</h1>
      <ul className="q-leaselist">{found.map((l) => <LeaseRow key={l.address} lease={l} role="roommate" />)}</ul>
    </div>
  );
}
