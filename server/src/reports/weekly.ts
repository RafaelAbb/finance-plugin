import { CARD_BILL_CATEGORY, MOVEMENT_NAMES, type LedgerTxn } from "../ledger/model.js";
import { addDays, CARD_REMAINDER, heDate, spendingInRange, spendingTotal, UNCATEGORIZED } from "../dashboard/cards.js";
import { coverageNote, type Coverage } from "../model/views.js";

/** All money here is integer agorot unless a field says ILS. */

const MOVEMENTS = MOVEMENT_NAMES;

/** One price the investments store has for a holding: a market price it was given, or the price of a buy or sell. */
export interface PricePoint {
  date: string;
  price: number;
  from: "market" | "trade";
}

export interface ManualHolding {
  name: string;
  symbol: string;
  currency: string;
  quantity: number;
  /** Price in the holding's currency, as valued now. */
  marketPrice: number;
  /** Value in the base currency (ILS). */
  value: number;
  points: PricePoint[];
}

export interface StalePrice {
  name: string;
  symbol: string;
  /** The last price known on or before the start of the period, and its date. */
  previousDate: string;
  previousPrice: number;
  /** The first price after it, inside the period. */
  updatedDate: string;
  latestPrice: number;
  gapDays: number;
  /** About how much of the period's gain is this price catching up (ILS), at today's quantity and exchange rate. */
  catchUp: number;
}

const days = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/**
 * Holdings with a hand-entered price that was not updated for a long time before the period and
 * then was updated inside it: the jump is the price catching up on earlier weeks, not the period's
 * gain. Uses only prices the store has (market data and trade prices); nothing is estimated
 * for days without a price.
 */
export function stalePrices(holdings: ManualHolding[], from: string, to: string, minGapDays = 14): StalePrice[] {
  const out: StalePrice[] = [];
  for (const h of holdings) {
    const pts = h.points.filter((p) => p.date <= to);
    const before = pts.filter((p) => p.date <= from).at(-1);
    const inside = pts.filter((p) => p.date > from && p.from === "market");
    if (!before || inside.length === 0) continue;
    const first = inside[0];
    const latest = inside.at(-1)!;
    const gap = days(before.date, first.date);
    if (gap < minGapDays) continue;
    const fx = h.quantity > 0 && h.marketPrice > 0 ? h.value / (h.quantity * h.marketPrice) : 1;
    out.push({
      name: h.name,
      symbol: h.symbol,
      previousDate: before.date,
      previousPrice: before.price,
      updatedDate: first.date,
      latestPrice: latest.price,
      gapDays: gap,
      catchUp: Math.round(h.quantity * (latest.price - before.price) * fx * 100) / 100,
    });
  }
  return out;
}

/**
 * Every hand-entered price that came after a gap of `minGapDays` or more since the holding's
 * previous price, from `since` on: the steps in a value chart that are a price catching up, not a
 * market move. catchUp is in the base currency, at today's quantity and exchange rate.
 */
export function priceJumps(holdings: ManualHolding[], since: string, minGapDays = 14) {
  const out: Array<{ date: string; name: string; symbol: string; previousDate: string; gapDays: number; catchUp: number }> = [];
  for (const h of holdings) {
    const fx = h.quantity > 0 && h.marketPrice > 0 ? h.value / (h.quantity * h.marketPrice) : 1;
    for (let i = 1; i < h.points.length; i++) {
      const p = h.points[i];
      const prev = h.points[i - 1];
      if (p.from !== "market" || p.date < since) continue;
      const gap = days(prev.date, p.date);
      if (gap < minGapDays) continue;
      out.push({ date: p.date, name: h.name, symbol: h.symbol, previousDate: prev.date, gapDays: gap, catchUp: Math.round(h.quantity * (p.price - prev.price) * fx * 100) / 100 });
    }
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : 1));
}

export interface Alert {
  /** Stable key, so the same finding is raised once. */
  key: string;
  kind: "unusual-charge" | "new-payee" | "possible-double-charge" | "over-budget" | "near-budget" | "high-week" | "price-rise" | "new-recurring" | "excess-cash" | "insurance-ending";
  severity: "high" | "medium";
  title: string;
  detail: string;
  date?: string;
  payee?: string;
  amount?: number;
  category?: string;
}

