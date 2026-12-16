// Chain reads for the app (sprint 6 T3): find leases, load one lease and its dated record.
// Leases are found by scanning the factory, which is cheap at class scale (the plan's
// "My leases" design); tenants aren't indexed in LeaseCreated.

import { Contract, JsonRpcProvider, ZeroAddress, getCreateAddress, type ContractRunner, type EventLog, type Provider } from "ethers";
import lensAbi from "@quarters/shared/abi/LeaseLens.json";
import factoryAbi from "@quarters/shared/abi/LeaseFactory.json";
import escrowAbi from "@quarters/shared/abi/LeaseEscrow.json";
import { sameAddress } from "@quarters/shared";
import { NETWORK } from "./config.ts";

export const factoryAt = (runner: ContractRunner) => new Contract(NETWORK.deployment.contracts.LeaseFactory, factoryAbi, runner);
export const lensAt = (runner: ContractRunner) => new Contract(NETWORK.deployment.contracts.LeaseLens, lensAbi, runner);
export const leaseAt = (address: string, runner: ContractRunner) => new Contract(address, escrowAbi, runner);

const logReaders = NETWORK.logRpcUrls.map((url) => new JsonRpcProvider(url, NETWORK.chainId, { staticNetwork: true }));

/**
 * Run a log query on each log node in turn (see LOG_RPCS), then on `reader`; the first answer
 * wins. The history node rate-limits eth_getLogs in bursts ("rate-limit exceeded", -32005), as
 * the live run found when it opened several pages a minute, so each round is tried again after
 * a pause before giving up.
 */
export async function viaLogNode<T>(reader: Provider, read: (p: Provider) => Promise<T>, pauses = [1500, 4000]): Promise<T> {
  let last: unknown;
  for (let round = 0; round <= pauses.length; round++) {
    if (round > 0) await new Promise((r) => setTimeout(r, pauses[round - 1]));
    for (const p of [...logReaders, reader]) {
      try {
        return await read(p);
      } catch (e) {
        last = e;
      }
    }
  }
  throw last;
}

export type Role = "landlord" | "roommate" | "mediator" | "incoming";

export interface LeaseSummary {
  address: string;
  id: bigint;
  state: number;
  rent: bigint;
  deposit: bigint;
  funded: bigint;
  myShare: bigint;
  fundingDeadline: number;
  leaseEnd: number;
  moveInHash: string;
  roles: Role[];
}

export function rolesOf(t: { landlord: string; arbitrator: string; isTenant: boolean }, me?: string | null): Role[] {
  if (!me) return [];
  const roles: Role[] = [];
  if (sameAddress(t.landlord, me)) roles.push("landlord");
  if (t.isTenant) roles.push("roommate");
  if (sameAddress(t.arbitrator, me)) roles.push("mediator");
  return roles;
}

/** Every lease the factory made, seen from `me` (or from nobody). */
export async function scanLeases(reader: Provider, me?: string | null): Promise<LeaseSummary[]> {
  const factory = factoryAt(reader);
  const lens = lensAt(reader);
  const count = Number(await factory.leaseCount());
  const addresses: string[] = await Promise.all(Array.from({ length: count }, (_, i) => factory.leaseAt(i)));
  const terms = await Promise.all(addresses.map((a) => lens.termsFor(a, me ?? ZeroAddress)));
  return addresses.map((address, i) => {
    const t = terms[i];
    return {
      address,
      id: t.leaseId,
      state: Number(t.state),
      rent: t.monthlyRent,
      deposit: t.depositTotal,
      funded: t.fundedAmount,
      myShare: t.myShare,
      fundingDeadline: Number(t.fundingDeadline),
      leaseEnd: Number(t.leaseEnd),
      moveInHash: String(t.moveInReportHash).toLowerCase(),
      roles: rolesOf(t, me),
    };
  });
}

/** Leases whose move-in report (which holds the lease file) has this fingerprint. */
export async function findByFingerprint(reader: Provider, hash: string): Promise<LeaseSummary[]> {
  const all = await scanLeases(reader);
  return all.filter((l) => l.moveInHash === hash.toLowerCase());
}

/** Where the factory's next lease will be deployed: clones are CREATE'd, so it follows the factory's nonce. */
export async function predictNextLease(reader: Provider): Promise<string> {
  const factory = NETWORK.deployment.contracts.LeaseFactory;
  const nonce = await reader.getTransactionCount(factory, "latest");
  return getCreateAddress({ from: factory, nonce });
}

export interface RecordItem {
  name: string;
  block: number;
  time: number; // unix seconds
  tx: string;
  args: Record<string, unknown>;
}

const SKIP = new Set(["Transfer", "Approval", "Initialized", "DeductionCharged"]);

/** The lease's public record: its creation plus every event it emitted, oldest first, with dates. */
export async function loadRecord(reader: Provider, address: string, leaseId: bigint): Promise<RecordItem[]> {
  const from = NETWORK.deployment.deployBlock ?? 0;
  const { logs, times } = await viaLogNode(reader, async (p) => {
    const lease = leaseAt(address, p);
    const factory = factoryAt(p);
    const [own, created] = await Promise.all([
      lease.queryFilter("*", from),
      factory.queryFilter(factory.filters.LeaseCreated(leaseId), from),
    ]);
    const logs = [...created, ...own].filter((l): l is EventLog => "eventName" in l && !SKIP.has((l as EventLog).eventName));
    const blocks = [...new Set(logs.map((l) => l.blockNumber))];
    const times = new Map<number, number>();
    await Promise.all(blocks.map(async (b) => times.set(b, (await p.getBlock(b))?.timestamp ?? 0)));
    return { logs, times };
  });
  return logs
    .map((l) => ({
      name: l.eventName,
      block: l.blockNumber,
      time: times.get(l.blockNumber) ?? 0,
      tx: l.transactionHash,
      args: Object.fromEntries(l.fragment.inputs.map((input, i) => [input.name, l.args[i]])),
    }))
    .sort((a, b) => a.block - b.block);
}

/** Every move-out deduction with its text (DeductionFiled) and each slot's part (DeductionCharged). */
export async function loadDeductions(reader: Provider, address: string, slots: number) {
  const from = NETWORK.deployment.deployBlock ?? 0;
  const [filed, charged] = await viaLogNode(reader, (p) => {
    const lease = leaseAt(address, p);
    return Promise.all([lease.queryFilter(lease.filters.DeductionFiled(), from), lease.queryFilter(lease.filters.DeductionCharged(), from)]);
  });
  return (filed as EventLog[])
    .map((f) => {
      const id = Number(f.args.id);
      const parts: bigint[] = Array.from({ length: slots }, () => 0n);
      for (const c of charged as EventLog[]) if (Number(c.args.id) === id) parts[Number(c.args.slot)] = c.args.amount;
      return { id, description: String(f.args.description), amount: f.args.amount as bigint, parts };
    })
    .sort((a, b) => a.id - b.id);
}

/** The open swap on each slot (status 0 = none). */
export async function loadSwaps(reader: Provider, address: string, tenants: string[]) {
  const lease = leaseAt(address, reader);
  const raw = await Promise.all(tenants.map((_, i) => lease.swapOf(i)));
  return raw
    .map((s, slot) => ({
      slot,
      departing: tenants[slot],
      incoming: String(s.incoming),
      status: Number(s.status),
      price: s.price as bigint,
      claimsTotal: s.claimsTotal as bigint,
      claimsCloseAt: Number(s.claimsCloseAt),
      disputed: s.disputed as bigint,
    }))
    .filter((s) => s.status > 0);
}
