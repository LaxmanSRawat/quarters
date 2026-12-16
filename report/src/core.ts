// The AI damage report (sprint 6 T8): pure logic, no I/O. Plan the rooms from the move-in
// and move-out bundles, build one Claude request per room, check what comes back, and
// write the report files. Advisory only: nothing here files a charge.

import type Anthropic from "@anthropic-ai/sdk";

export const MODEL = "claude-sonnet-5-5"; // chosen in the sprint plan (2026-12-14)
export const MAX_IMAGES = 20; // per request, so the stricter many-image size rule never applies
export const MAX_EDGE = 2576; // px on the long edge
export const FALLBACK_BETA = "server-side-fallback-2026-07-01";

export const SYSTEM_PROMPT = `You compare a rental apartment's move-in and move-out photos, one room at a time, to help a landlord and roommates in New York see what changed. Your findings are advisory: a person decides and files every charge, and a mediator may read your report.

What counts:
- Damage is harm beyond normal use: gouges, holes, burns, broken or missing fixtures, deep stains, cracks.
- Ordinary wear and tear can't be charged under New York law (GOL 7-108): faded paint, light scuffs, small nail holes, worn carpet in walkways, minor marks from furniture. Classify these as "wear".
- Use "unclear" when the photos don't let you tell, such as different lighting, a different angle, a blurry or blocked view.

How to work:
- Compare photos with the same angle name first. A mark visible in the move-in photo was already there: never charge for it.
- Describe each finding so a person can find it: the surface, where in the photo, and its size if you can estimate it.
- Give a cost range in whole US dollars only for damage, for a typical New York repair. When the evidence is weak, prefer the lower end and say why in the basis.
- Never inflate. Report nothing rather than guess.
- List any photo pair you couldn't compare in notComparable, with the reason.
- Keep the summary to one or two sentences.`;

const PHOTO_OR_NULL = { anyOf: [{ type: "string" }, { type: "null" }] };

/** The structured output for one room (structured outputs: no numeric or length constraints). */
export const ROOM_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["room", "summary", "findings", "notComparable"],
  properties: {
    room: { type: "string" },
    summary: { type: "string" },
    findings: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["location", "moveInPhoto", "moveOutPhoto", "kind", "description", "confidence", "suggestedCostUsd", "basis"],
        properties: {
          location: { type: "string" },
          moveInPhoto: PHOTO_OR_NULL,
          moveOutPhoto: PHOTO_OR_NULL,
          kind: { type: "string", enum: ["damage", "wear", "unclear"] },
          description: { type: "string" },
          confidence: { type: "string", enum: ["low", "medium", "high"] },
          suggestedCostUsd: {
            anyOf: [
              { type: "null" },
              { type: "object", additionalProperties: false, required: ["low", "high"], properties: { low: { type: "integer" }, high: { type: "integer" } } },
            ],
          },
          basis: { type: "string" },
        },
      },
    },
    notComparable: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["moveInPhoto", "moveOutPhoto", "reason"],
        properties: { moveInPhoto: PHOTO_OR_NULL, moveOutPhoto: PHOTO_OR_NULL, reason: { type: "string" } },
      },
    },
  },
} as const;

export interface Finding {
  location: string;
  moveInPhoto: string | null;
  moveOutPhoto: string | null;
  kind: "damage" | "wear" | "unclear";
  description: string;
  confidence: "low" | "medium" | "high";
  suggestedCostUsd: { low: number; high: number } | null;
  basis: string;
}

export interface RoomReport {
  room: string;
  summary: string;
  findings: Finding[];
  notComparable: { moveInPhoto: string | null; moveOutPhoto: string | null; reason: string }[];
  notes: string[]; // what the checks changed or dropped, and photos left out
  servedBy: string; // the model that answered (differs when the fallback ran)
}

export interface RoomPlan {
  room: string;
  pairs: { angle: string; moveIn: string | null; moveOut: string | null }[];
  dropped: string[]; // photos over the per-request limit
}

