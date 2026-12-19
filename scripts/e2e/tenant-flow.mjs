// Click-through test of the tenant flows (sprint 6 T4) against the local Hardhat chain,
// through the app's dev wallet. Drives headless Chrome over the DevTools protocol, with
// no dependencies beyond the project's own. Landlord steps that have no buttons yet (T5)
// are sent from this script. Screenshots go to .e2e/ (git-ignored).
//
//   npm run node                                   # terminal 1: the local chain
//   npm run deploy:local && npm run export:abi
//   cd app && VITE_NETWORK=local npx vite --port 5174 --strictPort --bypass-lock   # terminal 2
//   npm run e2e:tenant                             # terminal 3
//
// It moves the local chain's clock forward by about 47 days; redeploy before running again.
import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

import { tmpdir } from "node:os";
const PROJECT = process.argv[2] ?? new URL("../../", import.meta.url).pathname.replace(/\/$/, "");
const OUT = `${PROJECT}/.e2e/`;
const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
mkdirSync(OUT, { recursive: true });
const { ethers } = await import(`${PROJECT}/node_modules/ethers/lib.esm/index.js`);
const local = (await import(`${PROJECT}/shared/deployments/local.json`, { with: { type: "json" } })).default;
const escrowAbi = (await import(`${PROJECT}/shared/abi/LeaseEscrow.json`, { with: { type: "json" } })).default;
const APP = "http://localhost:5174";
const rpc = new ethers.JsonRpcProvider("http://127.0.0.1:8545");
const accounts = await rpc.send("eth_accounts", []);
const [, LANDLORD, T1, T2, , MEDIATOR, NEWBIE] = accounts;

// ---------- Chrome ----------
const profile = `${tmpdir()}/quarters-e2e-${process.pid}`;
const chrome = spawn(CHROME, [
  "--headless=new", "--remote-debugging-port=9333", `--user-data-dir=${profile}`, "--window-size=1280,1000", "--no-first-run", "about:blank",
], { stdio: "ignore" });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) {
  await sleep(200);
  try { wsUrl = (await (await fetch("http://127.0.0.1:9333/json/list")).json()).find((t) => t.type === "page")?.webSocketDebuggerUrl; } catch {}
}
const ws = new WebSocket(wsUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let seq = 0;
const pending = new Map();
const logs = [];
ws.addEventListener("message", (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  if (msg.method === "Page.javascriptDialogOpening") send("Page.handleJavaScriptDialog", { accept: true });
  if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") logs.push(msg.params.args.map((a) => a.value ?? a.description).join(" "));
  if (msg.method === "Runtime.exceptionThrown") logs.push(msg.params.exceptionDetails.exception?.description ?? "exception");
});
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++seq;
  pending.set(id, (msg) => (msg.error ? reject(new Error(`${method}: ${msg.error.message}`)) : resolve(msg.result)));
  ws.send(JSON.stringify({ id, method, params }));
});
await send("Page.enable");
await send("Runtime.enable");

const evaluate = async (expr) => {
  const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? "evaluate failed");
  return r.result.value;
};
const goto = async (url) => { await send("Page.navigate", { url }); await sleep(1500); };
const text = () => evaluate("document.body.innerText");
const waitText = async (needle, ms = 20000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if ((await text()).includes(needle)) return; await sleep(300); }
  throw new Error(`timed out waiting for "${needle}"\n--- page ---\n${(await text()).slice(0, 1500)}`);
};
const click = async (label) => {
  const ok = await evaluate(`(() => { const el = [...document.querySelectorAll("button, a, label.q-linkbtn")].find((e) => e.textContent.trim().startsWith(${JSON.stringify(label)}) && !e.disabled); if (!el) return false; el.click(); return true; })()`);
  if (!ok) throw new Error(`no enabled control starting "${label}"\n--- page ---\n${(await text()).slice(0, 1500)}`);
};
// React-controlled inputs: set through the native setter so onChange fires.
const fill = (selector, value) => evaluate(`(() => {
  const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error("no field " + ${JSON.stringify(selector)});
  const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value").set.call(el, ${JSON.stringify(value)});
  el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true }));
})()`);
const shot = async (name) => {
  const { data } = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
  writeFileSync(`${OUT}${name}.png`, Buffer.from(data, "base64"));
};
const as = (lease, account) => `${APP}/app/?lease=${lease}&dev-account=${accounts.indexOf(account)}`;
const forward = async (days) => { await rpc.send("evm_increaseTime", [Math.round(days * 86400)]); await rpc.send("evm_mine", []); };
const landlord = async (lease) => new ethers.Contract(lease, escrowAbi, await rpc.getSigner(LANDLORD));
const steps = [];
const step = async (name, fn) => { await fn(); steps.push(`ok   ${name}`); console.log(`ok   ${name}`); };

async function payShare() {
  await waitText("Pay $750.00");
  await sleep(800);
  if ((await text()).includes("short of your share")) {
    await click("Get $750.00 in test USDC");
    const end = Date.now() + 30000;
    while ((await text()).includes("short of your share") && Date.now() < end) await sleep(300);
  }
  await click("Pay $750.00");
}

