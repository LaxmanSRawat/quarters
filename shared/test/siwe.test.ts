import { test } from "node:test";
import assert from "node:assert/strict";
import { siweMessage, parseSiwe, SIWE_STATEMENT } from "../src/siwe.ts";

const fields = {
  domain: "localhost:5173",
  address: "0x5fa0270F4A7cEd15401e9B9B653503375E9b89C0",
  statement: SIWE_STATEMENT,
  uri: "http://localhost:5173",
  chainId: 11155111,
  nonce: "a1b2c3d4e5f6a7b8",
  issuedAt: "2026-12-15T10:00:00.000Z",
  expirationTime: "2026-12-15T10:10:00.000Z",
};

test("a SIWE message round-trips, and anything else doesn't parse", () => {
  assert.deepEqual(parseSiwe(siweMessage(fields)), fields);
  const { expirationTime: _, ...noExpiry } = fields;
  assert.deepEqual(parseSiwe(siweMessage(noExpiry)), noExpiry);
  assert.equal(parseSiwe(siweMessage(fields) + "\nResources: x"), null);
  assert.equal(parseSiwe("hello"), null);
});
