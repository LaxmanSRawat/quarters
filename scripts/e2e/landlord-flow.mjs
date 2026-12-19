// Click-through test of the landlord, mediator and admin actions (sprint 6 T5) with the
// evidence locker (T6) on the local chain, through the app's dev wallet.
//   npm run node; npm run deploy:local && npm run export:abi
//   npm run locker:dev                                                     # the locker on :8787
//   npm run report:dev                                                     # the AI report stand-in on :8899 (sample responses)
//   cd app && VITE_NETWORK=local npx vite --port 5174 --strictPort --bypass-lock
//   npm run e2e:landlord
import { tmpdir } from "node:os";
import { APP, browser, chain, fakeJpeg, runSteps, sleep } from "./lib.mjs";

const { accounts, forward, rpc } = await chain();
const [OWNER, LANDLORD, T1, T2, , MEDIATOR, NEWBIE] = accounts;
const as = (lease, account) => `${APP}/app/?lease=${lease}&dev-account=${accounts.indexOf(account)}`;
const photos = `${tmpdir()}/quarters-e2e-photos`;
const b = await browser("landlord");

/** Open a lease as someone: a fresh browser, then the locker sign-in if the page asks for it. */
async function open(lease, account) {
  await b.as(as(lease, account));
  // wait for the page to settle: either the locker asks for a sign-in, or the lease file is already loaded
  const end = Date.now() + 15000;
  while (Date.now() < end) {
    const t = await b.text();
    if (t.includes("Sign in to see the lease details")) {
      await b.click("Sign in to see the lease details");
      await b.waitText("The lease file from the locker matches the lease");
      return;
    }
    if (t.includes("matches the lease") || t.includes("isn't on the lease")) return;
    await sleep(300);
  }
}

async function payShare() {
  await b.waitText("Pay $750.00");
  await sleep(800);
  if ((await b.text()).includes("short of your share")) {
    await b.click("Get $750.00 in test USDC");
    const end = Date.now() + 30000;
    while ((await b.text()).includes("short of your share") && Date.now() < end) await sleep(300);
  }
  if (await b.evaluate(`!!document.querySelector(".q-agree input")`)) await b.check(".q-agree input");
  await b.click("Pay $750.00");
}

