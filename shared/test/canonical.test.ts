import { test } from "node:test";
import assert from "node:assert/strict";
import { canonicalJson } from "../src/canonical.ts";

test("sorts keys at every depth and drops whitespace", () => {
  assert.equal(canonicalJson({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: "x" } }), '{"a":{"c":"x","d":[3,{"y":2,"z":1}]},"b":1}');
});

test("escapes strings exactly as JSON.stringify does", () => {
  assert.equal(canonicalJson({ "é": 'quote " and \n' }), '{"é":"quote \\" and \\n"}');
});

test("refuses values with two possible encodings", () => {
  assert.throws(() => canonicalJson({ a: undefined }));
  assert.throws(() => canonicalJson(1.5));
  assert.throws(() => canonicalJson(2 ** 60));
  assert.throws(() => canonicalJson(new Date()));
  assert.throws(() => canonicalJson(10n));
});
