import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseIsraeliDate } from "../../src/parse/dates.js";
import { parseStatement, parseStatementTable } from "../../src/parse/statement.js";
import { readTable, UnsupportedFileError } from "../../src/parse/table.js";
import { cardBillIssuer } from "../../src/parse/transfers.js";

const fx = (name: string) => new Uint8Array(readFileSync(join(__dirname, "../fixtures/generated", name)));

describe("parseIsraeliDate", () => {
  it.each([
    ["31/12/2026", "2026-12-31"],
    ["1.2.26", "2026-02-01"],
    ["05-11-2026", "2026-11-05"],
    ["2026-03-04", "2026-03-04"],
    ["46387", "2026-12-31"], // Excel serial
  ])("%s -> %s", (raw, iso) => expect(parseIsraeliDate(raw)).toBe(iso));

  it.each(["", "סה\"כ", "31/02/2026", "13/13/2026", "12345", "abc"])("rejects %s", (raw) =>
    expect(parseIsraeliDate(raw)).toBeNull(),
  );
});

describe("cardBillIssuer", () => {
  it("names the issuer of a card bill line", () => {
    expect(cardBillIssuer("ישראכרט")).toBe("isracard");
    expect(cardBillIssuer("חיוב אמקס")).toBe("isracard");
    expect(cardBillIssuer("כ.א.ל חיוב")).toBe("cal");
    expect(cardBillIssuer("מקס איט פיננסים")).toBe("max");
    expect(cardBillIssuer("לאומי דביט")).toBe("max");
  });
  it("leaves ordinary lines alone", () => {
    expect(cardBillIssuer("משכורת חברה בע\"מ")).toBeNull();
    expect(cardBillIssuer("מקסימיליאן מסעדה")).toBeNull();
    expect(cardBillIssuer("")).toBeNull();
  });
});

describe("bank statement (Leumi-shaped)", () => {
  it("reads the xlsx export with debit/credit/balance columns", async () => {
    const p = await parseStatement(fx("leumi_synthetic.xlsx"));
    expect(p.source).toBe("leumi");
    expect(p.kind).toBe("bank");
    expect(p.txns).toHaveLength(25);
    expect(p.dateFrom).toBe("2026-10-01");
    expect(p.dateTo).toBe("2026-12-18");
    // Opening balance is the balance before the earliest line, a day earlier.
    expect(p.openingBalance).toEqual({ date: "2026-09-30", amount: 825040 });
    const salary = p.txns.find((t) => t.payee.startsWith("משכורת") && t.date === "2026-11-10")!;
    expect(salary.amount).toBe(1_580_000);
    const bill = p.txns.find((t) => t.payee === "ישראכרט" && t.date === "2026-12-02")!;
    expect(bill.amount).toBe(-345_000);
    expect(bill.cardBillIssuer).toBe("isracard");
  });

  it("gives the same ids to the same rows in the HTML .xls export, so overlaps de-duplicate", async () => {
    const xlsx = await parseStatement(fx("leumi_synthetic.xlsx"));
    const html = await parseStatement(fx("leumi_december_synthetic.xls"));
    expect(html.txns).toHaveLength(9);
    const ids = new Set(xlsx.txns.map((t) => t.importedId));
    expect(html.txns.every((t) => ids.has(t.importedId))).toBe(true);
  });

  it("keeps two identical lines on the same day as two transactions", () => {
    const p = parseStatementTable([
      ["תאריך", "תיאור", "חובה", "זכות", "יתרה"],
      ["01/12/2026", "קפה", "10", "", "990"],
      ["01/12/2026", "קפה", "10", "", "980"],
    ]);
    expect(p.txns).toHaveLength(2);
    expect(p.txns[0].importedId).not.toBe(p.txns[1].importedId);
  });

  it("reads a single signed amount column", () => {
    const p = parseStatementTable(
      [
        ["תאריך", "תיאור", "סכום", "יתרה"],
        ["02/12/2026", "החזר", "50.5", "1050.5"],
        ["03/12/2026", "סופר", "-20", "1030.5"],
      ],
      "leumi",
    );
    expect(p.txns.map((t) => t.amount)).toEqual([5050, -2000]);
    expect(p.openingBalance).toEqual({ date: "2026-12-01", amount: 100000 });
  });
});

