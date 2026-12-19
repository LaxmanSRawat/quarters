// Copies what the app and the locker need from the Hardhat build into shared/
// (sprint 6 T1): the ABI of each contract the front end calls, and the deployed
// addresses from deployments/*.json. Run after `npm run compile` or a deploy:
//
//   npm run export:abi
//
// Plain Node (type stripping), no Hardhat runtime needed.

import { readFile, writeFile, readdir, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";

const CONTRACTS = ["LeaseFactory", "LeaseEscrow", "LeaseLens", "MockUSDC"];

await mkdir("shared/abi", { recursive: true });
await mkdir("shared/deployments", { recursive: true });

for (const name of CONTRACTS) {
  const path = `artifacts/contracts/${name}.sol/${name}.json`;
  if (!existsSync(path)) throw new Error(`${path} is missing. Run \`npm run compile\` first.`);
  const { abi } = JSON.parse(await readFile(path, "utf8"));
  await writeFile(`shared/abi/${name}.json`, JSON.stringify(abi, null, 2) + "\n");
  console.log(`abi          shared/abi/${name}.json (${abi.length} entries)`);
}

for (const file of await readdir("deployments")) {
  if (!file.endsWith(".json")) continue;
  const data = await readFile(`deployments/${file}`, "utf8");
  JSON.parse(data); // refuse to copy a broken file
  await writeFile(`shared/deployments/${file}`, data.endsWith("\n") ? data : data + "\n");
  console.log(`deployment   shared/deployments/${file}`);
}
