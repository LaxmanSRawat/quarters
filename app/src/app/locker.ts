// The app's side of the evidence locker (sprint 6 T7): sign in with the wallet, upload a
// bundle (the manifest first, then each file, which the locker checks against its hash),
// and read bundles back. Without a locker URL the app still works: evidence hashes are
// computed in the browser and recorded on-chain, and files travel as downloads.

import { siweMessage, SIWE_STATEMENT, buildManifest, manifestHash, type BundleKind, type Manifest, type FileInput } from "@quarters/shared";
import { getAddress } from "ethers";
import { NETWORK } from "./config.ts";
import type { WalletState } from "./wallet.tsx";

export const LOCKER_URL: string = (import.meta.env.VITE_LOCKER_URL as string | undefined) ?? (NETWORK.name === "local" ? "http://127.0.0.1:8787" : "");
export const lockerOn = LOCKER_URL !== "";

const tokenKey = (address: string) => `quarters:locker:${NETWORK.chainId}:${address.toLowerCase()}`;

export function cachedToken(address: string | null): string | null {
  if (!address) return null;
  try {
    const saved = JSON.parse(sessionStorage.getItem(tokenKey(address)) ?? "null") as { token: string; expiresAt: number } | null;
    return saved && saved.expiresAt - 60 > Date.now() / 1000 ? saved.token : null;
  } catch {
    return null;
  }
}

async function call<T>(path: string, init: RequestInit & { token?: string | null; raw?: boolean } = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.token) headers.set("authorization", `Bearer ${init.token}`);
  let res: Response;
  try {
    res = await fetch(`${LOCKER_URL}${path}`, { ...init, headers, cache: "no-store" });
  } catch {
    throw Object.assign(new Error("The evidence locker can't be reached right now."), { unreachable: true });
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw Object.assign(new Error(body.error ?? `The locker refused this (${res.status}).`), { status: res.status });
  }
  return !init.raw && (res.headers.get("content-type") ?? "").includes("json") ? ((await res.json()) as T) : (new Uint8Array(await res.arrayBuffer()) as T);
}

/** A locker token for the connected wallet: reuses one from this session, else asks the wallet to sign in. */
export async function signIn(w: WalletState): Promise<string> {
  if (!w.address) throw new Error("Connect a wallet first.");
  const cached = cachedToken(w.address);
  if (cached) return cached;
  const { nonce } = await call<{ nonce: string }>("/auth/nonce", { method: "POST" });
  const message = siweMessage({
    domain: location.host,
    address: getAddress(w.address),
    statement: SIWE_STATEMENT,
    uri: location.origin,
    chainId: NETWORK.chainId,
    nonce,
    issuedAt: new Date().toISOString(),
  });
  const signature = await (await w.signer()).signMessage(message);
  const out = await call<{ token: string; expiresAt: number }>("/auth/verify", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ message, signature }),
  });
  sessionStorage.setItem(tokenKey(w.address), JSON.stringify(out));
  return out.token;
}

export function bundleUri(lease: string, hash: string): string {
  return lockerOn ? `${LOCKER_URL}/leases/${lease.toLowerCase()}/bundles/${hash}` : "";
}

/** Upload a bundle whose manifest is already built. Safe to repeat: stored files are skipped. */
export async function uploadBundle(w: WalletState, manifest: Manifest, files: FileInput[], onStep?: (text: string) => void): Promise<string> {
  const token = await signIn(w);
  const lease = manifest.lease;
  onStep?.("Saving the bundle's list of files…");
  const { hash } = await call<{ hash: string }>(`/leases/${lease}/bundles`, {
    method: "POST",
    token,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(manifest),
  });
  for (const [i, f] of files.entries()) {
    onStep?.(`Uploading ${i + 1} of ${files.length}: ${f.path}`);
    const bytes = typeof f.bytes === "string" ? new TextEncoder().encode(f.bytes) : f.bytes;
    await call(`/leases/${lease}/bundles/${hash}/files/${f.path.split("/").map(encodeURIComponent).join("/")}`, { method: "PUT", token, body: bytes as BodyInit });
  }
  return hash;
}

/** Build, upload (when the locker is on) and return the hash and URI to record on-chain. */
export async function saveEvidence(
  w: WalletState,
  lease: string,
  kind: BundleKind,
  files: FileInput[],
  onStep?: (text: string) => void,
): Promise<{ hash: string; uri: string; manifest: Manifest }> {
  if (!w.address) throw new Error("Connect a wallet first.");
  const manifest = await buildManifest({ chainId: NETWORK.chainId, lease, kind, uploader: w.address, createdAt: Math.floor(Date.now() / 1000), files });
  const hash = await manifestHash(manifest);
  if (lockerOn) await uploadBundle(w, manifest, files, onStep);
  return { hash, uri: bundleUri(lease, hash), manifest };
}

export interface BundleInfo {
  hash: string;
  kind: BundleKind;
  uploader: string;
  createdAt: number;
  files: number;
  /** Image files; older bundles don't say, and count as all photos. */
  photos?: number;
  stored: number;
  complete: boolean;
  pending: boolean;
}

export function listBundles(lease: string, token: string | null) {
  return call<{ bundles: BundleInfo[] }>(`/leases/${lease.toLowerCase()}/bundles`, { token }).then((r) => r.bundles);
}

export function getManifest(lease: string, hash: string, token: string | null) {
  return call<Manifest>(`/leases/${lease.toLowerCase()}/bundles/${hash}/manifest`, { token });
}

export function getFile(lease: string, hash: string, path: string, token: string | null) {
  return call<Uint8Array>(`/leases/${lease.toLowerCase()}/bundles/${hash}/files/${path.split("/").map(encodeURIComponent).join("/")}`, { token, raw: true });
}
