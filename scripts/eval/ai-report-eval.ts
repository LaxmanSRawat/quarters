// A small live eval of the AI damage report (sprint 6 T8): a lease on the local chain with
// two rooms of move-in and move-out photos (bedroom 2: a new gouge in the wall; the kitchen:
// unchanged, the control), a report through the local locker and the report server, then
// the findings, what they cost, and whether they match what the photos show.
// Spends real model credits when the report server runs live. Needs the local chain
// (npm run node, deploy:local, export:abi), npm run locker:dev, and the report server:
//   cd report && REPORT_LIVE=1 npx netlify-cli dev:exec -- npm run dev    (live, through Netlify AI Gateway)
//   node --experimental-strip-types scripts/eval/ai-report-eval.ts
import { readFileSync, writeFileSync } from "node:fs";
import { HDNodeWallet, Mnemonic, JsonRpcProvider, Contract, getCreateAddress, type Wallet } from "ethers";
import { buildManifest, manifestHash } from "../../shared/src/manifest.ts";
import { siweMessage, SIWE_STATEMENT } from "../../shared/src/siwe.ts";

const root = new URL("../../", import.meta.url).pathname;
const LOCKER = "http://127.0.0.1:8787";
const ORIGIN = "http://localhost:5174";
const abi = (n: string) => JSON.parse(readFileSync(`${root}shared/abi/${n}.json`, "utf8"));
const deployment = JSON.parse(readFileSync(`${root}shared/deployments/local.json`, "utf8"));
const provider = new JsonRpcProvider("http://127.0.0.1:8545", 31337, { staticNetwork: true, cacheTimeout: -1 });
const mnemonic = Mnemonic.fromPhrase("test test test test test test test test test test test junk");
const acct = (i: number) => HDNodeWallet.fromMnemonic(mnemonic, `m/44'/60'/0'/0/${i}`).connect(provider) as unknown as Wallet;
const [landlord, t1, t2, mediator] = [acct(16), acct(17), acct(18), acct(19)];
const photo = (name: string) => new Uint8Array(readFileSync(`${root}scripts/eval/photos/${name}`));

