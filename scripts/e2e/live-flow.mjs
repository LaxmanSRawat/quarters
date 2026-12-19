// Live end-to-end run (sprint 6 T10): the deployed app (https://quarters.pages.dev), the
// live locker, the live AI report function and Sepolia, from lease creation to the last
// payout, clicked through in headless Chrome.
//
//   node scripts/e2e/live-flow.mjs
//
// Five throwaway wallets (landlord, two roommates, an incoming roommate, a mediator) are
// made on the first run and kept in .e2e/live/wallets.json (git-ignored). The deployer in
// .env tops each up with a little Sepolia ETH; roommates get test USDC from the app's own
// button. The page gets an injected EIP-1193 wallet in place of MetaMask: it forwards every
// request to this script, which signs with the current person's key, so no key ever enters
// the page. Finished steps are kept in .e2e/live/progress.json, so a rerun resumes where
// the last one stopped (delete that file to start a new lease).
//
// Money, all in test USDC on a $1,500 lease split $750 / $750:
//   hand-over: a $50 claim, $20 of it disputed; the mediator splits the $20 $10 / $10
//   move-out:  a $90 deduction for both ($45 each), both disputed; the mediator gives
//              roommate 1 $20 of their $45 and the incoming roommate all of theirs
//   so every dollar leaves the lease today and it closes (Settled) without the 7-day wait.
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { PROJECT, browser, runSteps, sleep } from "./lib.mjs";

const { ethers } = await import(`${PROJECT}/node_modules/ethers/lib.esm/index.js`);
const sepolia = (await import(`${PROJECT}/deployments/sepolia.json`, { with: { type: "json" } })).default;
const escrowAbi = (await import(`${PROJECT}/shared/abi/LeaseEscrow.json`, { with: { type: "json" } })).default;

const APP = process.env.LIVE_APP ?? "https://quarters.pages.dev";
const OUT = `${PROJECT}/.e2e/live`;
const FIX = `${PROJECT}/scripts/e2e/fixtures`;
const CHAIN_ID = 11155111n;
const TX_WAIT = 240_000; // a Sepolia block is ~12 s, and the app reads through a public node
const GAS_TOPUP = ethers.parseEther("0.005");
mkdirSync(OUT, { recursive: true });

// ---------- keys and chain ----------
const env = Object.fromEntries(
  readFileSync(`${PROJECT}/.env`, "utf8").split("\n").filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).trim()]),
);
const provider = new ethers.JsonRpcProvider(env.SEPOLIA_RPC_URL, CHAIN_ID, { staticNetwork: true });
if ((await provider.getNetwork()).chainId !== CHAIN_ID) throw new Error("SEPOLIA_RPC_URL isn't Sepolia. Nothing sent.");
const deployer = new ethers.Wallet(env.SEPOLIA_PRIVATE_KEY, provider);

const ROLES = ["landlord", "t1", "t2", "newbie", "mediator"];
const walletsFile = `${OUT}/wallets.json`;
if (!existsSync(walletsFile)) {
  writeFileSync(walletsFile, JSON.stringify(Object.fromEntries(ROLES.map((r) => [r, ethers.Wallet.createRandom().privateKey])), null, 2), { mode: 0o600 });
}
const keys = JSON.parse(readFileSync(walletsFile, "utf8"));
const W = Object.fromEntries(ROLES.map((r) => [r, new ethers.Wallet(keys[r], provider)]));
const progressFile = `${OUT}/progress.json`;
const progress = existsSync(progressFile) ? JSON.parse(readFileSync(progressFile, "utf8")) : { lease: null, done: [], txs: [] };
const save = () => writeFileSync(progressFile, JSON.stringify(progress, null, 2));

const usdc = new ethers.Contract(sepolia.contracts.MockUSDC, ["event Transfer(address indexed from, address indexed to, uint256 value)", "function balanceOf(address) view returns (uint256)"], provider);
const usd = (v) => `$${ethers.formatUnits(v, 6)}`;

