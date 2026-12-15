// MetaMask through EIP-1193, plus a read-only provider for visitors without a
// wallet (sprint 6 T2).

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { BrowserProvider, JsonRpcProvider, getAddress, type JsonRpcSigner } from "ethers";
import { NETWORK, PUBLIC_RPC } from "./config.ts";

interface Eip1193 {
  isMetaMask?: boolean;
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
  on?(event: string, fn: (...args: unknown[]) => void): void;
  removeListener?(event: string, fn: (...args: unknown[]) => void): void;
}
declare global {
  interface Window {
    ethereum?: Eip1193;
  }
}

/**
 * Development only: a wallet that signs with the local Hardhat node's unlocked test
 * accounts, so the flows can be clicked through without MetaMask. It exists only in the
 * dev server against `VITE_NETWORK=local`, chosen with `?dev-account=<index>` (0 is the
 * deployer); production builds drop it (import.meta.env.DEV is false there).
 */
function devWallet(): Eip1193 | undefined {
  if (!import.meta.env.DEV || NETWORK.name !== "local" || typeof window === "undefined") return undefined;
  const fromUrl = new URLSearchParams(location.search).get("dev-account");
  if (fromUrl !== null) localStorage.setItem("quarters:dev-account", fromUrl);
  const index = fromUrl ?? localStorage.getItem("quarters:dev-account");
  if (index === null) return undefined;
  const rpc = async (method: string, params: unknown[] = []) => {
    const res = await fetch(PUBLIC_RPC.local, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    const body = await res.json();
    if (body.error) throw Object.assign(new Error(body.error.message), { code: body.error.code, data: body.error.data });
    return body.result;
  };
  return {
    isMetaMask: false,
    async request({ method, params }) {
      if (method === "eth_accounts" || method === "eth_requestAccounts") return [((await rpc("eth_accounts")) as string[])[Number(index)]];
      if (method.startsWith("wallet_")) return null;
      return rpc(method, params ?? []);
    },
  };
}

export type WalletStatus = "no-wallet" | "disconnected" | "connecting" | "connected";

export interface WalletState {
  status: WalletStatus;
  address: string | null;
  chainId: number | null;
  wrongNetwork: boolean;
  /** Reads always go through this, wallet or not. */
  reader: JsonRpcProvider;
  connect(): Promise<void>;
  switchNetwork(): Promise<void>;
  signer(): Promise<JsonRpcSigner>;
  /** Forget this site's access in the wallet (MetaMask's wallet_revokePermissions). */
  disconnect(): Promise<void>;
  /** "MetaMask", or "Browser wallet" for another EIP-1193 wallet. */
  walletName: string;
  error: string | null;
}

const Ctx = createContext<WalletState | null>(null);
const hex = (n: number) => `0x${n.toString(16)}`;

export function WalletProvider({ children }: { children: ReactNode }) {
  const eth = useMemo(() => devWallet() ?? (typeof window === "undefined" ? undefined : window.ethereum), []);
  const reader = useMemo(() => new JsonRpcProvider(NETWORK.rpcUrl, NETWORK.chainId, { staticNetwork: true }), []);
  const [address, setAddress] = useState<string | null>(null);
  const [chainId, setChainId] = useState<number | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Pick up an already-authorised account without prompting.
  useEffect(() => {
    if (!eth) return;
    const onAccounts = (accts: unknown) => {
      const list = accts as string[];
      setAddress(list.length ? getAddress(list[0]) : null);
    };
    const onChain = (id: unknown) => setChainId(Number(id));
    eth.request({ method: "eth_accounts" }).then(onAccounts).catch(() => {});
    eth.request({ method: "eth_chainId" }).then(onChain).catch(() => {});
    eth.on?.("accountsChanged", onAccounts);
    eth.on?.("chainChanged", onChain);
    return () => {
      eth.removeListener?.("accountsChanged", onAccounts);
      eth.removeListener?.("chainChanged", onChain);
    };
  }, [eth]);

  const connect = useCallback(async () => {
    if (!eth) {
      setError("No wallet found. Install MetaMask, then reload this page.");
      return;
    }
    setConnecting(true);
    setError(null);
    try {
      const accts = (await eth.request({ method: "eth_requestAccounts" })) as string[];
      setAddress(accts.length ? getAddress(accts[0]) : null);
      setChainId(Number(await eth.request({ method: "eth_chainId" })));
    } catch (e) {
      const code = (e as { code?: number }).code;
      setError(code === 4001 ? "You cancelled the connection in MetaMask." : "MetaMask couldn't connect. Try again.");
    } finally {
      setConnecting(false);
    }
  }, [eth]);

  const switchNetwork = useCallback(async () => {
    if (!eth) return;
    try {
      await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hex(NETWORK.chainId) }] });
    } catch (e) {
      if ((e as { code?: number }).code === 4902 && NETWORK.name === "sepolia") {
        await eth.request({
          method: "wallet_addEthereumChain",
          params: [
            {
              chainId: hex(NETWORK.chainId),
              chainName: "Sepolia",
              nativeCurrency: { name: "Sepolia Ether", symbol: "ETH", decimals: 18 },
              rpcUrls: [NETWORK.rpcUrl],
              blockExplorerUrls: [NETWORK.explorer],
            },
          ],
        });
      } else if ((e as { code?: number }).code !== 4001) {
        setError(`Switch MetaMask to ${NETWORK.label} to continue.`);
      }
    }
  }, [eth]);

  const signer = useCallback(async () => {
    if (!eth) throw new Error("No wallet");
    return new BrowserProvider(eth as never, "any").getSigner();
  }, [eth]);

  const disconnect = useCallback(async () => {
    try {
      await eth?.request({ method: "wallet_revokePermissions", params: [{ eth_accounts: {} }] });
    } catch {
      // older wallets can't revoke; the app still forgets the account until the next connect
    }
    setAddress(null);
  }, [eth]);

  const walletName = eth?.isMetaMask ? "MetaMask" : NETWORK.name === "local" && import.meta.env.DEV ? "the dev wallet" : "Browser wallet";
  const status: WalletStatus = !eth ? "no-wallet" : connecting ? "connecting" : address ? "connected" : "disconnected";
  const wrongNetwork = status === "connected" && chainId !== null && chainId !== NETWORK.chainId;

  const value = useMemo<WalletState>(
    () => ({ status, address, chainId, wrongNetwork, reader, connect, switchNetwork, signer, disconnect, walletName, error }),
    [status, address, chainId, wrongNetwork, reader, connect, switchNetwork, signer, disconnect, walletName, error],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useWallet(): WalletState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useWallet outside WalletProvider");
  return v;
}