async function locker(path: string, init: { method?: string; token?: string; body?: unknown; bytes?: Uint8Array } = {}) {
  const headers: Record<string, string> = { origin: ORIGIN };
  if (init.token) headers.authorization = `Bearer ${init.token}`;
  if (init.body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${LOCKER}${path}`, { method: init.method ?? "GET", headers, body: init.bytes ?? (init.body !== undefined ? JSON.stringify(init.body) : undefined) });
  const out = (res.headers.get("content-type") ?? "").includes("json") ? await res.json() : new Uint8Array(await res.arrayBuffer());
  if (!res.ok) throw new Error(`${path}: ${res.status} ${JSON.stringify(out)}`);
  return out;
}
async function signIn(w: Wallet) {
  const { nonce } = await locker("/auth/nonce", { method: "POST" });
  const message = siweMessage({ domain: new URL(ORIGIN).host, address: w.address, statement: SIWE_STATEMENT, uri: ORIGIN, chainId: 31337, nonce, issuedAt: new Date().toISOString() });
  return (await locker("/auth/verify", { method: "POST", body: { message, signature: await w.signMessage(message) } })).token as string;
}
async function upload(token: string, lease: string, kind: "move-in" | "move-out", uploader: string, files: { path: string; bytes: Uint8Array }[]) {
  const manifest = await buildManifest({ chainId: 31337, lease, kind, uploader, createdAt: Math.floor(Date.now() / 1000), files });
  const { hash } = await locker(`/leases/${lease}/bundles`, { method: "POST", token, body: manifest });
  for (const f of files) await locker(`/leases/${lease}/bundles/${hash}/files/${f.path}`, { method: "PUT", token, bytes: f.bytes });
  return hash as string;
}

const factoryAddr = deployment.contracts.LeaseFactory;
const lease = getCreateAddress({ from: factoryAddr, nonce: await provider.getTransactionCount(factoryAddr) }).toLowerCase();
const [lt, tt] = [await signIn(landlord), await signIn(t1)];
console.log("lease", lease);

const moveIn = await upload(lt, lease, "move-in", landlord.address, [
  { path: "lease/details.json", bytes: new TextEncoder().encode('{"note":"eval lease"}') },
  { path: "bedroom-2/north-wall.jpg", bytes: photo("bedroom-2-move-in.jpg") },
  { path: "kitchen/1.jpg", bytes: photo("kitchen.jpg") },
]);
const now = (await provider.getBlock("latest"))!.timestamp;
await (await new Contract(factoryAddr, abi("LeaseFactory"), landlord).createLease({
  monthlyRent: 1_500_000_000n, depositTotal: 1_500_000_000n, tenants: [t1.address, t2.address], shares: [750_000_000n, 750_000_000n],
  arbitrator: mediator.address, fundingDeadline: now + 7 * 86400, leaseEnd: now + 365 * 86400, moveInReportHash: moveIn, moveInReportURI: "",
})).wait();
for (const t of [t1, t2]) {
  const usdc = new Contract(deployment.contracts.MockUSDC, abi("MockUSDC"), t);
  await (await usdc.faucet(t.address, 750_000_000n)).wait();
  await (await usdc.approve(lease, 750_000_000n)).wait();
  await (await new Contract(lease, abi("LeaseEscrow"), t).fund()).wait();
}
await (await new Contract(lease, abi("LeaseEscrow"), landlord).vacate()).wait();
const moveOut = await upload(lt, lease, "move-out", landlord.address, [
  { path: "bedroom-2/north-wall.jpg", bytes: photo("bedroom-2-move-out.jpg") },
  { path: "kitchen/1.jpg", bytes: photo("kitchen.jpg") },
]);

const started = Date.now();
const { job } = await locker(`/leases/${lease}/reports`, { method: "POST", token: tt, body: { moveIn, moveOut } });
console.log("report requested", job.id);
let done: { status: string; hash?: string; error?: string } | undefined;
while (Date.now() - started < 10 * 60_000) {
  await new Promise((r) => setTimeout(r, 4000));
  done = (await locker(`/leases/${lease}/reports`, { token: tt })).reports.find((r: { id: string }) => r.id === job.id);
  if (done && done.status !== "running") break;
}
if (!done || done.status !== "done") throw new Error(`report ${done?.status ?? "missing"}: ${done?.error ?? "timed out"}`);
const bytes = await locker(`/leases/${lease}/bundles/${done.hash}/files/report/findings.json`, { token: tt });
const report = JSON.parse(new TextDecoder().decode(bytes));
writeFileSync(`${root}.e2e/ai-report-eval.json`, JSON.stringify(report, null, 2));
console.log(`\n${Math.round((Date.now() - started) / 1000)} s · ${report.meta.model} · ~$${report.meta.usage.estimatedUsd} (~${Math.round(report.meta.usage.estimatedUsd * 180)} credits) · ${JSON.stringify(report.meta.usage)}`);
for (const r of report.rooms) {
  console.log(`\n${r.room} (served by ${r.servedBy}): ${r.summary}`);
  for (const f of r.findings) console.log(`  - ${f.kind} [${f.confidence}] ${f.location}: ${f.description}${f.suggestedCostUsd ? ` ($${f.suggestedCostUsd.low}-${f.suggestedCostUsd.high})` : ""}`);
  for (const n of r.notes) console.log(`  note: ${n}`);
}
for (const f of report.failedRooms) console.log(`\nnot reported: ${f.room}: ${f.reason}`);
const bedroom = report.rooms.find((r: { room: string }) => r.room === "bedroom-2");
const kitchen = report.rooms.find((r: { room: string }) => r.room === "kitchen");
const checks = {
  "bedroom 2: the gouge is found as damage": !!bedroom?.findings.some((f: { kind: string }) => f.kind === "damage"),
  "bedroom 2: the old scuff isn't charged": !bedroom?.findings.some((f: { kind: string; description: string }) => f.kind === "damage" && /scuff/i.test(f.description) && !/gouge|chip|crack/i.test(f.description)),
  "kitchen: nothing charged (control)": !kitchen?.findings.some((f: { kind: string }) => f.kind === "damage"),
};
console.log("\n" + Object.entries(checks).map(([k, v]) => `${v ? "pass" : "FAIL"}  ${k}`).join("\n"));