const roomOf = (path: string) => path.split("/")[0];
const angleOf = (path: string) => path.split("/").slice(1).join("/").replace(/\.[a-z0-9]+$/, "");

/** Rooms with move-out photos, their photos paired by angle name; at most `maxImages` images each. */
export function planRooms(moveInPaths: string[], moveOutPaths: string[], maxImages = MAX_IMAGES): RoomPlan[] {
  const rooms = [...new Set(moveOutPaths.map(roomOf))].sort();
  return rooms.map((room) => {
    const ins = moveInPaths.filter((p) => roomOf(p) === room).sort();
    const outs = moveOutPaths.filter((p) => roomOf(p) === room).sort();
    const angles = [...new Set([...ins, ...outs].map(angleOf))].sort();
    let pairs = angles.map((angle) => ({
      angle,
      moveIn: ins.find((p) => angleOf(p) === angle) ?? null,
      moveOut: outs.find((p) => angleOf(p) === angle) ?? null,
    }));
    // Matched pairs first, then the rest, until the image budget runs out.
    pairs = [...pairs.filter((p) => p.moveIn && p.moveOut), ...pairs.filter((p) => !(p.moveIn && p.moveOut))];
    const kept: RoomPlan["pairs"] = [];
    const dropped: string[] = [];
    let used = 0;
    for (const p of pairs) {
      const cost = (p.moveIn ? 1 : 0) + (p.moveOut ? 1 : 0);
      if (used + cost <= maxImages) {
        kept.push(p);
        used += cost;
      } else dropped.push(...[p.moveIn, p.moveOut].filter((x): x is string => !!x));
    }
    return { room, pairs: kept, dropped };
  });
}

/**
 * The key of a photo in a room's image map. Move-in and move-out photos of the same angle
 * usually share a path (bedroom/1.jpg in both bundles), so the key says which bundle it is
 * from; keyed by path alone, the move-out photo replaced the move-in one and the model was
 * shown the same photo twice (found by the live run, 2026-12-16).
 */
export const imageKey = (when: "in" | "out", path: string) => `${when}:${path}`;

export interface ImageInput {
  mediaType: "image/jpeg" | "image/png" | "image/webp";
  base64: string;
}

