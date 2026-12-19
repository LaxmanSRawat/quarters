import { test } from "node:test";
import assert from "node:assert/strict";
import { buildLeaseBundle, checkLeaseFile, parseLeaseFile, detailsProblems, agreementHash, type LeaseDetails } from "../src/lease-file.ts";
import { buildManifest, ManifestError } from "../src/manifest.ts";

const details: LeaseDetails = {
  version: 1,
  property: { street: " 214 Bedford Avenue ", unit: "Apt 3R", city: "Brooklyn, NY 11211" },
  landlord: { name: "Dana Okafor", wallet: "0x6334034E4366D85Aa5A39fdE21C63B177c04133C" },
  tenants: [
    { name: "Maya Chen", wallet: "0x5fa0270F4A7cEd15401e9B9B653503375E9b89C0" },
    { name: "Leo Park", wallet: "0xd1dE78E7360D7fc17FF82b7f9030eaF5D3fBd0F3" },
  ],
  mediator: { name: "Ruth Alvarez", wallet: "0x35BeFf449630EB182250B2A13a06B3Fe58977D5C" },
  startDate: "2027-01-01",
  agreement: { url: "https://app.docusign.com/documents/details/abc", fileName: "lease.pdf" },
};
const base = { chainId: 11155111, lease: "0x7d420d720DD53B7388FEcFa8B7BAcD215Ff2A609", uploader: details.landlord.wallet, createdAt: 1765650000, details };

test("a lease file matches the hash it produced, survives a JSON round trip and keeps the agreement's fingerprint", async () => {
  const pdf = new TextEncoder().encode("%PDF-1.7 signed lease");
  const { file, hash } = await buildLeaseBundle({ ...base, agreementPdf: pdf });
  assert.equal(file.details.property.street, "214 Bedford Avenue");
  assert.equal(file.details.tenants[0].wallet, details.tenants[0].wallet.toLowerCase());
  const back = parseLeaseFile(JSON.stringify(file));
  const check = await checkLeaseFile(back, hash.toUpperCase().replace("0X", "0x"));
  assert.deepEqual(check, { hash, detailsMatch: true, matchesLease: true, hasAgreement: true });
  assert.match(agreementHash(back) ?? "", /^0x[0-9a-f]{64}$/);
});

test("an edited lease file no longer matches the lease", async () => {
  const { file, hash } = await buildLeaseBundle(base);
  const edited = structuredClone(file);
  edited.details.property.unit = "Apt 4R";
  const check = await checkLeaseFile(edited, hash);
  assert.equal(check.detailsMatch, false);
  assert.equal(check.matchesLease, false);
});

test("missing names, wallets and dates are reported in plain words", () => {
  const bad = structuredClone(details);
  bad.tenants[1].name = " ";
  bad.mediator.wallet = "nobody";
  bad.startDate = "";
  assert.deepEqual(detailsProblems(bad), [
    "The mediator needs a wallet address that starts with 0x.",
    "Roommate 2 needs a name.",
    "Add the move-in date.",
  ]);
});

test("lease paths are accepted only in a move-in bundle, and other files aren't JSON", async () => {
  const files = [{ path: "lease/details.json", bytes: "{}" }];
  await assert.rejects(buildManifest({ ...base, kind: "move-out", files }), ManifestError);
  await buildManifest({ ...base, kind: "move-in", files });
  await assert.rejects(buildManifest({ ...base, kind: "move-in", files: [{ path: "kitchen/notes.json", bytes: "{}" }] }), ManifestError);
  assert.throws(() => parseLeaseFile("{\"hello\":1}"), ManifestError);
});
