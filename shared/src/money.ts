// The stablecoin has 6 decimals and the contracts accept whole cents only.

export const DECIMALS = 6;
export const UNIT = 10n ** BigInt(DECIMALS);
export const CENT = UNIT / 100n;

/** 750000000n → "$750.00". Always two decimals; sub-cent dust is cut, never rounded up. */
export function formatUsd(baseUnits: bigint, { sign = false } = {}): string {
  const negative = baseUnits < 0n;
  const cents = (negative ? -baseUnits : baseUnits) / CENT;
  const dollars = (cents / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const text = `$${dollars}.${(cents % 100n).toString().padStart(2, "0")}`;
  if (negative) return `−${text}`;
  return sign && baseUnits > 0n ? `+${text}` : text;
}

/** "1,500" or "750.5" or "$333.34" → base units. Throws on more than two decimals. */
export function parseUsd(text: string): bigint {
  const clean = text.trim().replace(/^\$/, "").replace(/,/g, "");
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(clean);
  if (!match) throw new RangeError("Write a dollar amount with at most two decimals, like 750 or 333.34");
  const cents = BigInt(match[1]) * 100n + BigInt((match[2] ?? "").padEnd(2, "0"));
  return cents * CENT;
}

/**
 * Split a deduction across slots the way LeaseEscrow.fileDeduction charges it:
 * each slot pays amount × share / total of the chosen shares, rounded down to
 * whole cents. The parts can add up to a few cents less than the amount.
 */
export function previewSplit(amount: bigint, shares: bigint[]): bigint[] {
  const total = shares.reduce((a, b) => a + b, 0n);
  if (total === 0n) return shares.map(() => 0n);
  return shares.map((s) => ((amount * s) / total / CENT) * CENT);
}
