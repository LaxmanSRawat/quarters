// SHA-256 through WebCrypto, which browsers and Node (18+) share, so the hash a
// tenant's browser computes is the one the locker and the chain see.

export type Bytes = Uint8Array | ArrayBuffer | string;

function toBytes(data: Bytes): Uint8Array {
  if (typeof data === "string") return new TextEncoder().encode(data);
  return data instanceof Uint8Array ? data : new Uint8Array(data);
}

/** SHA-256 as 0x-prefixed lowercase hex: the bytes32 the contracts store. */
export async function sha256Hex(data: Bytes): Promise<`0x${string}`> {
  const bytes = toBytes(data);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes as BufferSource);
  let hex = "";
  for (const b of new Uint8Array(digest)) hex += b.toString(16).padStart(2, "0");
  return `0x${hex}`;
}

export const ZERO_HASH = `0x${"0".repeat(64)}` as const;

export function isBytes32(value: string): value is `0x${string}` {
  return /^0x[0-9a-f]{64}$/i.test(value);
}
