// Plain names for the lease's contract states (decided 2026-12-14): the homepage
// and the app never show "Funding", "Vacated" or "Settled" to a renter.

export const LEASE_STATES = [
  { key: "funding", label: "Collecting the deposit", short: "Collecting" },
  { key: "active", label: "Lease running", short: "Running" },
  { key: "vacated", label: "Moved out", short: "Moved out" },
  { key: "settled", label: "Closed", short: "Closed" },
  { key: "cancelled", label: "Called off", short: "Called off" },
] as const;

export type LeaseStateKey = (typeof LEASE_STATES)[number]["key"];

export function leaseState(state: number | bigint) {
  return LEASE_STATES[Number(state)] ?? { key: "unknown", label: "Unknown stage", short: "Unknown" };
}
