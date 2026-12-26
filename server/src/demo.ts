/**
 * Invented demo data: six months of a made-up household's bank account and credit card, a few
 * investments with hand-entered prices. Every name, number and amount below is made up.
 *
 * Used by `npm run demo` (a demo data folder) and by the site's demo (a separate, read-only copy that
 * visitors open with no account; see demoRouter).
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express, { type Request, type Response, type Router } from "express";
import { OwnInvestments } from "./invest/own.js";
import { EditedLedger } from "./ledger/edited.js";
import { OwnLedger } from "./ledger/own.js";
import { FinanceService } from "./service.js";
import { Store } from "./store/db.js";

/** Fills `dir` (new or empty) with the invented household. The files are closed when it returns. */
export async function fillDemo(dir: string): Promise<{ bank: number; card: number }> {
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const pick = <T>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];
  const money = (lo: number, hi: number) => Math.round((lo + rnd() * (hi - lo)) * 100) / 100;
  const pad = (n: number) => String(n).padStart(2, "0");
  const today = new Date();
  const iso = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  const dmy = (d: Date) => `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}/${String(d.getUTCFullYear()).slice(2)}`;
  const day = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d));
  const end = day(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - 1);
  const months = [...Array(7).keys()].map((i) => day(end.getUTCFullYear(), end.getUTCMonth() - 6 + i, 1));

  // The card: everyday spending, with the card company's own category for each line.
  const shops: Array<[string, string, number, number, number]> = [
    // name, category, times a month, low, high
    ["סופר השכונה", "מזון וצריכה", 6, 80, 420],
    ["מכולת הפינה", "מזון וצריכה", 4, 20, 90],
    ["ירקות ופירות בשוק", "מזון וצריכה", 3, 40, 160],
    ["קפה בפינה", "מסעדות", 5, 18, 60],
    ["פיצה של שכונה", "מסעדות", 2, 60, 140],
    ["מסעדת הגן", "מסעדות", 1, 180, 420],
    ["תחנת דלק עירונית", "דלק", 3, 150, 320],
    ["חניון מרכז העיר", "תחבורה", 3, 12, 45],
    ["בית מרקחת השכונה", "רפואה", 1, 30, 140],
    ["חנות בגדים", "ביגוד", 1, 90, 380],
    ["חנות ספרים", "פנאי", 1, 40, 120],
    ["קולנוע העיר", "פנאי", 1, 70, 140],
  ];
  const fixed: Array<[string, string, number, number]> = [
    // name, category, day of month, amount
    ["סטרימינג מוזיקה", "פנאי", 7, 26.9],
    ["חברת סלולר", "תקשורת", 12, 79],
    ["אינטרנט ביתי", "תקשורת", 14, 99],
    ["חדר כושר", "ספורט", 3, 249],
  ];
  const cardRows: string[] = [];
  const billByMonth = new Map<string, number>();
  for (const m of months) {
    const y = m.getUTCFullYear(), mo = m.getUTCMonth();
    const add = (d: Date, payee: string, cat: string, amt: number) => {
      if (d > end) return;
      // The bank pays each month's card lines on the 2nd of the next month.
      const bill = iso(day(y, mo + 1, 2));
      cardRows.push(`${dmy(d)},${payee},${amt.toFixed(2)},${amt.toFixed(2)},${dmy(day(y, mo + 1, 2))},${cat}`);
      billByMonth.set(bill, (billByMonth.get(bill) ?? 0) + amt);
    };
    for (const [name, cat, dom, amt] of fixed) add(day(y, mo, dom), name, cat, amt);
    for (const [name, cat, times, lo, hi] of shops) for (let i = 0; i < times; i++) add(day(y, mo, 1 + Math.floor(rnd() * 27)), name, cat, money(lo, hi));
    if (mo % 3 === 0) add(day(y, mo, 18), pick(["חנות מתנות", "פרחים בעיר"]), "מתנות", money(120, 300));
  }
  const card = `כרטיס המסתיים ב-1234 (דוגמה)\nתאריך רכישה,שם בית העסק,סכום עסקה,סכום חיוב,תאריך חיוב,ענף\n${cardRows.join("\n")}\n`;

  // The bank: salary, rent, bills and the card's monthly bill.
  const bankLines: Array<[Date, string, number, number]> = [];
  for (const m of months) {
    const y = m.getUTCFullYear(), mo = m.getUTCMonth();
    bankLines.push([day(y, mo, 1), "שכירות דירה", 4800, 0]);
    bankLines.push([day(y, mo, 10), "משכורת חברת דוגמה בע\"מ", 0, 16400]);
    bankLines.push([day(y, mo, 9), "חברת החשמל", money(260, 520), 0]);
    bankLines.push([day(y, mo, 20), "ארנונה עירייה", 640, 0]);
    bankLines.push([day(y, mo, 15), "עמלת פעולה", 6.9, 0]);
    if (mo % 2 === 0) bankLines.push([day(y, mo, 17), "תאגיד המים", money(110, 180), 0]);
    bankLines.push([day(y, mo, 22), "הפקדה לתיק השקעות", 1000, 0]);
  }
  for (const [bill, amt] of billByMonth) {
    const d = new Date(`${bill}T00:00:00Z`);
    bankLines.push([d, "ישראכרט", Math.round(amt * 100) / 100, 0]);
  }
  const lines = bankLines.filter(([d]) => d <= end).sort((a, b) => +a[0] - +b[0]);
  let balance = 12_000;
  const bankRows = lines.map(([d, desc, debit, credit], i) => {
    balance = Math.round((balance - debit + credit) * 100) / 100;
    return `${dmy(d)},${dmy(d)},${desc},${900000 + i},${debit ? debit.toFixed(2) : ""},${credit ? credit.toFixed(2) : ""},${balance.toFixed(2)}`;
  });
  const bank = `תאריך,תאריך ערך,תיאור,אסמכתא,חובה,זכות,יתרה בש"ח\n${bankRows.reverse().join("\n")}\n`;

  const store = new Store(join(dir, "finance.db"));
  const own = new OwnLedger({ path: join(dir, "ledger.db") });
  const books = new EditedLedger(own, store, async () => new Set((await own.categories()).income));
  const feed = { history: async () => null, usd: async () => [] };
  const inv = new OwnInvestments(join(dir, "ledger.db"), feed);
  const svc = new FinanceService(store, books, inv, {});
  const enc = (s: string) => new TextEncoder().encode(s);
  const a = await svc.importFile({ author: "demo", fileName: "bank-demo.csv", bytes: enc(bank), source: "leumi" });
  const b = await svc.importFile({ author: "demo", fileName: "card-demo.csv", bytes: enc(card), source: "isracard" });
  await books.setPayeeCategories([
    { payee: "משכורת חברת דוגמה בע\"מ", category: "משכורת", income: true },
    { payee: "שכירות דירה", category: "שכירות" },
    { payee: "חברת החשמל", category: "דלק חשמל וגז" },
    { payee: "ארנונה עירייה", category: "עירייה וממשלה" },
    { payee: "תאגיד המים", category: "מים" },
    { payee: "עמלת פעולה", category: "עמלות בנק" },
    { payee: "הפקדה לתיק השקעות", category: "השקעות" },
  ]);
  // Two funds with no price feed, priced by hand once a month.
  const first = months[0];
  await inv.addActivities([
    { symbol: "GF_DEMO_FUND_A", dataSource: "MANUAL", type: "BUY", date: iso(day(first.getUTCFullYear(), first.getUTCMonth(), 5)), quantity: 40, unitPrice: 150, currency: "ILS" },
    { symbol: "GF_DEMO_FUND_B", dataSource: "MANUAL", type: "BUY", date: iso(day(first.getUTCFullYear(), first.getUTCMonth(), 5)), quantity: 120, unitPrice: 45, currency: "ILS" },
  ]);
  const prices: Array<{ symbol: string; date: string; price: number }> = [];
  months.forEach((m, i) => {
    const d = iso(day(m.getUTCFullYear(), m.getUTCMonth(), 25) > end ? end : day(m.getUTCFullYear(), m.getUTCMonth(), 25));
    prices.push({ symbol: "GF_DEMO_FUND_A", date: d, price: Math.round(150 * (1 + 0.012 * i + (rnd() - 0.5) * 0.02) * 100) / 100 });
    prices.push({ symbol: "GF_DEMO_FUND_B", date: d, price: Math.round(45 * (1 + 0.006 * i + (rnd() - 0.5) * 0.02) * 100) / 100 });
  });
  await inv.setManualPrices(prices);
  store.setHoldingNames([
    { symbol: "GF_DEMO_FUND_A", name: "קרן מניות לדוגמה" },
    { symbol: "GF_DEMO_FUND_B", name: "קרן אג\"ח לדוגמה" },
  ]);
  await books.close();
  inv.close();
  store.close();
  return { bank: a.added, card: b.added };
}

