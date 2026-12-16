// On-chain role checks for the locker: who is who on a lease, read through LeaseLens, plus
// former tenants from the lease's events. Cached per Worker instance for a minute, so a
// burst of uploads costs one round of RPC calls.

import { Contract, JsonRpcProvider, ZeroAddress, zeroPadValue, id } from "ethers";
import lensAbi from "../../shared/abi/LeaseLens.json" with { type: "json" };
import type { Env } from "./index.ts";

export interface Roles {
  isLease: boolean;
  landlord: boolean;
  mediator: boolean;
  tenant: boolean;
  incoming: boolean; // the incoming tenant of an open swap
  former: boolean; // left through a completed swap or by walking away
  state: number; // LeaseState; -1 if not a lease
  fundedAmount: bigint;
}

const cache = new Map<string, { at: number; roles: Roles }>();
/**
 * A provider for this request only. Workers forbid one request from waiting on another's I/O,
 * and a shared ethers provider would hand concurrent requests the same in-flight call (its
 * short result cache), which the runtime cancels as a hung request. The role cache below
 * holds plain values, which is allowed.
 */
function rpc(env: Env): JsonRpcProvider {
  return new JsonRpcProvider(env.RPC_URL, Number(env.CHAIN_ID), { staticNetwork: true, batchMaxCount: 1, cacheTimeout: -1 });
}

export const isCurrentParty = (r: Roles) => r.landlord || r.mediator || r.tenant || r.incoming;

/** Who `account` is on `lease`. `fresh` skips the cache, for decisions that must not be stale. */
export async function rolesFor(env: Env, lease: string, account: string, fresh = false): Promise<Roles> {
  const key = `${lease}:${account}`;
  const hit = fresh ? undefined : cache.get(key);
  const cacheMs = Number(env.ROLE_CACHE_SECONDS ?? 60) * 1000;
  if (hit && Date.now() - hit.at < cacheMs) return hit.roles;
  const p = rpc(env);
  const factory = new Contract(env.FACTORY, ["function isLease(address) view returns (bool)"], p);
  const none: Roles = { isLease: false, landlord: false, mediator: false, tenant: false, incoming: false, former: false, state: -1, fundedAmount: 0n };
  // "Not a lease" is never cached: it turns true the moment the landlord creates the lease.
  if (!(await factory.isLease(lease))) return none;
  const t = await new Contract(env.LENS, lensAbi, p).termsFor(lease, account === ZeroAddress ? ZeroAddress : account);
  const roles: Roles = {
    isLease: true,
    landlord: String(t.landlord).toLowerCase() === account,
    mediator: String(t.arbitrator).toLowerCase() === account,
    tenant: Boolean(t.isTenant),
    incoming: Boolean(t.isIncoming) && Number(t.mySwap.status) > 0,
    former: false,
    state: Number(t.state),
    fundedAmount: BigInt(t.fundedAmount),
  };
  if (!isCurrentParty(roles) && account !== ZeroAddress) {
    const topic = zeroPadValue(account, 32);
    const from = Number(env.DEPLOY_BLOCK || 0);
    const read = (q: JsonRpcProvider) =>
      Promise.all([
        q.getLogs({ address: lease, fromBlock: from, topics: [id("SwapCompleted(uint256,address,address,uint256,uint256)"), null, topic] }),
        q.getLogs({ address: lease, fromBlock: from, topics: [id("TenantWithdrew(address,uint256,uint256)"), topic] }),
      ]);
    // Logs from the history node first (LOGS_RPC_URL), then RPC_URL.
    const logs = env.LOGS_RPC_URL ? new JsonRpcProvider(env.LOGS_RPC_URL, Number(env.CHAIN_ID), { staticNetwork: true, batchMaxCount: 1, cacheTimeout: -1 }) : null;
    const [swapped, walked] = logs ? await read(logs).catch(() => read(p)) : await read(p);
    roles.former = swapped.length > 0 || walked.length > 0;
  }
  cache.set(key, { at: Date.now(), roles });
  return roles;
}
