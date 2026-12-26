import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { OwnLedger } from "../../src/ledger/own.js";
import { compareLedgers } from "../../src/ledger/compare.js";
import type { ParsedStatement } from "../../src/parse/statement.js";

const fresh = () => new OwnLedger({ path: join(mkdtempSync(join(tmpdir(), "own-")), "ledger.db") });
const card = (rows: Array<[string, number, string, string?]>): ParsedStatement =>
  ({ source: "max", kind: "card", txns: rows.map(([date, amount, payee, id]) => ({ date, amount, payee, importedId: id ?? `${date}|${amount}|${payee}` })) }) as unknown as ParsedStatement;

describe("own ledger", () => {
  it("imports once: a file sent again adds nothing", async () => {
    const l = fresh();
    const f = card([["2026-11-02", -5_000, "SUPER SHOP"], ["2026-11-03", -2_500, "cafe"]]);
    expect((await l.importStatement(f)).added).toBe(2);
    const again = await l.importStatement(f);
    expect(again).toMatchObject({ added: 0, duplicates: 2 });
    expect((await l.ledger("2026-01-01", "2026-12-31")).length).toBe(2);
    const preview = await l.importStatement(card([["2026-11-04", -100, "new"]]), { dryRun: true });
    expect(preview.added).toBe(1);
    expect((await l.ledger("2026-01-01", "2026-12-31")).length).toBe(2);
  });

  it("names payees in title case and finds them again in any case", async () => {
    const l = fresh();
    await l.importStatement(card([["2026-11-02", -5_000, "SUPER SHOP", "a"], ["2026-11-05", -1_000, "super shop", "b"]]));
    const rows = await l.ledger("2026-01-01", "2026-12-31");
    expect(new Set(rows.map((r) => r.payee))).toEqual(new Set(["Super Shop"]));
    expect(l.counts().payees).toBe(1);
  });

  it("categorizes a payee now and on later imports, a payee-and-amount rule first", async () => {
    const l = fresh();
    await l.importStatement(card([["2026-11-02", -5_000, "Shop", "a"]]));
    const r = await l.setPayeeCategory("Shop", "מזון");
    expect(r).toMatchObject({ updated: 1, rule: "created", income: false });
    await l.importStatement(card([["2026-11-09", -7_000, "Shop", "b"]]));
    const rows = await l.ledger("2026-01-01", "2026-12-31");
    expect(rows.every((x) => x.category === "מזון")).toBe(true);
    expect((await l.categories()).spending).toContain("מזון");
  });

  it("keeps budgets per category per month", async () => {
    const l = fresh();
    await l.importStatement(card([["2026-01-02", -5_000, "Shop", "a"]]));
    await l.setPayeeCategory("Shop", "מזון");
    const r = await l.setMonthlyBudgets([{ category: "מזון", amount: 250_000 }, { category: "אין כזו", amount: 1 }], "2026-03", "2026-05");
    expect(r.months?.count).toBe(3);
    expect(r.notFound).toEqual(["אין כזו"]);
    expect((await l.budgets("2026-04")).get("מזון")).toBe(250_000);
    expect((await l.budgets("2026-06")).size).toBe(0);
  });

  it("backs up to a file that holds the same rows", async () => {
    const l = fresh();
    await l.importStatement(card([["2026-11-02", -5_000, "Shop", "a"]]));
    const file = join(mkdtempSync(join(tmpdir(), "bk-")), "b.db");
    l.backupTo(file);
    expect(OwnLedger.countsOf(file)).toEqual(l.counts());
  });

  it("compares a backup with the live ledger: equal, then a change shows", async () => {
    const a = fresh();
    await a.importStatement(card([["2026-11-02", -5_000, "Shop", "a"], ["2026-11-03", -800, "Cafe", "b"]]));
    await a.setPayeeCategory("Shop", "מזון");
    const file = join(mkdtempSync(join(tmpdir(), "bk-")), "b.db");
    a.backupTo(file);
    const b = new OwnLedger({ path: file });
    const r = await compareLedgers(a, b);
    expect(r.ok).toBe(true);
    // A change on one side only shows as a difference.
    await b.setPayeeCategory("Cafe", "מסעדות");
    const r2 = await compareLedgers(a, b);
    expect(r2.ok).toBe(false);
    expect(r2.checks.find((c) => c.name === "every row identical")!.ok).toBe(false);
  });
});

describe("edits from the table", () => {
  it("lay over the ledger, survive a re-import and can be taken back", async () => {
    const { Store } = await import("../../src/store/db.js");
    const { EditedLedger } = await import("../../src/ledger/edited.js");
    const l = fresh();
    const store = new Store(join(mkdtempSync(join(tmpdir(), "st-")), "s.db"));
    const e = new EditedLedger(l, store, async () => new Set());
    const f = card([["2026-11-02", -5_000, "Shop", "a"]]);
    await e.importStatement(f);
    const [row] = await e.ledger("2026-01-01", "2026-12-31");
    store.setTxnEdit(row.key!, { amount: -6_000, payee: "Shop Ltd" }, "t");
    await e.importStatement(f);
    const after = await e.ledger("2026-01-01", "2026-12-31");
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ amount: -6_000, payee: "Shop Ltd", original: { amount: -5_000, payee: "Shop" } });
    expect((await e.accounts())[0].balance).toBe(-6_000);
    store.setTxnEdit(row.key!, { amount: null, payee: null }, "t");
    expect((await e.ledger("2026-01-01", "2026-12-31"))[0]).toMatchObject({ amount: -5_000, payee: "Shop" });
    expect(store.txnEdits().size).toBe(0);
  });
});