// ---------- the injected wallet ----------
const b = await browser("live");
let who = "landlord";
let label = "";
const PAGE_WALLET = `(() => {
  let n = 0; const waiting = new Map();
  window.__qwalletReply = (id, ok, value) => {
    const w = waiting.get(id); if (!w) return; waiting.delete(id);
    if (ok) w.resolve(value); else w.reject(Object.assign(new Error(value.message), { code: value.code, data: value.data }));
  };
  window.ethereum = {
    isMetaMask: false,
    request({ method, params }) {
      return new Promise((resolve, reject) => { const id = ++n; waiting.set(id, { resolve, reject }); window.__qwallet(JSON.stringify({ id, method, params: params ?? [] })); });
    },
    on() {}, removeListener() {},
  };
})();`;
await b.send("Runtime.addBinding", { name: "__qwallet" });
await b.send("Page.addScriptToEvaluateOnNewDocument", { source: PAGE_WALLET });

async function walletRequest(method, params) {
  const me = W[who];
  switch (method) {
    case "eth_accounts":
    case "eth_requestAccounts":
      return [me.address];
    case "eth_chainId":
      return "0xaa36a7";
    case "net_version":
      return "11155111";
    case "personal_sign": {
      const [data, address] = params;
      if (address.toLowerCase() !== me.address.toLowerCase()) throw Object.assign(new Error("wrong signer"), { code: 4100 });
      return me.signMessage(ethers.isHexString(data) ? ethers.getBytes(data) : data);
    }
    case "eth_sendTransaction": {
      const [tx] = params;
      if (tx.from && tx.from.toLowerCase() !== me.address.toLowerCase()) throw Object.assign(new Error("wrong sender"), { code: 4100 });
      const sent = await me.sendTransaction({ to: tx.to, data: tx.data, value: tx.value ? BigInt(tx.value) : 0n, gasLimit: tx.gas ? BigInt(tx.gas) : undefined });
      progress.txs.push({ step: label, who, hash: sent.hash });
      save();
      console.log(`     tx  ${who.padEnd(8)} ${sent.hash}`);
      return sent.hash;
    }
    default:
      if (method.startsWith("wallet_")) return null;
      return provider.send(method, params);
  }
}
b.on(async (msg) => {
  if (msg.method !== "Runtime.bindingCalled" || msg.params.name !== "__qwallet") return;
  const { id, method, params } = JSON.parse(msg.params.payload);
  let ok = true;
  let value;
  try {
    value = await walletRequest(method, params);
  } catch (e) {
    ok = false;
    value = { message: e.shortMessage ?? e.message, code: e.code ?? e.error?.code ?? -32603, data: e.data ?? e.error?.data };
  }
  await b.send("Runtime.evaluate", { contextId: msg.params.executionContextId, expression: `window.__qwalletReply(${id}, ${ok}, ${JSON.stringify(value ?? null)})` }).catch(() => {});
});

// ---------- diagnostics: every chain-log request the page makes, with any error ----------
const netlog = new Map();
await b.send("Network.enable");
b.on(async (m) => {
  if (m.method === "Network.requestWillBeSent" && /eth_getLogs|eth_getBlockByNumber/.test(m.params.request.postData ?? "")) {
    netlog.set(m.params.requestId, { at: new Date().toISOString().slice(11, 19), host: new URL(m.params.request.url).host, body: m.params.request.postData.slice(0, 300) });
  }
  if (m.method === "Network.loadingFailed" && netlog.has(m.params.requestId)) netlog.get(m.params.requestId).failed = `${m.params.errorText} ${m.params.corsErrorStatus ? JSON.stringify(m.params.corsErrorStatus) : ""}`;
  if (m.method === "Network.loadingFinished" && netlog.has(m.params.requestId)) {
    const r = netlog.get(m.params.requestId);
    try { r.answer = (await b.send("Network.getResponseBody", { requestId: m.params.requestId })).body; } catch {}
  }
});
const logProblems = () =>
  [...netlog.values()].filter((r) => r.failed || /"error"/.test(r.answer ?? "")).map((r) => `${r.at} ${r.host} ${r.failed ?? (r.answer.match(/"error":\{[^}]*\}/g) ?? []).slice(0, 2).join(" ")}\n        req ${r.body.slice(0, 200)}`);

