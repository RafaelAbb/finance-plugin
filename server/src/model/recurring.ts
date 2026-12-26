import type { LedgerTxn } from "../ledger/model.js";
import { addDays, billIssuer, heDate, DEBIT_ISSUER, debitCards, lineIssuer } from "../dashboard/cards.js";
import { classify } from "./views.js";

/** All money here is integer agorot. */

export interface Recurring {
  payee: string;
  category: string | null;
  /** Where it is paid from: the bank, or a card's statement account. */
  account: string;
  kind: "recurring" | "installment";
  every: "week" | "month" | "2 months" | "quarter" | "year";
  /** Typical charge (median of the last 6), positive. */
  amount: number;
  lastAmount: number;
  previousAmount: number | null;
  lastDate: string;
  nextDate: string;
  count: number;
  /** Change of the last charge against the one before it, in percent. */
  changePct: number | null;
  increased: boolean;
  /** First seen within the last three cycles. */
  isNew: boolean;
  /** Monthly cost at the typical amount. */
  monthly: number;
  /** For installments: payments left after the last one seen. */
  remaining?: number;
  /** The card statement marks it as a standing order. */
  standingOrder: boolean;
  /** A standing order whose amount changes by nature (parking, tolls, water): no price-rise alert. */
  varies?: boolean;
  /** Calendar months in a row with a charge, ending at the last charge. */
  monthsInRow: number;
}

/**
 * A fixed charge: a card installment, or a monthly charge seen in at least 3 calendar months in a
 * row (as Actual Budget's schedule finder needs three monthly occurrences). A series that stopped is
 * not detected at all, so it is never fixed. A weekly purchase is never fixed, however steady.
 */
export const isFixedSeries = (r: Recurring) => r.kind === "installment" || (r.every === "month" && r.monthsInRow >= 3);

/** Calendar months in a row with a date, counted back from the last one. */
function monthsInRow(dates: string[]): number {
  const months = [...new Set(dates.map((d) => d.slice(0, 7)))].sort();
  let n = months.length ? 1 : 0;
  for (let i = months.length - 1; i > 0; i--) {
    const [y, m] = months[i].split("-").map(Number);
    const prev = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
    if (months[i - 1] !== prev) break;
    n++;
  }
  return n;
}

const DAY = 86_400_000;
const diff = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};

const CYCLES: Array<{ every: Recurring["every"]; days: number; tol: number; perMonth: number }> = [
  { every: "week", days: 7, tol: 2, perMonth: 52 / 12 },
  { every: "month", days: 30, tol: 6, perMonth: 1 },
  { every: "2 months", days: 61, tol: 8, perMonth: 0.5 },
  { every: "quarter", days: 91, tol: 12, perMonth: 1 / 3 },
  { every: "year", days: 365, tol: 25, perMonth: 1 / 12 },
];

/** "תשלום 3 מתוך 10" in a card line's notes. */
export function installment(notes: string | undefined): { n: number; of: number } | null {
  const m = /תשלום\s+(\d+)\s+מתוך\s+(\d+)/.exec(notes ?? "");
  return m ? { n: Number(m[1]), of: Number(m[2]) } : null;
}

export const norm = (p: string) => p.replace(/\s+/g, " ").replace(/[0-9]{4,}/g, "").trim();

/**
 * Charges that repeat at a steady interval: the same payee from the same account at least 3 times
 * in the last 13 months (2 for a yearly one is not enough), with the gaps within a tolerance of one
 * cycle. Card installments ("תשלום 3 מתוך 10") are listed apart with what is left.
 */
