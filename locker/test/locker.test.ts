// Integration test for the locker (sprint 6 T6): the Worker under `wrangler dev` (local R2
// and KV, a fresh store each run) against the local Hardhat chain. Needs `npm run node`,
// `npm run deploy:local` and `npm run export:abi` first; it skips if the chain is down.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { HDNodeWallet, Mnemonic, JsonRpcProvider, Contract, getCreateAddress, Wallet } from "ethers";
import { buildManifest, manifestHash } from "../../shared/src/manifest.ts";
import { siweMessage, SIWE_STATEMENT } from "../../shared/src/siwe.ts";

const LOCKER = "http://127.0.0.1:8788";
const ORIGIN = "http://localhost:5174";
const RPC = "http://127.0.0.1:8545";
const root = new URL("../../", import.meta.url).pathname;
const factoryAbi = JSON.parse(readFileSync(`${root}shared/abi/LeaseFactory.json`, "utf8"));
const escrowAbi = JSON.parse(readFileSync(`${root}shared/abi/LeaseEscrow.json`, "utf8"));
const usdcAbi = JSON.parse(readFileSync(`${root}shared/abi/MockUSDC.json`, "utf8"));

let chainUp = false;
try {
  const res = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }) });
  chainUp = (await res.json()).result === "0x7a69";
} catch {}
const skip = chainUp ? false : "the local chain isn't running (npm run node, deploy:local, export:abi)";

const provider = new JsonRpcProvider(RPC, 31337, { staticNetwork: true, cacheTimeout: -1 });
const mnemonic = Mnemonic.fromPhrase("test test test test test test test test test test test junk");
const account = (i: number) => HDNodeWallet.fromMnemonic(mnemonic, `m/44'/60'/0'/0/${i}`).connect(provider) as unknown as Wallet;
const landlord = account(11);
const t1 = account(12);
const t2 = account(13);
const mediator = account(14);
const stranger = account(15);
const deployment = chainUp ? JSON.parse(readFileSync(`${root}shared/deployments/local.json`, "utf8")) : null;

const REPORT_SECRET = "test-report-secret-0123456789";
const jobs: { id: string; lease: string; moveIn: string; moveOut: string; secret: string }[] = [];
// A stand-in for the report function: it records the job and answers 202, like a background function.
const reportStub: Server = createServer(async (req, res) => {
  let raw = "";
  for await (const c of req) raw += c;
  jobs.push({ ...JSON.parse(raw), secret: String(req.headers["x-quarters-secret"]) });
  res.writeHead(202).end();
});
let worker: ChildProcess | null = null;
let store = "";

before(async () => {
  if (skip) return;
  await new Promise<void>((r) => reportStub.listen(8897, "127.0.0.1", r));
  execFileSync("node", ["scripts/dev-vars.mjs"], { cwd: `${root}locker` });
  store = mkdtempSync(`${tmpdir()}/quarters-locker-`);
  worker = spawn("npx", ["wrangler", "dev", "--port", "8788", "--ip", "127.0.0.1", "--persist-to", store, "--var", `ALLOWED_ORIGINS:${ORIGIN}`, "--var", "ROLE_CACHE_SECONDS:0", "--var", `REPORT_URL:http://127.0.0.1:8897`, "--var", `REPORT_SECRET:${REPORT_SECRET}`, "--var", "REPORTS_PER_LEASE:3", "--var", "REPORTS_PER_DAY:10", "--var", "REPORTS_PER_MONTH:10", "--var", "REPORTS_PER_WALLET_DAY:10"], {
    cwd: `${root}locker`,
    stdio: "ignore",
    detached: true,
  });
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(`${LOCKER}/health`)).ok) break;
    } catch {}
    await sleep(500);
  }
});

after(() => {
  reportStub.close();
  if (worker?.pid) process.kill(-worker.pid, "SIGTERM");
  if (store) rmSync(store, { recursive: true, force: true });
});

