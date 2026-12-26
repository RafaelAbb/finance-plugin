import { isIsoDate } from "../parse/dates.js";
import { CARD_BILL_CATEGORY, MOVEMENT_NAMES, type LedgerTxn } from "../ledger/model.js";
import { billIssuer, CARD_REMAINDER, heDate, previousMonth, spendingInRange, spendingTotal, UNCATEGORIZED } from "../dashboard/cards.js";

/**
 * One meaning for every row, used by every view, report and alert:
 * - spending: money out of the household (bank spending, or a card statement line)
 * - refund: money back on a spending category
 * - income: money in on an income category, or uncategorized money in
 * - card-bill: the bank paying a card (its lines are the spending)
 * - movement: money moved, not spent or earned (investments, currency exchange, own accounts, a loan received)
 * - transfer: a transfer between two accounts in the budget
 * - opening: an account's balance before its first imported row
 */
export type RowKind = "spending" | "refund" | "income" | "card-bill" | "movement" | "transfer" | "opening";

const MOVEMENTS = MOVEMENT_NAMES;

export function classify(t: LedgerTxn): RowKind {
  if (t.isOpening) return "opening";
  if (t.isTransfer) return "transfer";
  if (t.category && MOVEMENTS.has(t.category)) return "movement";
  if (!t.detailOnly && t.category === CARD_BILL_CATEGORY) return "card-bill";
  if (t.amount < 0) return "spending";
  if (t.category && !t.categoryIsIncome) return "refund";
  return "income";
}

export interface TxnQuery {
  from: string;
  to: string;
  account?: string;
  category?: string;
  kind?: RowKind;
  search?: string;
  minAmount?: number;
  maxAmount?: number;
  sort?: "date" | "amount";
  limit?: number;
  offset?: number;
}

/**
 * Rows for the dashboard's transaction list. Card bills are left out unless asked for (their lines
 * are shown instead); amounts are agorot, negative for money out.
 */
