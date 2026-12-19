import { test } from "node:test";
import assert from "node:assert/strict";
import { HANDOVER_PATH, handoverBytes, parseHandover, handoverNameProblem } from "../src/handover.ts";
import { buildManifest, sniffType, ManifestError } from "../src/manifest.ts";

const lease = "0x93d47BA41D975C448791Bb87a5b565E8e1744a75";
const incoming = "0x9EFB52fE90308623d23fA20DEFBf66595857879A";
const base = { chainId: 11155111, lease, uploader: "0xd1dE78E7360D7fc17FF82b7f9030eaF5D3fBd0F3", createdAt: 1797400000 };

test("the hand-over file round-trips with the name trimmed and addresses lowercased", () => {
  const bytes = handoverBytes({ lease, slot: 1, incoming, name: "  Sam Rivera " });
  assert.equal(sniffType(bytes.subarray(0, 16)), "application/json");
  assert.deepEqual(parseHandover(bytes), { version: 1, lease: lease.toLowerCase(), slot: 1, incoming: incoming.toLowerCase(), name: "Sam Rivera" });
});

test("a missing or overlong name is refused in plain words, and a malformed file reads as null", () => {
  assert.equal(handoverNameProblem("   "), "Add the new roommate's name.");
  assert.match(handoverNameProblem("x".repeat(81)) ?? "", /under 80/);
  assert.throws(() => handoverBytes({ lease, slot: 1, incoming, name: "" }), /name/);
  assert.equal(parseHandover(new TextEncoder().encode('{"version":1,"name":"Sam"}')), null);
  assert.equal(parseHandover(new TextEncoder().encode("not json")), null);
});

test("the hand-over path is accepted only in a swap bundle", async () => {
  const files = [{ path: HANDOVER_PATH, bytes: handoverBytes({ lease, slot: 1, incoming, name: "Sam Rivera" }) }];
  const m = await buildManifest({ ...base, kind: "swap", files });
  assert.deepEqual(m.files.map((f) => f.type), ["application/json"]);
  await assert.rejects(buildManifest({ ...base, kind: "move-out", files }), ManifestError);
  await assert.rejects(buildManifest({ ...base, kind: "swap", files: [{ path: "handover/other.json", bytes: "{}" }] }), ManifestError);
});