/** What the site's pages read; the demo answers these and nothing else. */
export const DEMO_READS = ["/api/whoami", "/api/tracking", "/api/months", "/api/portfolio", "/api/rows", "/api/categories"];

/**
 * The site's demo: the invented household, opened with no account. It is its own copy in a temporary
 * folder outside the data folder, with no keys and no accounts, so nothing in it leads to a real space.
 * It answers only the reads the pages make (GET), never a write: a visitor's edits stay in their own
 * browser and are gone when the page closes. `makeApp` builds the site's API over the demo copy.
 */
export function demoRouter(o: { enabled: () => boolean; makeApp: (svc: FinanceService) => express.Express }): Router {
  let ready: Promise<express.Express> | null = null;
  const open = () =>
    (ready ??= (async () => {
      const dir = mkdtempSync(join(tmpdir(), "finance-demo-"));
      await fillDemo(dir);
      const store = new Store(join(dir, "finance.db"));
      const own = new OwnLedger({ path: join(dir, "ledger.db") });
      const books = new EditedLedger(own, store, async () => new Set((await own.categories()).income));
      // No price feed: the demo never reaches out to the internet for a visitor.
      const inv = new OwnInvestments(join(dir, "ledger.db"), { history: async () => null, usd: async () => [] });
      return o.makeApp(new FinanceService(store, books, inv, {}));
    })().catch((e) => {
      ready = null;
      throw e;
    }));
  const r = express.Router();
  r.use(async (req: Request, res: Response) => {
    res.set({ "cache-control": "no-store", "x-robots-tag": "noindex" });
    if (!o.enabled()) return void res.status(404).json({ error: "The demo is switched off on this server." });
    if (req.method !== "GET") return void res.status(405).set("Allow", "GET").json({ error: "The demo saves nothing on the server; changes stay in your browser." });
    if (!DEMO_READS.includes(req.path)) return void res.status(404).json({ error: "Not in the demo." });
    // Whatever the visitor carries (a key, a signed-in account) is not passed on.
    delete req.headers.authorization;
    delete req.headers.cookie;
    try {
      const app = await open();
      app(req, res);
    } catch {
      res.status(503).json({ error: "The demo isn't available right now." });
    }
  });
  return r;
}
