import { describe, expect, it } from "vitest";
import type { LedgerTxn } from "../../src/ledger/model.js";
import { fetchNews, parseRss } from "../../src/reports/news.js";
import { findAlerts, renderWeekly, stalePrices, weekSummary, type WeeklyReportData } from "../../src/reports/weekly.js";

const t = (date: string, amount: number, extra: Partial<LedgerTxn> = {}): LedgerTxn => ({
  date,
  amount,
  account: "bank",
  payee: "x",
  category: "מזון",
  categoryIsIncome: false,
  isTransfer: false,
  isOpening: false,
  detailOnly: false,
  ...extra,
});

describe("stalePrices", () => {
  const h = (points: Array<{ date: string; price: number; from: "market" | "trade" }>) => ({
    name: "Fund A",
    symbol: "uuid-1",
    currency: "USD",
    quantity: 10,
    marketPrice: 130,
    value: 13 * 100 * 3.7, // 10 units × 130 USD × 3.7
    points,
  });

  it("flags a price updated inside the week after a long gap, and sizes its catch-up", () => {
    const s = stalePrices([h([{ date: "2026-11-01", price: 100, from: "trade" }, { date: "2026-12-23", price: 130, from: "market" }])], "2026-12-16", "2026-12-23");
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ previousDate: "2026-11-01", updatedDate: "2026-12-23", gapDays: 52 });
    expect(s[0].catchUp).toBeCloseTo(10 * 30 * 3.7, 2);
  });

  it("leaves a price that is kept up to date alone", () => {
    const s = stalePrices(
      [h([{ date: "2026-12-12", price: 120, from: "market" }, { date: "2026-12-19", price: 130, from: "market" }])],
      "2026-12-16",
      "2026-12-23",
    );
    expect(s).toEqual([]);
  });

  it("needs a price on or before the week's start; it never guesses one", () => {
    expect(stalePrices([h([{ date: "2026-12-20", price: 130, from: "market" }])], "2026-12-16", "2026-12-23")).toEqual([]);
  });
});

describe("findAlerts", () => {
  const history = [
    t("2026-10-05", -20_000, { payee: "סופר" }),
    t("2026-11-05", -22_000, { payee: "סופר" }),
    t("2026-12-01", -21_000, { payee: "סופר" }),
  ];

  it("flags a charge far above the payee's usual amount", () => {
    const a = findAlerts([...history, t("2026-12-20", -90_000, { payee: "סופר" })], "2026-12-17", "2026-12-23", new Map());
    expect(a.map((x) => x.kind)).toContain("unusual-charge");
    expect(a.find((x) => x.kind === "unusual-charge")!.amount).toBe(90_000);
  });

  it("does not flag an ordinary charge", () => {
    const a = findAlerts([...history, t("2026-12-20", -25_000, { payee: "סופר" })], "2026-12-17", "2026-12-23", new Map());
    expect(a.filter((x) => x.kind === "unusual-charge")).toEqual([]);
  });

  it("flags a large first charge from a new payee", () => {
    const a = findAlerts([t("2026-12-20", -150_000, { payee: "חדש" })], "2026-12-17", "2026-12-23", new Map());
    expect(a[0]).toMatchObject({ kind: "new-payee", payee: "חדש" });
  });

  it("flags the same charge twice in a day, but not two installments on different bills", () => {
    const twice = [t("2026-12-20", -12_000, { payee: "דלק" }), t("2026-12-20", -12_000, { payee: "דלק" })];
    expect(findAlerts(twice, "2026-12-17", "2026-12-23", new Map()).some((x) => x.kind === "possible-double-charge")).toBe(true);
    const installments = [
      t("2026-12-20", -12_000, { payee: "חנות", detailOnly: true, account: "card", chargeDate: "2027-01-02" }),
      t("2026-12-20", -12_000, { payee: "חנות", detailOnly: true, account: "card", chargeDate: "2027-02-02" }),
    ];
    expect(findAlerts(installments, "2026-12-17", "2026-12-23", new Map()).some((x) => x.kind === "possible-double-charge")).toBe(false);
  });

  it("flags a category over its budget and one close to it early in the month", () => {
    const rows = [
      t("2026-12-05", -60_000, { category: "מסעדות" }),
      t("2026-12-02", -16_000, { category: "דלק" }),
      t("2026-12-04", -15_000, { category: "דלק" }),
      t("2026-12-06", -15_000, { category: "דלק" }),
      t("2026-12-01", -50_000, { category: "שכירות" }), // one fixed payment reaching its budget is not news
    ];
    const a = findAlerts(rows, "2026-12-04", "2026-12-10", new Map([["מסעדות", 50_000], ["דלק", 50_000], ["שכירות", 52_000]]));
    expect(a.find((x) => x.category === "שכירות")).toBeUndefined();
    expect(a.find((x) => x.category === "מסעדות")?.kind).toBe("over-budget");
    expect(a.find((x) => x.category === "דלק")?.kind).toBe("near-budget");
  });

  it("leaves transfers, card bills and investments out", () => {
    const rows = [
      t("2026-12-20", -500_000, { category: "העברה להשקעות", payee: "ברוקר" }),
      t("2026-12-20", -400_000, { category: "תשלום כרטיס אשראי", payee: "ישראכרט" }),
      t("2026-12-20", -300_000, { isTransfer: true, payee: "חשבון" }),
    ];
    expect(findAlerts(rows, "2026-12-17", "2026-12-23", new Map())).toEqual([]);
  });
});

