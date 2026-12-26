import { describe, expect, it } from "vitest";
import type { LedgerTxn } from "../../src/ledger/model.js";
import { affordability, matchPlanned, suggestAmount } from "../../src/model/planning.js";
import { Store } from "../../src/store/db.js";

const t = (date: string, amount: number, extra: Partial<LedgerTxn> = {}): LedgerTxn => ({
  date, amount, account: "בנק", payee: "x", category: "שונות", categoryIsIncome: false, isTransfer: false, isOpening: false, detailOnly: false, ...extra,
});

describe("planned expenses", () => {
  it("suggests an amount only from similar past spending", () => {
    const rows = [t("2026-05-01", -50_000, { payee: "אולם האירועים", category: "מתנות ואירועים" }), t("2026-08-01", -70_000, { payee: "אולם הגן", category: "מתנות ואירועים" })];
    expect(suggestAmount(rows, "2026-12-01", { keywords: ["אולם"] })).toEqual({ amount: 60_000, basedOn: 2 });
    expect(suggestAmount(rows, "2026-12-01", { keywords: ["טיסה"] })).toBeNull();
  });

  it("a second read updates instead of duplicating, keeps dismissed and confirmed, and cancels what disappeared", () => {
    const s = new Store(":memory:");
    s.upsertPlanned([{ title: "חתונה", date: "2027-01-10", source: "calendar", sourceRef: "e1" }, { title: "טיול", date: "2027-01-20", source: "calendar", sourceRef: "e2" }, { title: "קורס", date: "2027-01-25", source: "calendar", sourceRef: "e3" }], "t");
    const [a, b] = s.plannedExpenses();
    s.updatePlanned(a.id, { status: "confirmed", amount: 100_000 });
    s.updatePlanned(b.id, { status: "dismissed" });
    const r = s.upsertPlanned([{ title: "חתונה", date: "2027-01-12", source: "calendar", sourceRef: "e1" }, { title: "טיול", date: "2027-01-20", source: "calendar", sourceRef: "e2" }], "t");
    expect(r.map((x) => x.result)).toEqual(["updated", "kept dismissed"]);
    expect(s.cancelMissing("calendar", "2027-01-01", "2027-02-28", ["e1", "e2"])).toBe(1);
    const all = s.plannedExpenses();
    expect(all).toHaveLength(3);
    expect(all.find((x) => x.sourceRef === "e1")).toMatchObject({ date: "2027-01-12", amount: 100_000, status: "confirmed" });
    expect(all.find((x) => x.sourceRef === "e3")!.status).toBe("cancelled");
  });

  it("matches the real charge once, so a planned cost doesn't count twice", () => {
    const s = new Store(":memory:");
    s.upsertPlanned([{ title: "מתנה לחתונה", date: "2027-01-10", source: "manual", amount: 100_000, category: "מתנות ואירועים" }], "t");
    const rows = [t("2027-01-11", -95_000, { payee: "ביט", category: "מתנות ואירועים" }), t("2027-01-11", -95_000, { payee: "סופר", category: "מזון" })];
    const m = matchPlanned(rows, s.plannedExpenses());
    expect([...m.values()]).toEqual(["2027-01-11|ביט|95000"]);
  });

  it("can I afford: fits, tight, and doesn't fit with a cut that skips essential categories", () => {
    const base = {
      date: "2027-01-05",
      budgetRows: [
        { category: "מזון", budget: 300_000, spent: 100_000 },
        { category: "מסעדות", budget: 100_000, spent: 20_000 },
        { category: "רכב", budget: 50_000, spent: 40_000 },
      ],
      plannedByCategory: new Map<string, number>(),
      essential: new Set(["מזון"]),
      bankLow: null,
      partial: false,
      partialNote: null,
    };
    expect(affordability({ ...base, amount: 30_000, category: null, left: 200_000 }).verdict).toBe("fits");
    const tight = affordability({ ...base, amount: 30_000, category: "רכב", left: 200_000 });
    expect(tight.verdict).toBe("tight");
    expect(tight.cutFrom[0]).toMatchObject({ category: "מסעדות", cut: 20_000 });
    const no = affordability({ ...base, amount: 250_000, category: "רכב", left: 200_000 });
    expect(no.verdict).toBe("doesnt-fit");
    expect(no.cutFrom.map((c) => c.category)).not.toContain("מזון");
    expect(no.cutFrom[0]).toMatchObject({ category: "מסעדות", cut: 50_000 });
  });
});