describe("card statement (Isracard-shaped)", () => {
  it("reads both sheets, flips the sign, keeps categories and the card digits", async () => {
    const p = await parseStatement(fx("isracard_synthetic.xlsx"));
    expect(p.source).toBe("isracard");
    expect(p.kind).toBe("card");
    expect(p.openingBalance).toBeUndefined();
    expect(p.txns.every((t) => t.card === "4321")).toBe(true);
    const spotify = p.txns.filter((t) => t.payee === "ספוטיפיי");
    expect(spotify.map((t) => t.amount)).toEqual([-2390, -2390, -2690]);
    expect(spotify[0].sourceCategory).toBe("פנאי");
    const refund = p.txns.find((t) => t.amount > 0)!;
    expect(refund).toMatchObject({ payee: "סופר פארם", amount: 4500 });
    const amazon = p.txns.find((t) => t.payee === "AMAZON MKTPLACE")!;
    expect(amazon.amount).toBe(-9175);
    expect(amazon.notes).toContain("USD");
    // The totals row is not a transaction, and the unbilled foreign row is reported, not guessed.
    expect(p.txns.some((t) => t.payee.includes("סה\"כ"))).toBe(false);
    expect(p.warnings.join(" ")).toMatch(/foreign-currency/);
  });

  it("reads a Windows-1255 CSV with two-digit years", async () => {
    const p = await parseStatement(fx("isracard_card2_synthetic.csv"));
    expect(p.source).toBe("isracard");
    expect(p.txns.length).toBe(6);
    expect(p.txns.every((t) => t.card === "8765" && t.date.startsWith("2026-12"))).toBe(true);
  });
});

describe("card digits in title rows", () => {
  const header = ["תאריך רכישה", "שם בית העסק", "סכום חיוב"];
  const row = ["01/12/2026", "קפה", "10"];
  it("ignores a date in the title and takes the card's last four digits", () => {
    const p = parseStatementTable([["פירוט לחודש 12/2026 לכרטיס המסתיים ב-4321"], header, row]);
    expect(p.txns[0].card).toBe("4321");
  });
  it("leaves the card empty when the title has no card number", () => {
    const p = parseStatementTable([["פירוט כרטיס לחודש 01.12.2026"], header, row]);
    expect(p.txns[0].card).toBeUndefined();
  });
});

describe("Max export", () => {
  const header = ["תאריך עסקה", "שם בית העסק", "קטגוריה", "4 ספרות אחרונות של כרטיס האשראי", "סוג עסקה", "סכום חיוב", "מטבע חיוב", "סכום עסקה מקורי", "מטבע עסקה מקורי", "תאריך חיוב", "הערות", "תיוגים", "מועדון הנחות", "מפתח דיסקונט", "אופן ביצוע ההעסקה"];
  const row = ["01-12-2026", "קפה", "מסעדות", "1234", "רגילה", "10", "₪", "10", "₪", "02-01-2027", "", "", "", "", ""];
  it("is told apart from other card files but keeps the same transaction ids", () => {
    const max = parseStatementTable([header, row]);
    expect(max.source).toBe("max");
    expect(max.kind).toBe("card");
    const asOther = parseStatementTable([header, row], "isracard");
    expect(max.txns[0].importedId).toBe(asOther.txns[0].importedId);
  });
});

describe("tab-separated export with a quote inside a name", () => {
  it("keeps the quote as text instead of joining lines", async () => {
    const text = 'תאריך רכישה\tשם בית עסק\tסכום חיוב\n01.06.25\tחניון "העיר" -\t120\n30.05.25\tקפה\t10\n';
    const p = parseStatementTable(await readTable(new TextEncoder().encode(text)));
    expect(p.txns.map((t) => t.payee)).toEqual(['חניון "העיר" -', "קפה"]);
  });
});

describe("unsupported input", () => {
  it("explains binary .xls instead of failing silently", async () => {
    const bytes = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]);
    await expect(readTable(bytes)).rejects.toBeInstanceOf(UnsupportedFileError);
  });
  it("rejects PDF", async () => {
    await expect(readTable(new TextEncoder().encode("%PDF-1.7"))).rejects.toThrow(/PDF/);
  });
  it("says when no table is found", () => {
    expect(() => parseStatementTable([["שלום"], ["עולם"]])).toThrow(/transactions table/);
  });
});

describe("bank statement PDF (printout-shaped)", () => {
  it("reads every row across pages with the right signs and opening balance", async () => {
    const p = await parseStatement(fx("leumi_synthetic.pdf"));
    expect(p.source).toBe("leumi");
    expect(p.txns).toHaveLength(25);
    expect(p.openingBalance).toEqual({ date: "2026-09-30", amount: 825040 });
    const sum = p.txns.reduce((s, t) => s + t.amount, 0);
    expect(p.openingBalance!.amount + sum).toBe(5_538_230);
    const bill = p.txns.find((t) => t.date === "2026-12-02")!;
    expect(bill).toMatchObject({ amount: -345_000, cardBillIssuer: "isracard" });
    // Footer lines and page numbers are not transactions.
    expect(p.txns.some((t) => t.payee.includes("לא כולל"))).toBe(false);
  });
});