await runSteps("landlord", async (step) => {
  let lease;
  await step("the landlord creates a lease; the lease file goes to the locker", async () => {
    await b.goto(`${APP}/app/?dev-account=${accounts.indexOf(LANDLORD)}#create`);
    await b.waitText("Create a lease for your roommates");
    const now = (await rpc.getBlock("latest")).timestamp * 1000;
    const day = (n) => new Date(now + n * 86400000).toISOString().slice(0, 10);
    const fields = { street: "Myrtle Avenue", unit: "Apt 4", city: "Brooklyn, NY 11205", landlordName: "Dana Okafor", rent: "1500", deposit: "1500",
      "t0.name": "Priya Nair", "t0.wallet": T1, "t0.share": "750", "t1.name": "Jonah Weiss", "t1.wallet": T2, "t1.share": "750",
      mediatorName: "Ruth Alvarez", mediatorWallet: MEDIATOR, payBy: day(10), startDate: day(14), endDate: day(380) };
    for (const [k, v] of Object.entries(fields)) await b.fill(`[data-k="${k}"]`, v);
    await sleep(300);
    await b.click("Create the lease");
    await b.waitText("1. The lease link", 40000);
    await b.waitText("It is saved in the evidence locker");
    lease = await b.evaluate(`document.querySelector(".q-copyrow code").textContent.match(/0x[0-9a-fA-F]{40}/)[0]`);
  });
  await step("the landlord records two move-in photos", async () => {
    await open(lease, LANDLORD);
    await b.waitText("Landlord actions");
    await b.waitText("No photos recorded yet");
    await b.fill(".q-picker input:not([type=file])", "Kitchen");
    await b.setFiles(".q-picker input[type=file]", [fakeJpeg(photos, "k1.jpg", 1), fakeJpeg(photos, "k2.jpg", 2)]);
    await b.waitText("kitchen/2.jpg");
    await b.click("Record 2 photos on the lease");
    await b.waitText("2 photos recorded so far", 40000);
    await b.shot("01-move-in-photos");
  });
  await step("roommate 1 signs in to the locker, sees the details and photos, agrees and pays", async () => {
    await open(lease, T1);
    await b.waitText("Myrtle Avenue, Apt 4");
    await b.waitText("Move-in photos");
    await payShare();
    await b.waitText("Paid.", 30000);
    await b.shot("02-t1-paid");
  });
  await step("roommate 2 pays; the lease starts", async () => {
    await open(lease, T2);
    await b.waitText("Move-in photos");
    await payShare();
    await b.waitText("Every share paid, the lease started", 30000);
  });
  await step("roommate 2 asks to hand their spot on", async () => {
    await b.click("Hand your spot to someone new");
    await b.fill('[data-k="handover.name"]', "Sam Rivera");
    await b.fill(".q-actform input.q-mono", NEWBIE);
    await b.click("Ask the landlord");
    await b.waitText("Handing your spot to", 30000);
  });
  await step("the landlord approves and files a $50 claim with a photo", async () => {
    await open(lease, LANDLORD);
    await b.waitText("Approve the hand-over");
    await b.click("Approve the hand-over");
    await b.waitText("File the claim", 30000);
    await b.fill(".q-actform input:not(.q-mono):not([type=file])", "Bedroom 2, scuffed door frame");
    await b.fill(".q-actform .q-money input", "50");
    await b.setFiles(".q-actform .q-picker input[type=file]", [fakeJpeg(photos, "door.jpg", 3)]);
    await b.waitText("room/1.jpg");
    await b.click("File the claim");
    await b.waitText("$50.00 claimed so far", 40000);
    await b.click("No more claims");
    await b.waitText("The claim window has closed", 30000);
    await b.shot("03-claim");
  });
  await step("the new roommate pays and takes over, and shows by the name given at the hand-over", async () => {
    await open(lease, NEWBIE);
    await b.waitText("taking over");
    await b.click("Get $750.00 in test USDC");
    await b.waitText("Pay $750.00 and move in");
    await sleep(1500);
    await b.click("Pay $750.00 and move in");
    await b.waitText("took over", 30000);
    // the name roommate 2 gave at the hand-over, read from the locker, not a wallet or "Roommate 2"
    await b.waitText("Sam Rivera took over", 30000);
  });
  await step("the landlord marks move-out and files a $90 deduction for both, with a photo", async () => {
    await open(lease, LANDLORD);
    await b.click("Mark as moved out");
    await b.waitText("File the deduction", 30000);
    await b.fill(".q-actform--wide input:not([type=file]):not([type=checkbox])", "Kitchen, replace cracked drawer front");
    await b.fill(".q-actform--wide .q-money input", "90");
    await b.waitText("pays $45.00");
    await b.fill(".q-actform--wide .q-picker input:not([type=file])", "Kitchen");
    await b.setFiles(".q-actform--wide .q-picker input[type=file]", [fakeJpeg(photos, "drawer.jpg", 4)]);
    await b.waitText("kitchen/1.jpg");
    await b.click("File the deduction");
    await b.waitText("Deduction: Kitchen, replace cracked drawer front", 40000);
    await b.shot("04-deduction");
  });
  await step("the landlord runs the AI damage report and starts a deduction from a finding", async () => {
    await open(lease, LANDLORD);
    await b.waitText("Run the AI report");
    await b.click("Run the AI report");
    await b.waitText("Advisory only", 90000);
    await b.waitText("Damage");
    await b.click("Start a deduction from this");
    await sleep(500);
    const drafted = await b.evaluate(`document.querySelector(".q-actform--wide input:not([type=file]):not([type=checkbox])").value`);
    if (!/kitchen/i.test(drafted)) throw new Error(`the deduction draft wasn't filled from the finding: "${drafted}"`);
    await b.shot("05a-ai-report");
  });
  await step("roommate 1 disputes their $45, with a photo", async () => {
    await open(lease, T1);
    await b.waitText("Coming back to you");
    await b.click("Dispute");
    await b.fill(".q-actform--inline textarea", "The drawer was cracked at move-in; see the kitchen photos.");
    await b.setFiles(".q-actform--inline .q-picker input[type=file]", [fakeJpeg(photos, "mine.jpg", 2)]);
    await b.waitText("room/1.jpg");
    await b.click("Send the dispute");
    await b.waitText("Disputed", 30000);
  });
  await step("the mediator splits it: $20 back, $25 to the landlord", async () => {
    await open(lease, MEDIATOR);
    await b.waitText("Disputes to decide");
    await b.waitText("The drawer was cracked at move-in");
    await b.fill(".q-act--block .q-money input", "20");
    await b.waitText("$25.00");
    await b.click("Split $45.00");
    await b.waitText("The mediator split a dispute", 30000);
    await b.shot("05-mediator");
  });
  await step("the landlord closes deductions and, after the dispute window, collects", async () => {
    await open(lease, LANDLORD);
    await b.click("I'm done itemizing");
    await b.waitText("Deductions closed on", 30000);
    await forward(7.1);
    await open(lease, LANDLORD);
    await b.waitText("Collect $45.00");
    await b.click("Collect $45.00");
    await b.waitText("The landlord collected the deductions", 30000);
  });
  await step("roommate 1 checks every piece of evidence against the chain", async () => {
    await open(lease, T1);
    await b.waitText("Evidence on this lease");
    const count = await b.evaluate(`document.querySelectorAll(".q-evidence > li").length`);
    if (count !== 4) throw new Error(`expected 4 evidence items (move-in, claim, deduction, dispute), found ${count}`);
    for (let i = 0; i < count; i++) {
      await b.evaluate(`[...document.querySelectorAll(".q-evidence > li")][${i}].querySelector("button").click()`);
    }
    const end = Date.now() + 30000;
    let ok = 0;
    while (Date.now() < end && (ok = await b.evaluate(`document.querySelectorAll(".q-evidence .q-ok-line").length`)) < count) await sleep(400);
    if (ok !== count) throw new Error(`only ${ok} of ${count} items checked out:\n${await b.evaluate(`[...document.querySelectorAll(".q-evidence > li")].map((li) => li.innerText.replace(/\\n+/g, " | ")).join("\\n")`)}`);
    await b.shot("06-evidence-checked");
  });
  await step("the factory owner pauses and reopens new leases", async () => {
    await b.as(`${APP}/app/?dev-account=${accounts.indexOf(OWNER)}`);
    await b.waitText("Factory controls");
    await b.click("Pause new leases");
    await b.waitText("Reopen new leases", 30000);
    await b.click("Reopen new leases");
    await b.waitText("Pause new leases", 30000);
  });
});
if (b.logs.length) console.log("browser errors:\n" + [...new Set(b.logs)].slice(0, 10).join("\n"));
await b.close();