export function detectRecurring(txns: LedgerTxn[], asOf: string): Recurring[] {
  const since = addDays(asOf, -400);
  const groups = new Map<string, LedgerTxn[]>();
  const inst = new Map<string, LedgerTxn[]>();
  // Two standing orders from one payee charged on the same day (two memberships) are two series:
  // the n-th charge of a day goes to the n-th series. The amount is not part of the key, so a
  // standing order whose amount changes stays one series.
  const seen = new Map<string, number>();
  // Each account's last day with data: a charge is overdue only once its own account's data has passed its date.
  const accountEnd = new Map<string, string>();
  for (const t of txns) if (t.date <= asOf && t.date > (accountEnd.get(t.account) ?? "")) accountEnd.set(t.account, t.date);
  for (const t of [...txns].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))) {
    if (t.date < since || t.date > asOf || classify(t) !== "spending") continue;
    const i = installment(t.notes);
    const key = `${t.account}|${norm(t.payee)}`;
    if (i) {
      inst.set(key + `|${i.of}`, [...(inst.get(key + `|${i.of}`) ?? []), t]);
      continue;
    }
    if (/הוראת קבע/.test(t.notes ?? "")) {
      const day = `${key}|${t.date}`;
      const n = (seen.get(day) ?? 0) + 1;
      seen.set(day, n);
      const k = `${key}|so|${n}`;
      groups.set(k, [...(groups.get(k) ?? []), t]);
      continue;
    }
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  const out: Recurring[] = [];
  for (const rows of groups.values()) {
    if (rows.length < 3) continue;
    rows.sort((a, b) => (a.date < b.date ? -1 : 1));
    // One charge per day counts once (a split payment).
    const dates: string[] = [];
    const amounts: number[] = [];
    for (const r of rows) {
      if (dates.at(-1) === r.date) amounts[amounts.length - 1] += -r.amount;
      else {
        dates.push(r.date);
        amounts.push(-r.amount);
      }
    }
    if (dates.length < 3) continue;
    const gaps = dates.slice(1).map((d, i) => diff(dates[i], d));
    const g = median(gaps);
    const cycle = CYCLES.find((c) => Math.abs(g - c.days) <= c.tol);
    if (!cycle) continue;
    const recent = gaps.slice(-4);
    if (recent.filter((x) => Math.abs(x - cycle.days) <= cycle.tol * 1.5).length < Math.ceil(recent.length * 0.75)) continue;
    const last = dates.at(-1)!;
    // Stopped: no charge for two cycles, counted to the last day this account has data for.
    const end = accountEnd.get(rows[0].account) ?? asOf;
    if (diff(last, end) > cycle.days * 2 + cycle.tol) continue;
    const typical = median(amounts.slice(-6));
    // Small sums (interest tax of a few shekels) are noise, not a charge to follow.
    if (typical < 1_000) continue;
    const standing = rows.some((x) => /הוראת קבע/.test(x.notes ?? ""));
    const within = (xs: number[], pct: number) => xs.every((a) => Math.abs(a - median(xs)) <= median(xs) * pct);
    // Amounts all over the place (a supermarket) aren't one recurring charge, unless it is a standing
    // order: those stay, marked as varying.
    const spread = amounts.slice(-6).filter((a) => Math.abs(a - typical) <= Math.max(typical * 0.25, 2_000)).length;
    const scattered = spread < Math.ceil(Math.min(6, amounts.length) * 0.6);
    if (scattered && !standing) continue;
    const varies = standing && !within(amounts.slice(-4), 0.05);
    // A few visits a quarter or a year apart (a garage, a restaurant) aren't a subscription: a longer
    // cycle needs a standing order or a steady amount.
    if (cycle.days > 45 && !standing && !within(amounts.slice(-4), 0.03)) continue;
    const lastAmount = amounts.at(-1)!;
    const prev = amounts.length > 1 ? amounts.at(-2)! : null;
    const changePct = prev ? Math.round(((lastAmount - prev) / prev) * 1000) / 10 : null;
    // A rise counts only after a steady price, so a bill that varies anyway doesn't read as a price rise.
    const steadyBefore = amounts.length >= 3 && within(amounts.slice(-4, -1), 0.03);
    const r = rows.at(-1)!;
    out.push({
      payee: r.payee,
      category: r.category,
      account: r.account,
      kind: "recurring",
      every: cycle.every,
      amount: typical,
      lastAmount,
      previousAmount: prev,
      lastDate: last,
      nextDate: nextAfter(last, cycle.every, asOf),
      count: dates.length,
      changePct,
      increased: !varies && changePct != null && changePct > 5 && steadyBefore,
      isNew: diff(dates[0], asOf) <= cycle.days * 3 + cycle.tol,
      monthly: Math.round(typical * cycle.perMonth),
      standingOrder: standing,
      ...(varies ? { varies: true } : {}),
      monthsInRow: monthsInRow(dates),
    });
  }
  for (const rows of inst.values()) {
    rows.sort((a, b) => (a.date < b.date ? -1 : 1));
    const lastRow = rows.reduce((best, r) => ((installment(r.notes)?.n ?? 0) > (installment(best.notes)?.n ?? 0) ? r : best), rows[0]);
    const i = installment(lastRow.notes)!;
    const remaining = i.of - i.n;
    if (remaining <= 0) continue;
    const billDate = lastRow.chargeDate ?? lastRow.date;
    out.push({
      payee: lastRow.payee,
      category: lastRow.category,
      account: lastRow.account,
      kind: "installment",
      every: "month",
      amount: -lastRow.amount,
      lastAmount: -lastRow.amount,
      previousAmount: null,
      lastDate: billDate,
      nextDate: nextAfter(billDate, "month", asOf),
      count: i.n,
      changePct: null,
      increased: false,
      isNew: i.n <= 2,
      monthly: -lastRow.amount,
      remaining,
      standingOrder: false,
      monthsInRow: monthsInRow(rows.map((x) => x.chargeDate ?? x.date)),
    });
  }
  return out.sort((a, b) => b.monthly - a.monthly);
}

