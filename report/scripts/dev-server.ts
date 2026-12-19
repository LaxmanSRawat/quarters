// A local stand-in for the Netlify function, for development and the click-through test.
// It answers like a background function (202 at once, then works) and, unless REPORT_LIVE=1,
// replays the sample model response for every room instead of calling Claude, so it costs
// nothing. Settings: PORT (8899), LOCKER_URL (http://127.0.0.1:8787), REPORT_SECRET.
// REPORT_LIVE=1 calls Claude with CLAUDE_API_KEY, from the environment or the project's .env.
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import type Anthropic from "@anthropic-ai/sdk";
import { runReport } from "../src/run.ts";
import { lockerDeps, prepareImage, claudeCaller, timingSafeEqual, isJob, limitsFromEnv } from "../src/deps.ts";

const port = Number(process.env.PORT ?? 8899);
const lockerUrl = process.env.LOCKER_URL ?? "http://127.0.0.1:8787";
// the same secret the local locker uses (locker/.dev.vars, written by npm run locker:dev)
const devVars = (() => {
  try {
    return readFileSync(new URL("../../locker/.dev.vars", import.meta.url), "utf8");
  } catch {
    return "";
  }
})();
const secret = process.env.REPORT_SECRET ?? /^REPORT_SECRET=(.+)$/m.exec(devVars)?.[1] ?? "";
const live = process.env.REPORT_LIVE === "1";
// a live run reads the Claude API key from the project's .env unless the environment has one
if (live && !process.env.CLAUDE_API_KEY) {
  try {
    const key = /^CLAUDE_API_KEY=(.+)$/m.exec(readFileSync(new URL("../../.env", import.meta.url), "utf8"))?.[1]?.trim();
    if (key) process.env.CLAUDE_API_KEY = key;
  } catch {}
}
const sample = readFileSync(new URL("../test/fixtures/kitchen-response.json", import.meta.url), "utf8");

/** The sample response rewritten for whatever room and photos the request carries. */
const replay = async (params: Anthropic.Beta.MessageCreateParamsNonStreaming): Promise<Anthropic.Beta.BetaMessage> => {
  const content = params.messages[0].content as Anthropic.Beta.BetaContentBlockParam[];
  const room = /Room: ([^.]+)\./.exec((content[0] as { text: string }).text)?.[1] ?? "kitchen";
  const paths = content.flatMap((b) => (b.type === "text" ? /^Move-(?:in|out) photo: (.+)$/.exec(b.text)?.[1] ?? [] : []));
  const first = paths[0] ?? null;
  const msg = JSON.parse(sample) as Anthropic.Beta.BetaMessage;
  const block = msg.content.find((b) => b.type === "text") as Anthropic.Beta.BetaTextBlock;
  const body = JSON.parse(block.text);
  body.room = room;
  for (const f of body.findings) {
    f.moveInPhoto = f.moveInPhoto ? first : null;
    f.moveOutPhoto = f.moveOutPhoto ? paths[1] ?? first : null;
  }
  body.notComparable = [];
  block.text = JSON.stringify(body);
  return msg;
};

if (!secret) throw new Error("Set REPORT_SECRET (the same value as the locker's).");
createServer(async (req, res) => {
  if (req.method !== "POST" || !timingSafeEqual(String(req.headers["x-quarters-secret"] ?? ""), secret)) {
    res.writeHead(403).end();
    return;
  }
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const job = JSON.parse(raw || "null");
  if (!isJob(job)) {
    res.writeHead(400).end();
    return;
  }
  res.writeHead(202).end();
  const { edge, ...limits } = limitsFromEnv(process.env);
  const out = await runReport(job, { ...lockerDeps(lockerUrl, secret), prepareImage: (b) => prepareImage(b, edge), callClaude: live ? claudeCaller() : replay, fallbacks: true, concurrency: 1, limits });
  console.log(`report ${job.id} for ${job.lease}: ${out.status}${out.status === "failed" ? ` (${out.error})` : ""}`);
}).listen(port, "127.0.0.1", () => console.log(`report dev server on :${port} (${live ? "LIVE model calls" : "sample responses, no model calls"})`));