async function createLease(street) {
  await goto(`${APP}/app/?dev-account=${accounts.indexOf(LANDLORD)}#create`);
  await waitText("Create a lease for your roommates");
  const fields = { street, unit: "Apt 2", city: "Brooklyn, NY 11211", landlordName: "Dana Okafor", rent: "1500", deposit: "1500",
    "t0.name": "Priya Nair", "t0.wallet": T1, "t0.share": "750", "t1.name": "Jonah Weiss", "t1.wallet": T2, "t1.share": "750",
    mediatorName: "Ruth Alvarez", mediatorWallet: MEDIATOR };
  // the chain may be ahead of this computer's clock after evm_increaseTime: date the lease from chain time
  const chainNow = (await rpc.getBlock("latest")).timestamp * 1000;
  const day = (n) => new Date(chainNow + n * 86400000).toISOString().slice(0, 10);
  Object.assign(fields, { payBy: day(10), startDate: day(14), endDate: day(380) });
  for (const [k, v] of Object.entries(fields)) await fill(`[data-k="${k}"]`, v);
  await sleep(300);
  await click("Create the lease");
  await waitText("1. The lease link", 30000);
  return evaluate(`document.querySelector(".q-copyrow code").textContent.match(/0x[0-9a-fA-F]{40}/)[0]`);
}

try {
  let lease;
  await step("landlord creates a lease in the app", async () => { lease = await createLease("Bergen Street"); await shot("01-created"); });

  await step("roommate 1 pays their share (approve, then fund)", async () => {
    await goto(as(lease, T1)); await payShare(); await waitText("Paid.", 30000); await shot("02-t1-paid");
  });
  await step("roommate 2 pays; the lease starts", async () => {
    await goto(as(lease, T2)); await payShare(); await waitText("Every share paid, the lease started", 30000);
  });
  await step("roommate 2 asks to hand their spot on", async () => {
    await goto(as(lease, T2)); await waitText("Hand your spot to someone new"); await click("Hand your spot to someone new");
    await fill('[data-k="handover.name"]', "Sam Rivera"); await fill(".q-actform input.q-mono", NEWBIE); await click("Ask the landlord"); await waitText("Handing your spot to", 30000); await shot("03-swap-requested");
  });
  await step("(landlord, by script) approves and files a $50 claim", async () => {
    const l = await landlord(lease);
    await (await l.approveSwap(1)).wait();
    await (await l.fileSwapClaim(1, 50_000_000n, "Scuffed door frame", ethers.id("hand-over photos"), "")).wait();
  });
  await step("roommate 2 disputes $20 of the claim", async () => {
    await goto(as(lease, T2)); await waitText("Dispute the claim"); await click("Dispute the claim");
    await fill(".q-actform .q-money input", "20"); await fill(".q-actform textarea", "The scuff was there at move-in."); await click("Dispute $20");
    await waitText("You disputed $20.00", 30000); await shot("04-claim-disputed");
  });
  await step("the new roommate gets test USDC and takes over after 3 days", async () => {
    await forward(3.1);
    await goto(as(lease, NEWBIE)); await waitText("taking over"); await click("Get $750.00 in test USDC"); await waitText("Pay $750.00 and move in");
    await sleep(1500); await click("Pay $750.00 and move in"); await waitText("took over", 30000); await shot("05-swap-complete");
  });
  await step("(landlord, by script) moves out and files an $80 deduction for both", async () => {
    const l = await landlord(lease);
    await (await l.vacate()).wait();
    await (await l.fileDeduction(80_000_000n, 0b11, "Kitchen, replace cracked drawer front", ethers.id("move-out photos"), "")).wait();
  });
  await step("roommate 1 sees the itemized statement and disputes their $40", async () => {
    await goto(as(lease, T1)); await waitText("Coming back to you"); await click("Dispute");
    await fill(".q-actform--inline textarea", "The drawer was cracked when we moved in."); await click("Send the dispute");
    await waitText("Disputed", 30000); await shot("06-deduction-disputed");
  });
  await step("after 14 days roommate 1 takes back the rest", async () => {
    await forward(14.1);
    await goto(as(lease, T1)); await waitText("Take back $710.00"); await click("Take back $710.00"); await waitText("took back their share", 30000);
  });
  await step("after 30 days undecided, roommate 1 returns the dispute to themselves", async () => {
    await forward(30.1);
    await goto(as(lease, T1)); await waitText("Return $40.00 to you"); await click("Return $40.00 to you"); await waitText("Returned", 30000); await shot("07-dispute-returned");
  });

  let second;
  await step("a second lease: roommate 1 pays, the landlord calls it off", async () => {
    second = await createLease("Union Street");
    await goto(as(second, T1)); await payShare(); await waitText("Paid.", 30000);
    await goto(as(second, LANDLORD)); await waitText("Call off this lease"); await click("Call off this lease"); await waitText("This lease was called off", 30000);
  });
  await step("roommate 1 takes their $750 back", async () => {
    await goto(as(second, T1)); await waitText("Take back $750.00"); await click("Take back $750.00");
    await waitText("took their share back", 30000); await shot("08-refunded");
  });
  await step("the landlord starts a new lease from it, prefilled", async () => {
    await goto(as(second, LANDLORD)); await waitText("Start a new lease with these details"); await click("Start a new lease with these details");
    await waitText("Create a lease for your roommates");
    const street = await evaluate(`document.querySelector('[data-k="street"]').value`);
    const share = await evaluate(`document.querySelector('[data-k="t1.share"]').value`);
    if (street !== "Union Street" || share !== "750.00") throw new Error(`prefill: street=${street} share=${share}`);
    await shot("09-prefilled");
  });
  console.log(`\nALL ${steps.length} STEPS PASSED`);
} catch (e) {
  console.log(`\nFAILED after ${steps.length} steps: ${e.message}`);
  await shot("failure").catch(() => {});
  process.exitCode = 1;
} finally {
  if (logs.length) console.log("browser errors:\n" + [...new Set(logs)].slice(0, 10).join("\n"));
  ws.close();
  chrome.kill();
  await sleep(500);
  rmSync(profile, { recursive: true, force: true });
}
