import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { buildManifest, manifestBytes, manifestHash, verifyBundle, ManifestError } from "../src/manifest.ts";
import { sha256Hex } from "../src/hash.ts";

const lease = "0x7d420d720DD53B7388FEcFa8B7BAcD215Ff2A609";
const uploader = "0x5fa0270F4A7cEd15401e9B9B653503375E9b89C0";
const photo = (n: number) => new Uint8Array(Array.from({ length: 2048 }, (_, i) => (i * 7 + n) % 256));
const files = [
  { path: "kitchen/1.jpg", bytes: photo(1) },
  { path: "bedroom-b/2.webp", bytes: photo(2) },
];
const base = { chainId: 11155111, lease, kind: "move-in" as const, uploader, createdAt: 1765650000, files };

test("WebCrypto (the browser's API) and node:crypto hash the same bytes alike", async () => {
  for (const bytes of [photo(1), new Uint8Array(0), new TextEncoder().encode("Quarters ✓")]) {
    const node = "0x" + createHash("sha256").update(bytes).digest("hex");
    assert.equal(await sha256Hex(bytes), node);
  }
});

test("the manifest hash is the SHA-256 of its canonical bytes, whatever order the files came in", async () => {
  const a = await buildManifest(base);
  const b = await buildManifest({ ...base, files: [...files].reverse() });
  assert.deepEqual(a.files.map((f) => f.path), ["bedroom-b/2.webp", "kitchen/1.jpg"]);
  assert.equal(a.lease, lease.toLowerCase());
  const expected = "0x" + createHash("sha256").update(manifestBytes(a)).digest("hex");
  assert.equal(await manifestHash(a), expected);
  assert.equal(await manifestHash(b), expected);
});

test("verify passes for the original files and fails when one byte of one photo changes", async () => {
  const m = await buildManifest(base);
  const recorded = await manifestHash(m);
  assert.equal((await verifyBundle(m, files, recorded)).ok, true);

  const tampered = photo(1);
  tampered[100] ^= 1;
  const result = await verifyBundle(m, [{ path: "kitchen/1.jpg", bytes: tampered }, files[1]], recorded);
  assert.equal(result.ok, false);
  assert.deepEqual(result.files.find((f) => f.path === "kitchen/1.jpg"), { path: "kitchen/1.jpg", ok: false, reason: "changed" });

  const missing = await verifyBundle(m, [files[0]], recorded);
  assert.equal(missing.files.find((f) => !f.ok)?.reason, "missing");
  assert.equal((await verifyBundle(m, files, "0x" + "ab".repeat(32))).ok, false);
});

test("refuses bad paths, types, duplicates and empty files", async () => {
  const bad = (f: { path: string; bytes: Uint8Array }[], kind: "move-in" | "ai-report" = "move-in") =>
    assert.rejects(buildManifest({ ...base, kind, files: f }), ManifestError);
  await bad([{ path: "Kitchen/1.jpg", bytes: photo(1) }]);
  await bad([{ path: "kitchen.jpg", bytes: photo(1) }]);
  await bad([{ path: "kitchen/1.gif", bytes: photo(1) }]);
  await bad([{ path: "kitchen/1.json", bytes: photo(1) }]);
  await bad([files[0], files[0]]);
  await bad([{ path: "kitchen/1.jpg", bytes: new Uint8Array(0) }]);
  await bad([]);
  const report = await buildManifest({ ...base, kind: "ai-report", files: [{ path: "report/findings.json", bytes: "{}" }] });
  assert.equal(report.files[0].type, "application/json");
});

test("checkManifest accepts what buildManifest makes and refuses edits", async () => {
  const { checkManifest } = await import("../src/manifest.ts");
  const m = await buildManifest(base);
  assert.deepEqual(checkManifest(JSON.parse(JSON.stringify(m))), m);
  assert.throws(() => checkManifest({ ...m, extra: 1 }), ManifestError);
  assert.throws(() => checkManifest({ ...m, files: [...m.files].reverse() }), ManifestError);
  assert.throws(() => checkManifest({ ...m, kind: "ai-report", files: [{ ...m.files[0], path: "../x.jpg" }] }), ManifestError);
  assert.throws(() => checkManifest({ ...m, lease: m.lease.toUpperCase().replace("0X", "0x") }), ManifestError);
});

test("sniffType reads the first bytes", async () => {
  const { sniffType } = await import("../src/manifest.ts");
  assert.equal(sniffType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), "image/jpeg");
  assert.equal(sniffType(new TextEncoder().encode("%PDF-1.7")), "application/pdf");
  assert.equal(sniffType(new TextEncoder().encode(' {"a":1}')), "application/json");
  assert.equal(sniffType(new TextEncoder().encode("MZ")), null);
});