/** A spending row: money out of the household (bank spending or a card statement line), not a bill, transfer or movement. */
function spendingRow(t: LedgerTxn): boolean {
  if (t.amount >= 0 || t.isTransfer || t.isOpening) return false;
  if (t.category && MOVEMENTS.has(t.category)) return false;
  if (!t.detailOnly && t.category === CARD_BILL_CATEGORY) return false;
  return true;
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

const ils = (agorot: number) => `₪${Math.round(agorot / 100).toLocaleString("en-US")}`;

export interface AlertOptions {
  /** A charge this many times the payee's usual amount is unusual. */
  unusualFactor: number;
  /** Ignore charges below this (agorot). */
  minCharge: number;
  /** A first charge from a payee at or above this (agorot) is flagged. */
  newPayeeMin: number;
  /** A week this many times the average of the 8 weeks before it is flagged. */
  highWeekFactor: number;
}

export const DEFAULT_ALERTS: AlertOptions = { unusualFactor: 2.5, minCharge: 30_000, newPayeeMin: 100_000, highWeekFactor: 1.5 };

/**
 * Findings in the period [from, to]: a charge far above that payee's usual amount, a large first
 * charge from a new payee, the same charge twice on one day, a category over (or close to) its
 * monthly budget, and a week far above the weeks before it.
 */
export function findAlerts(
  txns: LedgerTxn[],
  from: string,
  to: string,
  budgets: Map<string, number>,
  opts: AlertOptions = DEFAULT_ALERTS,
): Alert[] {
  const alerts: Alert[] = [];
  const rows = txns.filter(spendingRow);
  const inPeriod = rows.filter((t) => t.date >= from && t.date <= to);
  const history = new Map<string, number[]>();
  for (const t of rows) {
    if (t.date >= from || t.date < addDays(from, -365)) continue;
    const list = history.get(t.payee) ?? [];
    list.push(-t.amount);
    history.set(t.payee, list);
  }
  const everSeen = new Set(rows.filter((t) => t.date < from).map((t) => t.payee));

  for (const t of inPeriod) {
    const amount = -t.amount;
    if (amount < opts.minCharge) continue;
    const past = history.get(t.payee) ?? [];
    if (past.length >= 3) {
      const usual = median(past);
      if (amount >= usual * opts.unusualFactor && amount - usual >= opts.minCharge) {
        alerts.push({
          key: `unusual:${t.importedId ?? `${t.date}:${t.payee}:${t.amount}`}`,
          kind: "unusual-charge",
          severity: amount >= 100_000 ? "high" : "medium",
          title: `חיוב גבוה מהרגיל: ${t.payee}`,
          detail: `${ils(amount)} ב-${heDate(t.date)}, לעומת ${ils(usual)} בדרך כלל (${past.length} חיובים בשנה האחרונה)`,
          date: t.date,
          payee: t.payee,
          amount,
          category: t.category ?? undefined,
        });
      }
    } else if (!everSeen.has(t.payee) && amount >= opts.newPayeeMin) {
      alerts.push({
        key: `new:${t.importedId ?? `${t.date}:${t.payee}:${t.amount}`}`,
        kind: "new-payee",
        severity: "medium",
        title: `חיוב ראשון גבוה: ${t.payee}`,
        detail: `${ils(amount)} ב-${heDate(t.date)}, בית עסק שלא הופיע קודם`,
        date: t.date,
        payee: t.payee,
        amount,
        category: t.category ?? undefined,
      });
    }
  }

  // The same payee, amount, day and account twice. Installments of one purchase are on different
  // bills, so lines with different bill dates are not doubles.
  const groups = new Map<string, LedgerTxn[]>();
  for (const t of inPeriod) {
    if (-t.amount < 5_000) continue;
    const k = `${t.account}|${t.date}|${t.payee}|${t.amount}|${t.chargeDate ?? ""}`;
    groups.set(k, [...(groups.get(k) ?? []), t]);
  }
  for (const [k, g] of groups) {
    if (g.length < 2) continue;
    const t = g[0];
    alerts.push({
      key: `double:${k}`,
      kind: "possible-double-charge",
      severity: "medium",
      title: `ייתכן חיוב כפול: ${t.payee}`,
      detail: `${g.length} חיובים של ${ils(-t.amount)} באותו יום (${heDate(t.date)}) באותו חשבון`,
      date: t.date,
      payee: t.payee,
      amount: -t.amount,
    });
  }

  // Month to date against the month's budget, on the same spending basis as the dashboard.
  const month = to.slice(0, 7);
  const mtd = spendingInRange(txns, `${month}-01`, to).sums;
  const day = Number(to.slice(8, 10));
  for (const [category, budget] of budgets) {
    const spent = Math.max(0, mtd.get(category) ?? 0);
    if (budget <= 0 || spent <= 0) continue;
    const over = spent - budget;
    // Small overruns aren't worth a message: at least ₪100 and 5% over. High only for a real sum
    // (₪1,000 over a budget of at least ₪300); an overrun of a tiny budget is a budget to fix.
    if (over >= 10_000 && spent > budget * 1.05) {
      const pct = Math.floor((spent / budget) * 100);
      alerts.push({
        key: `over:${month}:${category}`,
        kind: "over-budget",
        severity: over >= 100_000 && budget >= 30_000 ? "high" : "medium",
        title: `חריגה מהתקציב: ${category}`,
        detail: `${ils(spent)} מתחילת החודש, ${ils(over)} מעל התקציב החודשי של ${ils(budget)} (${pct}%)${budget < 30_000 ? ". התקציב קטן מאוד, אולי כדאי לעדכן אותו" : ""}`,
        category,
        amount: spent,
      });
    } else if (spent <= budget && spent >= budget * 0.9 && day <= 20 && rows.filter((t) => t.category === category && t.date >= `${month}-01` && t.date <= to).length >= 3) {
      // Only for categories spent in many small charges; a fixed monthly payment always reaches its budget.
      alerts.push({
        key: `near:${month}:${category}`,
        kind: "near-budget",
        severity: "medium",
        title: `קרוב לתקציב: ${category}`,
        detail: `${ils(spent)} עד ${heDate(to)}, ${Math.round((spent / budget) * 100)}% מהתקציב החודשי של ${ils(budget)}`,
        category,
        amount: spent,
      });
    }
  }

  // This week against the 8 weeks before it.
  const week = spendingTotal(spendingInRange(txns, from, to));
  const before: number[] = [];
  for (let i = 1; i <= 8; i++) before.push(spendingTotal(spendingInRange(txns, addDays(from, -7 * i), addDays(to, -7 * i))));
  const known = before.filter((x) => x > 0);
  if (known.length >= 4) {
    const avg = known.reduce((s, x) => s + x, 0) / known.length;
    if (week >= avg * opts.highWeekFactor && week - avg >= 50_000) {
      alerts.push({
        key: `week:${from}`,
        kind: "high-week",
        severity: "medium",
        title: "שבוע עם הוצאה גבוהה",
        detail: `${ils(week)} בשבוע ${heDate(from)} עד ${heDate(to)}, לעומת ממוצע של ${ils(avg)} בשבועות שלפניו`,
        amount: week,
      });
    }
  }
  const rank = { high: 0, medium: 1 };
  return alerts.sort((a, b) => rank[a.severity] - rank[b.severity] || (b.amount ?? 0) - (a.amount ?? 0));
}

export interface WeekSummary {
  range: [string, string];
  previousRange: [string, string];
  spending: number;
  previousSpending: number;
  /** Average of the 8 weeks before this one that have spending. */
  averageSpending: number | null;
  income: number;
  topCategories: Array<{ category: string; amount: number; previous: number }>;
  /** Card statement lines and bank rows in the week with no category. */
  uncategorized: number;
  /** Part of the week's card bills no statement explains (missing card file). */
  cardUnexplained: number;
}

export function weekSummary(txns: LedgerTxn[], to: string): WeekSummary {
  const from = addDays(to, -6);
  const pFrom = addDays(from, -7);
  const pTo = addDays(to, -7);
  const w = spendingInRange(txns, from, to);
  const p = spendingInRange(txns, pFrom, pTo);
  const before: number[] = [];
  for (let i = 1; i <= 8; i++) before.push(spendingTotal(spendingInRange(txns, addDays(from, -7 * i), addDays(to, -7 * i))));
  const known = before.filter((x) => x > 0);
  let income = 0;
  for (const t of txns) {
    if (t.date < from || t.date > to || t.amount <= 0 || t.isTransfer || t.isOpening || t.detailOnly) continue;
    if (t.category && MOVEMENTS.has(t.category)) continue;
    if (t.category && !t.categoryIsIncome) continue; // a refund
    income += t.amount;
  }
  const top = [...w.sums.entries()]
    .filter(([, v]) => v > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([category, amount]) => ({ category, amount, previous: Math.max(0, p.sums.get(category) ?? 0) }));
  return {
    range: [from, to],
    previousRange: [pFrom, pTo],
    spending: spendingTotal(w),
    previousSpending: spendingTotal(p),
    averageSpending: known.length ? Math.round(known.reduce((s, x) => s + x, 0) / known.length) : null,
    income,
    topCategories: top,
    uncategorized: Math.max(0, w.sums.get(UNCATEGORIZED) ?? 0),
    cardUnexplained: Math.max(0, w.sums.get(CARD_REMAINDER) ?? 0),
  };
}

export interface NewsItem {
  holding: string;
  title: string;
  source: string;
  url: string;
  published: string | null;
}

export interface WeeklyReportData {
  asOf: string;
  dataUpTo: string | null;
  week: WeekSummary;
  month: { month: string; income: number; expenses: number; net: number; budgetTotal: number | null };
  budgets: Array<{ category: string; budget: number; spent: number; pct: number }>;
  netWorth: { total: number; changeSinceLastReport: number | null; date?: string; cashUpTo?: string | null };
  coverage?: Coverage;
  investments: {
    available: boolean;
    reason?: string;
    value?: number;
    gainWeek?: number;
    /** The week's gain without the catch-up of hand-entered prices that were stale. */
    gainWeekAdjusted?: number;
    stalePrices: StalePrice[];
    pricesChecked: boolean;
  };
  alerts: Alert[];
  news: { items: NewsItem[]; checked: string[]; errors: string[] };
}

const sign = (n: number) => (n > 0 ? "+" : n < 0 ? "−" : "");
const shekels = (ils: number) => `₪${Math.round(Math.abs(ils)).toLocaleString("en-US")}`;

/** The report's body, short, in Hebrew, in the order of the reports skill. */
export function renderWeekly(d: WeeklyReportData): string {
  const L: string[] = [];
  const w = d.week;
  const net = d.month.net;
  // A card whose purchases stop before the period ends makes every spending figure here too low,
  // so the report says so first and compares nothing.
  const note = d.coverage ? coverageNote(d.coverage) : null;
  if (note) {
    L.push(`**הנתונים חלקיים:** ${note}. ההוצאות למטה הן רק מה שידוע, נמוכות מהאמת, ולכן אין השוואה לשבוע או לחודש קודם ואין אחוז ניצול תקציב. העלאת קבצי הכרטיס תשלים את התמונה.`, "");
    L.push(`**החודש עד ${heDate(d.dataUpTo ?? d.asOf)}:** הכנסות ${ils(d.month.income)}, הוצאות ידועות ${ils(d.month.expenses)}.`);
  } else {
    L.push(`**החודש עד ${heDate(d.dataUpTo ?? d.asOf)}:** הכנסות ${ils(d.month.income)}, הוצאות ${ils(d.month.expenses)}, נטו ${sign(net)}${ils(Math.abs(net))}.`);
    if (d.month.budgetTotal) {
      L.push(`תקציב חודשי ${ils(d.month.budgetTotal)}, נוצלו ${Math.round((d.month.expenses / d.month.budgetTotal) * 100)}%.`);
    }
  }
  L.push("");
  if (note) {
    L.push(`**השבוע (${heDate(w.range[0])} עד ${heDate(w.range[1])}):** הוצאות ידועות ${ils(w.spending)}.`);
    for (const c of w.topCategories.slice(0, 3)) L.push(`- ${c.category}: ${ils(c.amount)}`);
  } else {
    const vsAvg = w.averageSpending ? ` (ממוצע 8 השבועות הקודמים: ${ils(w.averageSpending)})` : "";
    L.push(`**השבוע (${heDate(w.range[0])} עד ${heDate(w.range[1])}):** הוצאות ${ils(w.spending)}, לעומת ${ils(w.previousSpending)} בשבוע שלפניו${vsAvg}.`);
    for (const c of w.topCategories.slice(0, 3)) {
      L.push(`- ${c.category}: ${ils(c.amount)} (שבוע קודם ${ils(c.previous)})`);
    }
  }
  if (d.alerts.length) {
    L.push("", "**דורש תשומת לב:**");
    for (const a of d.alerts.slice(0, 6)) L.push(`- ${a.title}: ${a.detail}`);
  }
  L.push("");
  const nw = d.netWorth;
  const nwChange = nw.changeSinceLastReport == null ? "" : `, ${sign(nw.changeSinceLastReport)}${ils(Math.abs(nw.changeSinceLastReport))} מאז הדוח הקודם`;
  const nwBasis = nw.date ? ` (מזומן לפי הבנק עד ${heDate(nw.cashUpTo ?? d.dataUpTo ?? d.asOf)}, השקעות לפי השווי ב-${heDate(nw.date)})` : "";
  L.push(`**שווי נקי:** ${ils(nw.total)}${nwBasis}${nwChange}.`);
  const inv = d.investments;
  if (inv.available && inv.value != null && inv.gainWeek != null) {
    let line = `**השקעות:** ${shekels(inv.value)}. שינוי שוק השבוע ${sign(inv.gainWeek)}${shekels(inv.gainWeek)}`;
    if (inv.stalePrices.length && inv.gainWeekAdjusted != null) {
      line += `, מתוכו כ-${shekels(inv.gainWeek - inv.gainWeekAdjusted)} עדכון של מחיר ידני ישן ולא תשואת השבוע; בלעדיו ${sign(inv.gainWeekAdjusted)}${shekels(inv.gainWeekAdjusted)}`;
    }
    L.push(`${line}.`);
    for (const s of inv.stalePrices) {
      L.push(`- ${s.name}: המחיר עודכן ב-${heDate(s.updatedDate)} אחרי ${s.gapDays} ימים בלי עדכון (מ-${s.previousPrice} ל-${s.latestPrice}).`);
    }
    if (!inv.pricesChecked) L.push("- לא הצלחתי לבדוק מתי עודכנו המחירים הידניים, ולכן ייתכן שחלק מהשינוי הוא עדכון מחיר ישן.");
  } else if (inv.reason) {
    L.push(`**השקעות:** ${inv.reason}`);
  }
  if (d.news.items.length) {
    L.push("", "**חדשות על האחזקות:**");
    for (const n of d.news.items.slice(0, 8)) {
      L.push(`- ${n.holding}: [${n.title}](${n.url}) (${n.source}${n.published ? `, ${heDate(n.published)}` : ""})`);
    }
  }
  const needs: string[] = [];
  if (w.cardUnexplained > 0) needs.push(`חיובי כרטיס של ${ils(w.cardUnexplained)} השבוע בלי פירוט: חסר קובץ של חברת האשראי`);
  if (w.uncategorized > 0) needs.push(`${ils(w.uncategorized)} השבוע בלי קטגוריה`);
  if (needs.length) L.push("", "**מה חסר:**", ...needs.map((n) => `- ${n}`));
  L.push("", "_מידע בלבד, לא ייעוץ השקעות._");
  return L.join("\n");
}