// ---------- page helpers ----------
const leaseUrl = () => `${APP}/app/?lease=${progress.lease}`;
const count = async (needle) => (await b.text()).split(needle).length - 1;
async function waitCount(needle, n, ms = TX_WAIT) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if ((await count(needle)) >= n) return; await sleep(1000); }
  throw new Error(`timed out waiting for ${n}× "${needle}"\n--- page ---\n${(await b.text()).slice(0, 2500)}`);
}
/** Open the lease as someone: a fresh browser, then the locker sign-in if it asks. */
async function open(role) {
  who = role;
  await b.as(leaseUrl());
  const end = Date.now() + 60000;
  while (Date.now() < end) {
    const t = await b.text();
    if (t.includes("Sign in to see the lease details")) {
      await b.click("Sign in to see the lease details");
      await b.waitText("The lease file from the locker matches the lease", 60000);
      return;
    }
    if (t.includes("matches the lease") || t.includes("isn't on the lease")) return;
    await sleep(500);
  }
  throw new Error(`the lease page didn't load for ${role}\n--- page ---\n${(await b.text()).slice(0, 2500)}`);
}
async function getUsdcIfShort() {
  await sleep(1500);
  if ((await b.text()).includes("short of your share")) {
    await b.click("Get $750.00 in test USDC");
    const end = Date.now() + TX_WAIT;
    while ((await b.text()).includes("short of your share") && Date.now() < end) await sleep(1000);
  }
}
async function payShare() {
  await b.waitText("Pay $750.00", 60000);
  await getUsdcIfShort();
  if (await b.evaluate(`!!document.querySelector(".q-agree input")`)) await b.check(".q-agree input");
  await b.click("Pay $750.00");
}
async function mediatorSplits(toTenant, amount, reasonSnippet) {
  await open("mediator");
  await b.waitText("Disputes to decide", 60000);
  await b.waitText(reasonSnippet, 60000);
  const splitsBefore = await count("The mediator split a dispute");
  await b.fill(".q-act--block .q-money input", toTenant);
  await sleep(300);
  await b.click(`Split ${amount}`);
  await waitCount("The mediator split a dispute", splitsBefore + 1);
}

