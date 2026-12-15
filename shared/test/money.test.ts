import { test } from "node:test";
import assert from "node:assert/strict";
import { formatUsd, parseUsd, previewSplit } from "../src/money.ts";

test("formats base units as dollars with two decimals", () => {
  assert.equal(formatUsd(750_000_000n), "$750.00");
  assert.equal(formatUsd(1_500_000_000n), "$1,500.00");
  assert.equal(formatUsd(333_340_000n), "$333.34");
  assert.equal(formatUsd(0n), "$0.00");
  assert.equal(formatUsd(-5_000_000n), "−$5.00");
});

test("parses dollars and refuses fractions of a cent", () => {
  assert.equal(parseUsd("750"), 750_000_000n);
  assert.equal(parseUsd("$1,500.5"), 1_500_500_000n);
  assert.equal(parseUsd(" 333.34 "), 333_340_000n);
  assert.throws(() => parseUsd("1.005"));
  assert.throws(() => parseUsd("-3"));
  assert.throws(() => parseUsd("abc"));
});

test("the split preview rounds each part down to whole cents, as fileDeduction does", () => {
  const thirds = [500_000_000n, 500_000_000n, 500_000_000n];
  assert.deepEqual(previewSplit(1_000_000_000n, thirds), [333_330_000n, 333_330_000n, 333_330_000n]);
  const uneven = [333_340_000n, 333_330_000n, 333_330_000n];
  assert.deepEqual(previewSplit(1_000_000_000n, uneven), [333_340_000n, 333_330_000n, 333_330_000n]);
  assert.deepEqual(previewSplit(10_000n, [1n, 1n]), [0n, 0n]); // a cent split two ways charges nobody
});
