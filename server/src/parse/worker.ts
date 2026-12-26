import { parentPort, workerData } from "node:worker_threads";
import { readUploadHere } from "./read-upload.js";
import type { StatementSource } from "./statement.js";

// One uploaded file, read in a thread of its own (see read-upload.ts). Libraries can print what they
// read, and this thread reads nothing but someone's file: it writes nothing to the log.
console.log = console.info = console.debug = console.warn = console.error = () => undefined;

const { bytes, source } = workerData as { bytes: Uint8Array; source: StatementSource | "auto" };
try {
  parentPort!.postMessage({ ok: true, content: await readUploadHere(bytes, source) });
} catch (e) {
  parentPort!.postMessage({ ok: false, error: (e as Error).message });
}
