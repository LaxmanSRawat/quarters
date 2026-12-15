// Evidence in the app (sprint 6 T7): reading a lease file and photos back from the locker,
// showing a photo set, and picking photos for a new bundle (room by room).

import { useEffect, useState } from "react";
import { ImagePlus, X } from "lucide-react";
import { checkLeaseFile, verifyBundle, type LeaseFile, type LeaseDetails, type Manifest, type FileInput } from "@quarters/shared";
import { ShieldCheck, ShieldAlert, ExternalLink } from "lucide-react";
import type { RecordItem } from "./chain.ts";
import { fmtDate } from "./format.ts";
import { getFile, getManifest, cachedToken } from "./locker.ts";
import { useWallet } from "./wallet.tsx";

/** The lease file inside the move-in bundle recorded on the lease, or null if it has none. */
export async function leaseFileFromLocker(lease: string, hash: string, token: string | null): Promise<{ file: LeaseFile | null; manifest: Manifest }> {
  const manifest = await getManifest(lease, hash, token);
  if (!manifest.files.some((f) => f.path === "lease/details.json")) return { file: null, manifest };
  const bytes = await getFile(lease, hash, "lease/details.json", token);
  const details = JSON.parse(new TextDecoder().decode(bytes)) as LeaseDetails;
  const file: LeaseFile = { quarters: "lease-file", version: 1, manifest, details };
  const check = await checkLeaseFile(file, hash);
  return { file: check.detailsMatch ? file : null, manifest };
}

export const photoPaths = (m: Manifest | null) => (m ? m.files.filter((f) => f.type.startsWith("image/")).map((f) => f.path) : []);

