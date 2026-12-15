// The Quarters evidence locker (sprint 6 T6): a Cloudflare Worker that stores evidence
// bundles in R2. Parties sign in with their wallet (EIP-4361), the Worker checks on-chain
// that they belong to the lease, and every file is stored only if its bytes hash to the
// SHA-256 its manifest lists. Bundles are content-addressed and never overwritten.
//
// KV keys:  n:<nonce>                 sign-in nonce, 10 minutes
//           b:<lease>:<hash>          a bundle's record (kind, uploader, createdAt, files, pending)
//           p:<lease>:<hash>          a move-in bundle uploaded before its lease existed
//           r:<address>:<yyyymmdd>    bundles created today, for the rate limit
//           c:<lease>                 when the lease was first seen closed, for retention
// R2 keys:  l/<lease>/<hash>/manifest.json, l/<lease>/<hash>/files/<path>

import { checkManifest, manifestHash, manifestBytes, sniffType, ManifestError, type Manifest } from "../../shared/src/manifest.ts";
import { parseSiwe } from "../../shared/src/siwe.ts";
import { verifyMessage } from "ethers";
import { rolesFor, isCurrentParty, type Roles } from "./chain.ts";

export interface Env {
  FILES: R2Bucket;
  KV: KVNamespace;
  NETWORK: string;
  CHAIN_ID: string;
  RPC_URL: string;
  FACTORY: string;
  LENS: string;
  DEPLOY_BLOCK: string;
  SAMPLE_LEASE: string;
  TOKEN_SECRET: string;
  ALLOWED_ORIGINS: string;
  ROLE_CACHE_SECONDS?: string;
}

const BUNDLES_PER_DAY = 50;
const TOKEN_SECONDS = 3600;
const PENDING_SECONDS = 24 * 3600;
const RETENTION_SECONDS = 365 * 24 * 3600;

interface BundleRecord {
  kind: Manifest["kind"];
  uploader: string;
  createdAt: number; // server time, seconds
  files: number;
  pending: boolean; // uploaded before the lease existed
}

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

// ---------- helpers ----------

const now = () => Math.floor(Date.now() / 1000);
const enc = new TextEncoder();
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const ADDRESS = /^0x[0-9a-f]{40}$/;
const HASH = /^0x[0-9a-f]{64}$/;

function allowedOrigin(env: Env, origin: string | null): string | null {
  if (!origin) return null;
  return env.ALLOWED_ORIGINS.split(",").map((o) => o.trim()).includes(origin) ? origin : null;
}

