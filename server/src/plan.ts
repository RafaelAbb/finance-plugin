import { randomUUID } from "node:crypto";
import { z } from "zod";
import { log } from "./log.js";
import type { FinanceService } from "./service.js";

/**
 * A one-time "finance plan": statement files and categorization steps in one JSON file, applied in
 * order. It exists so a person can apply a reviewed set of changes with a single upload, without an
 * agent pushing hundreds of tool calls. Every step is idempotent, so uploading the same plan twice
 * changes nothing the second time.
 */
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const PlanSchema = z.object({
  kind: z.literal("finance-plan"),
  version: z.literal(1),
  statements: z.array(z.object({ file_name: z.string().min(1).max(200), base64: z.string().min(1) })).max(100).default([]),
  set_payee_categories: z
    .array(z.object({ payee: z.string().min(1), category: z.string().min(1).max(60), income: z.boolean().optional() }))
    .max(2000)
    .default([]),
  categorize_transactions: z
    .array(z.object({ date: day, amount: z.number(), payee: z.string().min(1), category: z.string().min(1).max(60), notes: z.string().max(200).optional() }))
    .max(2000)
    .default([]),
  add_transactions: z
    .object({
      account: z.string().min(1).max(60),
      transactions: z
        .array(z.object({ date: day, amount: z.number(), payee: z.string().min(1).max(100), category: z.string().max(60).optional(), notes: z.string().max(200).optional() }))
        .max(1000),
    })
    .optional(),
});
export type Plan = z.infer<typeof PlanSchema>;

/** True when the uploaded bytes are a plan rather than a statement. */
export function looksLikePlan(bytes: Uint8Array): boolean {
  const head = new TextDecoder().decode(bytes.slice(0, 200)).replace(/^\uFEFF/, "").trimStart();
  return head.startsWith("{") && head.includes('"finance-plan"');
}

export function parsePlan(bytes: Uint8Array): Plan {
  return PlanSchema.parse(JSON.parse(new TextDecoder().decode(bytes).replace(/^\uFEFF/, "")));
}

export type PlanProgress = { step: "statements" | "payees" | "singles" | "add"; done: number; total: number };

export async function applyPlan(
  svc: FinanceService,
  author: string,
  input: Uint8Array | Plan,
  onProgress: (p: PlanProgress) => void = () => undefined,
) {
  const plan = input instanceof Uint8Array ? parsePlan(input) : input;
  const statements = [];
  for (const s of plan.statements) {
    onProgress({ step: "statements", done: statements.length, total: plan.statements.length });
    try {
      const r = (await svc.importFile({ author, fileName: s.file_name, bytes: new Uint8Array(Buffer.from(s.base64, "base64")) })) as {
        account?: string;
        added?: number;
      };
      statements.push({ file: s.file_name, account: r.account, added: r.added });
    } catch (e) {
      statements.push({ file: s.file_name, error: (e as Error).message });
    }
  }
  const payees = [];
  for (let i = 0; i < plan.set_payee_categories.length; i += 100) {
    onProgress({ step: "payees", done: i, total: plan.set_payee_categories.length });
    payees.push(...(await svc.books.setPayeeCategories(plan.set_payee_categories.slice(i, i + 100))));
  }
  onProgress({ step: "singles", done: 0, total: plan.categorize_transactions.length });
  const singles = plan.categorize_transactions.length
    ? await svc.books.categorizeTransactions(plan.categorize_transactions.map((t) => ({ ...t, amount: Math.round(t.amount * 100) })))
    : [];
  onProgress({ step: "add", done: 0, total: plan.add_transactions?.transactions.length ?? 0 });
  const added = plan.add_transactions
    ? await svc.books.addTransactions(
        plan.add_transactions.account,
        plan.add_transactions.transactions.map((t) => ({ ...t, amount: Math.round(t.amount * 100) })),
      )
    : null;
  const failed = (xs: ReadonlyArray<object>) =>
    xs.filter((x) => "error" in x).map((x) => String((x as { payee?: string; file?: string }).payee ?? (x as { file?: string }).file));
  return {
    kind: "plan" as const,
    statements: { files: statements.length, added: statements.reduce((n, s) => n + (s.added ?? 0), 0), failed: failed(statements) },
    payees: { count: payees.length, rowsUpdated: payees.reduce((n, p) => n + ("updated" in p ? p.updated : 0), 0), notFound: failed(payees) },
    singles: { count: singles.length, notFound: failed(singles).length },
    addedTransactions: added,
  };
}

