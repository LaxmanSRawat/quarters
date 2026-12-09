import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { network } from "hardhat";

// Smoke test: proves the toolchain compiles, deploys and runs tests.
describe("MockUSDC", () => {
  it("uses 6 decimals and mints from the faucet up to the limit", async () => {
    const connection = await network.create();
    try {
      const { ethers } = connection;
      const [, tenant] = await ethers.getSigners();
      const usdc = await ethers.deployContract("MockUSDC");

      assert.equal(await usdc.decimals(), 6n);

      const limit = await usdc.FAUCET_LIMIT();
      await (await usdc.faucet(tenant.address, limit)).wait();
      assert.equal(await usdc.balanceOf(tenant.address), limit);

      await assert.rejects(usdc.faucet(tenant.address, limit + 1n), /FaucetLimitExceeded/);
    } finally {
      await connection.close();
    }
  });
});
