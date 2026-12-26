import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { OwnLedger } from "../../src/ledger/own.js";
import { EditedLedger } from "../../src/ledger/edited.js";
import { Store } from "../../src/store/db.js";
import { FinanceService } from "../../src/service.js";
import { classify } from "../../src/model/views.js";
import { parseStatementTable } from "../../src/parse/statement.js";

const dir = () => mkdtempSync(join(tmpdir(), "plan-"));
function setup() {
  const d = dir();
  const own = new OwnLedger({ path: join(d, "ledger.db") });
  const store = new Store(":memory:");
  const books = new EditedLedger(own, store, async () => new Set((await own.categories()).income));
  return { d, own, store, svc: new FinanceService(store, books, null) };
}
const add = (own: OwnLedger, account: string, rows: Array<[string, number, string, string]>) =>
  own.addTransactions(account, rows.map(([date, amount, payee, category]) => ({ date, amount, payee, category })));

describe("bank rows always counted", () => {
  // The rule: every shekel that leaves the bank is spending, apart from card bills (their lines count
  // instead), currency exchange and money put into investments.
  const bank = parseStatementTable(
    [
      ["תאריך", "תיאור", "סכום", "יתרה"],
      ["01/12/2026", "יתרה", "0", "50000"],
      ["02/12/2026", "העברה דיגיטל", "-1500", "48299"],
      ["03/12/2026", "העברה לדוגמה", "-500", "47799"],
      ["04/12/2026", "משיכת מזומן", "-200", "47599"],
      ["05/12/2026", "בנק לדוגמה-ביט", "-100", "47499"],
      ["06/12/2026", "משכנתא", "-4000", "43499"],
      ["07/12/2026", "תשלום שלא נראה קודם", "-77", "43422"],
      ["08/12/2026", "ישראכרט", "-2000", "41422"],
      ["09/12/2026", 'המרת מט"ח', "-1000", "40422"],
      ["10/12/2026", 'קניה ני"ע', "-3000", "37422"],
    ],
    "leumi",
  );
  it("counts every outgoing bank row as spending except card bills, currency exchange and investments", async () => {
    const { own } = setup();
    await own.importStatement(bank);
    const rows = (await own.ledger("2026-01-01", "2026-12-31")).filter((t) => t.amount < 0 && !t.isOpening);
    const notCounted = rows.filter((t) => classify(t) !== "spending").map((t) => t.payee).sort();
    expect(notCounted).toEqual(['המרת מט"ח', "ישראכרט", 'קניה ני"ע'].sort());
    expect(rows.filter((t) => classify(t) === "spending")).toHaveLength(6);
  });
  it("a bank transfer of unknown purpose counts in either its own category or לבירור", () => {
    for (const category of ["מעבר בין חשבונות", "לבירור", "משיכת מזומן", null]) {
      expect(classify({ date: "2026-12-02", amount: -1500, payee: "העברה דיגיטל", account: "בנק", category } as never)).toBe("spending");
    }
  });
});

