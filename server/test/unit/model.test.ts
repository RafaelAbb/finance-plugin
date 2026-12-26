import { describe, expect, it } from "vitest";
import type { LedgerTxn } from "../../src/ledger/model.js";
import { excessCash, goalsView, parseRental, pensionView, rentalView, taxChecklist } from "../../src/model/extras.js";
import { cardCycles, detectRecurring, forecast, nextMonthly } from "../../src/model/recurring.js";
import { categoryBreakdown, classify, coverage, coverageNote, queryTransactions } from "../../src/model/views.js";
import { debitCards, spendingInRange, spendingTotal } from "../../src/dashboard/cards.js";
import { findAlerts } from "../../src/reports/weekly.js";
import { isAboutHolding } from "../../src/reports/news.js";

const t = (date: string, amount: number, extra: Partial<LedgerTxn> = {}): LedgerTxn => ({
  date,
  amount,
  account: "bank",
  payee: "x",
  category: "שונות",
  categoryIsIncome: false,
  isTransfer: false,
  isOpening: false,
  detailOnly: false,
  ...extra,
});
const monthly = (day: number, n: number, amount: number, extra: Partial<LedgerTxn>) =>
  Array.from({ length: n }, (_, i) => {
    const m = 12 - n + i + 1; // ends in December 2026
    return t(`2026-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}`, amount, extra);
  });

describe("classify", () => {
  it("gives every row one meaning", () => {
    expect(classify(t("2026-12-01", -100))).toBe("spending");
    expect(classify(t("2026-12-01", 100))).toBe("refund");
    expect(classify(t("2026-12-01", 100, { category: "משכורת", categoryIsIncome: true }))).toBe("income");
    expect(classify(t("2026-12-01", -100, { category: "תשלום כרטיס אשראי" }))).toBe("card-bill");
    expect(classify(t("2026-12-01", -100, { category: "העברה להשקעות" }))).toBe("movement");
    expect(classify(t("2026-12-01", -100, { isTransfer: true }))).toBe("transfer");
  });
});

describe("queryTransactions", () => {
  it("filters, totals, and says how many card bills it left out", () => {
    const rows = [
      t("2026-12-01", -10_000, { payee: "סופר", category: "מזון" }),
      t("2026-12-02", -50_000, { payee: "ישראכרט", category: "תשלום כרטיס אשראי" }),
      t("2026-12-03", 200_000, { payee: "משכורת", category: "משכורת", categoryIsIncome: true }),
    ];
    const r = queryTransactions(rows, { from: "2026-12-01", to: "2026-12-31" });
    expect(r.count).toBe(2);
    expect(r.totals).toEqual({ spending: 10_000, income: 200_000 });
    expect(r.leftOut).toMatch(/^1 card bill/);
    expect(queryTransactions(rows, { from: "2026-12-01", to: "2026-12-31", search: "סופ" }).rows[0].payee).toBe("סופר");
  });
});

describe("detectRecurring", () => {
  it("finds a monthly charge, its next date and a price rise", () => {
    const rows = [...monthly(10, 5, -9_900, { payee: "סלולר" }).slice(0, 4), t("2026-12-10", -11_900, { payee: "סלולר" })];
    const r = detectRecurring(rows, "2026-12-20");
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ every: "month", nextDate: "2027-01-10", increased: true, previousAmount: 9_900, lastAmount: 11_900 });
  });

  it("ignores a shop with amounts all over the place, and a charge that stopped", () => {
    const shop = [-5_000, -32_000, -9_000, -61_000, -12_000].map((a, i) => t(`2026-${String(8 + i).padStart(2, "0")}-05`, a, { payee: "סופר" }));
    const stopped = monthly(1, 4, -5_000, { payee: "מנוי" }).map((x, i) => ({ ...x, date: `2026-0${3 + i}-01` }));
    expect(detectRecurring([...shop, ...stopped], "2026-12-20")).toEqual([]);
  });

  it("lists installments with what is left", () => {
    const rows = [t("2026-10-04", -15_400, { payee: "ביטוח רכב", detailOnly: true, account: "פירוט ישראכרט", notes: "תשלום 2 מתוך 12", chargeDate: "2026-12-02" })];
    const r = detectRecurring(rows, "2026-12-20");
    expect(r[0]).toMatchObject({ kind: "installment", remaining: 10, nextDate: "2027-01-02" });
  });
});

