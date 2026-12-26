import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { backupAtStart } from "../../src/start-backup.js";

describe("backup at start", () => {
  it("copies every database file, spaces included, and keeps the newest ten", () => {
    const dir = mkdtempSync(join(tmpdir(), "start-backup-"));
    writeFileSync(join(dir, "ledger.db"), "L");
    writeFileSync(join(dir, "ledger.db-wal"), "W");
    writeFileSync(join(dir, "first-key.txt"), "secret");
    mkdirSync(join(dir, "spaces", "s1"), { recursive: true });
    writeFileSync(join(dir, "spaces", "s1", "finance.db"), "S");
    mkdirSync(join(dir, "spaces", "s1", "backups"), { recursive: true });
    writeFileSync(join(dir, "spaces", "s1", "backups", "ledger-2026-01-01.db"), "old");
    const lines: string[] = [];
    const folder = backupAtStart(dir, (s) => lines.push(s))!;
    const root = join(dir, "backups", folder);
    expect(readFileSync(join(root, "ledger.db"), "utf8")).toBe("L");
    expect(readFileSync(join(root, "ledger.db-wal"), "utf8")).toBe("W");
    expect(readFileSync(join(root, "spaces", "s1", "finance.db"), "utf8")).toBe("S");
    expect(readdirSync(root)).not.toContain("first-key.txt");
    expect(readdirSync(join(root, "spaces", "s1"))).not.toContain("backups");
    expect(lines[0]).toMatch(/2 database files/);
    for (let i = 0; i < 12; i++) mkdirSync(join(dir, "backups", `start-2000-01-${String(i + 10)}`));
    backupAtStart(dir, () => {});
    expect(readdirSync(join(dir, "backups")).filter((n) => n.startsWith("start-"))).toHaveLength(10);
  });

  it("does nothing on an empty data folder", () => {
    const dir = mkdtempSync(join(tmpdir(), "start-backup-"));
    expect(backupAtStart(dir, () => {})).toBeNull();
  });
});

import { OwnLedger } from "../../src/ledger/own.js";
import { compareWithBackup } from "../../src/ledger/care.js";

describe("checking the ledger against this start's copy", () => {
  it("matches when nothing changed, and never reads outside backups", async () => {
    const dir = mkdtempSync(join(tmpdir(), "start-check-"));
    const first = new OwnLedger({ path: join(dir, "ledger.db") });
    await first.counts();
    await first.close();
    const folder = backupAtStart(dir, () => {})!;
    const own = new OwnLedger({ path: join(dir, "ledger.db") });
    const lines: string[] = [];
    const r = await compareWithBackup({ own, dataDir: dir, file: `${folder}/ledger.db`, log: (s) => lines.push(s) });
    expect(r?.ok).toBe(true);
    expect(await compareWithBackup({ own, dataDir: dir, file: "../../etc/passwd", log: (s) => lines.push(s) })).toBeNull();
    expect(await compareWithBackup({ own, dataDir: dir, file: "a/b/c.db", log: (s) => lines.push(s) })).toBeNull();
    await own.close();
  });
});

describe("a start copy with writes still in its -wal file", () => {
  it("is read whole, so it matches the live ledger", async () => {
    const dir = mkdtempSync(join(tmpdir(), "start-wal-"));
    const live = new OwnLedger({ path: join(dir, "ledger.db") });
    await live.addTransactions("בנק", [{ date: "2026-12-01", amount: -1000, payee: "Shop" }]);
    expect(live.counts().transactions).toBe(1);
    // Copy while the live ledger is still open, as a start copy taken before a checkpoint would be.
    const folder = backupAtStart(dir, () => {})!;
    const r = await compareWithBackup({ own: live, dataDir: dir, file: `${folder}/ledger.db`, log: () => {} });
    expect(r?.ok).toBe(true);
    await live.close();
  });
});