export type PlanResult = Awaited<ReturnType<typeof applyPlan>>;

/**
 * A plan takes minutes on a small server (each step writes to the ledger), longer than a phone keeps
 * a request open. So the upload starts a job and answers at once; the page polls the job, and the
 * work goes on if the page is closed. One plan runs at a time. Jobs live in memory: after a
 * restart the page is told to upload again, which is safe because every step is idempotent.
 * Log lines carry counts only, never payees or amounts.
 */
export type PlanJob = {
  id: string;
  status: "running" | "done" | "failed";
  progress: PlanProgress | null;
  startedAt: string;
  finishedAt?: string;
  result?: PlanResult;
  error?: string;
};

// Each space's jobs apart: one space never sees, or waits for, another's.
const bySpace = new WeakMap<FinanceService, { jobs: Map<string, PlanJob>; current: PlanJob | null }>();
const allJobs = new Map<string, PlanJob>(); // for tests only (waitForPlanJob)
const slot = (svc: FinanceService) => {
  let s = bySpace.get(svc);
  if (!s) bySpace.set(svc, (s = { jobs: new Map(), current: null }));
  return s;
};

export function startPlanJob(svc: FinanceService, author: string, bytes: Uint8Array): { job: PlanJob; alreadyRunning: boolean } {
  const sp = slot(svc);
  if (sp.current?.status === "running") return { job: sp.current, alreadyRunning: true };
  const plan = parsePlan(bytes); // a malformed plan fails here, in the upload's own answer
  const job: PlanJob = { id: randomUUID(), status: "running", progress: null, startedAt: new Date().toISOString() };
  sp.jobs.set(job.id, job);
  allJobs.set(job.id, job);
  sp.current = job;
  const t0 = Date.now();
  log(
    `plan ${job.id.slice(0, 8)} started by ${author}: ${plan.statements.length} files, ${plan.set_payee_categories.length} payees, ` +
      `${plan.categorize_transactions.length} single rows, ${plan.add_transactions?.transactions.length ?? 0} added rows`,
  );
  let lastStep = "";
  applyPlan(svc, author, plan, (p) => {
    job.progress = p;
    if (p.step !== lastStep) {
      lastStep = p.step;
      log(`plan ${job.id.slice(0, 8)}: ${p.step} (${p.total})`);
    }
  })
    .then((result) => {
      job.status = "done";
      job.result = result;
      log(
        `plan ${job.id.slice(0, 8)} done in ${Math.round((Date.now() - t0) / 1000)}s: ${result.statements.added} rows added from ` +
          `${result.statements.files} files (${result.statements.failed.length} failed), ${result.payees.count} payees ` +
          `(${result.payees.rowsUpdated} rows, ${result.payees.notFound.length} not found), ${result.singles.count} single rows ` +
          `(${result.singles.notFound} not found), ${result.addedTransactions?.added ?? 0} rows added to an account`,
      );
    })
    .catch((e) => {
      job.status = "failed";
      job.error = (e as Error).message;
      log(`plan ${job.id.slice(0, 8)} failed after ${Math.round((Date.now() - t0) / 1000)}s: ${job.error}`);
    })
    .finally(() => {
      job.finishedAt = new Date().toISOString();
    });
  return { job, alreadyRunning: false };
}

export function getPlanJob(svc: FinanceService, id: string): PlanJob | undefined {
  return slot(svc).jobs.get(id);
}

/** For tests: wait until the running job ends. */
export async function waitForPlanJob(id: string, timeoutMs = 120_000): Promise<PlanJob> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const j = allJobs.get(id);
    if (!j) throw new Error("unknown job");
    if (j.status !== "running") return j;
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
}
