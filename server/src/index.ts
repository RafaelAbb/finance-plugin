import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { Accounts } from "./accounts.js";
import { createApp } from "./app.js";
import { demoRouter } from "./demo.js";
import { loadConfig } from "./config.js";
import { createFront } from "./front.js";
import { OwnInvestments } from "./invest/own.js";
import { UpdateChecker } from "./updates.js";
import { keepPrivate } from "./private-files.js";
import { backupAtStart } from "./start-backup.js";
import { backupNow, compareWithBackup, ledgerStatus, startLedgerCare } from "./ledger/care.js";
import { EditedLedger } from "./ledger/edited.js";
import { OwnLedger } from "./ledger/own.js";
import type { Ledger } from "./ledger/types.js";
import { log, logDetail } from "./log.js";
import { setupOAuth } from "./oauth.js";
import { runSelfCheck } from "./selfcheck.js";
import { FinanceService } from "./service.js";
import { Spaces } from "./spaces.js";
import { Store } from "./store/db.js";

// Libraries can print what they read (file contents) with console.log/info/debug: kept out of the
// host's logs unless FINANCE_VERBOSE_LOGS=1. Warnings and errors still show.
if (process.env.FINANCE_VERBOSE_LOGS !== "1") {
  console.log = console.info = console.debug = () => undefined;
}
// Lines with money (monthly totals, category names with amounts, account names) go to the log only
// with FINANCE_DETAIL_LOGS=1, for checking a deploy; by default the log holds counts only.
const detail = logDetail;

// A crash should leave a line in the host's logs (console.error is not silenced).
process.on("uncaughtException", (e) => {
  console.error(`uncaught exception: ${e?.stack ?? e}`);
  process.exit(1);
});
process.on("unhandledRejection", (e) => {
  console.error(`unhandled rejection: ${(e as Error)?.stack ?? e}`);
});

const cfg = loadConfig();
// The data folder is this user's alone, on a machine that others share too.
keepPrivate(cfg.dataDir);
// A copy of the stored data before this version touches it (backups/start-<time>/).
let startFolder: string | null = null;
try {
  startFolder = backupAtStart(cfg.dataDir, log);
} catch (e) {
  console.error(`start backup failed: ${(e as Error).message}`);
}
const store = new Store(cfg.dbPath);
// The ledger: transactions, categories, rules and budgets in one SQLite file. Edits made in the table
// sit on top of it; the files' values stay underneath.
const own = new OwnLedger({ path: cfg.ledgerPath, payeeCategories: cfg.payeeCategories, monthlyBudgets: cfg.monthlyBudgets });
const books: Ledger = new EditedLedger(own, store, async () => new Set((await own.categories()).income));
const svc = new FinanceService(store, books, null);
// Investments in the same file: activities, names, classes and hand-entered prices; values from daily
// market prices (Yahoo) and the Bank of Israel dollar rate.
const ownInv = new OwnInvestments(cfg.ledgerPath, svc.marketFeed());
svc.investments = ownInv;
const updates = new UpdateChecker();
svc.updates = updates;
updates.start(log);
svc.storage = { status: () => ({ ledger: own.counts(), investments: ownInv.counts(), ...ledgerStatus() }) };

// FINANCE_HOLDING_NAMES: JSON {"<symbol or code>": "<readable name>"}, kept on the server at start.
if (process.env.FINANCE_HOLDING_NAMES) {
  try {
    const names = JSON.parse(process.env.FINANCE_HOLDING_NAMES) as Record<string, string>;
    store.setHoldingNames(Object.entries(names).map(([symbol, name]) => ({ symbol, name: String(name) })));
    log(`holding names from settings: ${Object.keys(names).length} set`);
  } catch (e) {
    console.error(`FINANCE_HOLDING_NAMES ignored: ${(e as Error).message}`);
  }
}
// FINANCE_NEWS_TERMS: JSON {"<symbol or name>": "<search words>"}, kept on the server at start.
if (process.env.FINANCE_NEWS_TERMS) {
  try {
    const terms = JSON.parse(process.env.FINANCE_NEWS_TERMS) as Record<string, string>;
    store.setNewsTerms(Object.entries(terms).map(([symbol, query]) => ({ symbol, query: String(query) })));
    log(`news search words from settings: ${Object.keys(terms).length} set`);
  } catch (e) {
    console.error(`FINANCE_NEWS_TERMS ignored: ${(e as Error).message}`);
  }
}

