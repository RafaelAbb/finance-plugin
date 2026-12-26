import { CARD_BILL_CATEGORY, MOVEMENT_NAMES, type LedgerTxn } from "../ledger/model.js";
import type { ChartPoint } from "../invest/own.js";

/** All money in these results is integer agorot unless a field says ILS. */

export interface IncomeExpenseCard {
  month: string;
  income: number;
  expenses: number;
  net: number;
  previous: { month: string; income: number; expenses: number; net: number };
}

export interface CategoryRow {
  category: string;
  current: number;
  previous: number;
  change: number;
  changePct: number | null;
}

export interface CategoryCard {
  /** Month-to-date window and the same days of the previous month, so the comparison is fair. */
  currentRange: [string, string];
  previousRange: [string, string];
  rows: CategoryRow[];
  totalCurrent: number;
  totalPrevious: number;
  uncategorizedShare: number;
  /** Share of the card bills in the current window that card statements explain, or null with no bills. */
  cardDetailCoverage: number | null;
}

export interface NetWorthPoint {
  date: string;
  cash: number;
  investments: number;
  total: number;
}

export interface NetWorthCard {
  points: NetWorthPoint[];
  current: NetWorthPoint;
  changeVsYearStart: number | null;
  investmentsIncluded: boolean;
}

export interface InvestmentsCard {
  available: boolean;
  reason?: string;
  /** ILS. */
  valueNow?: number;
  valueWeekAgo?: number;
  /** Market gain over the week, without money added or withdrawn. */
  gainWeek?: number;
  gainWeekPct?: number | null;
  asOf?: string;
  weekAgoDate?: string;
}

export const UNCATEGORIZED = "ללא קטגוריה";
export const CARD_REMAINDER = "אשראי ללא פירוט";

const MOVEMENTS = MOVEMENT_NAMES;
/** Real money in or out of the household: not a transfer, opening balance, card detail or movement. */
const counts = (t: LedgerTxn) =>
  !t.isTransfer && !t.isOpening && !t.detailOnly && !(t.category && MOVEMENTS.has(t.category));
const monthOf = (date: string) => date.slice(0, 7);

/** A date as people write it in Hebrew text: 2027-01-01 → 1.1.2027. Data fields stay ISO. */
export function heDate(d: string | null | undefined): string {
  if (!d || !/^\d{4}-\d{2}-\d{2}/.test(d)) return d ?? "";
  return `${Number(d.slice(8, 10))}.${Number(d.slice(5, 7))}.${d.slice(0, 4)}`;
}

