// Sepolia deploy (sprint 2 T8, sprint 3 T1, sprint 4 T1, sprint 5): MockUSDC, the
// LeaseEscrow implementation, LeaseFactory and LeaseLens (read-only views for
// the UI), then Etherscan verification. Leases the
// factory creates are EIP-1167 clones of the implementation; Etherscan treats
// them as proxies of the verified implementation, so they aren't verified one
// by one.
//
//   npm run deploy:sepolia     # deploy, check, write deployments/sepolia.json, verify
//   npm run verify:sepolia     # retry verification only, from deployments/sepolia.json
//
// Needs SEPOLIA_RPC_URL, SEPOLIA_PRIVATE_KEY and ETHERSCAN_API_KEY in .env (see
// .env.example). The deployer becomes the factory owner (platform admin).
//
// No sample lease is created here: a lease needs real tenant and arbitrator
// addresses, which are separate MetaMask accounts.
//
// The script refuses to run if deployments/sepolia.json already exists, so a
// second run can't silently replace the addresses the frontend points to.
// Set REDEPLOY=1 to deploy a fresh set anyway.

import hre from "hardhat";
import { formatEther, parseUnits, ZeroAddress } from "ethers";
import { existsSync } from "node:fs";
import { mkdir, writeFile, rename } from "node:fs/promises";
import { verifyAll } from "./lib/verify.js";

const SEPOLIA_CHAIN_ID = 11155111n;
const RECORD = "deployments/sepolia.json";
const CONFIRMATIONS = 5; // let Etherscan index the bytecode before verifying

// ---- Preflight: nothing is sent until all of these pass. ----

const missing = ["SEPOLIA_RPC_URL", "SEPOLIA_PRIVATE_KEY", "ETHERSCAN_API_KEY"].filter((k) => !process.env[k]);
if (missing.length > 0) throw new Error(`Missing in .env: ${missing.join(", ")}. See .env.example. No transactions sent.`);
if (!/^0x[0-9a-fA-F]{64}$/.test(process.env.SEPOLIA_PRIVATE_KEY!)) {
  throw new Error("SEPOLIA_PRIVATE_KEY must be 0x followed by 64 hex digits. No transactions sent.");
}
if (existsSync(RECORD) && process.env.REDEPLOY !== "1") {
  throw new Error(`${RECORD} already exists. Set REDEPLOY=1 to deploy a new set. No transactions sent.`);
}

const connection = await hre.network.create();
const { ethers } = connection;
const { chainId } = await ethers.provider.getNetwork();
if (chainId !== SEPOLIA_CHAIN_ID) {
  throw new Error(`Expected Sepolia (11155111), got chain ${chainId}. Run with --network sepolia. No transactions sent.`);
}

const [deployer] = await ethers.getSigners();
const balance = await ethers.provider.getBalance(deployer.address);

// Estimate the cost of the four deployments at the current fee, with 2x headroom.
const usdcFactory = await ethers.getContractFactory("MockUSDC");
const escrowFactory = await ethers.getContractFactory("LeaseEscrow");
const leaseFactoryFactory = await ethers.getContractFactory("LeaseFactory");
const lensFactory = await ethers.getContractFactory("LeaseLens");
const placeholder = deployer.address; // any nonzero address; only gas matters here
const gas =
  (await ethers.provider.estimateGas(await usdcFactory.getDeployTransaction())) +
  (await ethers.provider.estimateGas(await escrowFactory.getDeployTransaction())) +
  (await ethers.provider.estimateGas(await leaseFactoryFactory.getDeployTransaction(placeholder, placeholder))) +
  (await ethers.provider.estimateGas(await lensFactory.getDeployTransaction()));
const fee = await ethers.provider.getFeeData();
const perGas = fee.maxFeePerGas ?? fee.gasPrice ?? parseUnits("50", "gwei");
const needed = gas * perGas * 2n;

console.log(`Network   Sepolia (${chainId})`);
console.log(`Deployer  ${deployer.address}`);
console.log(`Balance   ${formatEther(balance)} ETH`);
console.log(`Estimate  ${gas} gas, up to ${formatEther(needed)} ETH with 2x headroom`);
if (balance < needed) {
  throw new Error(`Balance too low: need about ${formatEther(needed)} Sepolia ETH. No transactions sent.`);
}

