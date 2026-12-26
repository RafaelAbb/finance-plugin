import { AsyncLocalStorage } from "node:async_hooks";

const where = new AsyncLocalStorage<{ space: string }>();

/** Runs `fn` as work of one space: its log lines keep that space's details out of the server's log. */
export function inSpace<T>(space: string | null, fn: () => T): T {
  return space ? where.run({ space }, fn) : fn();
}

/** The space the current work belongs to, or null for the server's first space. */
export const currentSpace = () => where.getStore()?.space ?? null;

/** The server's own log lines. console.log/info/debug are silenced in the server (see index.ts),
 *  because libraries can print what they read there (file contents).
 *  Work done for a space other than the first writes no details at all: the server's log belongs to
 *  whoever runs the machine, and a space's people did not agree to show it counts, names or amounts. */
export function log(message: string) {
  const space = where.getStore()?.space;
  if (space) {
    if (/fail/i.test(message)) process.stdout.write(`space ${space}: a step failed (details kept inside the space)\n`);
    return;
  }
  process.stdout.write(`${message}\n`);
}

/** Lines with money or names (totals, category amounts, holdings): only with FINANCE_DETAIL_LOGS=1. */
export function logDetail(message: string) {
  if (process.env.FINANCE_DETAIL_LOGS === "1") log(message);
}
