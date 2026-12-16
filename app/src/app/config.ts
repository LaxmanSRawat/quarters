// Which chain the app talks to. Sepolia by default; `VITE_NETWORK=local` points the
// dev server at `npm run node` + `npm run deploy:local` (shared/deployments/local.json).

import { SEPOLIA, SEPOLIA_CHAIN_ID, LOCAL_CHAIN_ID, type Deployment } from "@quarters/shared";

export const PUBLIC_RPC = {
  sepolia: "https://ethereum-sepolia-rpc.publicnode.com",
  local: "http://127.0.0.1:8545",
} as const;

export type NetworkName = keyof typeof PUBLIC_RPC;

/**
 * Nodes for event logs, tried in order before the main RPC. Free public Sepolia nodes either
 * prune old logs (publicnode answers "pruned history unavailable" from some of its backends)
 * or cap eth_getLogs at 50 to 1,400 blocks; the Ethereum Foundation's ethpandaops node keeps
 * the whole history and allows browser origins. Found by the live run, 2026-12-16.
 */
export const LOG_RPCS: Record<NetworkName, string[]> = {
  sepolia: ["https://rpc.sepolia.ethpandaops.io"],
  local: [],
};

export interface NetworkConfig {
  name: NetworkName;
  label: string;
  chainId: number;
  rpcUrl: string;
  /** Tried in order for event logs, before rpcUrl. */
  logRpcUrls: string[];
  explorer?: string;
  deployment: Deployment;
}

// local.json exists only after a local deploy (it is git-ignored), so it is optional.
const localFiles = import.meta.glob<Deployment>("../../../shared/deployments/local.json", { eager: true, import: "default" });
const LOCAL = Object.values(localFiles)[0];

export function networkFor(name: string | undefined): NetworkConfig {
  if (name === "local") {
    if (!LOCAL) throw new Error("No local deployment. Run `npm run node`, `npm run deploy:local` and `npm run export:abi`.");
    return { name: "local", label: "Local chain", chainId: LOCAL_CHAIN_ID, rpcUrl: PUBLIC_RPC.local, logRpcUrls: LOG_RPCS.local, deployment: LOCAL };
  }
  return {
    name: "sepolia",
    label: "Sepolia",
    chainId: SEPOLIA_CHAIN_ID,
    rpcUrl: PUBLIC_RPC.sepolia,
    logRpcUrls: LOG_RPCS.sepolia,
    explorer: "https://sepolia.etherscan.io",
    deployment: SEPOLIA,
  };
}

export const NETWORK = networkFor(import.meta.env.VITE_NETWORK);
