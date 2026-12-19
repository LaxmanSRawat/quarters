// Writes locker/.dev.vars for local development: the local chain's addresses and a random
// token secret. .dev.vars is git-ignored; the deployed Worker gets real secrets instead.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { randomBytes } from "node:crypto";

const deployment = new URL("../../shared/deployments/local.json", import.meta.url);
if (!existsSync(deployment)) {
  console.error("No local deployment. Run `npm run node`, `npm run deploy:local` and `npm run export:abi` first.");
  process.exit(1);
}
const d = JSON.parse(readFileSync(deployment, "utf8"));
const vars = {
  NETWORK: "local",
  CHAIN_ID: String(d.chainId ?? 31337),
  RPC_URL: "http://127.0.0.1:8545",
  // empty: read logs from the local chain too, not the Sepolia history node in wrangler.toml
  LOGS_RPC_URL: "",
  FACTORY: d.contracts.LeaseFactory,
  LENS: d.contracts.LeaseLens,
  DEPLOY_BLOCK: String(d.deployBlock ?? 0),
  SAMPLE_LEASE: d.sampleLease?.address ?? "",
  TOKEN_SECRET: randomBytes(32).toString("hex"),
  // the local report server (npm run report:dev) reads the same secret from this file
  REPORT_URL: "http://127.0.0.1:8899",
  REPORT_SECRET: randomBytes(32).toString("hex"),
  // generous caps locally: the local report server replays a sample and costs nothing
  REPORTS_PER_LEASE: "5",
  REPORTS_PER_DAY: "50",
  REPORTS_PER_MONTH: "500",
  REPORTS_PER_WALLET_DAY: "50",
};
writeFileSync(new URL("../.dev.vars", import.meta.url), Object.entries(vars).map(([k, v]) => `${k}=${v}`).join("\n") + "\n");
console.log(`locker/.dev.vars written for chain ${vars.CHAIN_ID} (factory ${vars.FACTORY})`);
