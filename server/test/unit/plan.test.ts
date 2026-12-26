import { describe, expect, it } from "vitest";
import type { FinanceService } from "../../src/service.js";
import { getPlanJob, looksLikePlan, PlanSchema, startPlanJob, waitForPlanJob } from "../../src/plan.js";

const enc = (s: string) => new TextEncoder().encode(s);

describe("finance plan file", () => {
  it("is told apart from statement files", () => {
    expect(looksLikePlan(enc('{"kind":"finance-plan","version":1}'))).toBe(true);
    expect(looksLikePlan(enc("תאריך,סכום\n01/12/2026,10"))).toBe(false);
    expect(looksLikePlan(enc('{"other":1}'))).toBe(false);
  });
  it("fills empty steps and rejects a bad date", () => {
    const p = PlanSchema.parse({ kind: "finance-plan", version: 1 });
    expect(p.statements).toEqual([]);
    expect(p.set_payee_categories).toEqual([]);
    expect(() =>
      PlanSchema.parse({ kind: "finance-plan", version: 1, categorize_transactions: [{ date: "1.2.26", amount: -1, payee: "x", category: "y" }] }),
    ).toThrow();
  });
});

describe("plan job", () => {
  const plan = (extra: object = {}) =>
    enc(JSON.stringify({ kind: "finance-plan", version: 1, set_payee_categories: [{ payee: "a", category: "c" }], ...extra }));
  function fakeSvc(gate?: Promise<void>) {
    const calls: string[] = [];
    const svc = {
      importFile: async () => ({ account: "x", added: 1 }),
      books: {
        setPayeeCategories: async (items: { payee: string }[]) => {
          await gate;
          calls.push("payees");
          return items.map((i) => ({ payee: i.payee, updated: 2 }));
        },
        categorizeTransactions: async () => [],
        addTransactions: async () => ({ account: "ביט", added: 0, alreadyThere: 0 }),
      },
    } as unknown as FinanceService;
    return { svc, calls };
  }

  it("answers at once, runs on, and reports the result", async () => {
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const { svc, calls } = fakeSvc(gate);
    const { job, alreadyRunning } = startPlanJob(svc, "test", plan());
    expect(alreadyRunning).toBe(false);
    expect(job.status).toBe("running");
    expect(calls).toEqual([]);
    // a second upload while it runs gets the same job
    const again = startPlanJob(svc, "test", plan());
    expect(again.alreadyRunning).toBe(true);
    expect(again.job.id).toBe(job.id);
    open();
    const done = await waitForPlanJob(job.id);
    expect(done.status).toBe("done");
    expect(done.result?.payees.rowsUpdated).toBe(2);
    expect(getPlanJob(svc, job.id)?.finishedAt).toBeTruthy();
  });

  it("rejects a malformed plan in the upload's answer", () => {
    const { svc } = fakeSvc();
    expect(() => startPlanJob(svc, "test", enc('{"kind":"finance-plan","version":2}'))).toThrow();
  });

  it("records a failure", async () => {
    const { svc } = fakeSvc();
    (svc.books as unknown as { setPayeeCategories: () => Promise<never> }).setPayeeCategories = async () => {
      throw new Error("sync failed");
    };
    const { job } = startPlanJob(svc, "test", plan());
    const end = await waitForPlanJob(job.id);
    expect(end.status).toBe("failed");
    expect(end.error).toBe("sync failed");
  });
});
