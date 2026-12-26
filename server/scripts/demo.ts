/**
 * Fills a new, empty data folder with invented demo data, so the site can be tried without real
 * files, and makes an owner key.
 *
 *   npm run demo -- ./demo-data      then   DATA_DIR=./demo-data npm run dev
 *
 * The data itself is in src/demo.ts. The folder must be empty or missing.
 */
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fillDemo } from "../src/demo.js";
import { Store } from "../src/store/db.js";

const dir = resolve(process.argv[2] ?? "./demo-data");
if (existsSync(dir) && readdirSync(dir).length) {
  console.error(`${dir} is not empty. Pick a new folder.`);
  process.exit(1);
}
process.umask(0o077);
mkdirSync(dir, { recursive: true });
const n = await fillDemo(dir);
const store = new Store(join(dir, "finance.db"));
store.personKeyPolicy(); // a new server: people sign in with an account (see the setup code below)
const key = store.createKey("owner", { scopes: ["read", "import", "reports", "categorize", "investments", "admin"], kind: "person", source: "cli", createdBy: "demo" });
writeFileSync(join(dir, "first-key.txt"), `${key}\n`, { mode: 0o600 });
store.close();
console.log(`Demo data in ${dir}: bank ${n.bank} rows, card ${n.card} rows, 2 funds.`);
console.log(`The owner's setup code is in ${join(dir, "first-key.txt")}. Start the server with DATA_DIR=${dir}, open the site and paste it to make your account.`);