/** Thumbnails of a bundle's photos, fetched with the reader's locker token. */
export function PhotoGrid({ lease, hash, paths, token }: { lease: string; hash: string; paths: string[]; token: string | null }) {
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    const made: string[] = [];
    (async () => {
      for (const p of paths) {
        try {
          const bytes = await getFile(lease, hash, p, token);
          const url = URL.createObjectURL(new Blob([bytes as BlobPart]));
          made.push(url);
          if (live) setUrls((u) => ({ ...u, [p]: url }));
        } catch {
          if (live) setFailed(true);
        }
      }
    })();
    return () => {
      live = false;
      made.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [lease, hash, paths.join("|"), token]);
  if (!paths.length) return null;
  return (
    <>
      <ul className="q-photogrid">
        {paths.map((p) => (
          <li key={p}>
            {urls[p] ? <img src={urls[p]} alt={`Move-in photo: ${p.replace(/\.[a-z]+$/, "").replace(/[/-]/g, " ")}`} /> : <span className="q-photogrid__wait" aria-hidden="true" />}
            <span className="q-photogrid__name">{p.split("/")[0].replace(/-/g, " ")}</span>
          </li>
        ))}
      </ul>
      {failed && <p className="q-muted q-small">Some photos couldn't be loaded from the locker.</p>}
    </>
  );
}

const slug = (s: string) => s.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "room";
const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

export interface Picked {
  path: string;
  bytes: Uint8Array;
  preview: string;
}

/** Choose photos room by room; each becomes `room/n.ext` in the bundle. */
export function EvidencePicker({ value, onChange, label = "Photos" }: { value: Picked[]; onChange(next: Picked[]): void; label?: string }) {
  const [room, setRoom] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const add = async (list: FileList | null) => {
    if (!list?.length) return;
    setProblem(null);
    const next = [...value];
    const base = slug(room || "room");
    for (const f of Array.from(list)) {
      if (/heic|heif/i.test(f.type) || /\.hei[cf]$/i.test(f.name)) {
        setProblem("iPhone HEIC photos aren't accepted yet. In Settings → Camera → Formats choose Most Compatible, or export them as JPEG.");
        continue;
      }
      const ext = EXT[f.type];
      if (!ext) {
        setProblem(`${f.name} isn't a JPEG, PNG or WebP photo.`);
        continue;
      }
      if (f.size > 15 * 1024 * 1024) {
        setProblem(`${f.name} is over 15 MB.`);
        continue;
      }
      let n = 1;
      while (next.some((p) => p.path === `${base}/${n}.${ext}`)) n++;
      next.push({ path: `${base}/${n}.${ext}`, bytes: new Uint8Array(await f.arrayBuffer()), preview: URL.createObjectURL(f) });
    }
    onChange(next);
  };
  return (
    <div className="q-picker">
      {label !== "Photos" && <p className="q-field__label">{label}</p>}
      <div className="q-picker__row">
        <label className="q-field">
          <span className="q-field__label">Room</span>
          <input value={room} onChange={(e) => setRoom(e.target.value)} placeholder="Kitchen" />
        </label>
        <label className="q-btn q-btn--small q-filebtn">
          <ImagePlus size={16} aria-hidden="true" />
          Add photos{room.trim() ? ` of the ${room.trim().toLowerCase()}` : ""}
          <input type="file" accept="image/jpeg,image/png,image/webp" multiple onChange={(e) => { void add(e.target.files); e.target.value = ""; }} />
        </label>
      </div>
      {problem && <p className="q-err" role="alert">{problem}</p>}
      {value.length > 0 && (
        <ul className="q-photogrid q-photogrid--small">
          {value.map((p) => (
            <li key={p.path}>
              <img src={p.preview} alt={`${p.path} to upload`} />
              <span className="q-photogrid__name">{p.path}</span>
              <button type="button" className="q-iconbtn q-iconbtn--sm q-photogrid__x" aria-label={`Remove ${p.path}`} onClick={() => onChange(value.filter((x) => x.path !== p.path))}>
                <X size={14} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export const toFiles = (picked: Picked[]): FileInput[] => picked.map((p) => ({ path: p.path, bytes: p.bytes }));

/** Every piece of evidence the lease records, oldest first: what it backs, who filed it, its fingerprint. */
export function evidenceItems(record: RecordItem[], moveInHash: string, nameOf: (a: string, f?: string) => string) {
  const zero = /^0x0{64}$/;
  const items: { key: string; label: string; when: number; hash: string; uri: string }[] = [];
  const moveIn = [...record].reverse().find((r) => r.name === "MoveInReportSet");
  if (moveInHash && !zero.test(moveInHash)) {
    items.push({ key: "move-in", label: "Move-in photos and the lease file", when: moveIn?.time ?? record[0]?.time ?? 0, hash: moveInHash, uri: String(moveIn?.args.uri ?? "") });
  }
  for (const r of record) {
    const hash = String(r.args.evidenceHash ?? "");
    if (!hash || zero.test(hash)) continue;
    const label =
      r.name === "SwapClaimFiled" ? `Hand-over claim: ${r.args.description}`
      : r.name === "DeductionFiled" ? `Deduction: ${r.args.description}`
      : r.name === "DeductionDisputed" ? `${nameOf(String(r.args.tenant))}'s dispute of a deduction`
      : r.name === "SwapClaimsDisputed" ? "Dispute of the hand-over claims"
      : r.name;
    items.push({ key: `${r.tx}-${r.name}-${hash}`, label, when: r.time, hash: hash.toLowerCase(), uri: String(r.args.evidenceURI ?? "") });
  }
  return items;
}

type Check = { state: "checking" } | { state: "ok"; files: number; photos: string[]; token: string | null } | { state: "bad"; detail: string } | { state: "missing" } | { state: "sign-in" } | { state: "error"; detail: string };

/** US-28: download a bundle from the locker, re-hash every file and the manifest, compare with the chain. */
export function EvidenceList(props: { lease: string; record: RecordItem[]; moveInHash: string; token: string | null; nameOf: (a: string, f?: string) => string; lockerOn: boolean }) {
  const w = useWallet();
  const items = evidenceItems(props.record, props.moveInHash, props.nameOf);
  const [checks, setChecks] = useState<Record<string, Check>>({});
  const check = async (key: string, hash: string) => {
    setChecks((c) => ({ ...c, [key]: { state: "checking" } }));
    // the session's token as it is now, not as it was when this list last rendered
    const token = cachedToken(w.address) ?? props.token;
    try {
      const manifest = await getManifest(props.lease, hash, token);
      const files = await Promise.all(manifest.files.map(async (f) => ({ path: f.path, bytes: await getFile(props.lease, hash, f.path, token) })));
      const result = await verifyBundle(manifest, files, hash);
      const bad = result.files.filter((f) => !f.ok);
      setChecks((c) => ({
        ...c,
        [key]: result.ok
          ? { state: "ok", files: result.files.length, photos: photoPaths(manifest), token }
          : { state: "bad", detail: result.manifestHash !== hash ? "The list of files doesn't match the fingerprint on the lease." : `${bad.map((f) => f.path).join(", ")} ${bad.length === 1 ? "doesn't" : "don't"} match.` },
      }));
    } catch (e) {
      const status = (e as { status?: number }).status;
      setChecks((c) => ({ ...c, [key]: status === 404 ? { state: "missing" } : status === 401 || status === 403 ? { state: "sign-in" } : { state: "error", detail: (e as Error).message } }));
    }
  };
  if (!items.length) return null;
  return (
    <section className="q-card" aria-labelledby="evidence-list-h">
      <div className="q-card__head">
        <h2 id="evidence-list-h" className="q-h3">Evidence on this lease</h2>
        <p className="q-muted">Each item's fingerprint is recorded on the lease. Checking downloads the files and re-computes it in your browser.</p>
      </div>
      <ul className="q-evidence">
        {items.map((it) => {
          const c = checks[it.key];
          return (
            <li key={it.key}>
              <div className="q-evidence__row">
                <span className="q-evidence__what">
                  <b>{it.label}</b>
                  <span className="q-muted q-small">
                    {fmtDate(it.when)} · <code title={it.hash}>{it.hash.slice(0, 8)}…{it.hash.slice(-6)}</code>
                    {it.uri && /^https:\/\//.test(it.uri) && (
                      <>
                        {" "}· <a className="q-addr" href={it.uri} target="_blank" rel="noopener">where it's stored <ExternalLink size={12} aria-hidden="true" /></a>
                      </>
                    )}
                  </span>
                </span>
                {props.lockerOn && (
                  <button className="q-btn q-btn--small" disabled={c?.state === "checking"} onClick={() => void check(it.key, it.hash)}>
                    {c?.state === "checking" ? "Checking…" : c ? "Check again" : "Check it"}
                  </button>
                )}
              </div>
              {c?.state === "ok" && (
                <>
                  <p className="q-ok-line"><ShieldCheck size={16} aria-hidden="true" />{c.files === 1 ? "The file matches" : `All ${c.files} files match`} the fingerprint on the lease.</p>
                  {c.photos.length > 0 && <PhotoGrid lease={props.lease} hash={it.hash} paths={c.photos} token={c.token} />}
                </>
              )}
              {c?.state === "bad" && <p className="q-err"><ShieldAlert size={16} aria-hidden="true" />Changed since it was recorded: {c.detail}</p>}
              {c?.state === "missing" && <p className="q-small">These files aren't in the locker; whoever filed them kept them. Ask them for the files to check.</p>}
              {c?.state === "sign-in" && <p className="q-small">Sign in with a wallet on this lease to check its evidence.</p>}
              {c?.state === "error" && <p className="q-err">{c.detail}</p>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