// ---- Deploy ----

const usdc = await usdcFactory.deploy();
console.log(`MockUSDC      tx ${usdc.deploymentTransaction()!.hash}`);
await usdc.deploymentTransaction()!.wait(CONFIRMATIONS);
const usdcAddress = await usdc.getAddress();

const implementation = await escrowFactory.deploy();
console.log(`LeaseEscrow   tx ${implementation.deploymentTransaction()!.hash}`);
await implementation.deploymentTransaction()!.wait(CONFIRMATIONS);
const implementationAddress = await implementation.getAddress();

const factory = await leaseFactoryFactory.deploy(usdcAddress, implementationAddress);
console.log(`LeaseFactory  tx ${factory.deploymentTransaction()!.hash}`);
const factoryReceipt = await factory.deploymentTransaction()!.wait(CONFIRMATIONS);
const factoryAddress = await factory.getAddress();

const lens = await lensFactory.deploy();
console.log(`LeaseLens     tx ${lens.deploymentTransaction()!.hash}`);
await lens.deploymentTransaction()!.wait(CONFIRMATIONS);
const lensAddress = await lens.getAddress();

console.log(`MockUSDC      ${usdcAddress}`);
console.log(`LeaseEscrow   ${implementationAddress}  (implementation)`);
console.log(`LeaseFactory  ${factoryAddress}  (owner ${deployer.address})`);
console.log(`LeaseLens     ${lensAddress}`);

// ---- Check the deployment before recording it ----

const checks: [string, unknown, unknown][] = [
  ["factory stablecoin is MockUSDC", await factory.stablecoin(), usdcAddress],
  ["factory clones the implementation", await factory.implementation(), implementationAddress],
  ["implementation is locked (no landlord)", await implementation.landlord(), ZeroAddress],
  ["factory owner is the deployer", await factory.owner(), deployer.address],
  ["factory has no leases yet", await factory.leaseCount(), 0n],
  ["factory starts unpaused", await factory.paused(), false],
  ["implementation has the 7-day dispute window", await implementation.DISPUTE_WINDOW(), 7n * 86_400n],
  ["MockUSDC has 6 decimals", await usdc.decimals(), 6n],
  ["LeaseLens has code", (await ethers.provider.getCode(lensAddress)).length > 2, true],
];
const failed = checks.filter(([, actual, expected]) => actual !== expected);
if (failed.length > 0) {
  for (const [name, actual, expected] of failed) console.error(`✗ ${name}: got ${actual}, expected ${expected}`);
  throw new Error(`Post-deployment checks failed. ${RECORD} not written.`);
}
console.log(`All ${checks.length} post-deployment checks passed.`);

// Record the addresses before verifying, so a verification failure can't lose them.
const record = {
  chainId: Number(chainId),
  deployedAt: new Date().toISOString(),
  deployBlock: factoryReceipt!.blockNumber,
  contracts: {
    MockUSDC: usdcAddress,
    LeaseEscrow: implementationAddress,
    LeaseFactory: factoryAddress,
    LeaseLens: lensAddress,
  },
  admin: deployer.address,
};
await mkdir("deployments", { recursive: true });
await writeFile(`${RECORD}.tmp`, JSON.stringify(record, null, 2) + "\n");
await rename(`${RECORD}.tmp`, RECORD);
console.log(`Wrote ${RECORD}`);

// ---- Verify on Etherscan ----

const verified = await verifyAll(hre, [
  { name: "MockUSDC", address: usdcAddress, constructorArgs: [] },
  { name: "LeaseEscrow (implementation)", address: implementationAddress, constructorArgs: [] },
  { name: "LeaseFactory", address: factoryAddress, constructorArgs: [usdcAddress, implementationAddress] },
  { name: "LeaseLens", address: lensAddress, constructorArgs: [] },
]);
if (!verified) console.error("Deployed, but verification failed. Retry with: npm run verify:sepolia");

await connection.close();
