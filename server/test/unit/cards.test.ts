import { describe, expect, it } from "vitest";
import type { LedgerTxn } from "../../src/ledger/model.js";
import {
  expensesByCategory,
  incomeVsExpenses,
  investmentsVsLastWeek,
  monthlyTotals,
  netWorthTrend,
  previousMonth,
  UNCATEGORIZED,
} from "../../src/dashboard/cards.js";

const t = (date: string, amount: number, extra: Partial<LedgerTxn> = {}): LedgerTxn => ({
  date,
  amount,
  account: "bank",
  payee: "x",
  category: null,
  categoryIsIncome: false,
  isTransfer: false,
  isOpening: false,
  detailOnly: false,
  ...extra,
});

const ledger: LedgerTxn[] = [
  t("2026-10-31", 500_000, { isOpening: true }),
  t("2026-11-05", -10_000, { category: "מזון" }),
  t("2026-11-10", 1_000_000, { payee: "salary" }),
  t("2026-11-11", 50_000, { payee: "bonus", category: "משכורת", categoryIsIncome: true }),
  t("2026-11-20", -30_000, { category: "דלק" }),
  t("2026-12-02", -300_000, { isTransfer: true }), // card bill from the bank
  t("2026-12-02", 300_000, { isTransfer: true, account: "card" }),
  t("2026-12-03", -20_000, { category: "מזון", account: "card" }),
  t("2026-12-04", -5_000),
  t("2026-12-10", 1_000_000, { payee: "salary" }),
  t("2026-12-12", 2_000, { category: "מזון", account: "card" }), // refund
];

describe("previousMonth", () => {
  it("wraps the year", () => {
    expect(previousMonth("2026-01")).toBe("2025-12");
    expect(previousMonth("2026-12")).toBe("2026-11");
  });
});

describe("incomeVsExpenses", () => {
  it("ignores transfers and opening balances, and treats a refund as less spending", () => {
    const c = incomeVsExpenses(ledger, "2026-12-15");
    expect(c.month).toBe("2026-12");
    expect(c.income).toBe(1_000_000);
    expect(c.expenses).toBe(23_000);
    expect(c.net).toBe(977_000);
    expect(c.previous).toEqual({ month: "2026-11", income: 1_050_000, expenses: 40_000, net: 1_010_000 });
  });
});

describe("expensesByCategory", () => {
  it("compares month to date with the same days of the previous month", () => {
    const c = expensesByCategory(ledger, "2026-12-15");
    expect(c.currentRange).toEqual(["2026-12-01", "2026-12-15"]);
    expect(c.previousRange).toEqual(["2026-11-01", "2026-11-15"]);
    const food = c.rows.find((r) => r.category === "מזון")!;
    expect(food).toMatchObject({ current: 18_000, previous: 10_000, change: 8_000, changePct: 80 });
    // Fuel on Nov 20 is outside the comparison window.
    expect(c.rows.find((r) => r.category === "דלק")).toBeUndefined();
    expect(c.rows.find((r) => r.category === UNCATEGORIZED)!.current).toBe(5_000);
    expect(c.uncategorizedShare).toBeCloseTo(21.7, 1);
  });

  it("caps the previous window at the end of a short month", () => {
    const c = expensesByCategory([], "2026-03-31");
    expect(c.previousRange).toEqual(["2026-02-01", "2026-02-28"]);
  });

  it("folds small categories into one row", () => {
    const many = Array.from({ length: 9 }, (_, i) => t("2026-12-05", -(i + 1) * 100, { category: `c${i}` }));
    const c = expensesByCategory(many, "2026-12-10", 4);
    expect(c.rows).toHaveLength(4);
    expect(c.rows[3].category).toBe("אחר");
    expect(c.totalCurrent).toBe(4500);
  });
});