async function call(method: string, path: string, opts: { token?: string; body?: unknown; bytes?: Uint8Array; origin?: string } = {}) {
  const headers: Record<string, string> = { origin: opts.origin ?? ORIGIN };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${LOCKER}${path}`, { method, headers, body: opts.bytes ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined) });
  const type = res.headers.get("content-type") ?? "";
  return { status: res.status, body: type.includes("json") ? await res.json() : new Uint8Array(await res.arrayBuffer()) };
}

async function signIn(wallet: Wallet, origin = ORIGIN) {
  const { body } = await call("POST", "/auth/nonce");
  const message = siweMessage({
    domain: new URL(origin).host,
    address: wallet.address,
    statement: SIWE_STATEMENT,
    uri: origin,
    chainId: 31337,
    nonce: (body as { nonce: string }).nonce,
    issuedAt: new Date().toISOString(),
  });
  const signature = await wallet.signMessage(message);
  return { message, signature, res: await call("POST", "/auth/verify", { body: { message, signature }, origin }) };
}

const jpeg = (n: number) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...Array.from({ length: 2000 }, (_, i) => (i * 13 + n) % 256)]);
const details = new TextEncoder().encode(JSON.stringify({ street: "Bergen Street" }));

test("sign-in: a signed message gets a token; replays, forgeries and other sites don't", { skip }, async () => {
  const ok = await signIn(t1);
  assert.equal(ok.res.status, 200);
  assert.equal((ok.res.body as { address: string }).address, t1.address.toLowerCase());
  const replay = await call("POST", "/auth/verify", { body: { message: ok.message, signature: ok.signature } });
  assert.equal(replay.status, 403);
  const forged = await signIn(t1);
  const other = await call("POST", "/auth/nonce");
  const tampered = forged.message.replace(/Nonce: \w+/, `Nonce: ${(other.body as { nonce: string }).nonce}`);
  assert.equal((await call("POST", "/auth/verify", { body: { message: tampered, signature: forged.signature } })).status, 403);
  assert.equal((await signIn(t1, "http://evil.example")).res.status, 403);
});

test("a move-in bundle before its lease exists stays private, files must match, and the lease unlocks it", { skip }, async () => {
  const token = (w: Wallet) => signIn(w).then((s) => (s.res.body as { token: string }).token);
  const [lt, tt, st] = await Promise.all([token(landlord), token(t1), token(stranger)]);
  const factory = new Contract(deployment.contracts.LeaseFactory, factoryAbi, landlord);
  const predicted = getCreateAddress({ from: deployment.contracts.LeaseFactory, nonce: await provider.getTransactionCount(deployment.contracts.LeaseFactory) }).toLowerCase();

  const files = [
    { path: "lease/details.json", bytes: details },
    { path: "kitchen/1.jpg", bytes: jpeg(1) },
  ];
  const manifest = await buildManifest({ chainId: 31337, lease: predicted, kind: "move-in", uploader: landlord.address, createdAt: Math.floor(Date.now() / 1000), files });
  const hash = await manifestHash(manifest);

  // no token, then the landlord-to-be
  assert.equal((await call("POST", `/leases/${predicted}/bundles`, { body: manifest })).status, 401);
  const created = await call("POST", `/leases/${predicted}/bundles`, { token: lt, body: manifest });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal((created.body as { hash: string; pending: boolean }).hash, hash);
  assert.equal((created.body as { pending: boolean }).pending, true);

  // bytes that don't match, a file that isn't what it says, then the real files
  const wrong = jpeg(2);
  assert.equal((await call("PUT", `/leases/${predicted}/bundles/${hash}/files/kitchen/1.jpg`, { token: lt, bytes: wrong })).status, 422);
  const notJpeg = new Uint8Array(jpeg(1).length).fill(7);
  assert.equal((await call("PUT", `/leases/${predicted}/bundles/${hash}/files/kitchen/1.jpg`, { token: lt, bytes: notJpeg })).status, 415);
  assert.equal((await call("PUT", `/leases/${predicted}/bundles/${hash}/files/kitchen/1.jpg`, { token: tt, bytes: jpeg(1) })).status, 403);
  for (const f of files) {
    const put = await call("PUT", `/leases/${predicted}/bundles/${hash}/files/${f.path}`, { token: lt, bytes: f.bytes });
    assert.equal(put.status, 201, JSON.stringify(put.body));
  }

  // before the lease exists, nobody but the uploader sees it
  assert.equal((await call("GET", `/leases/${predicted}/bundles/${hash}/manifest`, { token: st })).status, 404);
  assert.equal((await call("GET", `/leases/${predicted}/bundles/${hash}/manifest`, { token: lt })).status, 200);

  // the landlord creates the lease with that hash
  const now = (await provider.getBlock("latest"))!.timestamp;
  await (
    await factory.createLease({
      monthlyRent: 1_500_000_000n,
      depositTotal: 1_500_000_000n,
      tenants: [t1.address, t2.address],
      shares: [750_000_000n, 750_000_000n],
      arbitrator: mediator.address,
      fundingDeadline: now + 7 * 86400,
      leaseEnd: now + 365 * 86400,
      moveInReportHash: hash,
      moveInReportURI: "",
    })
  ).wait();

  const list = await call("GET", `/leases/${predicted}/bundles`, { token: tt });
  assert.equal(list.status, 200, JSON.stringify(list.body));
  const bundle = (list.body as { bundles: { hash: string; complete: boolean }[] }).bundles[0];
  assert.deepEqual([bundle.hash, bundle.complete], [hash, true]);
  const file = await call("GET", `/leases/${predicted}/bundles/${hash}/files/kitchen/1.jpg`, { token: tt });
  assert.deepEqual(file.body, jpeg(1));
  const raw = await fetch(`${LOCKER}/leases/${predicted}/bundles/${hash}/files/kitchen/1.jpg`, { headers: { authorization: `Bearer ${tt}`, origin: ORIGIN } });
  assert.equal(raw.headers.get("cache-control"), "no-store", "a browser must never cache one person's evidence for the next");
  assert.equal((await call("GET", `/leases/${predicted}/bundles/${hash}/files/kitchen/1.jpg`, { token: st })).status, 403);
  assert.equal((await call("GET", `/leases/${predicted}/bundles/${hash}/files/kitchen/1.jpg`)).status, 401);

  // a roommate can't add move-in photos; an AI report can't come from a user
  const tenantMoveIn = await buildManifest({ chainId: 31337, lease: predicted, kind: "move-in", uploader: t1.address, createdAt: 1, files: [{ path: "hall/1.jpg", bytes: jpeg(3) }] });
  assert.equal((await call("POST", `/leases/${predicted}/bundles`, { token: tt, body: tenantMoveIn })).status, 403);
  const report = await buildManifest({ chainId: 31337, lease: predicted, kind: "ai-report", uploader: t1.address, createdAt: 1, files: [{ path: "report/r.json", bytes: details }] });
  assert.equal((await call("POST", `/leases/${predicted}/bundles`, { token: tt, body: report })).status, 403);

  // once a roommate pays, the move-in report is locked
  const usdc = new Contract(deployment.contracts.MockUSDC, usdcAbi, t1);
  await (await usdc.faucet(t1.address, 750_000_000n)).wait();
  await (await usdc.approve(predicted, 750_000_000n)).wait();
  await (await new Contract(predicted, escrowAbi, t1).fund()).wait();
  const later = await buildManifest({ chainId: 31337, lease: predicted, kind: "move-in", uploader: landlord.address, createdAt: 2, files: [{ path: "hall/2.jpg", bytes: jpeg(4) }] });
  assert.equal((await call("POST", `/leases/${predicted}/bundles`, { token: lt, body: later })).status, 409);
  // but a roommate can still add evidence of another kind
  const moveOut = await buildManifest({ chainId: 31337, lease: predicted, kind: "move-out", uploader: t1.address, createdAt: 3, files: [{ path: "hall/3.jpg", bytes: jpeg(5) }] });
  assert.equal((await call("POST", `/leases/${predicted}/bundles`, { token: tt, body: moveOut })).status, 201);
  const moveOutHash = await manifestHash(moveOut);

  // the AI report: not before the photos are uploaded, then a request goes to the report service
  const ask = (token: string) => call("POST", `/leases/${predicted}/reports`, { token, body: { moveIn: hash, moveOut: moveOutHash } });
  assert.equal((await ask(tt)).status, 409);
  assert.equal((await call("PUT", `/leases/${predicted}/bundles/${moveOutHash}/files/hall/3.jpg`, { token: tt, bytes: jpeg(5) })).status, 201);
  assert.equal((await ask(st)).status, 403);
  const started = await ask(tt);
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const job = jobs.at(-1)!;
  assert.deepEqual([job.lease, job.moveIn, job.moveOut, job.secret], [predicted, hash, moveOutHash, REPORT_SECRET]);
  // the service reads the photos with the secret, and only it may post a result
  const asService = await fetch(`${LOCKER}/leases/${predicted}/bundles/${hash}/manifest`, { headers: { "x-quarters-secret": REPORT_SECRET } });
  assert.equal(asService.status, 200);
  const result = { status: "done", summary: { rooms: 1, findings: 1, damage: 1 }, files: [{ path: "report/findings.json", base64: Buffer.from('{"rooms":[]}').toString("base64") }] };
  assert.equal((await call("POST", `/leases/${predicted}/reports/${job.id}/result`, { token: tt, body: result })).status, 403);
  const posted = await fetch(`${LOCKER}/leases/${predicted}/reports/${job.id}/result`, { method: "POST", headers: { "x-quarters-secret": REPORT_SECRET, "content-type": "application/json" }, body: JSON.stringify(result) });
  assert.equal(posted.status, 200);
  const reports = (await call("GET", `/leases/${predicted}/reports`, { token: tt })).body as { reports: { status: string; hash: string }[]; left: number };
  assert.equal(reports.reports[0].status, "done");
  assert.equal(reports.left, 2);
  const findings = await call("GET", `/leases/${predicted}/bundles/${reports.reports[0].hash}/files/report/findings.json`, { token: tt });
  assert.equal(findings.status, 200);
  // one report at a time across the site, then the per-lease cap (3 in this test)
  assert.equal((await ask(tt)).status, 202);
  assert.equal((await call("POST", `/leases/${predicted}/reports`, { token: lt, body: { moveIn: hash, moveOut: moveOutHash } })).status, 409);
  const second = jobs.at(-1)!;
  await fetch(`${LOCKER}/leases/${predicted}/reports/${second.id}/result`, { method: "POST", headers: { "x-quarters-secret": REPORT_SECRET, "content-type": "application/json" }, body: JSON.stringify({ status: "failed", error: "test" }) });
  assert.equal((await ask(tt)).status, 202);
  assert.equal((await ask(tt)).status, 429);
});

test("the sample lease is readable without signing in", { skip }, async () => {
  const sample = deployment.sampleLease.address.toLowerCase();
  const res = await call("GET", `/leases/${sample}/bundles`);
  assert.equal(res.status, 200);
});