/** The next date after `date` on a cycle. */
export function advance(date: string, every: Recurring["every"]): string {
  if (every === "week") return addDays(date, 7);
  if (every === "year") return addDays(date, 365);
  const months = every === "month" ? 1 : every === "2 months" ? 2 : 3;
  let d = date;
  for (let i = 0; i < months; i++) d = nextMonthly(d);
  return d;
}

/** The first date on the cycle after asOf. */
export function nextAfter(date: string, every: Recurring["every"], asOf: string): string {
  let d = advance(date, every);
  while (d <= asOf) d = advance(d, every);
  return d;
}

/** The same day next month (the month's last day when it is shorter). */
export function nextMonthly(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const ny = m === 12 ? y + 1 : y;
  const nm = m === 12 ? 1 : m + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${ny}-${String(nm).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

export interface CardCycle {
  issuer: string;
  /** Day of the month the bank pays this card's main bill (the largest debit of each month; the most common day). */
  billDay: number | null;
  lastBill: { date: string; amount: number } | null;
  nextBill: {
    date: string;
    /** Lines already known on the next bill (from the statements). */
    known: number;
    /** Expected total. While the statement stops before the cycle closes, the larger of the known lines and the average. */
    expected: number;
    basis: "statement" | "average" | "statement and average";
  } | null;
  /** Average of the last 3 main bills. */
  averageBill: number | null;
  /** The last purchase date in this card's statements, when it has any. */
  statementUpTo: string | null;
}

/** Each card's billing cycle: when the bank pays its main bill and what the next one is expected to be. */
export function cardCycles(txns: LedgerTxn[], asOf: string): CardCycle[] {
  const debit = debitCards(txns);
  const bills = new Map<string, Array<{ date: string; amount: number }>>();
  const pending = new Map<string, Map<string, number>>();
  const lastLine = new Map<string, string>();
  for (const t of txns) {
    const k = classify(t);
    if (k === "card-bill" && t.date <= asOf) {
      const iss = billIssuer(t);
      bills.set(iss, [...(bills.get(iss) ?? []), { date: t.date, amount: -t.amount }]);
    } else if (t.detailOnly) {
      const iss = lineIssuer(t, debit);
      if (t.date <= asOf && t.date > (lastLine.get(iss) ?? "")) lastLine.set(iss, t.date);
      if (t.chargeDate && t.chargeDate > asOf) {
        const m = pending.get(iss) ?? new Map<string, number>();
        m.set(t.chargeDate, (m.get(t.chargeDate) ?? 0) - t.amount);
        pending.set(iss, m);
      }
    }
  }
  const out: CardCycle[] = [];
  for (const [issuer, list] of bills) {
    if (issuer === DEBIT_ISSUER) continue; // charged purchase by purchase, no billing cycle
    // A card company can take small separate debits (immediate foreign charges, a subscription)
    // beside the monthly bill; the cycle follows the largest debit of each month.
    const byMonth = new Map<string, { date: string; amount: number }>();
    for (const b of list) {
      const m = b.date.slice(0, 7);
      const cur = byMonth.get(m);
      if (!cur || b.amount > cur.amount) byMonth.set(m, b);
    }
    const main = [...byMonth.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
    const recent = main.slice(-6);
    const counts = new Map<number, number>();
    for (const b of recent) counts.set(Number(b.date.slice(8, 10)), (counts.get(Number(b.date.slice(8, 10))) ?? 0) + 1);
    const billDay = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? null;
    const lastBill = main.at(-1) ?? null;
    const last3 = recent.slice(-3);
    const avg = last3.length ? Math.round(last3.reduce((s, b) => s + b.amount, 0) / last3.length) : null;
    const statementUpTo = lastLine.get(issuer) ?? null;
    const p = pending.get(issuer);
    let nextBill: CardCycle["nextBill"] = null;
    const due = billDay && lastBill ? (() => {
      let d = nextMonthly(`${lastBill.date.slice(0, 8)}${String(billDay).padStart(2, "0")}`);
      while (d <= asOf) d = nextMonthly(d);
      return d;
    })() : null;
    if (p && p.size) {
      // The main bill: the pending charge date with the most money on it.
      const [date, known] = [...p.entries()].sort((a, b) => b[1] - a[1])[0];
      // The cycle closes some days before the bill; until the statement reaches that point, more lines will come.
      const open = !statementUpTo || statementUpTo < addDays(date, -7);
      nextBill = open && avg && avg > known
        ? { date, known, expected: avg, basis: "statement and average" }
        : { date, known, expected: known, basis: "statement" };
    } else if (due) {
      nextBill = { date: due, known: 0, expected: avg ?? 0, basis: "average" };
    }
    out.push({ issuer, billDay, lastBill, nextBill, averageBill: avg, statementUpTo });
  }
  return out;
}

export interface Forecast {
  from: string;
  to: string;
  startBalance: number;
  points: Array<{ date: string; balance: number }>;
  lowest: { date: string; balance: number };
  upcoming: Array<{ date: string; payee: string; amount: number; kind: "recurring" | "installment" | "card-bill" | "income" }>;
  /** Income that came in the last months but not regularly enough to count on; not in the balance. */
  uncertain: Array<{ date: string; payee: string; amount: number }>;
  /** The last day with bank data: the starting balance is from this day. */
  balanceDate: string;
  assumptions: string[];
}

/**
 * Balance of the bank account(s) for the next `days` days: today's balance, the bank's recurring
 * charges, the cards' next bills, and income that arrived in each of the last two months around the
 * same day. Card installments and card subscriptions are inside the card bills, so they aren't
 * added again.
 */
export function forecast(txns: LedgerTxn[], asOf: string, bankAccounts: string[], days = 30, today?: string): Forecast {
  const banks = new Set(bankAccounts);
  const startBalance = txns.filter((t) => banks.has(t.account) && t.date <= asOf).reduce((s, t) => s + t.amount, 0);
  // The balance is known up to the last day with data; the forecast covers from then to `days` days after today.
  const from = today && today > asOf ? today : asOf;
  const end = addDays(from, days);
  const upcoming: Forecast["upcoming"] = [];
  for (const r of detectRecurring(txns, asOf)) {
    if (!banks.has(r.account) || r.kind !== "recurring") continue;
    for (let d = r.nextDate; d <= end; d = advance(d, r.every)) upcoming.push({ date: d, payee: r.payee, amount: -r.amount, kind: "recurring" });
  }
  for (const c of cardCycles(txns, asOf)) {
    if (c.nextBill && c.nextBill.date > asOf && c.nextBill.date <= end && c.nextBill.expected > 0) {
      upcoming.push({ date: c.nextBill.date, payee: `חיוב כרטיס ${c.issuer}`, amount: -c.nextBill.expected, kind: "card-bill" });
    }
  }
  // Income counted on: income of one category (or one payee, when it has none) that came in each of
  // the last three months within 5 days of the same day, with monthly totals that stay within half of
  // their median; it is counted at the lowest of those three months. Income that varies more
  // (reserve-duty pay, bonuses) is listed as uncertain and left out of the balance.
  const uncertain: Forecast["uncertain"] = [];
  const income = new Map<string, LedgerTxn[]>();
  for (const t of txns) {
    if (!banks.has(t.account) || classify(t) !== "income" || t.date < addDays(asOf, -100) || t.date > asOf) continue;
    const key = t.category ?? t.payee;
    income.set(key, [...(income.get(key) ?? []), t]);
  }
  for (const [label, rows] of income) {
    const months = [...new Set(rows.map((r) => r.date.slice(0, 7)))].sort();
    if (months.length < 2) continue;
    rows.sort((a, b) => (a.date < b.date ? -1 : 1));
    const last3 = months.slice(-3);
    // Each month's main payment day: the day of its largest row.
    const days = last3.map((m) => Number(rows.filter((r) => r.date.slice(0, 7) === m).sort((a, b) => b.amount - a.amount)[0].date.slice(8, 10)));
    const totals = last3.map((m) => rows.filter((r) => r.date.slice(0, 7) === m).reduce((x, r) => x + r.amount, 0));
    const mid = median(totals);
    const steady = last3.length >= 3 && Math.max(...days) - Math.min(...days) <= 5 && Math.max(...totals) - Math.min(...totals) <= mid * 0.5;
    const lastMain = rows.filter((r) => r.date.slice(0, 7) === months.at(-1)).sort((a, b) => b.amount - a.amount)[0];
    let d = nextMonthly(lastMain.date);
    while (d <= asOf) d = nextMonthly(d);
    if (d > end) continue;
    if (steady) upcoming.push({ date: d, payee: label, amount: Math.min(...totals), kind: "income" });
    else uncertain.push({ date: d, payee: label, amount: mid });
  }
  upcoming.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.amount - b.amount));
  const points: Forecast["points"] = [];
  let bal = startBalance;
  // Expected charges between the last day with data and today already lowered today's balance.
  for (const u of upcoming) if (u.date > asOf && u.date < from) bal += u.amount;
  let lowest = { date: from, balance: bal };
  for (let d = from; d <= end; d = addDays(d, 1)) {
    for (const u of upcoming) if (u.date === d) bal += u.amount;
    points.push({ date: d, balance: bal });
    if (bal < lowest.balance) lowest = { date: d, balance: bal };
  }
  return {
    from,
    to: end,
    startBalance,
    balanceDate: asOf,
    points,
    lowest,
    upcoming: upcoming.filter((u) => u.date >= from),
    uncertain,
    assumptions: [
      `יתרת הבנק ב-${heDate(asOf)}, היום האחרון שיש לו נתונים`,
      "חיובים קבועים מהבנק לפי המועד והסכום הרגילים",
      "חיובי כרטיס לפי השורות הידועות בפירוט, או ממוצע 3 החיובים האחרונים",
      "הכנסה (לפי קטגוריה) נספרת אם הגיעה בכל אחד משלושת החודשים האחרונים בערך באותו יום ובסכום יציב, לפי החודש הנמוך מהשלושה. הכנסה פחות קבועה מוצגת בנפרד ולא נכנסת ליתרה",
    ],
  };
}