// ---------- the run ----------
let ran = 0;
await runSteps("live", async (rawStep) => {
  const step = async (name, body, { shot, later } = {}) => {
    if (progress.done.includes(name)) { console.log(`skip ${name} (done in an earlier run)`); return; }
    if (later) { console.log(`later ${name} (${later})`); return; }
    label = name;
    try {
      await body();
    } catch (e) {
      await b.shot("failure").catch(() => {});
      const problems = logProblems();
      if (problems.length) console.log(`log requests that failed (${problems.length}):\n     ` + problems.slice(-12).join("\n     "));
      throw e;
    }
    if (shot) await b.shot(shot);
    progress.done.push(name);
    save();
    ran++;
    console.log(`ok   ${name}`);
  };
  void rawStep;
  process.on("exit", () => console.log(`(${ran} run now, ${progress.done.length} done in all)`));

  await step("the deployer tops up the five test wallets with Sepolia ETH", async () => {
    for (const r of ROLES) {
      const have = await provider.getBalance(W[r].address);
      if (have >= GAS_TOPUP / 2n) continue;
      const tx = await deployer.sendTransaction({ to: W[r].address, value: GAS_TOPUP - have });
      progress.txs.push({ step: "top-up", who: "deployer", hash: tx.hash });
      await tx.wait();
      console.log(`     ${r.padEnd(8)} ${W[r].address} +${ethers.formatEther(GAS_TOPUP - have)} ETH`);
    }
    const startBlock = await provider.getBlockNumber();
    progress.startBlock ??= startBlock;
  });

  await step("the landlord creates a lease; the lease file goes to the live locker", async () => {
    who = "landlord";
    await b.as(`${APP}/app/#create`);
    await b.waitText("Create a lease for your roommates", 60000);
    const now = Date.now();
    const day = (n) => new Date(now + n * 86400000).toISOString().slice(0, 10);
    const fields = { street: "Linden Street (live test)", unit: "Apt 3R", city: "Brooklyn, NY 11221", landlordName: "Dana Okafor", rent: "1500", deposit: "1500",
      "t0.name": "Priya Nair", "t0.wallet": W.t1.address, "t0.share": "750", "t1.name": "Jonah Weiss", "t1.wallet": W.t2.address, "t1.share": "750",
      mediatorName: "Ruth Alvarez", mediatorWallet: W.mediator.address, payBy: day(10), startDate: day(14), endDate: day(380) };
    for (const [k, v] of Object.entries(fields)) await b.fill(`[data-k="${k}"]`, v);
    await sleep(500);
    await b.click("Create the lease");
    await b.waitText("1. The lease link", TX_WAIT);
    await b.waitText("It is saved in the evidence locker", 60000);
    progress.lease = ethers.getAddress(await b.evaluate(`document.querySelector(".q-copyrow code").textContent.match(/0x[0-9a-fA-F]{40}/)[0]`));
    console.log(`     lease ${progress.lease}`);
  }, { shot: "01-created" });

  await step("the landlord records the move-in photo of the bedroom wall", async () => {
    await open("landlord");
    await b.waitText("Landlord actions", 60000);
    await b.waitText("No photos recorded yet", 60000);
    await b.fill(".q-picker input:not([type=file])", "Bedroom");
    await b.setFiles(".q-picker input[type=file]", [`${FIX}/wall-move-in.jpg`]);
    await b.waitText("bedroom/1.jpg");
    await b.click("Record 1 photo on the lease");
    await b.waitText("1 photo recorded so far", TX_WAIT);
  }, { shot: "02-move-in-photo" });

  await step("roommate 1 signs in, reviews the photo, gets test USDC and pays", async () => {
    await open("t1");
    await b.waitText("Linden Street (live test), Apt 3R", 60000);
    await b.waitText("Move-in photos");
    await payShare();
    await b.waitText("Paid.", TX_WAIT);
  }, { shot: "03-t1-paid" });

  await step("roommate 2 pays; the lease starts", async () => {
    await open("t2");
    await b.waitText("Move-in photos", 60000);
    await payShare();
    await b.waitText("Every share paid, the lease started", TX_WAIT);
  }, { shot: "04-active" });

  await step("roommate 2 asks to hand their spot to the incoming roommate", async () => {
    await open("t2");
    await b.waitText("Hand your spot to someone new", 60000);
    await b.click("Hand your spot to someone new");
    await b.fill('[data-k="handover.name"]', "Sam Rivera");
    await b.fill(".q-actform input.q-mono", W.newbie.address);
    await b.click("Ask the landlord");
    await b.waitText("Handing your spot to", TX_WAIT);
  });

  await step("the landlord approves, files a $50 claim with a photo and closes claims", async () => {
    await open("landlord");
    await b.waitText("Approve the hand-over", 60000);
    await b.click("Approve the hand-over");
    await b.waitText("File the claim", TX_WAIT);
    await b.fill(".q-actform input:not(.q-mono):not([type=file])", "Bedroom 2, scuffed door frame");
    await b.fill(".q-actform .q-money input", "50");
    await b.setFiles(".q-actform .q-picker input[type=file]", [`${FIX}/room-3.jpg`]);
    await b.waitText("room/1.jpg");
    await b.click("File the claim");
    await b.waitText("$50.00 claimed so far", TX_WAIT);
    await b.click("No more claims");
    await b.waitText("The claim window has closed", TX_WAIT);
  }, { shot: "05-claim" });

  await step("roommate 2 disputes $20 of the claim", async () => {
    await open("t2");
    await b.waitText("Dispute the claim", 60000);
    await b.click("Dispute the claim");
    await b.fill(".q-actform .q-money input", "20");
    await b.fill(".q-actform textarea", "The scuff by the hinge was there at move-in.");
    await b.click("Dispute $20");
    await b.waitText("You disputed $20.00", TX_WAIT);
  }, { shot: "06-claim-disputed" });

  await step("the incoming roommate gets test USDC, pays and takes over", async () => {
    await open("newbie");
    await b.waitText("taking over", 60000);
    await b.click("Get $750.00 in test USDC");
    await b.waitText("Pay $750.00 and move in", TX_WAIT);
    await sleep(2000);
    await b.click("Pay $750.00 and move in");
    await b.waitText("took over", TX_WAIT);
  }, { shot: "07-swap-complete" });

  await step("the mediator splits the hand-over dispute: $10 / $10", async () => {
    await mediatorSplits("10", "$20.00", "The scuff by the hinge was there at move-in.");
  }, { shot: "08-mediator-swap" });

  await step("the landlord marks move-out and files a $90 deduction for both, with the move-out photo", async () => {
    await open("landlord");
    await b.waitText("Mark as moved out", 60000);
    await b.click("Mark as moved out");
    await b.waitText("File the deduction", TX_WAIT);
    await b.fill(".q-actform--wide input:not([type=file]):not([type=checkbox])", "Bedroom, repair the gouge and chipped plaster on the wall");
    await b.fill(".q-actform--wide .q-money input", "90");
    await b.waitText("pays $45.00");
    await b.fill(".q-actform--wide .q-picker input:not([type=file])", "Bedroom");
    await b.setFiles(".q-actform--wide .q-picker input[type=file]", [`${FIX}/wall-move-out.jpg`]);
    await b.waitText("bedroom/1.jpg");
    await b.click("File the deduction");
    await b.waitText("Deduction: Bedroom, repair the gouge", TX_WAIT);
  }, { shot: "09-deduction" });

  await step("the landlord runs the live AI damage report on the wall photos", async () => {
    await open("landlord");
    await b.waitText("AI damage report", 60000);
    await sleep(5000); // let the card load the lease's report jobs
    // the AI card's error lines; one left over from an earlier attempt isn't this run's failure
    const errs = () => b.evaluate(`(() => { const h = [...document.querySelectorAll("h2")].find((e) => /AI damage report/.test(e.textContent)); return [...(h?.closest("section")?.querySelectorAll(".q-err") ?? [])].map((e) => e.textContent.trim()); })()`);
    const before = new Set(await errs());
    const t0 = await b.text();
    // never ask twice: a report that is running or finished is waited for, not started again (caps: 1 a day)
    if (!t0.includes("Advisory only") && !t0.includes("Comparing the rooms")) await b.click("Run the AI report");
    else if (process.env.AI_RERUN && t0.includes("Advisory only")) {
      // a new report on top of the one shown: the card clears it while the new one runs
      await b.click("Run it again");
      const gone = Date.now() + 20000;
      while ((await b.text()).includes("Advisory only") && Date.now() < gone) await sleep(500);
    }
    const end = Date.now() + 15 * 60000;
    for (;;) {
      const t = await b.text();
      if (t.includes("Advisory only")) break;
      const fresh = (await errs()).filter((e) => !before.has(e));
      if (fresh.length && !t.includes("Starting…") && !t.includes("Comparing the rooms")) throw new Error(`the AI report didn't run: ${fresh.join(" / ")}`);
      if (Date.now() > end) throw new Error("the AI report didn't finish in 15 minutes");
      await sleep(3000);
    }
    await sleep(3000);
    const card = await b.evaluate(`(() => { const h = [...document.querySelectorAll("h2,h3")].find((e) => /AI damage report/i.test(e.textContent)); return (h?.closest("section") ?? document.body).innerText; })()`);
    writeFileSync(`${OUT}/ai-report.txt`, card);
    console.log(card.split("\n").filter(Boolean).slice(0, 25).map((l) => `     | ${l}`).join("\n"));
  }, { shot: "10-ai-report", later: process.env.SKIP_AI ? "SKIP_AI is set; run again without it once the report function is reachable" : undefined });

  await step("roommate 1 disputes their $45, with their move-in photo", async () => {
    await open("t1");
    await b.waitText("Coming back to you", 60000);
    await b.click("Dispute");
    await b.fill(".q-actform--inline textarea", "The mark near the switch was there at move-in; the gouge is from the hand-over.");
    await b.fill(".q-actform--inline .q-picker input:not([type=file])", "Bedroom");
    await b.setFiles(".q-actform--inline .q-picker input[type=file]", [`${FIX}/wall-move-in.jpg`]);
    await b.waitText("bedroom/1.jpg");
    await b.click("Send the dispute");
    await b.waitText("Disputed", TX_WAIT);
  }, { shot: "11-t1-disputed" });

  await step("the incoming roommate disputes their $45", async () => {
    await open("newbie");
    await b.waitText("Coming back to you", 60000);
    await b.click("Dispute");
    await b.fill(".q-actform--inline textarea", "I moved in after this damage; the hand-over didn't list it.");
    await b.click("Send the dispute");
    await b.waitText("Disputed", TX_WAIT);
  });

  await step("the mediator gives roommate 1 $20 of their $45", async () => {
    await mediatorSplits("20", "$45.00", "The mark near the switch was there at move-in");
  });

  await step("the mediator gives the incoming roommate all $45", async () => {
    await mediatorSplits("45", "$45.00", "I moved in after this damage");
  }, { shot: "12-mediator-deductions" });

  await step("the landlord closes deductions early", async () => {
    await open("landlord");
    await b.waitText("I'm done itemizing", 60000);
    await b.click("I'm done itemizing");
    await b.waitText("Deductions closed on", TX_WAIT);
  });

  await step("roommate 1 takes back $705", async () => {
    await open("t1");
    await b.waitText("Take back $705.00", 60000);
    const before = await count("took back their share");
    await b.click("Take back $705.00");
    await waitCount("took back their share", before + 1);
  });

  await step("the incoming roommate takes back $705; the lease closes", async () => {
    await open("newbie");
    await b.waitText("Take back $705.00", 60000);
    const before = await count("took back their share");
    await b.click("Take back $705.00");
    await waitCount("took back their share", before + 1);
  }, { shot: "13-closed" });

  await step("roommate 1 checks every piece of evidence against the chain", async () => {
    await open("t1");
    await b.waitText("Evidence on this lease", 60000);
    const n = await b.evaluate(`document.querySelectorAll(".q-evidence > li").length`);
    if (n < 4) throw new Error(`expected at least 4 evidence items, found ${n}`);
    for (let i = 0; i < n; i++) await b.evaluate(`[...document.querySelectorAll(".q-evidence > li")][${i}].querySelector("button")?.click()`);
    const end = Date.now() + 90000;
    let ok = 0;
    while (Date.now() < end && (ok = await b.evaluate(`document.querySelectorAll(".q-evidence .q-ok-line").length`)) < n) await sleep(1000);
    if (ok !== n) throw new Error(`only ${ok} of ${n} evidence items checked out:\n${await b.evaluate(`[...document.querySelectorAll(".q-evidence > li")].map((li) => li.innerText.replace(/\\n+/g, " | ")).join("\\n")`)}`);
    console.log(`     ${ok} of ${n} evidence items match the chain`);
  }, { shot: "14-evidence-checked" });

  await step("the chain agrees: Settled, nothing left in the lease, every payout to the cent", async () => {
    const lease = new ethers.Contract(progress.lease, escrowAbi, provider);
    const state = Number(await lease.state());
    const funded = await lease.fundedAmount();
    const held = await usdc.balanceOf(progress.lease);
    // test USDC each wallet got from the faucet, read from the receipts of this run's transactions
    const minted = Object.fromEntries(ROLES.map((r) => [r, 0n]));
    const byAddress = Object.fromEntries(ROLES.map((r) => [W[r].address.toLowerCase(), r]));
    for (const { hash } of progress.txs) {
      const receipt = await provider.getTransactionReceipt(hash);
      for (const log of receipt?.logs ?? []) {
        if (log.address.toLowerCase() !== sepolia.contracts.MockUSDC.toLowerCase()) continue;
        const ev = usdc.interface.parseLog(log);
        if (ev?.name === "Transfer" && ev.args.from === ethers.ZeroAddress && byAddress[ev.args.to.toLowerCase()]) minted[byAddress[ev.args.to.toLowerCase()]] += ev.args.value;
      }
    }
    const M = (n) => ethers.parseUnits(String(n), 6);
    const expected = { t1: M(-25), t2: M(-40), newbie: M(0), landlord: M(65), mediator: M(0) };
    const rows = [];
    let bad = 0;
    for (const r of ROLES) {
      const have = await usdc.balanceOf(W[r].address);
      const net = have - minted[r];
      const good = net === expected[r];
      if (!good) bad++;
      rows.push(`     ${good ? "ok " : "BAD"} ${r.padEnd(8)} net ${usd(net).padStart(9)} (expected ${usd(expected[r])})`);
    }
    console.log(rows.join("\n"));
    console.log(`     state ${state} (3 = Settled), fundedAmount ${usd(funded)}, USDC held by the lease ${usd(held)}`);
    if (state !== 3 || funded !== 0n || held !== 0n || bad) throw new Error("the chain doesn't match the expected end state");
  });
});

if (progress.lease) console.log(`\nlease: ${APP}/app/?lease=${progress.lease}\netherscan: https://sepolia.etherscan.io/address/${progress.lease}`);
if (b.logs.length) console.log("browser errors:\n" + [...new Set(b.logs)].slice(0, 10).join("\n"));
await b.close();
