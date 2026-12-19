// Sign-In with Ethereum (EIP-4361) messages for the locker: the app writes one, the wallet
// signs it, and the locker parses it and checks the domain, chain, nonce and times.

export interface SiweFields {
  domain: string; // host[:port] of the page asking, e.g. "quarters.pages.dev" or "localhost:5173"
  address: string; // EIP-55 checksummed
  statement: string;
  uri: string; // the page's origin
  chainId: number;
  nonce: string;
  issuedAt: string; // ISO 8601
  expirationTime?: string; // ISO 8601
}

export const SIWE_STATEMENT = "Sign in to the Quarters evidence locker. This doesn't send a transaction or cost anything.";

export function siweMessage(f: SiweFields): string {
  const lines = [
    `${f.domain} wants you to sign in with your Ethereum account:`,
    f.address,
    "",
    f.statement,
    "",
    `URI: ${f.uri}`,
    "Version: 1",
    `Chain ID: ${f.chainId}`,
    `Nonce: ${f.nonce}`,
    `Issued At: ${f.issuedAt}`,
  ];
  if (f.expirationTime) lines.push(`Expiration Time: ${f.expirationTime}`);
  return lines.join("\n");
}

/** Read a message back; null if it isn't one this module writes. */
export function parseSiwe(message: string): SiweFields | null {
  const re =
    /^(?<domain>[^\s]+) wants you to sign in with your Ethereum account:\n(?<address>0x[0-9a-fA-F]{40})\n\n(?<statement>[^\n]+)\n\nURI: (?<uri>[^\n]+)\nVersion: 1\nChain ID: (?<chainId>\d+)\nNonce: (?<nonce>[A-Za-z0-9]{8,})\nIssued At: (?<issuedAt>[^\n]+)(?:\nExpiration Time: (?<expirationTime>[^\n]+))?$/;
  const m = re.exec(message);
  if (!m?.groups) return null;
  const g = m.groups;
  return {
    domain: g.domain,
    address: g.address,
    statement: g.statement,
    uri: g.uri,
    chainId: Number(g.chainId),
    nonce: g.nonce,
    issuedAt: g.issuedAt,
    ...(g.expirationTime ? { expirationTime: g.expirationTime } : {}),
  };
}