describe("cardCycles and forecast", () => {
  const rows = [
    t("2026-09-30", 2_000_000, { isOpening: true }),
    ...monthly(2, 3, -400_000, { payee: 'ישראכרט בע"מ', category: "תשלום כרטיס אשראי" }),
    ...monthly(10, 4, -300_000, { payee: "משכנתא", category: "משכנתא" }),
    ...monthly(1, 3, 1_500_000, { payee: "משכורת", category: "משכורת", categoryIsIncome: true }),
    t("2026-12-15", -45_000, { account: "פירוט ישראכרט", detailOnly: true, chargeDate: "2027-01-02" }),
  ];

  it("knows each card's bill day and the next bill from statement lines", () => {
    const c = cardCycles(rows, "2026-12-20");
    // The statement stops on Dec 15, before the cycle closes, so the average bill stands in for the known lines.
    expect(c[0]).toMatchObject({ issuer: "ישראכרט", billDay: 2, statementUpTo: "2026-12-15", nextBill: { date: "2027-01-02", known: 45_000, expected: 400_000, basis: "statement and average" } });
    const closed = cardCycles([...rows, t("2026-12-29", -10_000, { account: "פירוט ישראכרט", detailOnly: true, chargeDate: "2027-01-02" })], "2026-12-30");
    expect(closed[0].nextBill).toMatchObject({ known: 55_000, expected: 55_000, basis: "statement" });
  });

  it("leaves a debit card's lines to the debit rows and keeps them out of the card company's cycle", () => {
    const debitRows = [
      ...rows,
      ...[0, 1, 2, 3].map((i) => t(`2026-1${i % 3}-0${i + 3}`, -12_300 - i, { account: "פירוט מקס", detailOnly: true, notes: "כרטיס 1234" })),
      ...[0, 1, 2, 3].map((i) => t(`2026-1${i % 3}-0${i + 5}`, -12_300 - i, { payee: "לאומי דביט", category: "תשלום כרטיס אשראי" })),
    ];
    expect([...debitCards(debitRows)]).toEqual(["1234"]);
    expect(cardCycles(debitRows, "2026-12-20").map((c) => c.issuer)).not.toContain("דביט");
  });

  it("projects the bank balance with charges, card bills and regular income", () => {
    const f = forecast(rows, "2026-12-20", ["bank"], 30);
    expect(f.upcoming.map((u) => [u.date, u.kind])).toEqual([
      ["2027-01-01", "income"],
      ["2027-01-02", "card-bill"],
      ["2027-01-10", "recurring"],
    ]);
    expect(f.points.at(-1)!.balance).toBe(f.startBalance + 1_500_000 - 400_000 - 300_000);
    expect(f.uncertain).toEqual([]);
  });

  it("counts income from today on, and leaves irregular income out of the balance", () => {
    const irregular = [...rows, t("2026-10-05", 500_00, { payee: "מילואים", category: "מילואים", categoryIsIncome: true }), t("2026-11-05", 1_000_00, { payee: "מילואים", category: "מילואים", categoryIsIncome: true }), t("2026-12-05", 1_500_00, { payee: "מילואים", category: "מילואים", categoryIsIncome: true })];
    const f = forecast(irregular, "2026-12-20", ["bank"], 30, "2026-12-24");
    expect(f.from).toBe("2026-12-24");
    expect(f.to).toBe("2027-01-23");
    expect(f.balanceDate).toBe("2026-12-20");
    expect(f.uncertain.map((u) => u.payee)).toEqual(["מילואים"]);
    expect(f.upcoming.filter((u) => u.kind === "income").map((u) => u.payee)).toEqual(["משכורת"]);
  });

  it("measures cash above a buffer of months of spending", () => {
    const c = excessCash(rows, "2026-12-20", ["bank"], 1);
    expect(c.buffer).not.toBeNull();
    expect(c.excess).toBe(Math.max(0, c.lowest30 - c.buffer!));
  });
});

