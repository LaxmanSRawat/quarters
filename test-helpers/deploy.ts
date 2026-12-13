// Shared deploy helpers for the tests (sprint 3 T1). Kept outside test/ because the
// test runner counts every file there, and a file with no tests shows as one passing.
//
// Every lease is an EIP-1167 clone of one LeaseEscrow implementation, so the
// factory needs that implementation deployed first. A few tests also need a
// lease outside the factory (any coin, any landlord, or to show it isn't
// trusted); `deployClone` makes one the same way anyone could on-chain.

import type { network } from "hardhat";

type Ethers = Awaited<ReturnType<typeof network.create>>["ethers"];

/** Deploys a LeaseEscrow implementation and a LeaseFactory that clones it. */
export async function deployFactory(ethers: Ethers, stablecoin: string) {
  const implementation = await ethers.deployContract("LeaseEscrow");
  return ethers.deployContract("LeaseFactory", [stablecoin, await implementation.getAddress()]);
}

/** The 45 bytes of runtime code of an EIP-1167 clone of `implementation`. */
export const cloneRuntimeCode = (implementation: string) =>
  `0x363d3d373d3d3d363d73${implementation.slice(2).toLowerCase()}5af43d82803e903d91602b57fd5bf3`;

/**
 * Deploys an uninitialized EIP-1167 clone of `implementation` from `signer`,
 * outside the factory, and returns it as a LeaseEscrow connected to `signer`.
 * The caller then calls `initialize` on it.
 */
export async function deployClone(ethers: Ethers, implementation: string, signer: any) {
  const initCode = `0x3d602d80600a3d3981f3${cloneRuntimeCode(implementation).slice(2)}`;
  const receipt = await (await signer.sendTransaction({ data: initCode })).wait();
  return ethers.getContractAt("LeaseEscrow", receipt!.contractAddress!, signer);
}