describe("card bills and card statement detail", () => {
  const rows: LedgerTxn[] = [
    t("2026-12-02", -100_000, { category: "תשלום כרטיס אשראי", payee: 'ישראכרט בע"מ-י' }), // the bank paid the card
    t("2026-12-05", -30_000, { category: "מזון", detailOnly: true, account: "פירוט ישראכרט" }),
    t("2026-12-06", -20_000, { category: "דלק", detailOnly: true, account: "פירוט ישראכרט" }),
    t("2026-12-07", -40_000, { category: "העברה להשקעות" }), // bought securities: not spending
    t("2026-12-08", -10_000, { category: "חשמל" }),
  ];
  it("counts the bill as spending once, not the card detail or investments", () => {
    expect(incomeVsExpenses(rows, "2026-12-15").expenses).toBe(110_000);
  });
  it("shows the card detail by category and the unexplained rest of the bill", () => {
    const c = expensesByCategory(rows, "2026-12-15");
    const byName = Object.fromEntries(c.rows.map((r) => [r.category, r.current]));
    expect(byName).toEqual({ מזון: 30_000, דלק: 20_000, "אשראי ללא פירוט": 50_000, חשמל: 10_000 });
    expect(c.totalCurrent).toBe(110_000);
    expect(c.cardDetailCoverage).toBe(50);
  });
  it("keeps card detail out of net worth", () => {
    expect(netWorthTrend(rows, "2026-12-15", null, 1).current.cash).toBe(-150_000);
  });
});

describe("netWorthTrend", () => {
  it("sums every account up to each month end, opening balance included", () => {
    const c = netWorthTrend(ledger, "2026-12-15", null, 3);
    expect(c.points.map((p) => p.date)).toEqual(["2026-10-31", "2026-11-30", "2026-12-15"]);
    expect(c.points.map((p) => p.cash)).toEqual([500_000, 1_510_000, 2_487_000]);
    expect(c.investmentsIncluded).toBe(false);
  });

  it("adds investments from the chart at or before each date", () => {
    const chart = [
      { date: "2026-11-01", value: 1000, netPerformance: 0, totalInvestment: 1000 },
      { date: "2026-12-14", value: 1100, netPerformance: 100, totalInvestment: 1000 },
    ];
    const c = netWorthTrend(ledger, "2026-12-15", chart, 2);
    expect(c.points.map((p) => p.investments)).toEqual([0, 100_000, 110_000]);
    expect(c.current.total).toBe(2_487_000 + 110_000);
  });
});

describe("investmentsVsLastWeek", () => {
  it("reports market gain without counting new money", () => {
    const chart = [
      { date: "2026-12-14", value: 1000, netPerformance: 0, totalInvestment: 1000 },
      { date: "2026-12-15", value: 1100, netPerformance: 100, totalInvestment: 1000 },
      { date: "2026-12-21", value: 2150, netPerformance: 150, totalInvestment: 2000 }, // 1000 added
      { date: "2026-12-22", value: 2210, netPerformance: 210, totalInvestment: 2000 },
    ];
    const c = investmentsVsLastWeek(chart);
    expect(c).toMatchObject({ available: true, valueNow: 2210, valueWeekAgo: 1100, gainWeek: 110, gainWeekPct: 10 });
    expect(c.weekAgoDate).toBe("2026-12-15");
  });

  it("says why when there is no data", () => {
    expect(investmentsVsLastWeek(null, "not configured")).toEqual({ available: false, reason: "not configured" });
  });
});