describe("rental, goals, pension, tax", () => {
  it("shows rent, and costs and net only once the costs are confirmed", () => {
    const rows = [...monthly(15, 3, 680_000, { payee: "שיק", category: "הכנסה משכירות", categoryIsIncome: true }), t("2026-12-10", -50_000, { category: "ועד בית" })];
    const unknown = rentalView(rows, "2026-12-20", parseRental(undefined));
    expect(unknown.rent12).toBe(2_040_000);
    expect(unknown.net12).toBeNull();
    const known = rentalView(rows, "2026-12-20", parseRental(JSON.stringify({ costCategories: ["ועד בית"], costsConfirmed: true, value: 1_500_000 })));
    expect(known.net12).toBe(1_990_000);
    expect(known.netYieldPct).toBeCloseTo(1.33, 2);
  });

  it("follows a goal's weekly progress and finish date", () => {
    const g = goalsView([{ id: 1, name: "חופשה", target: 10_000, source: "account:חיסכון", current: null, deadline: null, createdAt: "" }], "2026-12-20", (_s, d) => {
      const weeks = Math.round((Date.parse("2026-12-20") - Date.parse(d)) / (7 * 86_400_000));
      return 6_000 - weeks * 500;
    });
    expect(g[0].currentValue).toBe(6_000);
    expect(g[0].perWeek).toBe(500);
    expect(g[0].expectedFinish).toBe("2027-02-14");
  });

  it("prices each product's fees against the market average", () => {
    const p = pensionView(
      [{ provider: "קרן א", kind: "pension", name: "", balance: 200_000, feeDeposit: 2, feeBalance: 0.3, monthlyDeposit: 3_000, track: null, asOf: null }],
      [{ kind: "pension", feeDeposit: 1, feeBalance: 0.2, return5y: null, source: "test", asOf: "2026-12-01" }],
    );
    expect(p.products[0].yearlyFees).toBe(1_320);
    expect(p.products[0].extraPerYear).toBe(560);
  });

  it("lists tax refund signs with their evidence", () => {
    const rows = [
      ...monthly(1, 6, 1_000_000, { payee: "מעסיק א", category: "משכורת", categoryIsIncome: true }),
      t("2026-03-01", 900_000, { payee: "מעסיק ב", category: "משכורת", categoryIsIncome: true }),
      t("2026-05-01", 200_000, { payee: "מילואים", category: "מילואים", categoryIsIncome: true }),
    ];
    const c = taxChecklist(rows, 2026);
    expect(c.items.filter((i) => i.likely).map((i) => i.topic)).toEqual(["יותר ממעסיק אחד בשנה, או מעבר עבודה", "חודשים בלי משכורת", "שירות מילואים"]);
  });
});

describe("nextMonthly", () => {
  it("keeps the day, or the month's last day", () => {
    expect(nextMonthly("2026-01-31")).toBe("2026-02-28");
    expect(nextMonthly("2026-12-10")).toBe("2027-01-10");
  });
});

describe("debit cards, coverage, alert sizes and news relevance", () => {
  it("counts a debit card's purchase once: its line explains the bank's debit row", () => {
    const rows = [
      ...[3, 4, 5].map((d) => t(`2026-1${d - 3}-03`, -30_000, { account: "פירוט מקס", detailOnly: true, notes: "כרטיס 1234", payee: "חדר כושר", category: "ספורט" })),
      ...[3, 4, 5].map((d) => t(`2026-1${d - 3}-04`, -30_000, { payee: "לאומי דביט", category: "תשלום כרטיס אשראי" })),
    ];
    expect(spendingTotal(spendingInRange(rows, "2026-12-01", "2026-12-31"))).toBe(30_000);
  });

  it("marks a period partial when a card statement in use stops before it ends", () => {
    const rows = [
      t("2026-12-20", -1_000),
      t("2026-10-31", -2_000, { account: "פירוט ישראכרט", detailOnly: true }),
      t("2026-12-05", -2_000, { account: "פירוט מקס", detailOnly: true }),
      t("2025-01-10", -2_000, { account: "כרטיס ישן", detailOnly: true }),
    ];
    const c = coverage(rows, "2026-12-20");
    expect(c.completeUpTo).toBe("2026-10-31");
    expect(c.missing.map((m) => m.account)).toEqual(["פירוט מקס", "פירוט ישראכרט"]);
    expect(coverageNote(c)).toContain("פירוט ישראכרט אחרי 31.10.2026");
  });

  it("skips small budget overruns and keeps high for a real sum", () => {
    const rows = [
      t("2026-12-05", -5_025, { category: "עמלות בנק" }),
      t("2026-12-05", -220_000, { category: "לימודים" }),
      t("2026-12-05", -150_000, { category: "מזון" }),
    ];
    const budgets = new Map([["עמלות בנק", 5_000], ["לימודים", 5_000], ["מזון", 40_000]]);
    const a = findAlerts(rows, "2026-12-01", "2026-12-07", budgets).filter((x) => x.kind === "over-budget");
    expect(a.map((x) => [x.category, x.severity])).toEqual([["מזון", "high"], ["לימודים", "medium"]]);
  });

  it("keeps only news that names the holding, and no profile pages", () => {
    const target = { label: "NVIDIA", ticker: "NVDA", query: null };
    expect(isAboutHolding("Why NVDA fell today", "https://news.example/a", target)).toBe(true);
    expect(isAboutHolding("Rivian shares jump", "https://news.example/b", target)).toBe(false);
    expect(isAboutHolding("NVIDIA Corporation (NVDA) Stock Price, Quote", "https://finance.example/quote/NVDA", target)).toBe(false);
    expect(isAboutHolding("Meta unveils new glasses", "https://news.example/m", { label: "Meta Platforms Inc", ticker: "META", query: null })).toBe(true);
    expect(isAboutHolding("iShares sees inflows", "https://news.example/i", { label: "iShares Core MSCI World", ticker: "IWDA.L", query: null })).toBe(false);
    const fund = { label: "iShares Core S&P 500 UCITS", ticker: null, query: "iShares Core S&P 500" };
    expect(isAboutHolding("BlackRock Canada announces iShares ETFs distributions", "https://news.example/c", fund)).toBe(false);
    expect(isAboutHolding("iShares Core S&P 500 hits a record", "https://news.example/d", fund)).toBe(true);
    const local = { label: 'מדד גלובלי לדוגמה מנוטרלת מט"ח', ticker: null, query: 'מדד גלובלי לדוגמה' };
    expect(isAboutHolding('קרן מדד גלובלי לדוגמה גייסה', "https://news.example/e", local)).toBe(true);
    expect(isAboutHolding("קרנות מדד רשמו תשואה", "https://news.example/f", local)).toBe(false);
  });
});