function cors(env: Env, request: Request): Record<string, string> {
  const origin = allowedOrigin(env, request.headers.get("origin"));
  return origin
    ? {
        "access-control-allow-origin": origin,
        "access-control-allow-methods": "GET, POST, PUT, OPTIONS",
        "access-control-allow-headers": "authorization, content-type",
        "access-control-max-age": "600",
        vary: "origin",
      }
    : {};
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function hmac(env: Env, data: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", enc.encode(env.TOKEN_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
}

async function issueToken(env: Env, address: string): Promise<{ token: string; expiresAt: number }> {
  const expiresAt = now() + TOKEN_SECONDS;
  const body = b64url(enc.encode(JSON.stringify({ a: address, exp: expiresAt, c: Number(env.CHAIN_ID) })));
  return { token: `${body}.${b64url(await hmac(env, body))}`, expiresAt };
}

/** The signed-in address, lowercase, or null. */
async function signedIn(env: Env, request: Request): Promise<string | null> {
  const header = request.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  const expected = b64url(await hmac(env, body));
  if (expected.length !== sig.length || !crypto.subtle.timingSafeEqual(enc.encode(expected), enc.encode(sig))) return null;
  try {
    const claims = JSON.parse(new TextDecoder().decode(fromB64url(body))) as { a: string; exp: number; c: number };
    if (claims.exp < now() || claims.c !== Number(env.CHAIN_ID) || !ADDRESS.test(claims.a)) return null;
    return claims.a;
  } catch {
    return null;
  }
}

async function requireSignedIn(env: Env, request: Request): Promise<string> {
  const who = await signedIn(env, request);
  if (!who) throw new HttpError(401, "Sign in with your wallet first.");
  return who;
}

// ---------- sign-in ----------

async function nonce(env: Env): Promise<Response> {
  const value = b64url(crypto.getRandomValues(new Uint8Array(12))).replace(/[-_]/g, "x");
  await env.KV.put(`n:${value}`, "1", { expirationTtl: 600 });
  return json({ nonce: value });
}

async function verify(env: Env, request: Request): Promise<Response> {
  const { message, signature } = (await request.json().catch(() => ({}))) as { message?: string; signature?: string };
  if (typeof message !== "string" || typeof signature !== "string") throw new HttpError(400, "Send the signed message and its signature.");
  const f = parseSiwe(message);
  if (!f) throw new HttpError(400, "That isn't a Quarters sign-in message.");
  const origin = allowedOrigin(env, request.headers.get("origin"));
  if (!origin || f.uri !== origin || f.domain !== new URL(origin).host) throw new HttpError(403, "This sign-in was made for another site.");
  if (f.chainId !== Number(env.CHAIN_ID)) throw new HttpError(403, "This sign-in was made for another network.");
  const issued = Date.parse(f.issuedAt) / 1000;
  if (!(issued > now() - 600 && issued < now() + 60)) throw new HttpError(403, "This sign-in is too old. Sign in again.");
  if (f.expirationTime && Date.parse(f.expirationTime) / 1000 < now()) throw new HttpError(403, "This sign-in has expired. Sign in again.");
  if (!(await env.KV.get(`n:${f.nonce}`))) throw new HttpError(403, "This sign-in was already used or has expired. Sign in again.");
  await env.KV.delete(`n:${f.nonce}`);
  let signer: string;
  try {
    signer = verifyMessage(message, signature).toLowerCase();
  } catch {
    throw new HttpError(403, "The signature doesn't match the message.");
  }
  if (signer !== f.address.toLowerCase()) throw new HttpError(403, "The signature wasn't made by this wallet.");
  return json({ address: signer, ...(await issueToken(env, signer)) });
}

// ---------- bundles ----------

const recordKey = (lease: string, hash: string) => `b:${lease}:${hash}`;
const objectKey = (lease: string, hash: string, rest: string) => `l/${lease}/${hash}/${rest}`;

async function getRecord(env: Env, lease: string, hash: string): Promise<BundleRecord | null> {
  return (await env.KV.get(recordKey(lease, hash), "json")) as BundleRecord | null;
}

/** May `who` read this lease's bundles? */
async function canRead(env: Env, lease: string, who: string | null): Promise<Roles | "sample" | null> {
  if (env.SAMPLE_LEASE && lease === env.SAMPLE_LEASE.toLowerCase()) return "sample";
  if (!who) return null;
  const roles = await rolesFor(env, lease, who);
  return roles.isLease && (isCurrentParty(roles) || roles.former) ? roles : null;
}

async function createBundle(env: Env, request: Request, lease: string): Promise<Response> {
  const who = await requireSignedIn(env, request);
  let manifest: Manifest;
  try {
    manifest = checkManifest(await request.json());
  } catch (e) {
    throw new HttpError(400, e instanceof ManifestError ? e.message : "The manifest isn't valid JSON.");
  }
  if (manifest.lease !== lease) throw new HttpError(400, "The manifest is for another lease.");
  if (manifest.uploader !== who) throw new HttpError(403, "The manifest names another uploader than the signed-in wallet.");
  if (manifest.chainId !== Number(env.CHAIN_ID)) throw new HttpError(400, "The manifest is for another network.");
  if (manifest.kind === "ai-report") throw new HttpError(403, "Only the Quarters server writes AI reports.");

  const roles = await rolesFor(env, lease, who, true);
  let pending = false;
  if (manifest.kind === "move-in") {
    // The landlord's lease file and move-in photos. Before the lease exists, the landlord who
    // is about to create it may upload; the bundle stays pending until the lease records it.
    if (!roles.isLease) pending = true;
    else if (!roles.landlord) throw new HttpError(403, "Only the landlord adds the move-in photos and lease file.");
    else if (roles.state !== 0 || roles.fundedAmount > 0n) throw new HttpError(409, "The move-in report is locked: a roommate has already paid.");
  } else {
    if (!roles.isLease) throw new HttpError(404, "Quarters doesn't know this lease.");
    if (!(roles.landlord || roles.tenant || roles.incoming || roles.former)) throw new HttpError(403, "Only the landlord and the roommates add evidence to a lease.");
  }

  const hash = await manifestHash(manifest);
  const existing = await getRecord(env, lease, hash);
  if (existing) return json({ hash, files: manifest.files.map((f) => f.path), existing: true });

  const day = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const rateKey = `r:${who}:${day}`;
  const count = Number((await env.KV.get(rateKey)) ?? 0);
  if (count >= BUNDLES_PER_DAY) throw new HttpError(429, `A wallet can add at most ${BUNDLES_PER_DAY} bundles a day. Try again tomorrow.`);

  await env.FILES.put(objectKey(lease, hash, "manifest.json"), manifestBytes(manifest), {
    sha256: hash.slice(2),
    httpMetadata: { contentType: "application/json" },
  });
  const record: BundleRecord = { kind: manifest.kind, uploader: who, createdAt: now(), files: manifest.files.length, pending };
  await env.KV.put(recordKey(lease, hash), JSON.stringify(record));
  if (pending) await env.KV.put(`p:${lease}:${hash}`, String(record.createdAt));
  await env.KV.put(rateKey, String(count + 1), { expirationTtl: 2 * 86400 });
  return json({ hash, files: manifest.files.map((f) => f.path), pending }, 201);
}

async function readManifest(env: Env, lease: string, hash: string): Promise<Manifest> {
  const object = await env.FILES.get(objectKey(lease, hash, "manifest.json"));
  if (!object) throw new HttpError(404, "There's no bundle with this fingerprint on this lease.");
  return (await object.json()) as Manifest;
}

async function putFile(env: Env, request: Request, lease: string, hash: string, path: string): Promise<Response> {
  const who = await requireSignedIn(env, request);
  const record = await getRecord(env, lease, hash);
  if (!record) throw new HttpError(404, "Create the bundle before uploading its files.");
  if (record.uploader !== who) throw new HttpError(403, "Only the wallet that created this bundle uploads its files.");
  const manifest = await readManifest(env, lease, hash);
  const entry = manifest.files.find((f) => f.path === path);
  if (!entry) throw new HttpError(400, `"${path}" isn't in this bundle's manifest.`);
  const key = objectKey(lease, hash, `files/${path}`);
  if (await env.FILES.head(key)) return json({ path, stored: true, existing: true });
  const declared = Number(request.headers.get("content-length") ?? NaN);
  if (Number.isFinite(declared) && declared !== entry.size) throw new HttpError(400, `"${path}" should be ${entry.size} bytes.`);
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.byteLength !== entry.size) throw new HttpError(400, `"${path}" should be ${entry.size} bytes, got ${bytes.byteLength}.`);
  if (sniffType(bytes.subarray(0, 16)) !== entry.type) throw new HttpError(415, `"${path}" isn't the ${entry.type} its manifest says.`);
  try {
    // R2 checks the bytes against the SHA-256 and refuses to store them if they differ.
    await env.FILES.put(key, bytes, { sha256: entry.sha256.slice(2), httpMetadata: { contentType: entry.type } });
  } catch {
    throw new HttpError(422, `"${path}" doesn't match the fingerprint in its manifest.`);
  }
  return json({ path, stored: true }, 201);
}