describe("category plan", () => {
  async function seeded() {
    const s = setup();
    await add(s.own, "כרטיס", [
      ["2026-10-02", -5_000, "תחנת דלק", "דלק, חשמל וגז"],
      ["2026-10-03", -9_000, "חברת חשמל", "דלק, חשמל וגז"],
      ["2026-10-04", -2_000, "מספרה", "ספר"],
      ["2026-10-05", -3_000, "קרם", "קוסמטיקה וטיפוח"],
      ["2026-11-02", -1_500, "שונה", "שונות"],
    
    ]);
    // Money in from a wallet, filed as income: it becomes a refund once moved.
    await add(s.own, "בנק", [["2026-11-05", 10_000, "מישהו בביט", "ביט"], ["2026-11-06", 50_000, "מילואים", "מילואים"]]);
    return s;
  }
  const plan = {
    id: "t1",
    steps: [
      { op: "split", from: "דלק, חשמל וגז", match: "חשמל", to: "חשמל, מים וגז" },
      { op: "merge", from: ["דלק, חשמל וגז"], to: "רכב ותחבורה" },
      { op: "merge", from: ["קוסמטיקה וטיפוח", "ספר"], to: "טיפוח" },
      { op: "merge", from: ["שונות", "ביט"], to: "לבירור" },
      { op: "merge", from: ["מילואים"], to: "הכנסה חד-פעמית" },
      { op: "create", to: "מעבר בין חשבונות" },
      { op: "retire", name: "Starting Balances" },
    ],
  };

  it("keeps every row, renames and merges, and moves wallet money in from income to a refund", async () => {
    const { svc, own, d } = await seeded();
    const before = await own.ledger("2026-01-01", "2026-12-31");
    const r = await svc.applyCategoryPlan(plan, join(d, "backups"));
    expect(r.skipped).toBe(false);
    const after = await own.ledger("2026-01-01", "2026-12-31");
    expect(after).toHaveLength(before.length);
    expect(after.reduce((a, t) => a + t.amount, 0)).toBe(before.reduce((a, t) => a + t.amount, 0));
    const cat = (p: string) => after.find((t) => t.payee === p)!;
    expect(cat("תחנת דלק").category).toBe("רכב ותחבורה");
    expect(cat("חברת חשמל").category).toBe("חשמל, מים וגז");
    expect(cat("מספרה").category).toBe("טיפוח");
    expect(cat("מישהו בביט")).toMatchObject({ category: "לבירור", categoryIsIncome: false });
    expect(classify(cat("מישהו בביט"))).toBe("refund");
    expect(cat("מילואים")).toMatchObject({ category: "הכנסה חד-פעמית", categoryIsIncome: true });
    const cats = await own.categories();
    expect(cats.spending).toEqual(expect.arrayContaining(["רכב ותחבורה", "חשמל, מים וגז", "טיפוח", "לבירור", "מעבר בין חשבונות"]));
    for (const gone of ["דלק, חשמל וגז", "ספר", "קוסמטיקה וטיפוח", "שונות", "ביט"]) expect([...cats.spending, ...cats.income]).not.toContain(gone);
    // Runs once.
    expect((await svc.applyCategoryPlan(plan, join(d, "backups"))).skipped).toBe(true);
  });

  it("turns an old name picked on a page left open into its new name, and refuses a name that is gone", async () => {
    const { svc, d } = await seeded();
    await svc.applyCategoryPlan(plan, join(d, "backups"));
    expect(await svc.pickedCategory("ספר")).toBe("טיפוח");
    expect(await svc.pickedCategory("טיפוח")).toBe("טיפוח");
    await expect(svc.pickedCategory("אין כזו")).rejects.toThrow(/לא קיימת/);
    const row = (await svc.books.ledger("2026-01-01", "2026-12-31")).find((t) => t.payee === "שונה")!;
    const r = await svc.editRow(row.key!, { category: "שונות" }, "test");
    expect(r.row?.category).toBe("לבירור");
    expect((await svc.books.categories()).spending).not.toContain("שונות");
  });

  it("is taken back to the same rows and categories", async () => {
    const { svc, own, d } = await seeded();
    const key = (t: { account: string; importedId?: string | null; category?: string | null; categoryIsIncome?: boolean }) => `${t.account}|${t.importedId}|${t.category}|${t.categoryIsIncome}`;
    const before = (await own.ledger("2026-01-01", "2026-12-31")).map(key).sort();
    const catsBefore = await own.categories();
    await svc.applyCategoryPlan(plan, join(d, "backups"));
    await svc.revertCategoryPlan("t1", join(d, "backups"));
    expect((await own.ledger("2026-01-01", "2026-12-31")).map(key).sort()).toEqual(before);
    expect(await own.categories()).toEqual(catsBefore);
  });

  it("adds a merged category's budget to the target's", async () => {
    const own = new OwnLedger({ path: join(dir(), "ledger.db") });
    await add(own, "כרטיס", [["2026-11-02", -100, "a", "ספר"], ["2026-11-03", -100, "b", "טיפוח"]
    ]);
    await own.setMonthlyBudgets([{ category: "ספר", amount: 1_000 }, { category: "טיפוח", amount: 2_000 }], "2026-11", "2026-11");
    await own.mergeCategories(["ספר"], "טיפוח");
    expect((await own.budgets("2026-11")).get("טיפוח")).toBe(3_000);
  });
});

describe("wallet payments", () => {
  it("marks the card line that paid a wallet payment, so the money counts once", async () => {
    const prev = process.env.FINANCE_SPEND_ONLY_ACCOUNTS;
    process.env.FINANCE_SPEND_ONLY_ACCOUNTS = "ביט";
    try {
      const { svc, own } = setup();
      await add(own, "ביט", [["2026-11-02", -12_000, "Hair", "טיפוח"]]);
      await add(own, "כרטיס", [["2026-11-03", -12_000, "BIT payment", "העברת כספים"], ["2026-11-03", -12_000, "Shop", "קניות"]
    ]);
      expect(await svc.linkWalletPayments()).toBe(1);
      const rows = await svc.books.ledger("2026-01-01", "2026-12-31");
      const spending = rows.filter((t) => classify(t) === "spending");
      expect(spending.map((t) => t.payee).sort()).toEqual(["Hair", "Shop"]);
    } finally {
      process.env.FINANCE_SPEND_ONLY_ACCOUNTS = prev;
    }
  });
});

describe("money put into investments", () => {
  it("is shown apart: net of what came back, never spending or income, old names included", async () => {
    const { investedIn } = await import("../../src/model/tracking.js");
    const t = (date: string, amount: number, category: string) => ({ date, amount, payee: "x", account: "בנק", category }) as never;
    const rows = [t("2026-12-02", -300_000, "השקעות"), t("2026-12-03", -100_000, 'המרות למט"ח'), t("2026-12-04", 50_000, "העברה להשקעות"), t("2026-11-04", -999, "השקעות"), t("2026-12-05", -700, "מזון")];
    for (const r of rows.slice(0, 3)) expect(classify(r)).toBe("movement");
    const v = investedIn(rows, "2026-12-01", "2026-12-31");
    expect(v).toMatchObject({ putIn: 400_000, cameBack: 50_000, amount: 350_000 });
    expect(v.categories.map((c) => [c.name, c.amount])).toEqual([["השקעות", 250_000], ['המרות למט"ח', 100_000]]);
  });
});
