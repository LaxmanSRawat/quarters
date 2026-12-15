// Evidence bundle manifests (US-27, US-28). A bundle is a set of photos with one
// canonical JSON manifest; the SHA-256 of that manifest is what goes on-chain
// and is also the bundle's ID in the locker.

import { canonicalJson } from "./canonical.ts";
import { sha256Hex, type Bytes } from "./hash.ts";

export const MANIFEST_VERSION = 1;

export const BUNDLE_KINDS = ["move-in", "swap", "move-out", "dispute", "ai-report"] as const;
export type BundleKind = (typeof BUNDLE_KINDS)[number];

export const PHOTO_TYPES = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
} as const;
export const REPORT_TYPES = { json: "application/json", html: "text/html" } as const;
/** A move-in bundle also carries the lease file: the details the chain doesn't hold
 *  (lease-file.ts) and, if the landlord attached it, the signed agreement. */
export const LEASE_PATHS = { "lease/details.json": "application/json", "lease/agreement.pdf": "application/pdf" } as const;

export const MAX_FILE_BYTES = 15 * 1024 * 1024;
export const MAX_FILES = 200;

/** `room/angle.ext`, lowercase: `bedroom-b/2.jpg`, `kitchen/north-wall.webp`. */
const PATH_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*\/[a-z0-9]+(?:-[a-z0-9]+)*\.([a-z]+)$/;

export interface ManifestFile {
  path: string;
  size: number;
  type: string;
  sha256: `0x${string}`;
}

export interface Manifest {
  version: typeof MANIFEST_VERSION;
  chainId: number;
  lease: string; // lowercase 0x address
  kind: BundleKind;
  uploader: string; // lowercase 0x address
  createdAt: number; // unix seconds, as the uploader's clock saw it; the chain's timestamp is the proof
  files: ManifestFile[]; // sorted by path
}

export interface FileInput {
  path: string;
  bytes: Bytes;
}

export class ManifestError extends Error {}

function typeFor(path: string, kind: BundleKind): string {
  if (kind === "move-in" && path in LEASE_PATHS) return LEASE_PATHS[path as keyof typeof LEASE_PATHS];
  const match = PATH_RE.exec(path);
  if (!match) {
    throw new ManifestError(`"${path}" must look like room/angle.jpg, in lowercase letters, digits and dashes`);
  }
  const ext = match[1];
  const allowed: Record<string, string> = kind === "ai-report" ? { ...PHOTO_TYPES, ...REPORT_TYPES } : PHOTO_TYPES;
  const type = allowed[ext];
  if (!type) throw new ManifestError(`"${path}": .${ext} files are not accepted in a ${kind} bundle`);
  return type;
}

function address(value: string, field: string): string {
  if (!/^0x[0-9a-fA-F]{40}$/.test(value)) throw new ManifestError(`${field} must be a 0x address`);
  return value.toLowerCase();
}

export async function buildManifest(input: {
  chainId: number;
  lease: string;
  kind: BundleKind;
  uploader: string;
  createdAt: number;
  files: FileInput[];
}): Promise<Manifest> {
  if (!BUNDLE_KINDS.includes(input.kind)) throw new ManifestError(`unknown bundle kind "${input.kind}"`);
  if (input.files.length === 0) throw new ManifestError("a bundle needs at least one file");
  if (input.files.length > MAX_FILES) throw new ManifestError(`a bundle holds at most ${MAX_FILES} files`);
  const seen = new Set<string>();
  const files: ManifestFile[] = [];
  for (const f of input.files) {
    if (seen.has(f.path)) throw new ManifestError(`"${f.path}" appears twice`);
    seen.add(f.path);
    const type = typeFor(f.path, input.kind);
    const bytes = typeof f.bytes === "string" ? new TextEncoder().encode(f.bytes) : f.bytes;
    const size = bytes.byteLength;
    if (size === 0) throw new ManifestError(`"${f.path}" is empty`);
    if (size > MAX_FILE_BYTES) throw new ManifestError(`"${f.path}" is over 15 MB`);
    files.push({ path: f.path, size, type, sha256: await sha256Hex(bytes) });
  }
  files.sort((a, b) => (a.path < b.path ? -1 : 1));
  return {
    version: MANIFEST_VERSION,
    chainId: input.chainId,
    lease: address(input.lease, "lease"),
    kind: input.kind,
    uploader: address(input.uploader, "uploader"),
    createdAt: input.createdAt,
    files,
  };
}

export function manifestBytes(manifest: Manifest): Uint8Array {
  return new TextEncoder().encode(canonicalJson(manifest));
}

/** The bundle ID and the on-chain evidence hash. */
export function manifestHash(manifest: Manifest): Promise<`0x${string}`> {
  return sha256Hex(manifestBytes(manifest));
}

export interface VerifyResult {
  ok: boolean;
  manifestHash: `0x${string}`;
  files: { path: string; ok: boolean; reason?: "missing" | "changed" }[];
  extra: string[]; // files given that the manifest doesn't list
}

/** Re-hash a manifest and the files it lists, and compare with the recorded hash (US-28). */
export async function verifyBundle(
  manifest: Manifest,
  files: FileInput[],
  recordedHash: string,
): Promise<VerifyResult> {
  const hash = await manifestHash(manifest);
  const byPath = new Map(files.map((f) => [f.path, f.bytes]));
  const results: VerifyResult["files"] = [];
  for (const f of manifest.files) {
    const bytes = byPath.get(f.path);
    if (bytes === undefined) {
      results.push({ path: f.path, ok: false, reason: "missing" });
      continue;
    }
    const same = (await sha256Hex(bytes)) === f.sha256;
    results.push(same ? { path: f.path, ok: true } : { path: f.path, ok: false, reason: "changed" });
  }
  const listed = new Set(manifest.files.map((f) => f.path));
  const extra = files.map((f) => f.path).filter((p) => !listed.has(p));
  const ok = hash === recordedHash.toLowerCase() && results.every((r) => r.ok);
  return { ok, manifestHash: hash, files: results, extra };
}
