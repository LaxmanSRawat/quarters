// The new roommate's name at a hand-over. The contract's requestSwap takes only the incoming
// wallet and the price, and names stay off the public chain (sprint 6 decision, 2026-12-14),
// so the departing roommate puts the name in a small file inside a `swap` bundle in the
// evidence locker. Readers trust it only when its uploader is the roommate whose on-chain
// SwapRequested names that incoming wallet, so nobody else can rename someone.

import { canonicalJson } from "./canonical.ts";

export const HANDOVER_PATH = "handover/new-roommate.json";
export const MAX_NAME_LENGTH = 80;

export interface HandoverDetails {
  version: 1;
  lease: string; // lowercase 0x address
  slot: number; // the departing roommate's slot
  incoming: string; // lowercase 0x address
  name: string;
}

const ADDRESS = /^0x[0-9a-f]{40}$/;

/** What's wrong with a new roommate's name, in plain words; null if it's fine. */
export function handoverNameProblem(name: string): string | null {
  const n = name.trim();
  if (!n) return "Add the new roommate's name.";
  if (n.length > MAX_NAME_LENGTH) return `Keep the name under ${MAX_NAME_LENGTH} characters.`;
  return null;
}

/** The file's exact bytes: canonical JSON, addresses lowercased, the name trimmed. */
export function handoverBytes(d: { lease: string; slot: number; incoming: string; name: string }): Uint8Array {
  const problem = handoverNameProblem(d.name);
  if (problem) throw new Error(problem);
  const out: HandoverDetails = { version: 1, lease: d.lease.toLowerCase(), slot: d.slot, incoming: d.incoming.toLowerCase(), name: d.name.trim() };
  if (!ADDRESS.test(out.lease) || !ADDRESS.test(out.incoming) || !Number.isSafeInteger(out.slot) || out.slot < 0) throw new Error("The hand-over details aren't valid.");
  return new TextEncoder().encode(canonicalJson(out));
}

/** The file read back, or null if it isn't a well-formed hand-over file. */
export function parseHandover(bytes: Uint8Array): HandoverDetails | null {
  try {
    const d = JSON.parse(new TextDecoder().decode(bytes)) as HandoverDetails;
    if (d?.version !== 1 || typeof d.name !== "string" || handoverNameProblem(d.name)) return null;
    if (typeof d.lease !== "string" || typeof d.incoming !== "string" || !ADDRESS.test(d.lease) || !ADDRESS.test(d.incoming)) return null;
    if (!Number.isSafeInteger(d.slot) || d.slot < 0) return null;
    return { version: 1, lease: d.lease, slot: d.slot, incoming: d.incoming, name: d.name.trim() };
  } catch {
    return null;
  }
}