describe("movements that are not spending", () => {
  it("marks buying securities and currency conversion", () => {
    const p = parseStatementTable([
      ["תאריך", "סוג תנועה", "חובה", "זכות", "יתרה"],
      ["01/12/2026", 'קנית ני"ע', "1000", "", "9000"],
      ["02/12/2026", "המרת קנ במטח", "500", "", "8500"],
      ["03/12/2026", "עמלת קנ במטח", "5", "", "8495"],
    ]);
    expect(p.txns.map((t) => t.movement)).toEqual(["investment", "fx", undefined]);
  });
});

describe("Isracard export with a charge-currency column", () => {
  it("leaves out foreign-wallet rows and reads the card number column", () => {
    const p = parseStatementTable([
      ["כל הכרטיסים (2)"],
      ["תאריך עסקה", "שם בית העסק", "קטגוריה", "4 ספרות אחרונות של כרטיס האשראי", "סוג עסקה", "סכום חיוב", "מטבע חיוב", "סכום עסקה מקורי", "מטבע עסקה מקורי", "תאריך חיוב", "הערות"],
      ["01-12-2026", "סופר", "מזון וצריכה", "1111", "רגילה", "100", "₪", "100", "₪", "02-01-2027", ""],
      ["02-12-2026", "SHOP ABROAD", "שונות", "1111", "חיוב חודשי", "20", "$", "20", "$", "02-01-2027", ""],
      ["02-12-2026", 'זיכוי מיתרת ארנק מט"ח', "שונות", "1111", "חיוב ארנק מטח", "-20", "$", "20", "$", "02-01-2027", ""],
      ["03-12-2026", "חנות", "ביגוד", "2222", "רגילה", "-50", "₪", "50", "₪", "02-01-2027", "ביטול עסקה"],
    ]);
    expect(p.txns.map((t) => [t.payee, t.amount, t.card])).toEqual([
      ["סופר", -10000, "1111"],
      ["חנות", 5000, "2222"],
    ]);
    expect(p.txns[1].notes).toBe("ביטול עסקה");
    expect(p.warnings.join(" ")).toMatch(/2 rows charged in foreign currency/);
  });
});

describe("card bill dates", () => {
  it("reads the bill date from an Isracard title block and gives it to the lines of that bill only", async () => {
    const { parseStatementTable, statementChargeDate } = await import("../../src/parse/statement.js");
    const table = [
      ["פירוט עסקאות", "", "דצמבר 2026"],
      ["קורפוריט - זהב - 1234", "", "₪ 300"],
      ["על שם ישראל ישראלי", "", "לחיוב ב-02.12"],
      ["עסקאות למועד חיוב"],
      ["תאריך רכישה", "שם בית עסק", "סכום עסקה", "מטבע עסקה", "סכום חיוב", "מטבע חיוב"],
      ["30.11.26", "מכולת", "100", "₪", "100", "₪"],
      ["15.10.26", "חנות", "200", "₪", "200", "₪"],
      ["עסקאות בחיוב עתידי"],
      ["תאריך רכישה", "שם בית עסק", "סכום עסקה", "מטבע עסקה", "סכום חיוב", "מטבע חיוב"],
      ["01.12.26", "מאוחר", "50", "₪", "50", "₪"],
    ];
    expect(statementChargeDate(table)).toBe("2026-12-02");
    const p = parseStatementTable(table, "isracard");
    expect(p.txns.map((x) => x.chargeDate)).toEqual(["2026-12-02", "2026-12-02", undefined]);
  });

  it("a January statement can bill in December of the year before", async () => {
    const { statementChargeDate } = await import("../../src/parse/statement.js");
    expect(statementChargeDate([["פירוט עסקאות", "ינואר 2027"], ["לחיוב ב-31.12"]])).toBe("2026-12-31");
  });
});

describe("untrusted HTML tables", () => {
  it("parse in linear time and cap colspan", async () => {
    const { parseHtmlTable } = await import("../../src/vendor/penny/html.js");
    const t0 = Date.now();
    parseHtmlTable(`<table><tr>${"<td>x".repeat(50_000)}</tr></table>`);
    expect(Date.now() - t0).toBeLessThan(2000);
    const rows = parseHtmlTable(`<table><tr><td colspan="1000">a</td><td>b</td></tr></table>`);
    expect(rows[0].length).toBe(51);
  });
});