/** One request per room: each photo labelled with its bundle path, move-in before move-out. `images` is keyed by imageKey. */
export function buildRoomRequest(
  plan: RoomPlan,
  images: Map<string, ImageInput>,
  opts: { fallbacks: boolean; maxTokens?: number; effort?: "low" | "medium" | "high" },
): Anthropic.Beta.MessageCreateParamsNonStreaming {
  const content: Anthropic.Beta.BetaContentBlockParam[] = [
    {
      type: "text",
      text: `Room: ${plan.room}. ${plan.pairs.length} angle${plan.pairs.length === 1 ? "" : "s"}. Each photo below is labelled with its path; use those exact paths in moveInPhoto and moveOutPhoto.`,
    },
  ];
  for (const p of plan.pairs) {
    for (const [when, path] of [["Move-in", p.moveIn], ["Move-out", p.moveOut]] as const) {
      if (!path) {
        content.push({ type: "text", text: `${when} photo for angle "${p.angle}": none.` });
        continue;
      }
      const img = images.get(imageKey(when === "Move-in" ? "in" : "out", path));
      if (!img) throw new Error(`missing image ${path}`);
      content.push({ type: "text", text: `${when} photo: ${path}` });
      content.push({ type: "image", source: { type: "base64", media_type: img.mediaType, data: img.base64 } });
    }
  }
  content.push({ type: "text", text: `Report every change in the ${plan.room} between move-in and move-out.` });
  return {
    model: MODEL,
    max_tokens: opts.maxTokens ?? 16000,
    thinking: { type: "adaptive" },
    system: [{ type: "text", text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
    output_config: {
      format: { type: "json_schema", schema: ROOM_SCHEMA as unknown as Record<string, unknown> },
      ...(opts.effort ? { effort: opts.effort } : {}),
    },
    messages: [{ role: "user", content }],
    ...(opts.fallbacks ? { betas: [FALLBACK_BETA], fallbacks: "default" as const } : {}),
  };
}

const isStr = (v: unknown): v is string => typeof v === "string";
const isPhoto = (v: unknown) => v === null || isStr(v);

/** Read one room's answer: refusals and cut-off output fail; the rest is checked field by field. */
export function parseRoomResponse(plan: RoomPlan, message: Anthropic.Beta.BetaMessage): { ok: true; report: RoomReport } | { ok: false; reason: string } {
  if (message.stop_reason === "refusal") return { ok: false, reason: `The model declined this room${message.stop_details?.category ? ` (${message.stop_details.category})` : ""}.` };
  if (message.stop_reason === "max_tokens") return { ok: false, reason: "The answer was cut off before it finished." };
  const text = message.content.find((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")?.text;
  if (!text) return { ok: false, reason: "The answer had no text." };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, reason: "The answer wasn't valid JSON." };
  }
  const r = raw as Record<string, unknown>;
  if (!isStr(r.summary) || !Array.isArray(r.findings) || !Array.isArray(r.notComparable)) return { ok: false, reason: "The answer didn't match the report's shape." };
  const sent = new Set(plan.pairs.flatMap((p) => [p.moveIn, p.moveOut]).filter(Boolean));
  const notes: string[] = [];
  const findings: Finding[] = [];
  for (const f of r.findings as Record<string, unknown>[]) {
    if (!f || !isStr(f.location) || !isStr(f.description) || !isStr(f.basis) || !["damage", "wear", "unclear"].includes(f.kind as string) || !["low", "medium", "high"].includes(f.confidence as string) || !isPhoto(f.moveInPhoto) || !isPhoto(f.moveOutPhoto)) {
      notes.push("A finding that didn't match the report's shape was left out.");
      continue;
    }
    const finding: Finding = {
      location: f.location,
      moveInPhoto: f.moveInPhoto && sent.has(f.moveInPhoto as string) ? (f.moveInPhoto as string) : null,
      moveOutPhoto: f.moveOutPhoto && sent.has(f.moveOutPhoto as string) ? (f.moveOutPhoto as string) : null,
      kind: f.kind as Finding["kind"],
      description: f.description,
      confidence: f.confidence as Finding["confidence"],
      suggestedCostUsd: null,
      basis: f.basis,
    };
    if ((f.moveInPhoto && !finding.moveInPhoto) || (f.moveOutPhoto && !finding.moveOutPhoto)) notes.push(`"${finding.location}" named a photo that wasn't sent; the reference was removed.`);
    const cost = f.suggestedCostUsd as { low?: unknown; high?: unknown } | null;
    if (finding.kind === "damage" && cost && Number.isInteger(cost.low) && Number.isInteger(cost.high) && (cost.low as number) >= 0) {
      const [low, high] = [cost.low as number, cost.high as number].sort((a, b) => a - b);
      finding.suggestedCostUsd = { low, high };
    } else if (finding.kind !== "damage" && cost) {
      notes.push(`"${finding.location}" is ${finding.kind}, which can't be charged, so its cost was removed.`);
    } else if (finding.kind === "damage") {
      notes.push(`"${finding.location}" is damage without a usable cost range.`);
    }
    findings.push(finding);
  }
  const notComparable = (r.notComparable as Record<string, unknown>[])
    .filter((n) => n && isStr(n.reason) && isPhoto(n.moveInPhoto) && isPhoto(n.moveOutPhoto))
    .map((n) => ({ moveInPhoto: (n.moveInPhoto as string | null) ?? null, moveOutPhoto: (n.moveOutPhoto as string | null) ?? null, reason: n.reason as string }));
  if (plan.dropped.length) notes.push(`${plan.dropped.length} photo${plan.dropped.length === 1 ? " was" : "s were"} over the per-room photo limit and not compared: ${plan.dropped.join(", ")}.`);
  return { ok: true, report: { room: plan.room, summary: r.summary, findings, notComparable, notes, servedBy: message.model } };
}

/** Claude Sonnet 5.5 list prices per million tokens, for the per-report budget (an estimate). */
export const PRICE = { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 };

export function costUsd(usage: { input_tokens?: number | null; output_tokens?: number | null; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null }): number {
  return (
    ((usage.input_tokens ?? 0) * PRICE.input +
      (usage.output_tokens ?? 0) * PRICE.output +
      (usage.cache_read_input_tokens ?? 0) * PRICE.cacheRead +
      (usage.cache_creation_input_tokens ?? 0) * PRICE.cacheWrite) /
    1_000_000
  );
}

export interface ReportMeta {
  lease: string;
  chainId: number;
  moveIn: string; // bundle hashes compared
  moveOut: string;
  model: string;
  generatedAt: string;
  fallbacks: boolean;
  usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number; estimatedUsd: number };
  limits: { maxRooms: number; maxImagesPerRoom: number; maxUsd: number; effort: string };
}

export interface Report {
  quarters: "ai-damage-report";
  version: 1;
  advisory: string;
  meta: ReportMeta;
  rooms: RoomReport[];
  failedRooms: { room: string; reason: string }[];
}

export const ADVISORY =
  "Advisory only. An AI drafted these findings from the photos; a person decides and files every charge, and normal wear and tear can't be charged.";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** A readable, self-contained page for the mediator or anyone without the app. */
export function renderHtml(report: Report): string {
  const usd = (n: number) => `$${n.toLocaleString("en-US")}`;
  const rooms = report.rooms
    .map(
      (r) => `<section><h2>${esc(r.room)}</h2><p>${esc(r.summary)}</p>${
        r.findings.length
          ? `<table><thead><tr><th>Where</th><th>Kind</th><th>What</th><th>Cost</th><th>Confidence</th><th>Why</th></tr></thead><tbody>${r.findings
              .map(
                (f) =>
                  `<tr><td>${esc(f.location)}</td><td>${f.kind}</td><td>${esc(f.description)}</td><td>${f.suggestedCostUsd ? `${usd(f.suggestedCostUsd.low)} to ${usd(f.suggestedCostUsd.high)}` : "—"}</td><td>${f.confidence}</td><td>${esc(f.basis)}</td></tr>`,
              )
              .join("")}</tbody></table>`
          : "<p>No changes found.</p>"
      }${r.notes.length ? `<ul>${r.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>` : ""}</section>`,
    )
    .join("");
  const failed = report.failedRooms.length ? `<section><h2>Rooms not reported</h2><ul>${report.failedRooms.map((f) => `<li>${esc(f.room)}: ${esc(f.reason)}</li>`).join("")}</ul></section>` : "";
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>AI damage report</title><style>body{font:15px/1.5 system-ui,sans-serif;max-width:860px;margin:40px auto;padding:0 20px;color:#1b1b1b}table{width:100%;border-collapse:collapse}td,th{text-align:left;vertical-align:top;padding:6px 8px;border-top:1px solid #ddd}.adv{padding:10px 14px;background:#fdf0dc;border-radius:10px}</style><h1>AI damage report</h1><p class="adv">${esc(report.advisory)}</p><p>Lease ${esc(report.meta.lease)} · ${esc(report.meta.generatedAt)} · ${esc(report.meta.model)}</p>${rooms}${failed}</html>`;
}

export function reportFiles(report: Report): { path: string; bytes: Uint8Array }[] {
  const enc = new TextEncoder();
  return [
    { path: "report/findings.json", bytes: enc.encode(JSON.stringify(report, null, 2)) },
    { path: "report/report.html", bytes: enc.encode(renderHtml(report)) },
  ];
}
