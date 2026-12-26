import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseStatement } from "../../src/parse/statement.js";

// The statement reader the skills run with no server: one file, Node 22, no install.
const server = new URL("../../", import.meta.url).pathname;
const bundled = join(server, "../skills/finance-import/scripts/read-statement.mjs");
const fx = (f: string) => join(server, "test/fixtures/generated", f);
const run = (...a: string[]) => JSON.parse(execFileSync(process.execPath, [bundled, ...a], { encoding: "utf8" }));

describe("the skills' statement reader", () => {
  it("is the same as its source (rebuild with npm run build:skill-reader)", async () => {
    const { buildReader } = await import("../../scripts/build-skill-reader.mjs");
    const out = await buildReader(join(mkdtempSync(join(tmpdir(), "reader-")), "r.mjs"));
    expect(readFileSync(out, "utf8")).toBe(readFileSync(bundled, "utf8"));
  }, 60_000);

  it("reads bank and card files with the server's own parsers, and works the totals out itself", async () => {
    const r = run(fx("leumi_synthetic.xlsx"), fx("isracard_synthetic.xlsx"));
    expect(r.files.map((f: { kind: string }) => f.kind)).toEqual(["bank", "card"]);
    const bank = await parseStatement(new Uint8Array(readFileSync(fx("leumi_synthetic.xlsx"))));
    const out = bank.txns.filter((t) => t.amount < 0 && !t.movement).reduce((s, t) => s + t.amount, 0);
    const inn = bank.txns.filter((t) => t.amount >= 0 && !t.movement).reduce((s, t) => s + t.amount, 0);
    expect(r.bank.reduce((s: number, m: { moneyOut: number }) => s + m.moneyOut, 0)).toBe(out);
    expect(r.bank.reduce((s: number, m: { moneyIn: number }) => s + m.moneyIn, 0)).toBe(inn);
    for (const m of r.bank) expect(m.net).toBe(m.moneyIn + m.moneyOut);
    for (const c of r.cards) expect(c.byCategory.reduce((s: number, x: { amount: number }) => s + x.amount, 0)).toBe(c.total);
    expect(r.howToUse.join(" ")).toContain("never add card totals to bank totals");
    for (const p of r.payeesWithoutCategory) expect(p.total).toBeLessThan(0);
    expect(r.payeesWithoutCategory.length).toBeGreaterThan(0);
    expect(r.cannot.length).toBeGreaterThan(0);
  });

  it("counts a file given twice once, keeps to one month when asked, and says what it can't read", () => {
    const twice = run(fx("leumi_synthetic.xlsx"), fx("leumi_synthetic.xlsx"));
    expect(twice.files[1].alreadyInAnotherFile).toBe(twice.files[0].rows);
    const once = run(fx("leumi_synthetic.xlsx"));
    expect(twice.bank).toEqual(once.bank);
    const nov = run(fx("leumi_synthetic.xlsx"), "--month", "2026-11", "--rows");
    expect(nov.bank.map((m: { month: string }) => m.month)).toEqual(["2026-11"]);
    expect(nov.transactions.every((t: { date: string }) => t.date.startsWith("2026-11"))).toBe(true);
    const pdf = run(fx("leumi_synthetic.pdf"));
    expect(pdf.files[0].error).toMatch(/PDF/);
    expect(pdf.bank).toEqual([]);
  });

  it("finds past spending by words, and reads an insurance-portfolio file without keeping its numbers", () => {
    const r = run(fx("isracard_synthetic.xlsx"), "--find", "סופר");
    expect(r.found.rows).toBe(r.found.lines.length);
    expect(r.found.total).toBe(r.found.lines.reduce((t: number, l: { amount: number }) => t + l.amount, 0));
    const dir = mkdtempSync(join(tmpdir(), "ins-"));
    const csv = [
      ["תעודת זהות", "ענף ראשי", "ענף (משני)", "סוג מוצר", "חברה", "תקופת ביטוח", 'פרמיה בש"ח', "סוג פרמיה", "מספר פוליסה", "סיווג תכנית"],
      ["000000018", "ביטוח בריאות", "מחלות קשות", "אישי", "חברה ג", "מתחדש", "360", "שנתית", "222222222", "תכנית ביטוח"],
      ["000000018", "ביטוח בריאות", "ניתוחים בחו\"ל", "קבוצתי", "חברה ב", "6/1/2024 - 4/1/2026", "12", "חודשית", "111111111", "תכנית ביטוח"],
    ].map((row) => row.map((c) => `"${c.replace(/"/g, '""')}"`).join(",")).join("\n");
    writeFileSync(join(dir, "portfolio.csv"), csv);
    const ins = run(join(dir, "portfolio.csv"));
    expect(ins.files[0]).toMatchObject({ kind: "insurance", coverages: 2 });
    expect(ins.insurance.byCompany.length).toBe(2);
    const text = JSON.stringify(ins);
    expect(text).not.toContain("000000018");
    expect(text).not.toContain("222222222");
  });
});
