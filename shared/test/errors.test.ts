import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { REVERT_MESSAGES, revertMessage } from "../src/errors.ts";

test("every custom error in the ABIs has a plain-words message", async () => {
  const names = new Set<string>();
  for (const c of ["LeaseFactory", "LeaseEscrow", "LeaseLens", "MockUSDC"]) {
    const abi = JSON.parse(await readFile(new URL(`../abi/${c}.json`, import.meta.url), "utf8"));
    for (const e of abi) if (e.type === "error") names.add(e.name);
  }
  const missing = [...names].filter((n) => !(n in REVERT_MESSAGES));
  assert.deepEqual(missing, []);
});

test("messages fill in amounts and dates", () => {
  assert.equal(revertMessage("DepositExceedsRent", [2_000_000_000n, 1_800_000_000n]), "The deposit ($2,000.00) can't be more than one month's rent ($1,800.00).");
  assert.match(revertMessage("WrongState", [2n]), /vacated/);
  assert.match(revertMessage("SomethingNew"), /SomethingNew/);
});
