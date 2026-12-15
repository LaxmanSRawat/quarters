// Lease files kept in this browser until the locker (T6) holds them. A landlord's file is
// saved when they create the lease; a roommate's when they open the file they were sent.
// The sample lease ships its file with the app.

import { parseLeaseFile, type LeaseFile } from "@quarters/shared";
import { NETWORK } from "./config.ts";

const key = (lease: string) => `quarters:lease-file:${NETWORK.chainId}:${lease.toLowerCase()}`;

export function saveLeaseFile(lease: string, file: LeaseFile) {
  try {
    localStorage.setItem(key(lease), JSON.stringify(file));
  } catch {
    // storage full or blocked: the landlord still has the download
  }
}

export function storedLeaseFile(lease: string): LeaseFile | null {
  try {
    const text = localStorage.getItem(key(lease));
    return text ? parseLeaseFile(text) : null;
  } catch {
    return null;
  }
}

/** The sample lease's file, shipped in /samples. */
export async function sampleLeaseFile(lease: string): Promise<LeaseFile | null> {
  const sample = NETWORK.deployment.sampleLease?.address;
  if (NETWORK.name !== "sepolia" || !sample || sample.toLowerCase() !== lease.toLowerCase()) return null;
  try {
    const res = await fetch(`/samples/sepolia-lease-${NETWORK.deployment.sampleLease?.leaseId ?? 0}.json`);
    return res.ok ? parseLeaseFile(await res.text()) : null;
  } catch {
    return null;
  }
}

export function downloadLeaseFile(lease: string, file: LeaseFile) {
  const blob = new Blob([JSON.stringify(file, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  const place = file.details.property.street.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "lease";
  a.download = `quarters-${place}-${lease.slice(2, 8).toLowerCase()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function placeName(file: LeaseFile | null, fallback: string): string {
  if (!file) return fallback;
  const p = file.details.property;
  return [p.street, p.unit].filter(Boolean).join(", ");
}
