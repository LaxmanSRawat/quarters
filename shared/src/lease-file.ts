// The lease file: what the chain doesn't hold. The street address, everyone's names and
// the signed agreement are personal, so they stay off the public chain. They travel as
// `lease/details.json` (and `lease/agreement.pdf`) inside the move-in bundle, so the
// move-in report hash recorded on the lease commits to them: anyone can check that the
// details they were sent are the ones the landlord signed for.

import { canonicalJson } from "./canonical.ts";
import { sha256Hex } from "./hash.ts";
import { buildManifest, manifestHash, ManifestError, type Manifest } from "./manifest.ts";

export const LEASE_DETAILS_VERSION = 1;

export interface Person {
  name: string;
  wallet: string; // 0x address, lowercase in the file
}

export interface LeaseDetails {
  version: typeof LEASE_DETAILS_VERSION;
  property: { street: string; unit: string; city: string };
  landlord: Person;
  tenants: Person[]; // the lease's slots, in order
  mediator: Person;
  startDate: string; // YYYY-MM-DD, move-in day
  agreement: { url: string; fileName: string }; // empty strings when not given
}

/** What a landlord sends each roommate: the manifest the chain's hash covers, and the details. */
export interface LeaseFile {
  quarters: "lease-file";
  version: 1;
  manifest: Manifest;
  details: LeaseDetails;
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Every problem with the details, in plain words; empty when they're fine. */
export function detailsProblems(d: LeaseDetails): string[] {
  const out: string[] = [];
  if (!d.property.street.trim()) out.push("Add the street address.");
  if (!d.property.city.trim()) out.push("Add the city.");
  const people: [string, Person][] = [["The landlord", d.landlord], ["The mediator", d.mediator], ...d.tenants.map((t, i) => [`Roommate ${i + 1}`, t] as [string, Person])];
  for (const [who, p] of people) {
    if (!p.name.trim()) out.push(`${who} needs a name.`);
    if (!ADDRESS.test(p.wallet)) out.push(`${who} needs a wallet address that starts with 0x.`);
  }
  if (!DATE.test(d.startDate)) out.push("Add the move-in date.");
  if (d.agreement.url && !/^(https:\/\/|\/)/.test(d.agreement.url.trim())) out.push("The agreement link must start with https://.");
  return out;
}

/** The details with names trimmed and wallets lowercased: the exact form that gets hashed. */
export function normalizeDetails(d: LeaseDetails): LeaseDetails {
  const person = (p: Person): Person => ({ name: p.name.trim(), wallet: p.wallet.toLowerCase() });
  return {
    version: LEASE_DETAILS_VERSION,
    property: { street: d.property.street.trim(), unit: d.property.unit.trim(), city: d.property.city.trim() },
    landlord: person(d.landlord),
    tenants: d.tenants.map(person),
    mediator: person(d.mediator),
    startDate: d.startDate,
    agreement: { url: d.agreement.url.trim(), fileName: d.agreement.fileName.trim() },
  };
}

export function detailsBytes(d: LeaseDetails): Uint8Array {
  return new TextEncoder().encode(canonicalJson(normalizeDetails(d)));
}

/** The move-in bundle that holds the lease file, and the hash that goes on the lease. */
export async function buildLeaseBundle(input: {
  chainId: number;
  lease: string;
  uploader: string;
  createdAt: number;
  details: LeaseDetails;
  agreementPdf?: Uint8Array;
}): Promise<{ file: LeaseFile; hash: `0x${string}` }> {
  const problems = detailsProblems(input.details);
  if (problems.length) throw new ManifestError(problems[0]);
  const details = normalizeDetails(input.details);
  const files = [{ path: "lease/details.json", bytes: detailsBytes(details) }];
  if (input.agreementPdf) files.push({ path: "lease/agreement.pdf", bytes: input.agreementPdf });
  const manifest = await buildManifest({ ...input, kind: "move-in", files });
  return { file: { quarters: "lease-file", version: 1, manifest, details }, hash: await manifestHash(manifest) };
}

export interface LeaseFileCheck {
  hash: `0x${string}`; // the manifest hash: compare with the lease's move-in report hash
  detailsMatch: boolean; // the details are the ones the manifest lists
  matchesLease: boolean | null; // null when no recorded hash was given
  hasAgreement: boolean; // the manifest lists a signed agreement PDF
}

/** Read a lease file someone sent and check it against the hash recorded on the lease. */
export async function checkLeaseFile(file: LeaseFile, recordedHash?: string): Promise<LeaseFileCheck> {
  if (file?.quarters !== "lease-file" || !file.manifest || !file.details) throw new ManifestError("This isn't a Quarters lease file.");
  const hash = await manifestHash(file.manifest);
  const listed = file.manifest.files.find((f) => f.path === "lease/details.json");
  const detailsMatch = !!listed && listed.sha256 === (await sha256Hex(detailsBytes(file.details)));
  return {
    hash,
    detailsMatch,
    matchesLease: recordedHash ? detailsMatch && hash === recordedHash.toLowerCase() : null,
    hasAgreement: file.manifest.files.some((f) => f.path === "lease/agreement.pdf"),
  };
}

/** Parse the text of a downloaded lease file. */
export function parseLeaseFile(text: string): LeaseFile {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ManifestError("This file isn't a Quarters lease file.");
  }
  const f = value as LeaseFile;
  if (f?.quarters !== "lease-file" || f.version !== 1 || !f.manifest || !f.details) throw new ManifestError("This file isn't a Quarters lease file.");
  return f;
}

/** The agreement PDF's fingerprint as the manifest records it, if there is one. */
export function agreementHash(file: LeaseFile): `0x${string}` | null {
  return file.manifest.files.find((f) => f.path === "lease/agreement.pdf")?.sha256 ?? null;
}
