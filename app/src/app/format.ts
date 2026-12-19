// Dates for the lease page. Deadlines are shown as a date plus how far away they are.

const DAY = 86_400;

// The chain's clock, not the browser's: deadlines are judged by block time. The lease page
// sets the offset from the latest block when it loads; on a public network it is about 0,
// on a local chain moved forward with evm_increaseTime it can be days.
let offset = 0;
export function setChainClock(blockTimestamp: number) {
  offset = blockTimestamp - Date.now() / 1000;
}
export function nowSec(): number {
  return Date.now() / 1000 + offset;
}

export function fmtDate(unix: number | bigint): string {
  const n = Number(unix);
  if (!n) return "Not set";
  return new Date(n * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

export function fmtDay(iso: string): string {
  if (!iso) return "Not set";
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

/** "in 13 days", "tomorrow", "today", "3 days ago". */
export function relative(unix: number | bigint, now = nowSec()): string {
  const days = Math.round((Number(unix) - now) / DAY);
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  if (days === -1) return "yesterday";
  return days > 0 ? `in ${days} days` : `${-days} days ago`;
}

export function daysLeft(unix: number | bigint, now = nowSec()): number {
  return Math.ceil((Number(unix) - now) / DAY);
}

/** A local date input (YYYY-MM-DD) as the last second of that day, in unix seconds. */
export function endOfDay(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number);
  return Math.floor(new Date(y, m - 1, d, 23, 59, 59).getTime() / 1000);
}

export function isoDay(date: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`;
}
