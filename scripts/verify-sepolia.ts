// Re-run Etherscan verification for the contracts in deployments/sepolia.json.
//
//   npm run verify:sepolia
//
// Lease contracts created through the factory are verified the same way; pass
// one with LEASE=<address> (its constructor arguments are read from the chain).

import hre from "hardhat";
import { readFile } from "node:fs/promises";
import { verifyAll, type VerifyTarget } from "./lib/verify.js";

const record = JSON.parse(await readFile("deployments/sepolia.json", "utf8"));
const targets: VerifyTarget[] = [
  { name: "MockUSDC", address: record.contracts.MockUSDC, constructorArgs: [] },
  { name: "LeaseFactory", address: record.contracts.LeaseFactory, constructorArgs: [record.contracts.MockUSDC] },
];

const connection = await hre.network.create();
if (process.env.LEASE) {
  // Rebuild LeaseEscrow's constructor arguments from the factory's LeaseCreated
  // event and the creation transaction's calldata.
  const { ethers } = connection;
  const factory = await ethers.getContractAt("LeaseFactory", record.contracts.LeaseFactory);
  const events = await factory.queryFilter(factory.filters.LeaseCreated(undefined, process.env.LEASE), record.deployBlock);
  if (events.length !== 1) throw new Error(`${process.env.LEASE} was not created by this factory.`);
  const tx = await ethers.provider.getTransaction(events[0].transactionHash);
  const [p] = factory.interface.decodeFunctionData("createLease", tx!.data);
  const { leaseId, landlord } = events[0].args;
  targets.push({
    name: `LeaseEscrow #${leaseId}`,
    address: process.env.LEASE,
    constructorArgs: [leaseId, landlord, record.contracts.MockUSDC, p.toArray(true)],
  });
}

const ok = await verifyAll(hre, targets);
await connection.close();
if (!ok) process.exitCode = 1;
