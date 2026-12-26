import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { isInsurancePortfolio } from "./insurance.js";
import { parseStatementTable, type ParsedStatement, type StatementSource } from "./statement.js";
import { readTable } from "./table.js";

/** What an uploaded file holds: a statement, already parsed, or the rows of an insurance portfolio. */
export type UploadContent = { kind: "statement"; parsed: ParsedStatement } | { kind: "insurance"; rows: string[][] };

/** Reads one file in this thread. */
export async function readUploadHere(bytes: Uint8Array, source: StatementSource | "auto"): Promise<UploadContent> {
  const rows = await readTable(bytes);
  if (isInsurancePortfolio(rows)) return { kind: "insurance", rows };
  return { kind: "statement", parsed: parseStatementTable(rows, source) };
}

/** A real statement is read in well under a second; a file that takes this long is not one. */
const TIMEOUT_MS = 20_000;
const MAX_HEAP_MB = 512;
const AT_ONCE = 2;

let running = 0;
const waiting: Array<() => void> = [];

/**
 * Reads an uploaded file in a thread of its own, with a time and memory limit, two files at a time:
 * a broken or hostile file stops alone, and the server goes on answering everyone else. Run from
 * the TypeScript sources (tests, npm run dev) there is no compiled worker, so the file is read here.
 */
export async function readUpload(
  bytes: Uint8Array,
  source: StatementSource | "auto",
  opts: { timeoutMs?: number; worker?: URL } = {},
): Promise<UploadContent> {
  const compiled = import.meta.url.endsWith(".js");
  if (!compiled && !opts.worker) return readUploadHere(bytes, source);
  const file = opts.worker ?? new URL("./worker.js", import.meta.url);
  if (running >= AT_ONCE) await new Promise<void>((go) => waiting.push(go));
  else running++;
  try {
    return await inWorker(file, bytes, source, opts.timeoutMs ?? TIMEOUT_MS);
  } finally {
    const next = waiting.shift();
    if (next) next(); // its place passes on, so the count stays
    else running--;
  }
}

function inWorker(file: URL, bytes: Uint8Array, source: string, timeoutMs: number): Promise<UploadContent> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(fileURLToPath(file), { workerData: { bytes, source }, resourceLimits: { maxOldGenerationSizeMb: MAX_HEAP_MB } });
    const end = (fn: () => void) => {
      clearTimeout(timer);
      worker.removeAllListeners();
      worker.on("error", () => undefined); // a late error of a stopped worker is not ours any more
      void worker.terminate();
      fn();
    };
    const timer = setTimeout(() => end(() => reject(new Error("This file takes too long to read, so it was stopped. It is not a normal statement export."))), timeoutMs);
    worker.on("message", (m: { ok: true; content: UploadContent } | { ok: false; error: string }) => end(() => (m.ok ? resolve(m.content) : reject(new Error(m.error)))));
    worker.on("error", (e: NodeJS.ErrnoException) =>
      end(() => reject(new Error(e.code === "ERR_WORKER_OUT_OF_MEMORY" ? "This file needs too much memory to read. It is not a normal statement export." : "The file could not be read."))),
    );
    worker.on("exit", () => end(() => reject(new Error("The file could not be read."))));
  });
}