describe("card bills matched to statement lines by bill date", () => {
  const bill = (date: string, amount: number, payee = 'ישראכרט בע"מ-י') => t(date, -amount, { category: "תשלום כרטיס אשראי", payee });
  const line = (date: string, amount: number, chargeDate?: string, category = "מזון") =>
    t(date, -amount, { account: "פירוט ישראכרט", detailOnly: true, category, ...(chargeDate ? { chargeDate } : {}) });

  it("a bill paying last month's purchases leaves nothing unexplained", () => {
    // Bill on Dec 2 for purchases made in November; December purchases go on the January bill.
    const rows = [bill("2026-12-02", 150_000), line("2026-11-10", 100_000, "2026-12-02"), line("2026-11-25", 50_000, "2026-12-02"), line("2026-12-05", 30_000, "2027-01-02")];
    const c = expensesByCategory(rows, "2026-12-20");
    expect(c.rows.find((r) => r.category === "אשראי ללא פירוט")).toBeUndefined();
    expect(c.cardDetailCoverage).toBe(100);
    expect(c.totalCurrent).toBe(30_000); // December's own purchases
  });

  it("without bill dates it falls back to purchase dates (the old behavior)", () => {
    const rows = [bill("2026-12-02", 150_000), line("2026-11-10", 100_000), line("2026-11-25", 50_000)];
    const c = expensesByCategory(rows, "2026-12-20");
    expect(c.rows.find((r) => r.category === "אשראי ללא פירוט")?.current).toBe(150_000);
  });

  it("a bill with no statement lines still shows as unexplained card spending", () => {
    const rows = [bill("2026-12-02", 80_000), line("2026-11-10", 50_000, "2026-12-02")];
    const c = expensesByCategory(rows, "2026-12-20");
    expect(c.rows.find((r) => r.category === "אשראי ללא פירוט")?.current).toBe(30_000);
  });

  it("one card's lines don't explain another card's bill", () => {
    const rows = [
      bill("2026-12-02", 50_000),
      line("2026-11-10", 80_000, "2026-12-02"), // more Isracard lines than the Isracard bill (a refund elsewhere)
      bill("2026-12-10", 45_000, "לאומי דביט"), // a debit card with no statement file
    ];
    const c = expensesByCategory(rows, "2026-12-20");
    expect(c.rows.find((r) => r.category === "אשראי ללא פירוט")?.current).toBe(45_000);
    expect(c.cardDetailCoverage).toBe(52.6);
  });

  it("income vs expenses counts the month's purchases, not the bill that pays last month's", () => {
    const rows = [
      bill("2026-11-02", 40_000),
      line("2026-10-20", 40_000, "2026-11-02"),
      line("2026-11-10", 100_000, "2026-12-02"),
      line("2026-11-25", 50_000, "2026-12-02"),
      bill("2026-12-02", 150_000),
      line("2026-12-05", 30_000, "2027-01-02"),
      t("2026-12-08", -10_000, { category: "חשמל" }),
    ];
    const c = incomeVsExpenses(rows, "2026-12-31");
    expect(c.expenses).toBe(40_000); // Dec purchases 30,000 + electricity 10,000
    expect(c.previous.expenses).toBe(150_000); // Nov purchases; the Nov 2 bill paid October's
    expect(c.expenses).toBe(expensesByCategory(rows, "2026-12-31").totalCurrent);
    expect(monthlyTotals(rows, "2026-12-31", 2).map((m) => m.expenses)).toEqual([40_000, 150_000]);
  });
});

describe("repeated installment lines", () => {
  it("a line seen on an earlier bill gets its own id on a later bill; the same bill twice stays one", async () => {
    const { Store } = await import("../../src/store/db.js");
    const { FinanceService } = await import("../../src/service.js");
    const store = new Store(":memory:");
    const svc = new FinanceService(store, {} as never, null);
    store.recordChargeDates([["isracard:abc", "2025-09-02"]]);
    const parsed = { kind: "card", txns: [{ importedId: "isracard:abc", chargeDate: "2025-10-02" }, { importedId: "isracard:def", chargeDate: "2025-10-02" }] };
    (svc as unknown as { separateRepeatedCardLines: (p: typeof parsed) => void }).separateRepeatedCardLines(parsed);
    expect(parsed.txns[0].importedId).toBe("isracard:abc~2025-10-02");
    expect(parsed.txns[1].importedId).toBe("isracard:def");
    const again = { kind: "card", txns: [{ importedId: "isracard:abc", chargeDate: "2025-09-02" }] };
    (svc as unknown as { separateRepeatedCardLines: (p: typeof again) => void }).separateRepeatedCardLines(again);
    expect(again.txns[0].importedId).toBe("isracard:abc");
  });
});
