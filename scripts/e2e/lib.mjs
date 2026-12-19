// A small headless-Chrome driver over the DevTools protocol for the click-through tests,
// plus the local chain helpers they share. No dependencies beyond the project's own.
import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";

export { sleep };
export const PROJECT = new URL("../../", import.meta.url).pathname.replace(/\/$/, "");
export const APP = "http://localhost:5174";
const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

export async function chain() {
  const { ethers } = await import(`${PROJECT}/node_modules/ethers/lib.esm/index.js`);
  const local = (await import(`${PROJECT}/shared/deployments/local.json`, { with: { type: "json" } })).default;
  const escrowAbi = (await import(`${PROJECT}/shared/abi/LeaseEscrow.json`, { with: { type: "json" } })).default;
  const rpc = new ethers.JsonRpcProvider("http://127.0.0.1:8545", 31337, { staticNetwork: true, cacheTimeout: -1 });
  const accounts = await rpc.send("eth_accounts", []);
  const forward = async (days) => { await rpc.send("evm_increaseTime", [Math.round(days * 86400)]); await rpc.send("evm_mine", []); };
  const lease = async (address, account) => new ethers.Contract(address, escrowAbi, await rpc.getSigner(account));
  return { ethers, local, rpc, accounts, forward, lease };
}

export async function browser(name) {
  const OUT = `${PROJECT}/.e2e/${name}/`;
  mkdirSync(OUT, { recursive: true });
  const profile = `${tmpdir()}/quarters-e2e-${process.pid}`;
  const proc = spawn(CHROME, ["--headless=new", "--remote-debugging-port=9334", `--user-data-dir=${profile}`, "--window-size=1280,1000", "--no-first-run", "about:blank"], { stdio: "ignore" });
  let wsUrl;
  for (let i = 0; i < 50 && !wsUrl; i++) {
    await sleep(200);
    try { wsUrl = (await (await fetch("http://127.0.0.1:9334/json/list")).json()).find((t) => t.type === "page")?.webSocketDebuggerUrl; } catch {}
  }
  const ws = new WebSocket(wsUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  let seq = 0;
  const pending = new Map();
  const logs = [];
  const listeners = [];
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, (msg) => (msg.error ? reject(new Error(`${method}: ${msg.error.message}`)) : resolve(msg.result)));
    ws.send(JSON.stringify({ id, method, params }));
  });
  ws.addEventListener("message", (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    if (msg.method === "Page.javascriptDialogOpening") send("Page.handleJavaScriptDialog", { accept: true });
    if (msg.method === "Runtime.exceptionThrown") logs.push(msg.params.exceptionDetails.exception?.description ?? "exception");
    for (const fn of listeners) fn(msg);
  });
  await send("Page.enable");
  await send("Runtime.enable");
  await send("DOM.enable");
  const evaluate = async (expr) => {
    const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? "evaluate failed");
    return r.result.value;
  };
  const text = () => evaluate("document.body.innerText");
  const b = {
    /** Raw DevTools access, for the live run's injected wallet. */
    send,
    on(fn) { listeners.push(fn); },
    evaluate,
    text,
    logs,
    async goto(url) { await send("Page.navigate", { url }); await sleep(1500); },
    /** Each person uses their own browser: forget the last one's saved lease files and locker tokens. */
    async as(url) {
      await evaluate("localStorage.clear(); sessionStorage.clear();").catch(() => {});
      await send("Page.navigate", { url });
      await sleep(1500);
    },
    async waitText(needle, ms = 30000) {
      const end = Date.now() + ms;
      while (Date.now() < end) { if ((await text()).includes(needle)) return; await sleep(300); }
      throw new Error(`timed out waiting for "${needle}"\n--- page ---\n${(await text()).slice(0, 2500)}`);
    },
    async click(label) {
      const ok = await evaluate(`(() => { const el = [...document.querySelectorAll("button, a, label.q-linkbtn")].find((e) => e.textContent.trim().startsWith(${JSON.stringify(label)}) && !e.disabled); if (!el) return false; el.click(); return true; })()`);
      if (!ok) throw new Error(`no enabled control starting "${label}"\n--- page ---\n${(await text()).slice(0, 2500)}`);
    },
    fill(selector, value) {
      return evaluate(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error("no field " + ${JSON.stringify(selector)});
        const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, "value").set.call(el, ${JSON.stringify(value)});
        el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true }));
      })()`);
    },
    async check(selector) { await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`); },
    async setFiles(selector, files) {
      const { root } = await send("DOM.getDocument", { depth: -1 });
      const { nodeId } = await send("DOM.querySelector", { nodeId: root.nodeId, selector });
      if (!nodeId) throw new Error(`no file input ${selector}`);
      await send("DOM.setFileInputFiles", { nodeId, files });
    },
    async shot(file) {
      const { data } = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
      writeFileSync(`${OUT}${file}.png`, Buffer.from(data, "base64"));
    },
    async close() {
      ws.close();
      proc.kill();
      await sleep(500);
      rmSync(profile, { recursive: true, force: true });
    },
  };
  return b;
}

/** A small real JPEG for upload tests (scripts/e2e/fixtures/room-1..4.jpg). */
export function fakeJpeg(_dir, _name, seed) {
  return `${PROJECT}/scripts/e2e/fixtures/room-${((seed - 1) % 4) + 1}.jpg`;
}

export async function runSteps(name, fn) {
  const steps = [];
  const step = async (label, body) => { await body(); steps.push(label); console.log(`ok   ${label}`); };
  try {
    await fn(step);
    console.log(`\nALL ${steps.length} STEPS PASSED`);
  } catch (e) {
    console.log(`\nFAILED after ${steps.length} steps: ${e.message}`);
    process.exitCode = 1;
  }
}
