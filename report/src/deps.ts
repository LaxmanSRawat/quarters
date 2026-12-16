// The real dependencies for runReport: the locker over HTTP with the server secret, jimp
// for resizing (pure JavaScript, so a deploy from any machine runs on Netlify's Linux),
// and the Anthropic SDK. On Netlify, AI Gateway supplies the credentials to `new Anthropic()`.

import Anthropic from "@anthropic-ai/sdk";
import { Jimp } from "jimp";
import { MAX_EDGE, type ImageInput } from "./core.ts";
import type { Deps, Job, ResultBody, ManifestLike } from "./run.ts";

export function lockerDeps(lockerUrl: string, secret: string) {
  const headers = { "x-quarters-secret": secret };
  const get = async (path: string) => {
    const res = await fetch(`${lockerUrl}${path}`, { headers, cache: "no-store" });
    if (!res.ok) throw new Error(`The locker answered ${res.status} for ${path}.`);
    return res;
  };
  return {
    getManifest: async (lease: string, hash: string) => (await (await get(`/leases/${lease}/bundles/${hash}/manifest`)).json()) as ManifestLike,
    getFile: async (lease: string, hash: string, path: string) =>
      new Uint8Array(await (await get(`/leases/${lease}/bundles/${hash}/files/${path.split("/").map(encodeURIComponent).join("/")}`)).arrayBuffer()),
    postResult: async (job: Job, body: ResultBody) => {
      const res = await fetch(`${lockerUrl}/leases/${job.lease}/reports/${job.id}/result`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(`The locker refused the result (${res.status}).`);
    },
  };
}

/** At most `edge` px on the long edge (MAX_EDGE by default), re-encoded as JPEG, which drops EXIF. */
export async function prepareImage(bytes: Uint8Array, edge = MAX_EDGE): Promise<ImageInput> {
  const img = await Jimp.read(Buffer.from(bytes));
  if (img.width > edge || img.height > edge) img.scaleToFit({ w: edge, h: edge });
  const out = await img.getBuffer("image/jpeg", { quality: 85 });
  return { mediaType: "image/jpeg", base64: Buffer.from(out).toString("base64") };
}

/** One room's request. If the gateway refuses the fallback beta, retry once without it. */
export function claudeCaller(client = new Anthropic()): Deps["callClaude"] {
  return async (params) => {
    try {
      return await client.beta.messages.create(params);
    } catch (e) {
      if (e instanceof Anthropic.BadRequestError && "fallbacks" in params) {
        console.warn("fallbacks refused, retrying without them:", e.message);
        const { betas: _b, fallbacks: _f, ...rest } = params as typeof params & { fallbacks?: unknown };
        return await client.beta.messages.create(rest);
      }
      throw e;
    }
  };
}

export function timingSafeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function isJob(v: unknown): v is Job {
  const j = v as Job;
  return !!j && /^[a-z0-9-]{8,64}$/.test(j.id) && /^0x[0-9a-f]{40}$/.test(j.lease) && Number.isSafeInteger(j.chainId) && /^0x[0-9a-f]{64}$/.test(j.moveIn) && /^0x[0-9a-f]{64}$/.test(j.moveOut);
}

/** The guardrails from the environment, with the tight defaults chosen for the Free plan's 300 credits. */
export function limitsFromEnv(env: Record<string, string | undefined>) {
  const num = (v: string | undefined, d: number) => (v && Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
  const e = env.REPORT_EFFORT;
  const effort: "low" | "medium" | "high" = e === "low" || e === "high" ? e : "medium";
  return {
    maxRooms: num(env.REPORT_MAX_ROOMS, 4),
    maxImagesPerRoom: num(env.REPORT_MAX_IMAGES, 12),
    maxUsd: num(env.REPORT_MAX_USD, 0.5),
    maxTokens: num(env.REPORT_MAX_TOKENS, 8000),
    effort,
    edge: num(env.REPORT_MAX_EDGE, 1568),
  };
}
