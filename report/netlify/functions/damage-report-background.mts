// The AI damage report as a Netlify background function (sprint 6 T8). The locker Worker
// calls it with the shared secret after checking the caller and the quotas; it answers 202
// at once and has up to 15 minutes to compare the rooms and post the report back.
import { runReport } from "../../src/run.ts";
import { lockerDeps, prepareImage, claudeCaller, timingSafeEqual, isJob } from "../../src/deps.ts";

export default async (req: Request) => {
  const secret = process.env.REPORT_SECRET ?? "";
  if (req.method !== "POST" || !timingSafeEqual(req.headers.get("x-quarters-secret") ?? "", secret)) return new Response(null, { status: 403 });
  const job = await req.json().catch(() => null);
  if (!isJob(job)) return new Response(null, { status: 400 });
  const lockerUrl = process.env.LOCKER_URL ?? "";
  await runReport(job, {
    ...lockerDeps(lockerUrl, secret),
    prepareImage,
    callClaude: claudeCaller(),
    fallbacks: process.env.REPORT_FALLBACKS !== "off",
  });
  return new Response(null, { status: 202 });
};
