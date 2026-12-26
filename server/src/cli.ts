import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { Accounts } from "./accounts.js";
import { loadConfig } from "./config.js";
import { EditedLedger } from "./ledger/edited.js";
import { OwnLedger } from "./ledger/own.js";
import { FinanceService } from "./service.js";
import { parseScopes, Store } from "./store/db.js";

const usage = `Usage:
  cli keys create <name> [--scopes read,import,...] [--days N] [--kind connection|person]
                             Create an access key (printed once). Scopes: read, import, reports,
                             categorize, investments, admin (default: all but admin). An agent's
                             key (--kind connection) can't have admin.
  cli keys list              List keys (never shows the keys themselves)
  cli keys revoke <name>     Revoke a key
  cli accounts list          List people's accounts (email, space, person), never passwords
  cli accounts reset-password <email> [--password-stdin]
                             Set a new password for an account and sign it out everywhere. Without
                             --password-stdin a random one is made and printed once; the person picks
                             their own after signing in (Settings, change password). Works while the
                             server runs.
  cli import <file> [source] Import a statement file directly (source: auto|leumi|isracard|max)
                             Stop the server first: the CLI writes to the same files.`;

async function main() {
  process.umask(0o077); // files made here are this user's alone, as the server's are
  const [cmd, sub, arg] = process.argv.slice(2);
  if (cmd === "keys") {
    const dataDir = process.env.DATA_DIR ?? "./data";
    const store = new Store(`${dataDir}/finance.db`);
    if (sub === "create" && arg) {
      const flags = process.argv.slice(5);
      const flag = (n: string) => {
        const i = flags.indexOf(n);
        return i >= 0 ? flags[i + 1] : undefined;
      };
      const scopes = flag("--scopes");
      const days = flag("--days");
      const kind = flag("--kind");
      console.log(
        store.createKey(arg, {
          scopes: scopes ? parseScopes(scopes) : undefined,
          expiresInDays: days ? Number(days) : null,
          createdBy: "cli",
          source: "cli",
          kind: kind === "connection" || kind === "person" ? kind : undefined,
        }),
      );
      console.error(`Key for "${arg}" created. Store it now; it cannot be shown again.`);
    } else if (sub === "list") console.table(store.listKeys());
    else if (sub === "revoke" && arg) console.log(store.revokeKey(arg) ? "revoked" : "no active key with that name");
    else console.log(usage);
    store.close();
    return;
  }
  if (cmd === "accounts") {
    const dataDir = process.env.DATA_DIR ?? "./data";
    const store = new Store(`${dataDir}/finance.db`);
    const accounts = new Accounts({ dataDir, root: store, publicUrl: null });
    try {
      await accounts.init();
      if (sub === "list") {
        console.table((accounts.db.prepare('SELECT email, space, principal AS person, createdAt FROM "user" ORDER BY space, principal').all() as object[]));
      } else if (sub === "reset-password" && arg) {
        const fromStdin = process.argv.includes("--password-stdin");
        const pw = fromStdin ? readFileSync(0, "utf8").replace(/\r?\n$/, "") : randomBytes(12).toString("base64url");
        if (!(await accounts.setPassword(arg, pw))) {
          console.error(`No account with the email ${arg} on this server.`);
          process.exitCode = 1;
        } else {
          if (!fromStdin) console.log(pw);
          console.error(`New password set for ${arg}; its sessions were signed out.${fromStdin ? "" : " The password above is shown once: give it to the person, and they change it in Settings after signing in."}`);
        }
      } else console.log(usage);
    } catch (e) {
      console.error((e as Error).message);
      process.exitCode = 1;
    } finally {
      accounts.close();
      store.close();
    }
    return;
  }
  const cfg = loadConfig();
  if (cmd === "import" && sub) {
    const store = new Store(cfg.dbPath);
    const own = new OwnLedger({ path: cfg.ledgerPath });
    const books = new EditedLedger(own, store, async () => new Set((await own.categories()).income));
    try {
      const svc = new FinanceService(store, books, null);
      const result = await svc.importFile({
        author: "cli",
        fileName: basename(sub),
        bytes: new Uint8Array(readFileSync(sub)),
        source: (arg as "auto") ?? "auto",
      });
      console.log(JSON.stringify(result, null, 2));
    } finally {
      await books.close();
      store.close();
    }
    return;
  }
  console.log(usage);
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