describe("weekSummary", () => {
  it("sums the week, the week before and the average of earlier weeks on the dashboard's basis", () => {
    const rows: LedgerTxn[] = [];
    for (let i = 1; i <= 8; i++) {
      const d = new Date(Date.UTC(2026, 11, 20 - 7 * i)).toISOString().slice(0, 10);
      rows.push(t(d, -10_000));
    }
    rows.push(t("2026-12-20", -30_000, { category: "דלק" }), t("2026-12-21", 1_000_000, { payee: "משכורת", category: null }));
    const w = weekSummary(rows, "2026-12-23");
    expect(w.range).toEqual(["2026-12-17", "2026-12-23"]);
    expect(w.spending).toBe(30_000);
    expect(w.previousSpending).toBe(10_000);
    expect(w.averageSpending).toBe(10_000);
    expect(w.income).toBe(1_000_000);
    expect(w.topCategories[0]).toEqual({ category: "דלק", amount: 30_000, previous: 0 });
  });
});

describe("renderWeekly", () => {
  it("says how much of the week's gain is a stale price catching up", () => {
    const d: WeeklyReportData = {
      asOf: "2026-12-23",
      dataUpTo: "2026-12-23",
      week: { range: ["2026-12-17", "2026-12-23"], previousRange: ["2026-12-10", "2026-12-16"], spending: 500_000, previousSpending: 400_000, averageSpending: 450_000, income: 0, topCategories: [], uncategorized: 0, cardUnexplained: 0 },
      month: { month: "2026-12", income: 4_000_000, expenses: 1_600_000, net: 2_400_000, budgetTotal: 3_000_000 },
      budgets: [],
      netWorth: { total: 30_000_000, changeSinceLastReport: null },
      investments: {
        available: true,
        value: 100_000,
        gainWeek: 7_000,
        gainWeekAdjusted: 2_000,
        stalePrices: [{ name: "Fund A", symbol: "u", previousDate: "2026-11-01", previousPrice: 100, updatedDate: "2026-12-23", latestPrice: 130, gapDays: 52, catchUp: 5_000 }],
        pricesChecked: true,
      },
      alerts: [],
      news: { items: [{ holding: "NVDA", title: "Headline", source: "Reuters", url: "https://example.com/a", published: "2026-12-22" }], checked: ["NVDA"], errors: [] },
    };
    const body = renderWeekly(d);
    expect(body).toContain("₪5,000 עדכון של מחיר ידני ישן");
    expect(body).toContain("בלעדיו +₪2,000");
    expect(body).toContain("[Headline](https://example.com/a) (Reuters, 22.12.2026)");
    expect(body).toContain("לא ייעוץ השקעות");
  });
});

describe("news feeds", () => {
  const rss = `<?xml version="1.0"?><rss><channel>
    <item><title>Nvidia beats estimates - Reuters</title><link>https://news.google.com/rss/articles/abc</link><pubDate>Mon, 21 Dec 2026 10:00:00 GMT</pubDate><source url="https://www.reuters.com">Reuters</source></item>
    <item><title><![CDATA[Old &amp; stale]]></title><link>https://example.com/old</link><pubDate>Mon, 02 Nov 2026 10:00:00 GMT</pubDate></item>
    <item><title>No link</title></item>
  </channel></rss>`;

  it("reads RSS items with title, link, publisher and date", () => {
    const items = parseRss(rss);
    expect(items).toHaveLength(2);
    expect(items[0]).toEqual({ title: "Nvidia beats estimates - Reuters", url: "https://news.google.com/rss/articles/abc", source: "Reuters", published: "2026-12-21" });
    expect(items[1].title).toBe("Old & stale");
  });

  it("keeps the last days only, strips the publisher from the title, and reports a feed that failed", async () => {
    const fake = (async (url: string) =>
      String(url).includes("bad") ? new Response("no", { status: 503 }) : new Response(rss, { status: 200 })) as unknown as typeof fetch;
    const r = await fetchNews(
      [
        { label: "Nvidia", ticker: null, query: "Nvidia" },
        { label: "Bad", ticker: null, query: "bad" },
      ],
      "2026-12-16",
      { fetchImpl: fake },
    );
    expect(r.items).toEqual([{ holding: "Nvidia", title: "Nvidia beats estimates", url: "https://news.google.com/rss/articles/abc", source: "Reuters", published: "2026-12-21" }]);
    expect(r.checked).toEqual(["Nvidia"]);
    expect(r.errors[0]).toMatch(/^Bad: news.google.com answered 503/);
  });
});

describe("a dollar holding with a hand-entered price after its purchase", () => {
  it("counts the jump from the trade price to the new hand-entered price as catch-up in shekels", () => {
    const points = [
      { date: "2025-12-09", price: 50, from: "trade" as const },
      { date: "2026-12-23", price: 80, from: "market" as const },
    ];
    // 10 units at 80 USD, worth ₪2,880 (3.6 ₪/$).
    const s = stalePrices([{ name: "Example Co", symbol: "GF_EXAMPLE", currency: "USD", quantity: 10, marketPrice: 80, value: 10 * 80 * 3.6, points }], "2026-12-17", "2026-12-24");
    expect(s[0].previousDate).toBe("2025-12-09");
    expect(s[0].catchUp).toBeCloseTo(10 * (80 - 50) * 3.6, 1);
  });
});
