import sepolia from "../deployments/sepolia.json" with { type: "json" };

export interface Deployment {
  chainId: number;
  deployBlock?: number;
  contracts: { MockUSDC: string; LeaseEscrow: string; LeaseFactory: string; LeaseLens: string };
  admin?: string;
  sampleLease?: { leaseId: number; address: string; createdAt?: string; tenants: string[]; shares: string[]; arbitrator: string };
}

export const SEPOLIA = sepolia as Deployment;
export const SEPOLIA_CHAIN_ID = 11155111;
export const LOCAL_CHAIN_ID = 31337;