describe("recurring charges on a card whose data ends early", () => {
  it("keeps a monthly standing order whose card data stops before its next date, and one whose amount varies", () => {
    const card = (date: string, amount: number, payee: string) => t(date, -amount, { account: "פירוט ישראכרט", detailOnly: true, payee, notes: "הוראת קבע", category: "חשבונות" });
    const rows = [
      ...["2026-07-15", "2026-08-15", "2026-09-15", "2026-10-15", "2026-11-15"].map((d, i) => card(d, 12_000 + (i % 2) * 10, "מים")),
      ...["2026-07-26", "2026-08-26", "2026-09-26", "2026-10-26", "2026-11-26"].map((d, i) => card(d, [900, 1_850, 1_290, 2_400, 1_100][i], "חניה")),
      card("2026-11-30", 5_000, "קניה אחרונה בכרטיס"),
      t("2027-01-20", -1_000), // the bank's data runs on; the card's stops on Nov 30
    ];
    const list = detectRecurring(rows, "2027-01-20");
    const water = list.find((r) => r.payee === "מים")!;
    expect(water).toMatchObject({ every: "month", standingOrder: true, increased: false });
    expect(list.find((r) => r.payee === "חניה")).toMatchObject({ varies: true, increased: false });
    // Dropping either would lower the monthly total.
    expect(list.reduce((s, r) => s + r.monthly, 0)).toBe(water.monthly + list.find((r) => r.payee === "חניה")!.monthly);
  });
});

describe("spending pace", () => {
  it("leaves fixed charges out of the line and paces the rest of the budget", async () => {
    const { spendingPace } = await import("../../src/model/pace.js");
    const { detectRecurring } = await import("../../src/model/recurring.js");
    const rows = [
      ...["2026-08-02", "2026-09-02", "2026-10-02", "2026-11-02"].map((d) => t(d, -500_000, { payee: "משכנתא", category: "משכנתא" })),
      t("2026-11-05", -100_000, { payee: "סופר", category: "מזון" }),
      t("2026-11-20", -200_000, { payee: "מסעדה", category: "מסעדות" }),
    ];
    const p = spendingPace(rows, { month: "2026-11", dataUpTo: "2026-11-30", completeUpTo: "2026-11-30", budget: 1_100_000, recurring: detectRecurring(rows, "2026-11-30"), averageFlexible: null });
    expect(p.fixed.charged).toBe(500_000);
    expect(p.flexibleBudget).toBe(600_000);
    expect(p.flexibleSpent).toBe(300_000);
    expect(p.leftToSpend).toBe(300_000);
    expect(p.days[4].spent).toBe(100_000);
    expect(p.days[29].plan).toBe(600_000);
    expect(p.partial).toBe(false);
  });
});