const adminNames = (process.env.FINANCE_ADMIN_KEYS ?? "").split(",").map((k) => k.trim().toLowerCase()).filter(Boolean);
const synced = store.syncEnvKeys(process.env, adminNames);
if (synced.active.length || synced.revoked.length) {
  log(`keys from variables: ${synced.active.length} active, ${synced.revoked.length} revoked`);
}
// Whether people's own keys still work as keys: decided before the first start makes any key, so a new
// server starts with accounts only and an updated one keeps everything connected working.
store.personKeyPolicy();
// A brand-new server (no key ever made) makes its owner's setup code once and writes it to a file in
// the data folder, readable only by the server's user; the log says where, never the code itself. The
// owner opens the site, which starts on this step while nobody has an account, and makes theirs with it.
if (store.listKeys().length === 0) {
  const file = join(cfg.dataDir, "first-key.txt");
  const key = store.createKey("owner", { scopes: ["read", "import", "reports", "categorize", "investments", "admin"], kind: "person", source: "cli", createdBy: "first start" });
  writeFileSync(file, `${key}\n`, { mode: 0o600 });
  log(`first start: a new, empty finance server with one user, the owner. The owner's setup code is in ${file}: open this server's address, make your account with it, then delete the file.`);
} else {
  const active = store.listKeys().filter((k) => !k.revokedAt && !(k.expiresAt && Date.parse(k.expiresAt) <= Date.now()));
  log(`keys: ${active.length} active`);
  if (!active.length) console.warn("No access keys yet. Create one with: npm run cli -- keys create <name>");
}

// FINANCE_PUBLIC_URL: this server's https address. With it, AI apps can connect by signing in (OAuth)
// as well as with a key in a header.
function publicUrl(): URL | null {
  const raw = process.env.FINANCE_PUBLIC_URL?.trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    log("sign-in for AI apps (OAuth) on");
    return u;
  } catch {
    console.error("FINANCE_PUBLIC_URL ignored: not an address");
    return null;
  }
}
const pub = publicUrl();
// People's accounts (email and password), one set for the whole server: accounts.db in the data folder.
const accounts = new Accounts({ dataDir: cfg.dataDir, root: store, publicUrl: pub, port: cfg.port });
// A locked-out admin with no shell on the machine: FINANCE_RESET_EMAIL and FINANCE_RESET_PASSWORD set
// that account's password once at start (each new pair once); remove both after signing in.
await accounts.init();
{
  const email = process.env.FINANCE_RESET_EMAIL?.trim(), pw = process.env.FINANCE_RESET_PASSWORD ?? "";
  if (email && pw) {
    const mark = createHash("sha256").update(`${email}\n${pw}`).digest("hex");
    if (store.getMeta("password_reset_from_settings") !== mark) {
      try {
        const done = await accounts.setPassword(email, pw);
        store.setMeta("password_reset_from_settings", mark);
        log(done ? "password reset from the settings: done for one account; remove FINANCE_RESET_EMAIL and FINANCE_RESET_PASSWORD now" : "password reset from the settings: no account has that email");
      } catch (e) {
        console.error(`password reset from the settings failed: ${(e as Error).message}`);
      }
    }
  }
}
const allowKeyInUrl = process.env.FINANCE_ALLOW_KEY_IN_URL === "1";
// Spaces: other households on this server, each in its own files (DATA_DIR/spaces/<id>). On unless
// FINANCE_SPACES=0, which serves the first space alone exactly as before (other spaces' files stay).
const spacesOn = process.env.FINANCE_SPACES?.trim() !== "0";
let spaces: Spaces | null = null;
if (spacesOn && !store.getMeta("spaces_backup_done")) {
  // Once, before the first start with spaces: a copy of the keys and sign-in file.
  const file = join(cfg.dataDir, "backups", "store-before-spaces.db");
  try {
    mkdirSync(dirname(file), { recursive: true });
    if (!existsSync(file)) store.backupTo(file);
    store.setMeta("spaces_backup_done", new Date().toISOString());
    log("spaces: the keys file was backed up to backups/store-before-spaces.db");
  } catch (e) {
    console.error(`spaces: backup before the first start failed: ${(e as Error).message}`);
  }
}
const oauth = spacesOn && pub
  ? setupOAuth(store, {
      byKey: (k) => {
        const s = spaces?.spaceOfKey(k);
        if (s) return s.disabled ? null : { space: s.id, store: spaces!.runtime(s.id)!.svc.store };
        return store.authorize(k) ? { space: "root", store } : null;
      },
      store: (s) => (s === "root" ? store : spaces && !spaces.isDisabled(s) ? (spaces.runtime(s)?.svc.store ?? null) : null),
    }, pub, log, accounts)
  : null;
