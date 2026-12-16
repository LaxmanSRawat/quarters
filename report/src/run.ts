// Runs one report job: read both bundles from the locker, compare each room with Claude
// (a few rooms at a time), and post the result back. Everything that touches the outside
// world comes in as `deps`, so tests run it with a recorded model response.

import type Anthropic from "@anthropic-ai/sdk";
import { planRooms, buildRoomRequest, parseRoomResponse, reportFiles, ADVISORY, MODEL, type ImageInput, type Report, type RoomReport } from "./core.ts";

export interface Job {
  id: string;
  lease: string;
  chainId: number;
  moveIn: string; // bundle hash of the move-in report
  moveOut: string; // bundle hash of the move-out (or hand-over) photos
}

export interface ManifestLike {
  files: { path: string; type: string }[];
}

export interface Deps {
  getManifest(lease: string, hash: string): Promise<ManifestLike>;
  getFile(lease: string, hash: string, path: string): Promise<Uint8Array>;
  /** Resize to at most MAX_EDGE px on the long edge and drop EXIF (the originals keep theirs). */
  prepareImage(bytes: Uint8Array): Promise<ImageInput>;
  callClaude(params: Anthropic.Beta.MessageCreateParamsNonStreaming): Promise<Anthropic.Beta.BetaMessage>;
  postResult(job: Job, body: ResultBody): Promise<void>;
  fallbacks: boolean;
  concurrency?: number;
  now?: () => Date;
}

export type ResultBody =
  | { status: "done"; files: { path: string; base64: string }[]; summary: { rooms: number; findings: number; damage: number } }
  | { status: "failed"; error: string };

const photos = (m: ManifestLike) => m.files.filter((f) => f.type.startsWith("image/")).map((f) => f.path);
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

export async function runReport(job: Job, deps: Deps): Promise<ResultBody> {
  let result: ResultBody;
  try {
    const [moveIn, moveOut] = await Promise.all([deps.getManifest(job.lease, job.moveIn), deps.getManifest(job.lease, job.moveOut)]);
    const plans = planRooms(photos(moveIn), photos(moveOut));
    if (!plans.length) throw new Error("The move-out bundle has no photos to compare.");
    const rooms: RoomReport[] = [];
    const failedRooms: Report["failedRooms"] = [];
    const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
    let next = 0;
    const worker = async () => {
      while (next < plans.length) {
        const plan = plans[next++];
        try {
          const images = new Map<string, ImageInput>();
          for (const p of plan.pairs) {
            if (p.moveIn) images.set(p.moveIn, await deps.prepareImage(await deps.getFile(job.lease, job.moveIn, p.moveIn)));
            if (p.moveOut) images.set(p.moveOut, await deps.prepareImage(await deps.getFile(job.lease, job.moveOut, p.moveOut)));
          }
          const message = await deps.callClaude(buildRoomRequest(plan, images, { fallbacks: deps.fallbacks }));
          usage.inputTokens += message.usage.input_tokens ?? 0;
          usage.outputTokens += message.usage.output_tokens ?? 0;
          usage.cacheReadTokens += message.usage.cache_read_input_tokens ?? 0;
          const parsed = parseRoomResponse(plan, message);
          if (parsed.ok) rooms.push(parsed.report);
          else failedRooms.push({ room: plan.room, reason: parsed.reason });
        } catch (e) {
          failedRooms.push({ room: plan.room, reason: e instanceof Error ? e.message : "The room couldn't be compared." });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(deps.concurrency ?? 3, plans.length) }, worker));
    if (!rooms.length) throw new Error(`No room could be compared: ${failedRooms.map((f) => `${f.room}: ${f.reason}`).join("; ")}`);
    rooms.sort((a, b) => a.room.localeCompare(b.room));
    const report: Report = {
      quarters: "ai-damage-report",
      version: 1,
      advisory: ADVISORY,
      meta: {
        lease: job.lease,
        chainId: job.chainId,
        moveIn: job.moveIn,
        moveOut: job.moveOut,
        model: MODEL,
        generatedAt: (deps.now?.() ?? new Date()).toISOString(),
        fallbacks: deps.fallbacks,
        usage,
      },
      rooms,
      failedRooms,
    };
    const findings = rooms.flatMap((r) => r.findings);
    result = {
      status: "done",
      files: reportFiles(report).map((f) => ({ path: f.path, base64: b64(f.bytes) })),
      summary: { rooms: rooms.length, findings: findings.length, damage: findings.filter((f) => f.kind === "damage").length },
    };
  } catch (e) {
    result = { status: "failed", error: e instanceof Error ? e.message : "The report couldn't be made." };
  }
  await deps.postResult(job, result);
  return result;
}