describe("spending pace: a fixed charge paid another way", () => {
  it("counts a same-category row with about the same amount as the missing series, and leaves a one-off flexible", async () => {
    const { spendingPace } = await import("../../src/model/pace.js");
    const { detectRecurring } = await import("../../src/model/recurring.js");
    const rows = [
      ...["2026-08-01", "2026-09-01", "2026-10-01", "2026-11-01"].map((d) => t(d, -250_000, { payee: "הוראת קבע", category: "שכירות", notes: "הוראת קבע" })),
      t("2026-12-01", -250_000, { payee: "העברה בנקאית", category: "שכירות" }),
      t("2026-12-02", -50_000, { payee: "העברה בנקאית", category: "שכירות" }),
    ];
    const p = spendingPace(rows, { month: "2026-12", dataUpTo: "2026-12-31", completeUpTo: "2026-12-31", budget: 1_000_000, recurring: detectRecurring(rows, "2026-12-31"), averageFlexible: null });
    expect(p.fixed.items.find((x) => x.insteadOf)).toMatchObject({ amount: 250_000, insteadOf: "הוראת קבע" });
    expect(p.flexibleSpent).toBe(50_000);
    expect(p.flexibleBudget).toBe(750_000);
  });
});

describe("category breakdown", () => {
  const rows = [
    ...["2026-09-10", "2026-10-10", "2026-11-10", "2026-12-10"].map((d) => t(d, -100_000, { category: "מזון" })),
    t("2026-10-15", -500_000, { category: "רכב" }),
    t("2026-11-01", 3_000_000, { category: "הכנסה חד פעמית", categoryIsIncome: true }),
    ...["2026-09-01", "2026-10-01", "2026-11-01", "2026-12-01"].map((d) => t(d, 1_500_000, { category: "משכורת", categoryIsIncome: true })),
    t("2026-10-20", -200_000, { category: "השקעות", isTransfer: true }),
  ];
  it("adds up to the total, averages complete months only and flags one-offs", () => {
    const b = categoryBreakdown(rows, { kind: "spending", period: "3m", dataUpTo: "2026-12-20", completeUpTo: "2026-12-20" });
    expect([b.from, b.to]).toEqual(["2026-09-01", "2026-11-30"]);
    expect(b.total).toBe(800_000);
    expect(b.rows.reduce((s, r) => s + r.amount, 0)).toBe(b.total);
    expect(b.rows.find((r) => r.category === "מזון")!.monthlyAverage).toBe(100_000);
    expect(b.rows.find((r) => r.category === "רכב")!.oneOff).toBe(true);
    // The spike month of רכב leaves the normal average; its other months would stay.
    expect(b.monthlyAverage).toBe(266_667);
    expect(b.monthlyAverageWithoutOneOff).toBe(100_000);
    const partial = categoryBreakdown(rows, { kind: "spending", period: "3m", dataUpTo: "2026-12-20", completeUpTo: "2026-10-31", missingNote: "חסר כרטיס" });
    expect(partial.completeMonths).toEqual(["2026-09", "2026-10"]);
    expect(partial.partialMonths).toEqual([{ month: "2026-11", reason: "חסר כרטיס" }]);
  });
  it("lists the transactions behind the figures, adding up per category and per month", () => {
    const more = [...rows, t("2026-10-25", 40_000, { category: "מזון", payee: "החזר" }), t("2026-11-20", 30_000, { category: "ביגוד", payee: "החזר בלי קנייה" })];
    const b = categoryBreakdown(more, { kind: "spending", period: "3m", dataUpTo: "2026-12-20", completeUpTo: "2026-12-20", withTransactions: true });
    const tx = b.transactions!;
    expect(tx.reduce((s, x) => s + x.amount, 0)).toBe(b.total);
    for (const r of b.rows) expect(tx.filter((x) => x.category === r.category).reduce((s, x) => s + x.amount, 0)).toBe(r.amount);
    for (const r of b.rows) for (const m of r.months) expect(tx.filter((x) => x.category === r.category && x.month === m.month).reduce((s, x) => s + x.amount, 0)).toBe(m.amount);
    // A refund with no spending that month counts 0 and stays off the list.
    expect(tx.some((x) => x.category === "ביגוד")).toBe(false);
    expect(b.rows.find((r) => r.category === "מזון")!.amount).toBe(260_000);
  });
  it("shows income with the one-off kept out of the normal average", () => {
    const b = categoryBreakdown(rows, { kind: "income", period: "3m", dataUpTo: "2026-12-20", completeUpTo: "2026-12-20" });
    expect(b.total).toBe(7_500_000);
    expect(b.monthlyAverage).toBe(2_500_000);
    expect(b.monthlyAverageWithoutOneOff).toBe(1_500_000);
    expect(b.rows.find((r) => r.category === "הכנסה חד פעמית")!.oneOff).toBe(true);
  });
});
