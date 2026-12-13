import { describe, it } from "node:test";
import assert from "node:assert/strict";
import hre from "hardhat";

// Sprint 2, T7: fail early if a contract gets close to Ethereum's size limits, which
// Sepolia and mainnet enforce but a test chain can be told to ignore.
//   EIP-170:  deployed code ≤ 24,576 bytes. We stop at 22 KB to leave headroom.
//   EIP-3860: deployment (init) code ≤ 49,152 bytes.
// Since sprint 3 T1, leases are EIP-1167 clones, so LeaseFactory no longer carries
// LeaseEscrow's code and each contract has the whole budget to itself. LeaseEscrow is
// now the one to watch as the swap, move-out and dispute code lands. Since sprint 4 T1
// its composite views live in LeaseLens, which is checked here too. Sprint 5's
// disputes took LeaseEscrow to 21,460 bytes, about 1 KB under the budget.

const DEPLOYED_BUDGET = 22 * 1024;
const INITCODE_LIMIT = 49_152;

const bytes = (hex: string) => (hex.length - 2) / 2;

describe("Contract size (T7)", () => {
  for (const name of ["LeaseFactory", "LeaseEscrow", "LeaseLens"]) {
    it(`${name} stays under the 22 KB budget and the init-code limit`, async () => {
      const artifact = await hre.artifacts.readArtifact(name);
      const deployed = bytes(artifact.deployedBytecode);
      const init = bytes(artifact.bytecode);
      assert.ok(deployed < DEPLOYED_BUDGET, `${name} deployed code is ${deployed} bytes (budget ${DEPLOYED_BUDGET})`);
      assert.ok(init < INITCODE_LIMIT, `${name} init code is ${init} bytes (limit ${INITCODE_LIMIT})`);
    });
  }
});
