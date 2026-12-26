import { describe, expect, it } from "vitest";
import type { LedgerTxn } from "../../src/ledger/model.js";
import { detectRecurring } from "../../src/model/recurring.js";
import { defaultGroupMap, groupByWords, groupOf, normalizeMap } from "../../src/model/groups.js";
import { trackingView } from "../../src/model/tracking.js";
import { spendingPace } from "../../src/model/pace.js";

const t = (date: string, amount: number, extra: Partial<LedgerTxn> = {}): LedgerTxn => ({
  date, amount, account: "bank", payee: "x", category: "שונות", categoryIsIncome: false, isTransfer: false, isOpening: false, detailOnly: false, ...extra,
});

describe("display groups", () => {
  it("places common category names by their words, the specific ones first", () => {
    expect(groupByWords("מזון וצריכה")).toBe("food");
    expect(groupByWords("חשמל ומחשבים")).toBe("shop");
    expect(groupByWords("ספרים ודפוס")).toBe("shop");
    expect(groupByWords("ספר")).toBe("body");
    expect(groupByWords("ביטוח")).toBe("bills");
    expect(groupByWords("ביט")).toBe("none");
    expect(groupByWords("חדר כושר שכונתי")).toBe("gym");
    expect(groupByWords("מתנות ואירועים")).toBe("gifts");
    expect(groupByWords("חיות מחמד")).toBe("home");
    expect(groupByWords("טיסות ותיירות")).toBe("trips");
    expect(groupByWords("משהו חדש")).toBeNull();
  });

  it("splits a shared category by payee, and a category moved on purpose moves whole", () => {
    const map = defaultGroupMap();
    expect(groupOf(map, { category: "דלק, חשמל וגז", payee: "חברת החשמל לישראל" })).toBe("bills");
    expect(groupOf(map, { category: "דלק, חשמל וגז", payee: "פז Yellow" })).toBe("car");
    expect(groupOf(map, { category: "פנאי, בידור וספורט", payee: "City Gym" })).toBe("gym");
    expect(groupOf(map, { category: "פנאי, בידור וספורט", payee: "קולנוע" })).toBe("fun");
    expect(groupOf(map, { category: "משהו חדש", payee: "y" })).toBe("none");
    map.categories["פנאי, בידור וספורט"] = "fun";
    expect(groupOf(map, { category: "פנאי, בידור וספורט", payee: "City Gym" })).toBe("fun");
  });

  it("puts rules from the instance's settings first, by group name", () => {
    const m = normalizeMap(null, [{ in: "פנאי", match: "Some Coach", group: "כושר" }]);
    expect(m.payees[0]).toEqual({ in: "פנאי", match: "Some Coach", group: "gym" });
    expect(groupOf(m, { category: "פנאי, בידור וספורט", payee: "Some Coach" })).toBe("gym");
  });

  it("keeps every default group in an old stored map", () => {
    const m = normalizeMap({ groups: [{ id: "food", name: "אוכל", color: "#000000", icon: "tag" }], categories: { a: "food" } });
    expect(m.groups.find((g) => g.id === "food")!.name).toBe("אוכל");
    expect(m.groups.some((g) => g.id === "gifts")).toBe(true);
    expect(m.payees.length).toBeGreaterThan(0);
  });
});

