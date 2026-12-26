import { describe, expect, it } from "vitest";
import { categorize, insurancePicture, isInsurancePortfolio, parseInsuranceTable } from "../../src/parse/insurance.js";
import { Store } from "../../src/store/db.js";

// Synthetic rows in the layout of the Capital Market Authority's export (made-up numbers).
const rows: string[][] = [
  ["", "כיסויי השב\"ן שלך, הופקו מאתר 'כלי מסביר ביטוח' של רשות שוק ההון, בתאריך", "", "", "", "3/15/2026"],
  ["תעודת זהות", "ענף (משני)", "סוג מוצר", "חברה", "תקופת כיסוי", "פרמיה בש\"ח", "סוג פרמיה"],
  ["000000018", "ניתוחים עם השתתפות עצמית", "שרותי בריאות נוספים בקופת החולים", "קופה א", "מתחדש", "0", "חודשית"],
  ["000000018", "חבילת כיסויים קופת חולים", "שרותי בריאות נוספים בקופת החולים", "קופה א", "מתחדש", "40.5", "חודשית"],
  [],
  ["", "התיק הביטוחי, הופקו מאתר 'כלי מסביר ביטוח' של רשות שוק ההון, בתאריך", "", "", "", "3/15/2026"],
  ["תעודת זהות", "ענף ראשי", "ענף (משני)", "סוג מוצר", "חברה", "תקופת ביטוח", "פרמיה בש\"ח", "סוג פרמיה", "מספר פוליסה", "סיווג תכנית"],
  ["000000018", "ביטוח בריאות", "ניתוחים משלים שב\"ן", "קבוצתי", "חברה ב", "6/1/2024 - 4/1/2026", "50", "חודשית", "111111111", "תכנית ביטוח"],
  ["000000018", "ביטוח בריאות", "ניתוחים בחו\"ל", "קבוצתי", "חברה ב", "6/1/2024 - 4/1/2026", "1.2", "חודשית", "111111111", "תכנית ביטוח"],
  ["000000018", "ביטוח בריאות", "מחלות קשות", "אישי", "חברה ג", "מתחדש", "360", "שנתית", "222222222", "תכנית ביטוח"],
  ["000000026", "ביטוח בריאות", "מחלות קשות", "אישי", "חברה ג", "מתחדש", "120", "שנתית", "333333333", "תכנית ביטוח"],
];

const tagger = () => {
  const store = new Store(":memory:");
  return (k: string, v: string) => store.tag(k, v);
};

describe("insurance portfolio export", () => {
  it("is recognised and parsed block by block, with no ID or policy numbers kept", () => {
    expect(isInsurancePortfolio(rows)).toBe(true);
    const p = parseInsuranceTable(rows, tagger());
    expect(p.asOf).toBe("2026-03-15");
    expect(p.coverages).toHaveLength(6);
    expect(p.coverages.filter((c) => c.block === "shaban")).toHaveLength(2);
    const json = JSON.stringify(p);
    for (const secret of ["000000018", "000000026", "111111111", "222222222"]) expect(json).not.toContain(secret);
    const top = p.coverages.find((c) => c.subBranch.startsWith("ניתוחים משלים"))!;
    expect(top).toMatchObject({ periodStart: "2024-06-01", periodEnd: "2026-04-01", renewing: false, premium: 5000, monthlyPremium: 5000 });
    const ci = p.coverages.find((c) => c.subBranch === "מחלות קשות")!;
    expect(ci.monthlyPremium).toBe(3000); // 360 a year
    expect(p.coverages[0].insuredTag).not.toBe(p.coverages[5].insuredTag);
    expect(p.coverages[2].policyTag).toBe(p.coverages[3].policyTag);
  });

  it("puts coverages into kinds without reading 'החולים' as abroad", () => {
    expect(categorize(null, "ניתוחים עם השתתפות עצמית", "שרותי בריאות נוספים בקופת החולים")).toBe("surgery");
    expect(categorize("ביטוח בריאות", 'ניתוחים בחו"ל', "קבוצתי")).toBe("surgery_abroad");
    expect(categorize(null, "חבילת כיסויים קופת חולים", "")).toBe("shaban_package");
  });

  it("reports totals, overlaps per person and coverages ending soon", () => {
    const p = parseInsuranceTable(rows, tagger());
    const pic = insurancePicture(p.coverages, p.asOf, null, "2026-03-15");
    expect(pic.monthlyTotal).toBe(4050 + 5000 + 120 + 3000 + 1000);
    const surgery = pic.possibleOverlaps.find((o) => o.category === "surgery")!;
    expect(surgery.holders).toHaveLength(2);
    expect(surgery.note).toContain("משלים שב\"ן");
    // Two people with critical-illness cover each is not an overlap.
    expect(pic.possibleOverlaps.find((o) => o.category === "critical_illness")).toBeUndefined();
    expect(pic.endingSoon.map((e) => e.daysLeft)).toEqual([17, 17]);
  });

  it("does not take a bank statement for an insurance file", () => {
    expect(isInsurancePortfolio([["תאריך", "תיאור", "זכות", "חובה", "יתרה"]])).toBe(false);
  });
});
