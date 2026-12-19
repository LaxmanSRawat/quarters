import { getAddress, isAddress } from "ethers";

/**
 * Accepts a bare lease address, or any link carrying `?lease=0x…` (a Quarters
 * link, an Etherscan address page). Returns the checksummed address, or null.
 */
export function parseLeaseInput(raw: string): string | null {
  const text = raw.trim();
  if (!text) return null;
  // isAddress is a type guard that would narrow `text` to never below, so keep it boolean.
  if ((isAddress as (v: string) => boolean)(text)) return getAddress(text);
  try {
    const url = new URL(text.includes("://") ? text : `https://${text}`);
    const param = url.searchParams.get("lease");
    if (param && isAddress(param)) return getAddress(param);
    const fromPath = url.pathname.match(/0x[0-9a-fA-F]{40}/)?.[0];
    if (fromPath && isAddress(fromPath)) return getAddress(fromPath);
  } catch {
    /* not a URL */
  }
  return null;
}
