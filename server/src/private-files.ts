import { chmodSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";

const OUR_FOLDERS = ["backups", "spaces", "removed-spaces"];
const OUR_FILES = /^(.+\.db(-wal|-shm|-journal)?|first-key\.txt|category-plan-.+\.json|(own-)?settings-payees\.json|self-check\.done)$/;

/**
 * The data folder holds a household's money and keys: only the user the server runs as may read it.
 * New files get that from the umask; files an earlier version made are put right at each start. Only
 * the server's own files and folders are touched, in case the data folder holds other things too. On a
 * system without such permissions (Windows), or a file owned by someone else, nothing changes.
 */
export function keepPrivate(dataDir: string) {
  process.umask(0o077);
  const quietly = <T>(fn: () => T): T | undefined => {
    try {
      return fn();
    } catch {
      return undefined; // not ours to change, or gone meanwhile
    }
  };
  const list = (dir: string) => quietly(() => readdirSync(dir, { withFileTypes: true })) ?? [];
  const all = (dir: string) => {
    quietly(() => chmodSync(dir, 0o700));
    for (const e of list(dir)) {
      if (e.isDirectory()) all(join(dir, e.name));
      else if (e.isFile()) quietly(() => chmodSync(join(dir, e.name), 0o600));
    }
  };
  if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true });
  for (const e of list(dataDir)) {
    if (e.isDirectory() && OUR_FOLDERS.includes(e.name)) all(join(dataDir, e.name));
    else if (e.isFile() && OUR_FILES.test(e.name)) quietly(() => chmodSync(join(dataDir, e.name), 0o600));
  }
}