/** A month as people write it: 2026-11 → 11.2026. */
export function heMonth(m: string): string {
  return /^\d{4}-\d{2}/.test(m) ? `${Number(m.slice(5, 7))}.${m.slice(0, 4)}` : m;
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function previousMonth(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

function lastDayOfMonth(month: string): number {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** Money back on a spending category (a refund) lowers expenses instead of counting as income. */
const isRefund = (t: LedgerTxn) => t.amount > 0 && !!t.category && !t.categoryIsIncome;

interface SpendingWindow {
  sums: Map<string, number>;
  /** Card bills the bank paid in the window. */
  bills: number;
  /** Card statement lines on those bills (by bill date), up to each issuer's bills. */
  detail: number;
  /** Per card issuer: bills paid and statement lines on them. */
  byIssuer: Map<string, { bills: number; detail: number }>;
  /** The rows behind sums (positive = spending), without the remainder of card bills with no statement. */
  items: Array<{ t: LedgerTxn; amount: number }>;
  /** The part of the window's card bills no statement line explains (CARD_REMAINDER in sums). */
  remainder: number;
}

const ISSUERS: Array<[string, RegExp]> = [
  ["ישראכרט", /ישראכרט|isracard/i],
  ["מקס", /מקס|max\b|לאומי קארד/i],
  ["כאל", /כאל|\bcal\b|cal-/i],
  ["אמריקן אקספרס", /אמריקן|amex|american express/i],
  ["דיינרס", /דיינרס|diners/i],
];

/** The card company a bill's payee or a statement account's name points to; "אחר" when none. */
export function cardIssuer(text: string): string {
  for (const [name, re] of ISSUERS) if (re.test(text)) return name;
  return "אחר";
}

/** Debit cards: each purchase leaves the bank on its own, as a row whose payee says debit. */
export const DEBIT_ISSUER = "דביט";
const DEBIT_BILL = /דביט|debit/i;

/** The card's last four digits from a statement line's notes ("כרטיס 1234"), or null. */
export function cardNumber(notes?: string | null): string | null {
  const m = /כרטיס (\d{4})\b/.exec(notes ?? "");
  return m ? m[1] : null;
}

const debitCache = new WeakMap<LedgerTxn[], Set<string>>();
/**
 * The cards in the statements that are debit cards: most of their lines match a bank row whose payee
 * says debit, for the same amount, on the line's bill date or within 10 days after the purchase.
 * A debit card can sit in a credit company's file (a bank's debit card run by that company), so
 * the card number decides, not the file.
 */
export function debitCards(txns: LedgerTxn[]): Set<string> {
  const hit = debitCache.get(txns);
  if (hit) return hit;
  const bills = new Map<number, string[]>();
  for (const t of txns) {
    if (!t.detailOnly && t.category === CARD_BILL_CATEGORY && DEBIT_BILL.test(t.payee)) bills.set(t.amount, [...(bills.get(t.amount) ?? []), t.date]);
  }
  const stats = new Map<string, { lines: number; matched: number }>();
  for (const t of txns) {
    if (!t.detailOnly || t.amount >= 0) continue;
    const card = cardNumber(t.notes);
    if (!card) continue;
    const s = stats.get(card) ?? { lines: 0, matched: 0 };
    s.lines++;
    const dates = bills.get(t.amount) ?? [];
    const last = addDays(t.date, 10);
    if (dates.some((d) => d === t.chargeDate || (d >= t.date && d <= last))) s.matched++;
    stats.set(card, s);
  }
  const out = new Set([...stats.entries()].filter(([, s]) => s.matched >= 3 && s.matched >= s.lines * 0.5).map(([c]) => c));
  debitCache.set(txns, out);
  return out;
}

/** Which issuer a bank card bill belongs to. */
export function billIssuer(t: LedgerTxn): string {
  return DEBIT_BILL.test(t.payee) ? DEBIT_ISSUER : cardIssuer(t.payee);
}

/** Which issuer's bills a statement line is paid by: a debit card's lines by the debit rows. */
export function lineIssuer(t: LedgerTxn, debit: Set<string>): string {
  const card = cardNumber(t.notes);
  return card && debit.has(card) ? DEBIT_ISSUER : cardIssuer(t.account);
}

/**
 * Spending in [from, to] by category, on one basis for every card and report: card purchases in
 * the window they were made (from the card statements), bank spending by its date, and only the
 * part of the window's card bills that no statement line explains as "אשראי ללא פירוט".
 * Refunds lower their category; transfers, opening balances and movements are left out.
 */
export function spendingInRange(txns: LedgerTxn[], from: string, to: string): SpendingWindow {
  const debit = debitCards(txns);
  const w: SpendingWindow = { sums: new Map(), bills: 0, detail: 0, byIssuer: new Map(), items: [], remainder: 0 };
  const issuer = (name: string) => {
    let x = w.byIssuer.get(name);
    if (!x) w.byIssuer.set(name, (x = { bills: 0, detail: 0 }));
    return x;
  };
  for (const t of txns) {
    if (t.date < from || t.date > to || t.isTransfer || t.isOpening || (t.category && MOVEMENTS.has(t.category))) continue;
    if (t.amount > 0 && !isRefund(t)) continue; // income, not spending
    if (!t.detailOnly && t.category === CARD_BILL_CATEGORY) {
      issuer(billIssuer(t)).bills -= t.amount;
      continue;
    }
    const name = t.category ?? UNCATEGORIZED;
    w.sums.set(name, (w.sums.get(name) ?? 0) - t.amount);
    w.items.push({ t, amount: -t.amount });
  }
  // A bill pays the lines listed on it, which were bought in earlier weeks, so lines are matched to
  // bills by their bill date (when the statement gives it), not by purchase date.
  for (const t of txns) {
    if (!t.detailOnly || t.isTransfer || t.isOpening) continue;
    const d = t.chargeDate ?? t.date;
    if (d >= from && d <= to) issuer(lineIssuer(t, debit)).detail -= t.amount;
  }
  // Each issuer's bills are explained only by that issuer's lines, so lines of one card can't hide
  // a missing file of another.
  let rest = 0;
  for (const x of w.byIssuer.values()) {
    w.bills += x.bills;
    w.detail += Math.min(x.detail, x.bills);
    rest += Math.max(0, x.bills - x.detail);
  }
  if (rest > 0) w.sums.set(CARD_REMAINDER, (w.sums.get(CARD_REMAINDER) ?? 0) + rest);
  w.remainder = Math.max(0, rest);
  return w;
}

/** Total spending of a window: each category's net spending, a category with more refunds than spending counting as 0. */
export function spendingTotal(w: SpendingWindow): number {
  let total = 0;
  for (const v of w.sums.values()) total += Math.max(0, v);
  return total;
}

function sumMonth(txns: LedgerTxn[], month: string) {
  let income = 0;
  for (const t of txns) {
    if (!counts(t) || monthOf(t.date) !== month) continue;
    if (t.amount > 0 && !isRefund(t)) income += t.amount;
  }
  const end = `${month}-${String(lastDayOfMonth(month)).padStart(2, "0")}`;
  const expenses = spendingTotal(spendingInRange(txns, `${month}-01`, end));
  return { month, income, expenses, net: income - expenses };
}

/** Card 1: money in vs money out this month, spending on the same basis as card 2. */
export function incomeVsExpenses(txns: LedgerTxn[], asOf: string): IncomeExpenseCard {
  const month = monthOf(asOf);
  return { ...sumMonth(txns, month), previous: sumMonth(txns, previousMonth(month)) };
}

/** Income and spending for each of the last `months` whole months before asOf's month, oldest first. */
export function monthlyTotals(txns: LedgerTxn[], asOf: string, months = 12) {
  const out: Array<{ month: string; income: number; expenses: number; net: number }> = [];
  let m = monthOf(asOf);
  for (let i = 0; i < months; i++) {
    m = previousMonth(m);
    out.unshift(sumMonth(txns, m));
  }
  return out;
}

/**
 * Card 2: spending by category, month to date vs the same days last month. Card bills are replaced
 * by the card statements' own categories; any part of the bills the statements don't explain
 * shows as one "אשראי ללא פירוט" row.
 */
export function expensesByCategory(txns: LedgerTxn[], asOf: string, top = 6): CategoryCard {
  const month = monthOf(asOf);
  const day = Number(asOf.slice(8, 10));
  const prev = previousMonth(month);
  const prevDay = Math.min(day, lastDayOfMonth(prev));
  const currentRange: [string, string] = [`${month}-01`, asOf];
  const previousRange: [string, string] = [`${prev}-01`, `${prev}-${String(prevDay).padStart(2, "0")}`];
  const w0 = spendingInRange(txns, ...currentRange);
  const w1 = spendingInRange(txns, ...previousRange);
  const [cur, old] = [w0.sums, w1.sums];
  const names = new Set([...cur.keys(), ...old.keys()]);
  let rows: CategoryRow[] = [...names].map((category) => {
    const current = Math.max(0, cur.get(category) ?? 0);
    const previous = Math.max(0, old.get(category) ?? 0);
    return {
      category,
      current,
      previous,
      change: current - previous,
      changePct: previous > 0 ? Math.round(((current - previous) / previous) * 1000) / 10 : null,
    };
  });
  rows = rows.filter((r) => r.current > 0 || r.previous > 0).sort((a, b) => b.current - a.current);
  if (rows.length > top) {
    const rest = rows.slice(top - 1);
    const other = rest.reduce(
      (acc, r) => ({ ...acc, current: acc.current + r.current, previous: acc.previous + r.previous }),
      { category: "אחר", current: 0, previous: 0, change: 0, changePct: null as number | null },
    );
    other.change = other.current - other.previous;
    other.changePct =
      other.previous > 0 ? Math.round(((other.current - other.previous) / other.previous) * 1000) / 10 : null;
    rows = [...rows.slice(0, top - 1), other];
  }
  const totalCurrent = rows.reduce((s, r) => s + r.current, 0);
  const totalPrevious = rows.reduce((s, r) => s + r.previous, 0);
  const uncategorized = rows.find((r) => r.category === UNCATEGORIZED)?.current ?? 0;
  return {
    currentRange,
    previousRange,
    rows,
    totalCurrent,
    totalPrevious,
    uncategorizedShare: totalCurrent > 0 ? Math.round((uncategorized / totalCurrent) * 1000) / 10 : 0,
    cardDetailCoverage: w0.bills > 0 ? Math.round((Math.min(w0.detail, w0.bills) / w0.bills) * 1000) / 10 : null,
  };
}

/** Value at or before a date from a sorted daily chart (ILS) → agorot. */
function valueAt(points: ChartPoint[], date: string): number {
  let v = 0;
  for (const p of points) {
    if (p.date > date) break;
    v = p.value;
  }
  return Math.round(v * 100);
}

/**
 * Card 3: net worth at each month end for the last `months` months, plus today.
 * Cash = sum of every account's transactions up to the date (opening balances included).
 */
export function netWorthTrend(
  txns: LedgerTxn[],
  asOf: string,
  investments: ChartPoint[] | null,
  months = 12,
): NetWorthCard {
  const dates: string[] = [];
  let m = monthOf(asOf);
  for (let i = 0; i < months; i++) {
    m = previousMonth(m);
    dates.unshift(`${m}-${String(lastDayOfMonth(m)).padStart(2, "0")}`);
  }
  dates.push(asOf);
  // Card detail accounts mirror spending the bank already paid; counting them would count it twice.
  const sorted = txns.filter((t) => !t.detailOnly).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const points: NetWorthPoint[] = [];
  let i = 0;
  let cash = 0;
  for (const date of dates) {
    while (i < sorted.length && sorted[i].date <= date) cash += sorted[i++].amount;
    const inv = investments ? valueAt(investments, date) : 0;
    points.push({ date, cash, investments: inv, total: cash + inv });
  }
  // Drop leading months before any data exists.
  const firstData = sorted[0]?.date;
  const trimmed = firstData ? points.filter((p, idx) => idx === points.length - 1 || p.date >= addDays(firstData, -1)) : points;
  const current = trimmed[trimmed.length - 1];
  const yearStart = trimmed.find((p) => p.date === `${Number(asOf.slice(0, 4)) - 1}-12-31`);
  return {
    points: trimmed,
    current,
    changeVsYearStart: yearStart ? current.total - yearStart.total : null,
    investmentsIncluded: !!investments,
  };
}

/** Card 4: investment value now vs a week ago, and the market gain in between. */
export function investmentsVsLastWeek(points: ChartPoint[] | null, reason?: string): InvestmentsCard {
  if (!points || points.length === 0) return { available: false, reason: reason ?? "No investment data yet." };
  const last = points[points.length - 1];
  const target = addDays(last.date, -7);
  let then = points[0];
  for (const p of points) {
    if (p.date > target) break;
    then = p;
  }
  const gain = last.netPerformance - then.netPerformance;
  return {
    available: true,
    valueNow: last.value,
    valueWeekAgo: then.value,
    gainWeek: Math.round(gain * 100) / 100,
    gainWeekPct: then.value > 0 ? Math.round((gain / then.value) * 10000) / 100 : null,
    asOf: last.date,
    weekAgoDate: then.date,
  };
}
