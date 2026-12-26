import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";

const KEEP = 10;

/**
 * Before the server opens anything: a plain copy of every SQLite file in the data folder (with its
 * -wal and -shm files) into backups/start-<time>/, so any change a new version makes to stored data
 * can be undone by putting the copy back. Runs before the databases are opened, so nothing is half
 * written. The newest 10 start copies are kept. Returns the folder name, or null when there was nothing.
 */
export function backupAtStart(dataDir: string, log: (s: string) => void): string | null {
  if (!existsSync(dataDir)) return null;
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      const st = statSync(p);
      if (st.isDirectory()) {
        if (name === "backups") continue; // backups, the first space's and every other space's
        walk(p);
      } else if (/\.db(-wal|-shm)?$/.test(name)) files.push(p);
    }
  };
  walk(dataDir);
  if (!files.some((f) => f.endsWith(".db"))) return null;
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const folder = `start-${stamp}`;
  const root = join(dataDir, "backups", folder);
  let bytes = 0;
  for (const f of files) {
    const to = join(root, relative(dataDir, f));
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(f, to);
    bytes += statSync(f).size;
  }
  log(`start backup ${folder}: ${files.filter((f) => f.endsWith(".db")).length} database files, ${Math.round(bytes / 1024)} KB`);
  const old = readdirSync(join(dataDir, "backups")).filter((n) => /^start-/.test(n)).sort();
  for (const n of old.slice(0, Math.max(0, old.length - KEEP))) rmSync(join(dataDir, "backups", n), { recursive: true, force: true });
  return folder;
}
