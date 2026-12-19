import { useEffect, useState } from "react";
import { parseLeaseInput } from "./lease-link.ts";

export type Route =
  | { name: "leases" }
  | { name: "lease"; address: string }
  | { name: "find"; hash: string }
  | { name: "create" }
  | { name: "bad-link"; raw: string };

export const FINGERPRINT = /^0x[0-9a-fA-F]{64}$/;

export function readRoute(loc: Location = window.location): Route {
  if (loc.hash === "#create") return { name: "create" };
  const params = new URLSearchParams(loc.search);
  const find = params.get("find");
  if (find !== null) return FINGERPRINT.test(find.trim()) ? { name: "find", hash: find.trim().toLowerCase() } : { name: "bad-link", raw: find };
  const raw = params.get("lease");
  if (raw !== null) {
    const address = parseLeaseInput(raw);
    return address ? { name: "lease", address } : { name: "bad-link", raw };
  }
  return { name: "leases" };
}

/** Where a pasted lease link, address or fingerprint should go, or null. */
export function hrefForInput(raw: string): string | null {
  const text = raw.trim();
  if (FINGERPRINT.test(text)) return `/app/?find=${text.toLowerCase()}`;
  const address = parseLeaseInput(text);
  return address ? `/app/?lease=${address}` : null;
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => readRoute());
  useEffect(() => {
    const update = () => setRoute(readRoute());
    window.addEventListener("hashchange", update);
    window.addEventListener("popstate", update);
    return () => {
      window.removeEventListener("hashchange", update);
      window.removeEventListener("popstate", update);
    };
  }, []);
  return route;
}
