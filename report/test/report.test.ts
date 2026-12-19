import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type Anthropic from "@anthropic-ai/sdk";
import { planRooms, buildRoomRequest, parseRoomResponse, imageKey, MAX_IMAGES, MODEL, FALLBACK_BETA, SYSTEM_PROMPT, type Report } from "../src/core.ts";
import { runReport, type Deps, type ResultBody } from "../src/run.ts";

const sample = JSON.parse(readFileSync(new URL("./fixtures/kitchen-response.json", import.meta.url), "utf8")) as Anthropic.Beta.BetaMessage;
const kitchen = { room: "kitchen", pairs: [{ angle: "1", moveIn: "kitchen/1.jpg", moveOut: "kitchen/1.jpg" }, { angle: "2", moveIn: "kitchen/2.jpg", moveOut: "kitchen/2.jpg" }, { angle: "3", moveIn: null, moveOut: "kitchen/3.jpg" }], dropped: [] };

test("rooms come from the move-out photos, paired by angle, matched pairs first, at most 20 images", () => {
  const plans = planRooms(["kitchen/1.jpg", "kitchen/2.jpg", "hall/1.jpg"], ["kitchen/1.jpg", "kitchen/3.jpg", "bath/1.jpg"]);
  assert.deepEqual(plans.map((p) => p.room), ["bath", "kitchen"]);
  const k = plans.find((p) => p.room === "kitchen")!;
  assert.deepEqual(k.pairs[0], { angle: "1", moveIn: "kitchen/1.jpg", moveOut: "kitchen/1.jpg" });
  assert.equal(k.pairs.length, 3);
  const many = Array.from({ length: 15 }, (_, i) => `living/${i + 1}.jpg`);
  const big = planRooms(many, many)[0];
  assert.equal(big.pairs.length, MAX_IMAGES / 2);
  assert.equal(big.dropped.length, 10);
});

test("each room is one request: the model, adaptive thinking, a cached system prompt, structured output, labelled images and the fallback", () => {
  const images = new Map(
    [["in", "kitchen/1.jpg"], ["in", "kitchen/2.jpg"], ["out", "kitchen/1.jpg"], ["out", "kitchen/2.jpg"], ["out", "kitchen/3.jpg"]].map(([w, p]) => [imageKey(w as "in" | "out", p), { mediaType: "image/jpeg" as const, base64: "AAAA" }]),
  );
  const req = buildRoomRequest(kitchen, images, { fallbacks: true }) as Anthropic.Beta.MessageCreateParamsNonStreaming & { fallbacks?: string };
  assert.equal(req.model, MODEL);
  assert.deepEqual(req.thinking, { type: "adaptive" });
  assert.deepEqual(req.betas, [FALLBACK_BETA]);
  assert.equal(req.fallbacks, "default");
  const system = req.system as Anthropic.Beta.BetaTextBlockParam[];
  assert.equal(system[0].text, SYSTEM_PROMPT);
  assert.deepEqual(system[0].cache_control, { type: "ephemeral" });
  assert.equal(req.output_config?.format?.type, "json_schema");
  const content = req.messages[0].content as Anthropic.Beta.BetaContentBlockParam[];
  assert.equal(content.filter((b) => b.type === "image").length, 5);
  assert.ok(content.some((b) => b.type === "text" && b.text === "Move-in photo: kitchen/1.jpg"));
  const plain = buildRoomRequest(kitchen, images, { fallbacks: false }) as { betas?: unknown; fallbacks?: unknown };
  assert.equal(plain.betas, undefined);
  assert.equal(plain.fallbacks, undefined);
});

test("the answer is checked: wear loses its cost, unknown photos are dropped, refusals and cut-offs fail", () => {
  const parsed = parseRoomResponse(kitchen, sample);
  assert.ok(parsed.ok);
  const r = parsed.report;
  assert.equal(r.findings.length, 3);
  assert.deepEqual(r.findings[0].suggestedCostUsd, { low: 60, high: 110 });
  assert.equal(r.findings[1].kind, "wear");
  assert.equal(r.findings[1].suggestedCostUsd, null);
  assert.ok(r.notes.some((n) => n.includes("can't be charged")));
  const tampered = structuredClone(sample);
  const body = JSON.parse((tampered.content[1] as Anthropic.Beta.BetaTextBlock).text);
  body.findings[0].moveOutPhoto = "bedroom/9.jpg";
  body.findings[0].suggestedCostUsd = { low: 110, high: 60 };
  (tampered.content[1] as Anthropic.Beta.BetaTextBlock).text = JSON.stringify(body);
  const t = parseRoomResponse(kitchen, tampered);
  assert.ok(t.ok);
  assert.equal(t.report.findings[0].moveOutPhoto, null);
  assert.deepEqual(t.report.findings[0].suggestedCostUsd, { low: 60, high: 110 });
  assert.deepEqual(parseRoomResponse(kitchen, { ...sample, stop_reason: "refusal", stop_details: { type: "refusal", category: "general_harms", explanation: null } } as never), { ok: false, reason: "The model declined this room (general_harms)." });
  assert.equal(parseRoomResponse(kitchen, { ...sample, stop_reason: "max_tokens" }).ok, false);
});

