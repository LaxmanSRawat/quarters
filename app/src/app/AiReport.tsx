// The AI damage report in the app (sprint 6 T8): ask the locker for a report comparing the
// move-in photos with the move-out photos, wait for it, and show the findings room by room.
// Advisory only: a landlord can start a deduction draft from a finding, and still edits and
// signs it; nothing is filed from here.

import { useEffect, useRef, useState } from "react";
import { Sparkles, FileText } from "lucide-react";
import { useWallet } from "./wallet.tsx";
import { LOCKER_URL, cachedToken, getFile, listBundles, type BundleInfo } from "./locker.ts";
import { fmtDate } from "./format.ts";

interface Job {
  id: string;
  status: "running" | "done" | "failed";
  createdAt: number;
  hash?: string;
  summary?: { rooms: number; findings: number; damage: number };
  error?: string;
}

interface Finding {
  location: string;
  moveInPhoto: string | null;
  moveOutPhoto: string | null;
  kind: "damage" | "wear" | "unclear";
  description: string;
  confidence: "low" | "medium" | "high";
  suggestedCostUsd: { low: number; high: number } | null;
  basis: string;
}

interface Report {
  advisory: string;
  meta: { moveIn: string; moveOut: string; generatedAt: string; model: string };
  rooms: { room: string; summary: string; findings: Finding[]; notes: string[]; servedBy: string }[];
  failedRooms: { room: string; reason: string }[];
}

/** Ask the deduction form to start a draft (LandlordActions listens for this). */
export const DRAFT_DEDUCTION = "quarters:draft-deduction";