export function queryTransactions(txns: LedgerTxn[], q: TxnQuery) {
  const needle = q.search?.trim().toLowerCase();
  const rows = txns
    .filter((t) => t.date >= q.from && t.date <= q.to)
    .map((t) => ({ ...t, kind: classify(t) }))
    .filter((t) => (q.kind ? t.kind === q.kind : t.kind !== "card-bill" && t.kind !== "opening"))
    .filter((t) => !q.account || t.account === q.account)
    .filter((t) => !q.category || (t.category ?? UNCATEGORIZED) === q.category)
    .filter((t) => !needle || t.payee.toLowerCase().includes(needle) || (t.notes ?? "").toLowerCase().includes(needle))
    .filter((t) => q.minAmount == null || Math.abs(t.amount) >= q.minAmount)
    .filter((t) => q.maxAmount == null || Math.abs(t.amount) <= q.maxAmount);
  rows.sort(q.sort === "amount" ? (a, b) => a.amount - b.amount : (a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  const offset = q.offset ?? 0;
  const limit = Math.min(q.limit ?? 100, 1000);
  const total = rows.reduce(
    (acc, t) => {
      if (t.kind === "spending" || t.kind === "refund") acc.spending -= t.amount;
      else if (t.kind === "income") acc.income += t.amount;
      return acc;
    },
    { spending: 0, income: 0 },
  );
  const hiddenBills = q.kind ? 0 : txns.filter((t) => t.date >= q.from && t.date <= q.to && classify(t) === "card-bill").length;
  return {
    count: rows.length,
    totals: total,
    leftOut: hiddenBills
      ? `${hiddenBills} card bill payments from the bank are left out; the card statements' own lines are listed instead (kind card-bill shows them)`
      : null,
    rows: rows.slice(offset, offset + limit).map((t) => ({
      date: t.date,
      chargeDate: t.chargeDate ?? null,
      account: t.account,
      payee: t.payee,
      category: t.category ?? (t.kind === "spending" ? UNCATEGORIZED : null),
      amount: t.amount,
      kind: t.kind,
      notes: t.notes ?? null,
    })),
  };
}

/** Each account: balance (agorot), rows, first and last date, and whether it is a card statement kept for detail. */
export function accountsSummary(txns: LedgerTxn[]) {
  const by = new Map<string, { name: string; balance: number; rows: number; first: string; last: string; cardDetail: boolean }>();
  for (const t of txns) {
    let a = by.get(t.account);
    if (!a) by.set(t.account, (a = { name: t.account, balance: 0, rows: 0, first: t.date, last: t.date, cardDetail: t.detailOnly }));
    a.balance += t.amount;
    if (t.isOpening) continue;
    a.rows++;
    if (t.date < a.first) a.first = t.date;
    if (t.date > a.last) a.last = t.date;
  }
  return [...by.values()].sort((a, b) => Number(a.cardDetail) - Number(b.cardDetail) || b.rows - a.rows);
}

/** Month to date (or a whole past month) spending per category against its budget. */
export function budgetVsActual(txns: LedgerTxn[], month: string, to: string, budgets: Map<string, number>) {
  const end = to.slice(0, 7) === month ? to : lastDay(month);
  const sums = spendingInRange(txns, `${month}-01`, end).sums;
  const names = new Set([...budgets.keys(), ...[...sums.entries()].filter(([, v]) => v > 0).map(([k]) => k)]);
  const rows = [...names]
    .map((category) => {
      const budget = budgets.get(category) ?? null;
      const spent = Math.max(0, sums.get(category) ?? 0);
      return { category, budget, spent, left: budget == null ? null : budget - spent, pct: budget ? Math.round((spent / budget) * 100) : null };
    })
    .sort((a, b) => b.spent - a.spent);
  const budgetTotal = rows.reduce((s, r) => s + (r.budget ?? 0), 0);
  const spentTotal = rows.reduce((s, r) => s + r.spent, 0);
  return { month, to: end, budgetTotal, spentTotal, rows };
}

function lastDay(month: string) {
  const [y, m] = month.split("-").map(Number);
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`;
}

/**
 * How complete and consistent the data is: accounts, months whose card bills no statement explains
 * (by card company), uncategorized and "שונות" spending, and budget categories with no spending.
 * Counts and sums only.
 */
export function dataHealth(txns: LedgerTxn[], to: string, budgets: Map<string, number>, months = 24) {
  const accounts = accountsSummary(txns);
  const list: string[] = [];
  let m = to.slice(0, 7);
  for (let i = 0; i < months; i++) {
    list.unshift(m);
    m = previousMonth(m);
  }
  const firstData = txns.filter((t) => !t.isOpening).map((t) => t.date).sort()[0] ?? to;
  const monthly = list
    .filter((mm) => mm >= firstData.slice(0, 7))
    .map((mm) => {
      const end = mm === to.slice(0, 7) ? to : lastDay(mm);
      const w = spendingInRange(txns, `${mm}-01`, end);
      const issuers = [...w.byIssuer.entries()]
        .filter(([, x]) => x.bills > 0)
        .map(([issuer, x]) => ({ issuer, bills: x.bills, detail: Math.min(x.detail, x.bills), unexplained: Math.max(0, x.bills - x.detail) }));
      return {
        month: mm,
        spending: spendingTotal(w),
        uncategorized: Math.max(0, w.sums.get(UNCATEGORIZED) ?? 0),
        misc: Math.max(0, w.sums.get("שונות") ?? 0),
        cardUnexplained: Math.max(0, w.sums.get(CARD_REMAINDER) ?? 0),
        cards: issuers,
      };
    });
  const missingCardMonths = monthly
    .flatMap((x) => x.cards.filter((c) => c.unexplained > Math.max(10_000, c.bills * 0.1)).map((c) => ({ month: x.month, issuer: c.issuer, unexplained: c.unexplained })));
  const year = monthly.slice(-12);
  const spend12 = year.reduce((s, x) => s + x.spending, 0);
  const uncategorized12 = year.reduce((s, x) => s + x.uncategorized, 0);
  const misc12 = year.reduce((s, x) => s + x.misc, 0);
  const cats = spendingInRange(txns, `${list[list.length - 12] ?? list[0]}-01`, to).sums;
  const issues: string[] = [];
  if (missingCardMonths.length) issues.push(`${missingCardMonths.length} months × card company with bills that no statement explains`);
  if (spend12 > 0 && uncategorized12 / spend12 > 0.02) issues.push(`${Math.round((uncategorized12 / spend12) * 1000) / 10}% of the last 12 months' spending has no category`);
  if (spend12 > 0 && misc12 / spend12 > 0.05) issues.push(`${Math.round((misc12 / spend12) * 1000) / 10}% of the last 12 months' spending is in שונות`);
  const unbudgeted = [...cats.entries()].filter(([k, v]) => v > 0 && !budgets.has(k) && k !== UNCATEGORIZED && k !== CARD_REMAINDER).map(([k]) => k);
  const unusedBudgets = [...budgets.keys()].filter((k) => !(cats.get(k) ?? 0));
  return {
    asOf: to,
    accounts,
    monthly,
    missingCardMonths,
    last12: { spending: spend12, uncategorized: uncategorized12, misc: misc12 },
    categoriesWithoutBudget: unbudgeted,
    budgetsWithoutSpending: unusedBudgets,
    cardIssuersSeen: [...new Set(txns.filter((t) => t.category === CARD_BILL_CATEGORY && !t.detailOnly).map((t) => billIssuer(t)))],
    issues,
  };
}

export interface Coverage {
  /** The last day every source in use has data for: the bank and each card statement still in use. */
  completeUpTo: string | null;
  sources: Array<{ account: string; kind: "bank" | "card" | "payments"; last: string }>;
  /** Card statements still in use whose purchases stop before `to`: their spending after `last` is missing. */
  missing: Array<{ account: string; last: string }>;
}

/**
 * How complete the data is up to `to`. A card statement counts as in use when it has purchases in
 * the 120 days before `to`; its purchases after its last line aren't known yet, so any period that
 * runs past that day is partial.
 */
export function coverage(txns: LedgerTxn[], to: string, paymentsOnly: Set<string> = new Set()): Coverage {
  const last = new Map<string, { kind: Coverage["sources"][number]["kind"]; last: string }>();
  for (const t of txns) {
    if (t.isOpening || t.date > to) continue;
    const kind = t.detailOnly ? "card" : paymentsOnly.has(t.account) ? "payments" : "bank";
    const cur = last.get(t.account);
    if (!cur || t.date > cur.last) last.set(t.account, { kind, last: t.date });
  }
  const sources = [...last.entries()].map(([account, v]) => ({ account, ...v })).sort((a, b) => (a.last < b.last ? 1 : -1));
  const since = new Date(Date.parse(`${to}T00:00:00Z`) - 120 * 86_400_000).toISOString().slice(0, 10);
  const inUse = sources.filter((s) => s.kind !== "payments" && (s.kind === "bank" || s.last >= since));
  const missing = inUse.filter((s) => s.kind === "card" && s.last < to).map((s) => ({ account: s.account, last: s.last }));
  const completeUpTo = inUse.length ? inUse.map((s) => s.last).sort()[0] : null;
  return { completeUpTo, sources, missing };
}

/** One Hebrew line on what's missing, e.g. "חסרות קניות בכרטיס: פירוט כרטיס א׳ אחרי 31/10". */
export function coverageNote(c: Coverage): string | null {
  if (!c.missing.length) return null;
  return `חסרות קניות בכרטיס: ${c.missing.map((m) => `${m.account} אחרי ${heDate(m.last)}`).join(", ")}`;
}

export type BreakdownPeriod = "this-month" | "last-month" | "3m" | "6m" | "12m" | "all" | "custom";

export interface CategoryBreakdown {
  kind: "spending" | "income";
  period: BreakdownPeriod;
  from: string;
  to: string;
  /** The period's total; the categories' amounts add up to it exactly. */
  total: number;
  /** Complete months inside the period: elapsed, and with every card statement in use reaching their end. */
  completeMonths: string[];
  /** Months in the period that aren't complete, with why. */
  partialMonths: Array<{ month: string; reason: string }>;
  /** Average per complete month of the whole period's total, and without one-off categories. */
  monthlyAverage: number | null;
  monthlyAverageWithoutOneOff: number | null;
  /** The current month so far, for comparing with the average (null when the period doesn't include it). */
  currentMonth: { month: string; total: number; partial: boolean } | null;
  /**
   * With withTransactions: every row behind the totals (positive amounts), month by month, so a list
   * filtered by category or month adds up to the same figures. Card bills no statement explains
   * show as one row per month.
   */
  transactions?: Array<{ date: string; payee: string; amount: number; category: string; account: string; month: string; synthetic?: boolean }>;
  rows: Array<{
    category: string;
    amount: number;
    share: number;
    /** Average per complete month in the period. */
    monthlyAverage: number | null;
    /** This month so far, when the period includes it. */
    currentMonth: number | null;
    /** One-off by name ("חד פעמי"), or one month carries most of it: its average says little about what is normal. */
    oneOff: boolean;
    spike: { month: string; share: number } | null;
    months: Array<{ month: string; amount: number; partial: boolean }>;
  }>;
}

const ONE_OFF = /חד[\s-]?פעמי/;
const monthEnd = (m: string) => {
  const [y, mo] = m.split("-").map(Number);
  return `${m}-${String(new Date(Date.UTC(y, mo, 0)).getUTCDate()).padStart(2, "0")}`;
};

/**
 * Spending or income by category for a period, on the dashboard's basis (card purchases by date,
 * card bills not counted twice, transfers, movements and investments left out), with each
 * category's monthly average over the period's complete months and its month-by-month amounts.
 */
export function categoryBreakdown(
  txns: LedgerTxn[],
  opts: {
    kind: "spending" | "income";
    period: BreakdownPeriod;
    dataUpTo: string;
    completeUpTo: string | null;
    from?: string;
    to?: string;
    missingNote?: string | null;
    withTransactions?: boolean;
  },
): CategoryBreakdown {
  const end = opts.dataUpTo;
  const cur = end.slice(0, 7);
  const firstData = txns.filter((t) => !t.isOpening).map((t) => t.date).sort()[0] ?? end;
  let from: string;
  let to: string;
  const back = (n: number) => {
    let m = cur;
    for (let i = 0; i < n; i++) m = previousMonth(m);
    return m;
  };
  switch (opts.period) {
    case "this-month":
      [from, to] = [`${cur}-01`, end];
      break;
    case "last-month":
      [from, to] = [`${back(1)}-01`, monthEnd(back(1))];
      break;
    case "3m":
    case "6m":
    case "12m": {
      const n = Number(opts.period.replace("m", ""));
      [from, to] = [`${back(n)}-01`, monthEnd(back(1))];
      break;
    }
    case "all":
      [from, to] = [firstData, end];
      break;
    default:
      from = isIsoDate(opts.from) ? opts.from : `${cur}-01`;
      to = isIsoDate(opts.to) ? opts.to : end;
      if (to > end) to = end;
      if (from > to) from = to;
  }
  // Months touched by the period, and which of them are complete.
  // Counted as numbers, and never more than 50 years, whatever the dates.
  const months: string[] = [];
  const [fy, fm] = from.slice(0, 7).split("-").map(Number), [ty, tm] = to.slice(0, 7).split("-").map(Number);
  for (let n = fy * 12 + fm - 1, last = Math.min(ty * 12 + tm - 1, n + 600); n <= last; n++) months.push(`${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, "0")}`);
  const completeMonths: string[] = [];
  const partialMonths: Array<{ month: string; reason: string }> = [];
  for (const m of months) {
    const mEnd = monthEnd(m);
    if (`${m}-01` < from || mEnd > to) partialMonths.push({ month: m, reason: mEnd > end ? "החודש עוד לא נגמר" : "רק חלק מהחודש בתקופה" });
    else if (mEnd > end) partialMonths.push({ month: m, reason: "החודש עוד לא נגמר" });
    else if (opts.completeUpTo && mEnd > opts.completeUpTo) partialMonths.push({ month: m, reason: opts.missingNote ?? "חסרים קבצי כרטיס לחודש הזה" });
    else completeMonths.push(m);
  }
  const partialSet = new Set(partialMonths.map((p) => p.month));
  // Amounts per category per month, clipped to the period. A month is the unit (as on the rest of the
  // dashboard): a category whose refunds outweigh its spending in a month counts 0 that month, and
  // card bills are matched to statements month by month. The period is the sum of its months.
  type Item = { date: string; payee: string; amount: number; category: string; account: string; month: string; synthetic?: boolean };
  const monthFor = (m: string, a: string, b: string): { sums: Map<string, number>; items: Item[] } => {
    const sums = new Map<string, number>();
    const items: Item[] = [];
    const item = (t: LedgerTxn, amount: number, category: string): Item => ({ date: t.date, payee: t.payee, amount, category, account: t.account, month: m });
    if (opts.kind === "spending") {
      const w = spendingInRange(txns, a, b);
      for (const [k, v] of w.sums) if (v > 0) sums.set(k, v);
      for (const x of w.items) {
        const k = x.t.category ?? UNCATEGORIZED;
        if (sums.has(k)) items.push(item(x.t, x.amount, k));
      }
      if (w.remainder > 0 && sums.has(CARD_REMAINDER))
        items.push({ date: b, payee: "חיובי כרטיס שאין להם קובץ פירוט", amount: sums.get(CARD_REMAINDER)! - items.filter((i) => i.category === CARD_REMAINDER).reduce((s, i) => s + i.amount, 0), category: CARD_REMAINDER, account: "", month: m, synthetic: true });
      return { sums, items };
    }
    for (const t of txns) {
      if (t.date < a || t.date > b || t.detailOnly || classify(t) !== "income") continue;
      const k = t.category ?? UNCATEGORIZED;
      sums.set(k, (sums.get(k) ?? 0) + t.amount);
      items.push(item(t, t.amount, k));
    }
    return { sums, items };
  };
  const perMonth = new Map<string, Map<string, number>>();
  const allItems: Item[] = [];
  const period = new Map<string, number>();
  for (const m of months) {
    const a = `${m}-01` < from ? from : `${m}-01`;
    const b = monthEnd(m) > to ? to : monthEnd(m);
    const r = monthFor(m, a, b);
    perMonth.set(m, r.sums);
    for (const [k, v] of r.sums) period.set(k, (period.get(k) ?? 0) + v);
    if (opts.withTransactions) allItems.push(...r.items);
  }
  const total = [...period.values()].reduce((s, v) => s + v, 0);
  const avg = (vals: number[]) => (vals.length ? Math.round(vals.reduce((s, v) => s + v, 0) / vals.length) : null);
  const includesCurrent = to.slice(0, 7) === cur && to >= `${cur}-01`;
  const rows = [...period.entries()]
    .map(([category, amount]) => {
      const series = months.map((m) => ({ month: m, amount: perMonth.get(m)?.get(category) ?? 0, partial: partialSet.has(m) }));
      const complete = series.filter((x) => !x.partial).map((x) => x.amount);
      const top = [...series].sort((x, y) => y.amount - x.amount)[0];
      const spikeShare = top && amount > 0 ? top.amount / amount : 0;
      const spike = series.length >= 3 && spikeShare >= 0.6 && top.amount > 0 ? { month: top.month, share: Math.round(spikeShare * 100) } : null;
      return {
        category,
        amount,
        share: total > 0 ? Math.round((amount / total) * 1000) / 10 : 0,
        monthlyAverage: avg(complete),
        currentMonth: includesCurrent ? perMonth.get(cur)?.get(category) ?? 0 : null,
        oneOff: ONE_OFF.test(category) || !!spike,
        spike,
        months: series,
      };
    })
    .sort((a, b) => b.amount - a.amount);
  const completeTotals = completeMonths.map((m) => [...(perMonth.get(m)?.values() ?? [])].reduce((s, v) => s + v, 0));
  // One-offs leave the "normal" average: a category named as one-off leaves every month,
  // a spike leaves only its spike month (the category's other months still count).
  const oneOffCats = new Set(rows.filter((r) => ONE_OFF.test(r.category)).map((r) => r.category));
  const spikeMonth = new Map(rows.filter((r) => r.spike && !oneOffCats.has(r.category)).map((r) => [r.category, r.spike!.month]));
  const completeWithout = completeMonths.map((m) =>
    [...(perMonth.get(m)?.entries() ?? [])].filter(([k]) => !oneOffCats.has(k) && spikeMonth.get(k) !== m).reduce((s, [, v]) => s + v, 0),
  );
  const curTotal = includesCurrent ? [...(perMonth.get(cur)?.values() ?? [])].reduce((s, v) => s + v, 0) : null;
  return {
    kind: opts.kind,
    period: opts.period,
    from,
    to,
    total,
    completeMonths,
    partialMonths,
    monthlyAverage: avg(completeTotals),
    monthlyAverageWithoutOneOff: oneOffCats.size || spikeMonth.size ? avg(completeWithout) : avg(completeTotals),
    currentMonth: curTotal == null ? null : { month: cur, total: curTotal, partial: partialSet.has(cur) },
    ...(opts.withTransactions ? { transactions: allItems.sort((x, y) => y.date.localeCompare(x.date) || y.amount - x.amount) } : {}),
    rows,
  };
}