function deps(over: Partial<Deps> = {}): Deps & { posted: ResultBody[]; calls: number } {
  const posted: ResultBody[] = [];
  const d = {
    posted,
    calls: 0,
    fallbacks: true,
    getManifest: async (_l: string, hash: string) => ({
      files: (hash === "in" ? ["lease/details.json", "kitchen/1.jpg", "kitchen/2.jpg"] : ["kitchen/1.jpg", "kitchen/2.jpg", "kitchen/3.jpg"]).map((path) => ({ path, type: path.endsWith(".json") ? "application/json" : "image/jpeg" })),
    }),
    getFile: async () => new Uint8Array([0xff, 0xd8, 0xff]),
    prepareImage: async () => ({ mediaType: "image/jpeg" as const, base64: "AAAA" }),
    callClaude: async () => {
      d.calls++;
      return sample;
    },
    postResult: async (_j: unknown, body: ResultBody) => {
      posted.push(body);
    },
    now: () => new Date("2026-12-15T12:00:00Z"),
    ...over,
  };
  return d;
}

test("a job compares each room, writes findings.json and report.html, and posts them back", async () => {
  const d = deps();
  const out = await runReport({ id: "j1", lease: "0xabc", chainId: 31337, moveIn: "in", moveOut: "out" }, d);
  assert.equal(d.calls, 1);
  assert.equal(out.status, "done");
  if (out.status !== "done") return;
  assert.deepEqual(out.files.map((f) => f.path), ["report/findings.json", "report/report.html"]);
  const report = JSON.parse(Buffer.from(out.files[0].base64, "base64").toString()) as Report;
  assert.equal(report.rooms[0].room, "kitchen");
  assert.match(report.advisory, /Advisory only/);
  assert.deepEqual(out.summary, { rooms: 1, findings: 3, damage: 1 });
  assert.deepEqual(d.posted, [out]);
  assert.match(Buffer.from(out.files[1].base64, "base64").toString(), /<h2>kitchen<\/h2>/);
});

test("a move-in and a move-out photo with the same path are both sent, each from its own bundle", async () => {
  // both bundles name the photo bedroom/1.jpg; the request must carry the move-in bytes, then the move-out bytes
  let sent: Anthropic.Beta.MessageCreateParamsNonStreaming | undefined;
  const d = deps({
    getManifest: async () => ({ files: [{ path: "bedroom/1.jpg", type: "image/jpeg" }] }),
    getFile: async (_l: string, hash: string) => new TextEncoder().encode(hash),
    prepareImage: async (bytes: Uint8Array) => ({ mediaType: "image/jpeg" as const, base64: Buffer.from(bytes).toString("base64") }),
    callClaude: async (params: Anthropic.Beta.MessageCreateParamsNonStreaming) => {
      sent = params;
      return sample;
    },
  });
  await runReport({ id: "j5", lease: "0xabc", chainId: 31337, moveIn: "in-bundle", moveOut: "out-bundle" }, d);
  const content = sent!.messages[0].content as Anthropic.Beta.BetaContentBlockParam[];
  const images = content.filter((b): b is Anthropic.Beta.BetaImageBlockParam => b.type === "image").map((b) => Buffer.from((b.source as { data: string }).data, "base64").toString());
  assert.deepEqual(images, ["in-bundle", "out-bundle"]);
});

test("a job fails cleanly, and says why, when every room fails", async () => {
  const d = deps({ callClaude: async () => ({ ...sample, stop_reason: "refusal", stop_details: null }) as never });
  const out = await runReport({ id: "j2", lease: "0xabc", chainId: 31337, moveIn: "in", moveOut: "out" }, d);
  assert.equal(out.status, "failed");
  assert.match(out.status === "failed" ? out.error : "", /declined/);
  assert.equal(d.posted.length, 1);
});

test("guardrails: rooms over the limit and rooms that could break the budget are skipped, with the reason", async () => {
  const many = deps({
    getManifest: async (_l: string, hash: string) => ({
      files: (hash === "in" ? ["a/1.jpg", "b/1.jpg", "c/1.jpg"] : ["a/1.jpg", "b/1.jpg", "c/1.jpg"]).map((path) => ({ path, type: "image/jpeg" })),
    }),
    limits: { maxRooms: 2, maxUsd: 0.2, maxTokens: 8000, effort: "medium" },
  });
  const out = await runReport({ id: "j3", lease: "0xabc", chainId: 31337, moveIn: "in", moveOut: "out" }, many);
  assert.equal(out.status, "done");
  if (out.status !== "done") return;
  const report = JSON.parse(Buffer.from(out.files[0].base64, "base64").toString()) as Report;
  assert.ok(report.failedRooms.some((f) => f.room === "c" && /2-room limit/.test(f.reason)));
  assert.ok(report.meta.usage.estimatedUsd > 0);
  assert.equal(report.meta.limits.effort, "medium");
  // a tiny budget skips every room before spending anything
  const broke = deps({ limits: { maxUsd: 0.001 } });
  const none = await runReport({ id: "j4", lease: "0xabc", chainId: 31337, moveIn: "in", moveOut: "out" }, broke);
  assert.equal(broke.calls, 0);
  assert.equal(none.status, "failed");
});