async function listBundles(env: Env, request: Request, lease: string): Promise<Response> {
  const who = await signedIn(env, request);
  const access = await canRead(env, lease, who);
  // Without access, say nothing about whether this lease has evidence (an uploader still sees their own pending bundles).
  if (!access && !who) throw new HttpError(401, "Sign in with your wallet first.");
  const records = await env.KV.list({ prefix: `b:${lease}:` });
  const stored = new Map<string, number>();
  let cursor: string | undefined;
  do {
    const page = await env.FILES.list({ prefix: `l/${lease}/`, cursor });
    for (const o of page.objects) {
      const [, , hash, kind] = o.key.split("/");
      if (kind === "files") stored.set(hash, (stored.get(hash) ?? 0) + 1);
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  const out = [];
  for (const k of records.keys) {
    const hash = k.name.split(":")[2];
    const record = await getRecord(env, lease, hash);
    if (!record) continue;
    // A pending bundle is visible only to its uploader until the lease's landlord is that uploader.
    if (record.pending && who !== record.uploader && !(await pendingConfirmed(env, lease, record))) continue;
    if (!access && !(record.pending && who === record.uploader)) continue;
    out.push({ hash, ...record, stored: stored.get(hash) ?? 0, complete: (stored.get(hash) ?? 0) === record.files });
  }
  if (!access && out.length === 0) throw new HttpError(403, "Only the people on this lease can see its evidence.");
  return json({ lease, bundles: out.sort((a, b) => a.createdAt - b.createdAt) });
}

/** A pending move-in bundle counts once the lease exists with its uploader as landlord. */
async function pendingConfirmed(env: Env, lease: string, record: BundleRecord): Promise<boolean> {
  const roles = await rolesFor(env, lease, record.uploader);
  return roles.isLease && roles.landlord;
}

async function readable(env: Env, request: Request, lease: string, hash: string): Promise<void> {
  const who = await signedIn(env, request);
  const record = await getRecord(env, lease, hash);
  if (record?.pending && who === record.uploader) return;
  if (record?.pending && !(await pendingConfirmed(env, lease, record))) throw new HttpError(404, "There's no bundle with this fingerprint on this lease.");
  if (await canRead(env, lease, who)) return;
  throw new HttpError(who ? 403 : 401, who ? "Only the people on this lease can see its evidence." : "Sign in with your wallet first.");
}

async function getObject(env: Env, key: string, fallbackType: string): Promise<Response> {
  const object = await env.FILES.get(key);
  if (!object) throw new HttpError(404, "That file isn't in the locker.");
  return new Response(object.body, {
    headers: {
      "content-type": object.httpMetadata?.contentType ?? fallbackType,
      // never cached: a shared browser would otherwise hand one person's files to the next
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
    },
  });
}

// ---------- scheduled clean-up ----------

/** Daily: drop pending uploads whose lease never appeared, and leases closed for over a year. */
async function cleanUp(env: Env): Promise<void> {
  const deletePrefix = async (prefix: string) => {
    let cursor: string | undefined;
    do {
      const page = await env.FILES.list({ prefix, cursor });
      if (page.objects.length) await env.FILES.delete(page.objects.map((o) => o.key));
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
  };
  const pendings = await env.KV.list({ prefix: "p:" });
  for (const k of pendings.keys.slice(0, 15)) {
    const [, lease, hash] = k.name.split(":");
    const created = Number(await env.KV.get(k.name));
    const record = await getRecord(env, lease, hash);
    const roles = record ? await rolesFor(env, lease, record.uploader) : null;
    if (roles?.isLease && roles.landlord) {
      await env.KV.put(recordKey(lease, hash), JSON.stringify({ ...record, pending: false }));
      await env.KV.delete(k.name);
    } else if (now() - created > PENDING_SECONDS) {
      await deletePrefix(`l/${lease}/${hash}/`);
      await env.KV.delete(recordKey(lease, hash));
      await env.KV.delete(k.name);
    }
  }
  const leases = new Set((await env.KV.list({ prefix: "b:" })).keys.map((k) => k.name.split(":")[1]));
  for (const lease of [...leases].slice(0, 15)) {
    const roles = await rolesFor(env, lease, "0x0000000000000000000000000000000000000000");
    if (!roles.isLease || roles.state < 3) continue;
    const seen = Number((await env.KV.get(`c:${lease}`)) ?? 0);
    if (!seen) await env.KV.put(`c:${lease}`, String(now()));
    else if (now() - seen > RETENTION_SECONDS) {
      await deletePrefix(`l/${lease}/`);
      for (const k of (await env.KV.list({ prefix: `b:${lease}:` })).keys) await env.KV.delete(k.name);
      await env.KV.delete(`c:${lease}`);
    }
  }
}

// ---------- routing ----------

async function route(env: Env, request: Request): Promise<Response> {
  const url = new URL(request.url);
  const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  const method = request.method;
  if (method === "GET" && url.pathname === "/health") return json({ ok: true, network: env.NETWORK, chainId: Number(env.CHAIN_ID) });
  if (method === "POST" && url.pathname === "/auth/nonce") return nonce(env);
  if (method === "POST" && url.pathname === "/auth/verify") return verify(env, request);
  if (parts[0] === "leases" && parts[1]) {
    const lease = parts[1].toLowerCase();
    if (!ADDRESS.test(lease)) throw new HttpError(400, "That isn't a lease address.");
    if (parts[2] !== "bundles") throw new HttpError(404, "Not found.");
    if (parts.length === 3 && method === "POST") return createBundle(env, request, lease);
    if (parts.length === 3 && method === "GET") return listBundles(env, request, lease);
    const hash = (parts[3] ?? "").toLowerCase();
    if (!HASH.test(hash)) throw new HttpError(400, "That isn't a bundle fingerprint.");
    if (parts.length === 5 && parts[4] === "manifest" && method === "GET") {
      await readable(env, request, lease, hash);
      return getObject(env, objectKey(lease, hash, "manifest.json"), "application/json");
    }
    if (parts[4] === "files" && parts.length > 5) {
      const path = parts.slice(5).join("/");
      if (method === "PUT") return putFile(env, request, lease, hash, path);
      if (method === "GET") {
        await readable(env, request, lease, hash);
        return getObject(env, objectKey(lease, hash, `files/${path}`), "application/octet-stream");
      }
    }
  }
  throw new HttpError(404, "Not found.");
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const headers = cors(env, request);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
    let response: Response;
    try {
      response = await route(env, request);
    } catch (e) {
      response = e instanceof HttpError ? json({ error: e.message }, e.status) : json({ error: "The locker hit an error. Try again." }, 500);
      if (!(e instanceof HttpError)) console.error(e);
    }
    for (const [k, v] of Object.entries(headers)) response.headers.set(k, v);
    return response;
  },
  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    await cleanUp(env);
  },
} satisfies ExportedHandler<Env>;
