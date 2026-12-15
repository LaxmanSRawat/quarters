// Evidence in the app (sprint 6 T7): reading a lease file and photos back from the locker,
// showing a photo set, and picking photos for a new bundle (room by room).

import { useEffect, useState } from "react";
import { ImagePlus, X } from "lucide-react";
import { checkLeaseFile, type LeaseFile, type LeaseDetails, type Manifest, type FileInput } from "@quarters/shared";
import { getFile, getManifest } from "./locker.ts";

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
      <div className="q-picker__row">
        <label className="q-field">
          <span className="q-field__label">Room</span>
          <input value={room} onChange={(e) => setRoom(e.target.value)} placeholder="Kitchen" />
        </label>
        <label className="q-btn q-btn--small q-filebtn">
          <ImagePlus size={16} aria-hidden="true" />
          Add {label.toLowerCase()} {room.trim() ? `of the ${room.trim().toLowerCase()}` : ""}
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
