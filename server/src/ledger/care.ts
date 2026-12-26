import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { compareLedgers, type LedgerComparison } from "./compare.js";
import { OwnLedger } from "./own.js";

const KEEP_BACKUPS = 14;
let lastComparison: LedgerComparison | null = null;
let lastBackup: { at: string; file: string; ok: boolean; detail: string } | null = null;

export const ledgerStatus = () => ({ comparison: lastComparison, backup: lastBackup });

/**
 * Daily care of the ledger: a copy of its file per day (the last 14 kept), each one opened again and
 * checked against the live file, so a backup is known to restore.
 */
export function startLedgerCare(o: { own: OwnLedger; dataDir: string; log: (s: string) => void }) {
  backupNow(o);
  setInterval(() => backupNow(o), 24 * 3600 * 1000).unref();
}

/**
 * Compares the live ledger with a backup file in DATA_DIR/backups, row by row (FINANCE_CHECK_AGAINST=<file
 * name>), and logs the result as counts only: to check that an update or a restore changed nothing.
 */
export async function compareWithBackup(o: { own: OwnLedger; dataDir: string; file: string; log: (s: string) => void }) {
  // A file in backups/, or one level down (a start copy: start-<time>/ledger.db); never outside it.
  const name = o.file.replace(/[^\w./-]/g, "").replace(/\.\.+/g, ".").replace(/^\/+/, "");
  if (name.split("/").length > 2) {
    o.log("ledger check: the file must be in backups/ or one folder below it");
    return null;
  }
  const path = join(o.dataDir, "backups", name);
  if (!name || !existsSync(path)) {
    o.log(`ledger check against ${name || "(empty)"}: no such file in backups`);
    return null;
  }
  // A throw-away copy is opened, so the backup itself is never written to.
  // Its -wal file too, when there is one: a raw copy taken before the database was opened can hold its
  // latest writes there.
  const tmp = join(mkdtempSync(join(tmpdir(), "ledger-check-")), "ledger.db");
  copyFileSync(path, tmp);
  for (const ext of ["-wal", "-shm"]) if (existsSync(path + ext)) copyFileSync(path + ext, tmp + ext);
  const copy = new OwnLedger({ path: tmp });
  try {
    const r = await compareLedgers(copy, o.own, [name, "live"]);
    lastComparison = r;
    o.log(`ledger check against ${name}: ${r.ok ? "ALL MATCH" : "DIFFERENCES"} (${r.firstMonth} to ${r.lastMonth})`);
    for (const c of r.checks) o.log(`ledger check against ${name}: ${c.ok ? "ok" : "DIFF"} ${c.name}: ${c.detail}`);
    return r;
  } finally {
    await copy.close();
    rmSync(dirname(tmp), { recursive: true, force: true });
  }
}

/** `record: false` for a space other than the first: its backup is not the server's status to show. */
export function backupNow(o: { own: OwnLedger; dataDir: string; log: (s: string) => void; record?: boolean }): boolean {
  const dir = join(o.dataDir, "backups");
  const file = join(dir, `ledger-${new Date().toISOString().slice(0, 10)}.db`);
  try {
    mkdirSync(dir, { recursive: true });
    if (existsSync(file)) rmSync(file);
    o.own.backupTo(file);
    // Restore test: open the copy as a ledger and compare its counts with the live file.
    const a = o.own.counts(), b = OwnLedger.countsOf(file);
    const ok = JSON.stringify(a) === JSON.stringify(b);
    const rec = { at: new Date().toISOString(), file: file.split("/").pop()!, ok, detail: `${b.transactions} transactions, ${b.accounts} accounts, ${b.budgets} budget cells` };
    if (o.record !== false) lastBackup = rec;
    o.log(`ledger backup ${rec.file}: ${ok ? "restore test ok" : "RESTORE TEST FAILED"} (${rec.detail})`);
    const old = readdirSync(dir).filter((f) => /^ledger-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort();
    for (const f of old.slice(0, Math.max(0, old.length - KEEP_BACKUPS))) rmSync(join(dir, f));
    return ok;
  } catch (e) {
    if (o.record !== false) lastBackup = { at: new Date().toISOString(), file: file.split("/").pop()!, ok: false, detail: (e as Error).message };
    o.log(`ledger backup failed: ${(e as Error).message}`);
    return false;
  }
}