async function call<T>(path: string, token: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${LOCKER_URL}${path}`, { ...init, cache: "no-store", headers: { ...(init.headers ?? {}), authorization: `Bearer ${token}` } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error ?? `The locker refused this (${res.status}).`);
  return body as T;
}

export function AiReport({ lease, moveInHash, isLandlord, canDraft }: { lease: string; moveInHash: string; isLandlord: boolean; canDraft: boolean }) {
  const w = useWallet();
  const token = cachedToken(w.address);
  const [state, setState] = useState<{ jobs: Job[]; left: number; cap?: number; available: boolean } | null>(null);
  const [bundles, setBundles] = useState<BundleInfo[]>([]);
  const [report, setReport] = useState<{ job: Job; data: Report } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  // The job this page just started. The locker keeps jobs in Cloudflare KV, whose listings can
  // lag a new key by up to a minute, so it is shown as running until the listing has it.
  const started = useRef<Job | null>(null);

  useEffect(() => {
    if (!token) return;
    let live = true;
    Promise.all([call<{ reports: Job[]; left: number; cap?: number; available: boolean }>(`/leases/${lease.toLowerCase()}/reports`, token), listBundles(lease, token)])
      .then(([r, b]) => {
        if (!live) return;
        let jobs = r.reports;
        const mine = started.current;
        if (mine) {
          if (jobs.some((j) => j.id === mine.id) || Date.now() / 1000 - mine.createdAt > 600) started.current = null;
          else jobs = [mine, ...jobs];
        }
        setState({ jobs, left: r.left, cap: r.cap, available: r.available });
        setBundles(b);
      })
      .catch((e) => live && setError((e as Error).message));
    return () => {
      live = false;
    };
  }, [lease, token, tick]);

  // While a report runs, check every few seconds.
  const running = state?.jobs.some((j) => j.status === "running");
  useEffect(() => {
    if (!running) return;
    const t = setTimeout(() => setTick((n) => n + 1), 4000);
    return () => clearTimeout(t);
  }, [running, tick]);

  // The latest finished report, read from its bundle.
  const latest = state?.jobs.find((j) => j.status === "done" && j.hash);
  useEffect(() => {
    if (!latest?.hash || !token || report?.job.id === latest.id) return;
    getFile(lease, latest.hash, "report/findings.json", token)
      .then((bytes) => setReport({ job: latest, data: JSON.parse(new TextDecoder().decode(bytes)) as Report }))
      .catch((e) => setError((e as Error).message));
  }, [latest?.id, latest?.hash, token, lease]);

  if (!token) return null;
  // a hand-over bundle can hold only the new roommate's name, with no photos to compare
  const photosIn = (b: BundleInfo) => b.photos ?? b.files;
  const moveOut = bundles
    .filter((b) => (b.kind === "move-out" || b.kind === "swap") && b.complete && photosIn(b) > 0)
    .sort((a, b) => photosIn(b) - photosIn(a) || b.createdAt - a.createdAt)[0];
  const hasMoveIn = bundles.some((b) => b.hash === moveInHash.toLowerCase() && b.complete);
  const lastFailed = state?.jobs[0]?.status === "failed" ? state.jobs[0] : null;

  const run = async () => {
    if (!moveOut) return;
    const ok = window.confirm(
      `Run the AI damage report? Quarters sends the move-in photos and the ${photosIn(moveOut)} move-out photo${photosIn(moveOut) === 1 ? "" : "s"} to Anthropic's API to compare them. The report is advisory, and this lease has ${state?.left ?? 0} report${state?.left === 1 ? "" : "s"} left.`,
    );
    if (!ok) return;
    setBusy(true);
    setError(null);
    try {
      const { job } = await call<{ job: Job }>(`/leases/${lease.toLowerCase()}/reports`, token, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ moveIn: moveInHash, moveOut: moveOut.hash }) });
      started.current = job;
      setTick((n) => n + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const openHtml = async () => {
    if (!latest?.hash) return;
    const bytes = await getFile(lease, latest.hash, "report/report.html", token);
    window.open(URL.createObjectURL(new Blob([bytes as BlobPart], { type: "text/html" })), "_blank", "noopener");
  };

  if (!state) return null;
  return (
    <section className="q-card q-ai" aria-labelledby="ai-h">
      <div className="q-card__head">
        <h2 id="ai-h" className="q-h3"><Sparkles size={18} aria-hidden="true" /> AI damage report</h2>
        <p className="q-muted">An AI compares the move-in and move-out photos room by room and drafts what looks like damage. A person decides every charge.</p>
      </div>

      {!state.available && <p className="q-small">AI reports aren't set up on this network yet.</p>}
      {state.available && !report && !running && (
        <>
          {!hasMoveIn || !moveOut ? (
            <p className="q-small">It needs the move-in photos and a set of move-out photos in the locker. {!moveOut && "Move-out photos are added with a deduction or a hand-over claim."}</p>
          ) : (
            <div className="q-next--row">
              <button className="q-btn q-btn--primary" onClick={() => void run()} disabled={busy || state.left === 0}>
                {busy ? "Starting…" : "Run the AI report"}
              </button>
              <span className="q-muted q-small">{state.cap ? `${state.left} of ${state.cap}` : state.left} report{(state.cap ?? state.left) === 1 ? "" : "s"} left on this lease. The photos go to Anthropic's API.</span>
            </div>
          )}
        </>
      )}
      {running && <p className="q-busy" role="status">Comparing the rooms. This takes a minute or two; the page updates by itself.</p>}
      {lastFailed && !running && <p className="q-err" role="alert">The last report didn't finish: {lastFailed.error}</p>}
      {error && <p className="q-err" role="alert">{error}</p>}

      {report && (
        <div className="q-ai__report">
          <p className="q-ai__advisory">{report.data.advisory}</p>
          <p className="q-muted q-small">
            {fmtDate(Date.parse(report.data.meta.generatedAt) / 1000)} · {report.data.meta.model} ·{" "}
            <button className="q-linkbtn q-linkbtn--inline" onClick={() => void openHtml()}><FileText size={14} aria-hidden="true" /> Printable report</button>
          </p>
          {report.data.rooms.map((r) => (
            <div key={r.room} className="q-ai__room">
              <p className="q-ai__roomname">{r.room.replace(/-/g, " ")}</p>
              <p className="q-small">{r.summary}</p>
              <ul className="q-ai__findings">
                {r.findings.map((f, i) => (
                  <li key={i} className={`q-ai__finding is-${f.kind}`}>
                    <div className="q-ai__row">
                      <span className={`q-chip q-ai__kind is-${f.kind}`}>{f.kind === "damage" ? "Damage" : f.kind === "wear" ? "Normal wear" : "Unclear"}</span>
                      <b>{f.location}</b>
                      {f.suggestedCostUsd && <span className="q-ai__cost">${f.suggestedCostUsd.low} to ${f.suggestedCostUsd.high}</span>}
                    </div>
                    <p>{f.description}</p>
                    <p className="q-muted q-small">{f.confidence} confidence · {f.basis}</p>
                    <div className="q-ai__thumbs">
                      {f.moveInPhoto && <Thumb lease={lease} hash={report.data.meta.moveIn} path={f.moveInPhoto} label="Move-in" token={token} />}
                      {f.moveOutPhoto && <Thumb lease={lease} hash={report.data.meta.moveOut} path={f.moveOutPhoto} label="Move-out" token={token} />}
                    </div>
                    {isLandlord && canDraft && f.kind === "damage" && f.suggestedCostUsd && (
                      <button
                        className="q-btn q-btn--small"
                        onClick={() => {
                          window.dispatchEvent(new CustomEvent(DRAFT_DEDUCTION, { detail: { description: `${r.room.replace(/-/g, " ")}: ${f.location}`, amount: String(f.suggestedCostUsd!.low) } }));
                          document.getElementById("landlord-actions-h")?.scrollIntoView({ behavior: "smooth" });
                        }}
                      >
                        Start a deduction from this
                      </button>
                    )}
                  </li>
                ))}
                {!r.findings.length && <li className="q-muted q-small">No changes found.</li>}
              </ul>
              {r.notes.map((n, i) => <p key={i} className="q-muted q-small">{n}</p>)}
            </div>
          ))}
          {report.data.failedRooms.map((f) => <p key={f.room} className="q-warn-line">{f.room}: {f.reason}</p>)}
          {state.left > 0 && moveOut && (
            <button className="q-linkbtn" onClick={() => { setReport(null); void run(); }} disabled={busy}>Run it again ({state.left} left)</button>
          )}
        </div>
      )}
    </section>
  );
}

function Thumb({ lease, hash, path, label, token }: { lease: string; hash: string; path: string; label: string; token: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let made = "";
    getFile(lease, hash, path, token)
      .then((bytes) => setUrl((made = URL.createObjectURL(new Blob([bytes as BlobPart])))))
      .catch(() => setUrl(null));
    return () => {
      if (made) URL.revokeObjectURL(made);
    };
  }, [lease, hash, path, token]);
  return (
    <figure className="q-ai__thumb">
      {url ? <img src={url} alt={`${label} photo ${path}`} /> : <span className="q-photogrid__wait" aria-hidden="true" />}
      <figcaption>{label} · {path}</figcaption>
    </figure>
  );
}