const shared = (space: string) => (oauth ? { verify: oauth.verify, resourceMetadataUrl: oauth.resourceMetadataUrl, space } : null);
if (spacesOn) {
  spaces = new Spaces(store, cfg.dataDir, (s, id) => createApp(s, { allowKeyInUrl, trustProxy: cfg.trustProxy, publicUrl: pub, sharedOAuth: shared(id), accounts }));
  spaces.onRemoved = (id) => {
    accounts.remove(id);
    store.db.prepare("DELETE FROM oauth_tokens WHERE space = ?").run(id);
    store.db.prepare("DELETE FROM oauth_codes WHERE space = ?").run(id);
  };
  spaces.openAll();
  const n = spaces.list();
  log(`spaces: on, ${n.filter((s) => s.ready).length} other spaces${n.some((s) => !s.ready) ? `, ${n.filter((s) => !s.ready).length} invitations waiting` : ""}`);
}
// The demo on the sign-in page: on unless FINANCE_DEMO=0 or the owner switched it off in the settings.
const demoOn = () => process.env.FINANCE_DEMO?.trim() !== "0" && store.getMeta("demo") !== "off";
const demo = {
  router: demoRouter({ enabled: demoOn, makeApp: (s) => createApp(s, { demoVisitor: true }) }),
  enabled: demoOn,
  setEnabled: (on: boolean) => store.setMeta("demo", on ? "on" : "off"),
};
const rootApp = createApp(svc, {
  demo,
  allowKeyInUrl,
  trustProxy: cfg.trustProxy,
  publicUrl: pub,
  sharedOAuth: spacesOn ? shared("root") : null,
  spaces,
  accounts,
  mountAccounts: !spaces,
});
const front = (spaces ? createFront({ root: rootApp, spaces, oauth, publicUrl: pub, accounts, trustProxy: cfg.trustProxy }) : rootApp);
const server = createServer(front);
// Without this line a taken port would read as a server that is up.
server.on("error", (e: NodeJS.ErrnoException) => {
  console.error(`could not listen on ${cfg.host ?? "every address"}, port ${cfg.port}: ${e.code ?? e.message}`);
  process.exit(1);
});
server.listen({ port: cfg.port, host: cfg.host }, () => {
  log(`finance MCP server listening on ${cfg.host ?? "every address"}, port ${cfg.port} (MCP at POST /mcp, upload page at /upload)`);
  if (cfg.host === "127.0.0.1") log("only this machine can reach it; FINANCE_HOST=all opens it to others (put https in front first)");
  const backfill =
    process.env.FINANCE_CARD_BACKFILL ??
    Object.keys(process.env)
      .filter((k) => /^FINANCE_CARD_BACKFILL_\d+$/.test(k))
      .sort((a, b) => Number(a.split("_").pop()) - Number(b.split("_").pop()))
      .map((k) => process.env[k]!.trim())
      .join("");
  books
    .warmUp()
    .then(() => startLedgerCare({ own, dataDir: cfg.dataDir, log }))
    .then(async () => {
      // FINANCE_CHECK_AGAINST=<backup file name>: compares the live ledger with that backup, row by row.
      // "start" means the copy this start took before opening anything: it shows what this version changed.
      const raw = process.env.FINANCE_CHECK_AGAINST?.trim();
      const file = raw === "start" ? (startFolder ? `${startFolder}/ledger.db` : "") : raw;
      if (file) await compareWithBackup({ own, dataDir: cfg.dataDir, file, log });
    })
    .then(() => (backfill ? svc.applyCardBackfill(backfill) : undefined))
    .then(async () => {
      // A category plan from the settings (FINANCE_CATEGORY_PLAN, JSON with an id), applied once, after a
      // backup, with every row's former category kept in DATA_DIR/backups for the way back
      // (FINANCE_CATEGORY_PLAN_REVERT=<id>). Monthly totals before and after go to the log.
      const dir = join(cfg.dataDir, "backups");
      const revert = process.env.FINANCE_CATEGORY_PLAN_REVERT?.trim();
      const raw = process.env.FINANCE_CATEGORY_PLAN?.trim();
      if (!raw && !revert) return;
      const monthly = async () => new Map((await svc.monthsView(48)).months.map((m) => [m.month, m] as const));
      const pre = await monthly();
      try {
        if (revert) {
          const r = await svc.revertCategoryPlan(revert, dir);
          log(`category plan ${revert} taken back: ${r.moved} rows moved back; ${r.retired.join("; ") || "no categories retired"}`);
        } else {
          const plan = JSON.parse(raw!) as { id: string; steps: Array<Record<string, unknown>> };
          if (!plan.id || !Array.isArray(plan.steps)) throw new Error("FINANCE_CATEGORY_PLAN needs an id and steps");
          if ((JSON.parse(store.getMeta("category_plans_done") ?? "[]") as string[]).includes(plan.id)) return;
          backupNow({ own, dataDir: cfg.dataDir, log });
          store.backupTo(join(dir, `store-before-plan-${plan.id.replace(/[^\w.-]/g, "_")}.db`));
          const r = await svc.applyCategoryPlan(plan, dir);
          for (const line of r.log) detail(`category plan ${plan.id}: ${line}`);
          log(`category plan ${plan.id}: wallet links ${await svc.linkWalletPayments()}`);
        }
        const post = await monthly();
        const sh = (a: number) => (a / 100).toFixed(2);
        let same = 0;
        for (const [m, b] of post) {
          const a = pre.get(m);
          if (!a) continue;
          if (a.income === b.income && a.expenses === b.expenses) { same++; continue; }
          detail(`category plan month ${m}: income ${sh(a.income)} → ${sh(b.income)} (${sh(b.income - a.income)}), spending ${sh(a.expenses)} → ${sh(b.expenses)} (${sh(b.expenses - a.expenses)})`);
        }
        log(`category plan: ${same} months unchanged`);
        detail(`category plan: categories now: ${JSON.stringify(await books.categories())}`);
        // Rows per category (all accounts, all dates), and the investment rows shown apart.
        const counts = new Map<string, number>();
        for (const t of await books.ledger("1900-01-01", "2999-12-31")) if (!t.isOpening) counts.set(`${t.category ?? "ללא קטגוריה"}${t.categoryIsIncome ? " (הכנסה)" : ""}`, (counts.get(`${t.category ?? "ללא קטגוריה"}${t.categoryIsIncome ? " (הכנסה)" : ""}`) ?? 0) + 1);
        detail(`category plan rows per category: ${JSON.stringify(Object.fromEntries([...counts].sort((x, y) => y[1] - x[1])))}`);
      } catch (e) {
        log(`category plan failed: ${(e as Error).message}`);
      }
    })
    .then(async () => {
      // Counts only: how complete the data is, so a gap shows in the log after each deploy.
      const h = await svc.health();
      const acc = h.accounts.map((a) => `${a.name} ${a.rows} rows to ${a.last}`).join("; ");
      log(`data health: ${h.issues.length ? h.issues.join("; ") : "no issues"}`);
      detail(`data health: ${acc}`);
      for (const m of h.missingCardMonths.slice(-6)) detail(`data health: ${m.month} ${m.issuer} card bills without statement lines ₪${Math.round(m.unexplained / 100)}`);
      // Totals only (no names): the home page's month figures, so they can be checked after a deploy.
      const last = (await svc.trackingMonth()).month;
      const prev = (() => { const [y, m] = last.split("-").map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`; })();
      for (const month of [prev, last]) {
        const t = await svc.trackingMonth(month);
        const groups = t.groups.reduce((s, g) => s + g.amount, 0);
        const sh = (a: number) => (a / 100).toFixed(2);
        detail(`tracking check ${month}: ring ${sh(t.total)} fixed ${sh(t.fixed.expected)} groups ${sh(groups)} month ${sh(t.monthTotal)} groups ${t.groups.length} partial ${t.partial}`);
        const ch = await svc.fixedRuleChange(month);
        detail(`fixed rule (3 months in a row) ${month}: no longer fixed: ${ch.stopped.join("; ") || "none"} | newly fixed: ${ch.became.join("; ") || "none"}`);
      }
    })
    .then(() => runSelfCheck(svc, cfg.dataDir, process.env.FINANCE_SELF_CHECK?.trim()))
    .catch((e) => console.error(`start-up step failed: ${(e as Error).message}`));
});

async function shutdown(signal: string) {
  log(`${signal} received, shutting down`);
  server.close();
  await spaces?.closeAll();
  await books.close();
  ownInv.close();
  accounts.close();
  store.close();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