describe("trackingView", () => {
  // Three months of rent (fixed) and groceries, then a month with more groceries.
  const rows: LedgerTxn[] = [];
  for (const m of ["09", "10", "11", "12"]) {
    rows.push(t(`2026-${m}-01`, -500_000, { payee: "בעל הבית", category: "שכירות" }));
    rows.push(t(`2026-${m}-05`, -100_000, { payee: `סופר ${m}`, category: "מזון וצריכה" }));
    rows.push(t(`2026-${m}-20`, -20_000, { payee: `פיצה ${m}`, category: "מסעדות, קפה וברים" }));
  }
  rows.push(t("2026-12-06", -80_000, { payee: "סופר נוסף", category: "מזון וצריכה" }));
  // A gym membership charged every month: recurring, but its group isn't a fixed one.
  for (const m of ["09", "10", "11", "12"]) rows.push(t(`2026-${m}-03`, -19_000, { payee: "City Gym", category: "פנאי, בידור וספורט" }));
  const opts = (month: string, dataUpTo: string, completeUpTo: string | null) => ({
    month, dataUpTo, completeUpTo, recurringAsOf: (d: string) => detectRecurring(rows, d), map: defaultGroupMap(),
  });

  it("adds the groups up to the everyday spending, with fixed charges apart", () => {
    const v = trackingView(rows, opts("2026-12", "2026-12-31", "2026-12-31"));
    const pace = spendingPace(rows, { month: "2026-12", dataUpTo: "2026-12-31", completeUpTo: null, budget: null, recurring: detectRecurring(rows, "2026-12-31"), averageFlexible: null });
    // A charge seen 3 months in a row is fixed in any group: the gym sits in the fixed row, under its group.
    expect(v.total).toBe(pace.flexibleSpent);
    expect(v.groups.reduce((s, g) => s + g.amount, 0)).toBe(v.total);
    expect(v.fixed.expected).toBe(pace.fixed.expected);
    expect(v.monthTotal).toBe(pace.flexibleSpent + pace.fixed.expected);
    expect(v.groups.some((g) => g.id === "gym")).toBe(false);
    expect(v.fixed.items.find((x) => x.payee === "City Gym")).toMatchObject({ group: "gym", groupName: "כושר", amount: 19_000 });
    expect(v.fixed.items.find((x) => x.category === "שכירות")!.group).toBe("home");
    expect(v.groups[0].id).toBe("food");
    expect(v.groups[0].percent).toBe(90);
  });

  it("compares with last month and a usual month, and flags a group clearly above", () => {
    const v = trackingView(rows, opts("2026-12", "2026-12-31", "2026-12-31"));
    expect(v.lastMonthSameDays).toBe(120_000);
    expect(v.usualMonths).toEqual(["2026-11", "2026-10", "2026-09"]);
    const food = v.groups.find((g) => g.id === "food")!;
    expect(food.usual).toBe(100_000);
    expect(food.aboveBy).toBe(80_000);
    expect(v.above[0]).toEqual({ id: "food", name: "סופר", by: 80_000 });
  });

  it("compares only complete days, and not at all when none of the month is complete", () => {
    const mid = trackingView(rows, opts("2026-12", "2026-12-31", "2026-12-10"));
    expect(mid.partial).toBe(true);
    expect(mid.compareUpTo).toBe("2026-12-10");
    expect(mid.thisMonthToCompare).toBe(180_000);
    expect(mid.lastMonthSameDays).toBe(100_000);
    const none = trackingView(rows, opts("2026-12", "2026-12-31", "2026-11-30"));
    expect(none.compareUpTo).toBeNull();
    expect(none.lastMonthSameDays).toBeNull();
    expect(none.above).toEqual([]);
    expect(none.groups.every((g) => g.aboveBy === null && g.usualSoFar === null)).toBe(true);
  });
});

describe("fixed charges: a monthly charge seen 3 months in a row", () => {
  const isFixed = (rows: LedgerTxn[], asOf: string) => {
    const pace = spendingPace(rows, { month: asOf.slice(0, 7), dataUpTo: asOf, completeUpTo: null, budget: null, recurring: detectRecurring(rows, asOf), averageFlexible: null });
    return pace.fixed.items.map((x) => x.payee);
  };
  it("counts a monthly charge after 3 months in a row, not after 2", () => {
    const two = [t("2026-10-05", -9_000, { payee: "Stream" }), t("2026-11-05", -9_000, { payee: "Stream" })];
    expect(isFixed(two, "2026-11-30")).toEqual([]);
    const three = [...two, t("2026-12-05", -9_000, { payee: "Stream" })];
    expect(isFixed(three, "2026-12-31")).toEqual(["Stream"]);
  });
  it("never counts a weekly purchase of a similar amount", () => {
    const weekly: LedgerTxn[] = [];
    for (let d = Date.parse("2026-09-01"); d <= Date.parse("2026-12-28"); d += 7 * 86_400_000) weekly.push(t(new Date(d).toISOString().slice(0, 10), -42_000 - (d % 3) * 500, { payee: "Supermarket" }));
    expect(isFixed(weekly, "2026-12-31")).toEqual([]);
  });
  it("drops a series that stopped", () => {
    const stopped = ["2026-06-05", "2026-07-05", "2026-08-05"].map((d) => t(d, -9_000, { payee: "Old gym" }));
    stopped.push(t("2026-12-20", -100, { payee: "something else" }));
    expect(isFixed(stopped, "2026-12-31")).toEqual([]);
  });
  it("needs the months to be in a row", () => {
    const gaps = ["2026-08-05", "2026-10-05", "2026-12-05"].map((d) => t(d, -9_000, { payee: "Bimonthly" }));
    expect(isFixed(gaps, "2026-12-31")).toEqual([]);
  });
});
