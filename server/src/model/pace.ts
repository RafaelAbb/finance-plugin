import type { LedgerTxn } from "../ledger/model.js";
import { CARD_REMAINDER, spendingInRange } from "../dashboard/cards.js";
import { installment, isFixedSeries, norm, type Recurring } from "./recurring.js";

/**
 * A month's spending pace: how much of the flexible spending (everything but fixed charges) went
 * out day by day, against an even pace that would spend the month's flexible budget by its last
 * day, and how much is left to spend. Fixed charges (recurring series, standing orders and
 * installments) are left out of the line, because they come in one lump on a known day and say
 * nothing about pace; they are shown beside it. Spending is on the dashboard's basis.
 */
export interface SpendingPace {
  month: string;
  daysInMonth: number;
  /** The last day the line is drawn to: the month's end, or the last day with data. */
  upTo: string;
  /** The last day every card statement in use covers; after it card purchases are missing. */
  completeUpTo: string | null;
  partial: boolean;
  partialNote: string | null;
  /** The month's budget total, or null when no budget is set (then the plan is the recent average). */
  budget: number | null;
  planBasis: "budget" | "average";
  /** Fixed charges expected this month (recurring series and installments), and those already charged. */
  fixed: {
    expected: number;
    /** Charged this month, on this month's rows. */
    charged: number;
    /** insteadOf: a fixed charge paid another way (its row stands for that series). billedEarlier: an installment billed this month whose row is dated by the purchase. */
    items: Array<{ payee: string; category: string | null; amount: number; date: string | null; charged: boolean; insteadOf?: string; billedEarlier?: boolean; key?: string; account?: string }>;
  };
  /** Budget for everything else: budget minus expected fixed charges (or the recent average of flexible spending). */
  flexibleBudget: number;
  flexibleSpent: number;
  /** Left to spend this month on flexible spending, and what the even pace says should be spent by upTo. */
  leftToSpend: number;
  plannedByNow: number;
  /** Ahead of the even pace (positive = spending faster than planned). */
  aheadBy: number;
  /** Cumulative flexible spending per day (1..last day drawn), and the even pace for every day of the month. */
  days: Array<{ day: number; date: string; spent: number | null; plan: number }>;
}

const pad = (n: number) => String(n).padStart(2, "0");
const daysIn = (m: string) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).getUTCDate();

/** True when a row belongs to a fixed charge: an installment, or a monthly series seen 3 months in a row. */
export function fixedMatcher(recurring: Recurring[], rule: (r: Recurring) => boolean = isFixedSeries) {
  const keys = new Set(recurring.filter((r) => r.kind === "recurring" && rule(r)).map((r) => `${r.account}|${norm(r.payee)}`));
  return (t: LedgerTxn) => !!installment(t.notes) || keys.has(`${t.account}|${norm(t.payee)}`);
}

/**
 * A month's spending split into fixed charges and the rest, up to a day: the rows behind the
 * flexible spending (with a card remainder that no statement explains), and the fixed charges
 * charged or still expected. spendingPace and the tracking view both stand on it, so the ring and
 * the pace line always agree on what counts as fixed.
 */
export interface MonthSplit {
  month: string;
  daysInMonth: number;
  upTo: string;
  /** Rows of flexible spending (positive = spending, refunds negative), each in a category that nets to spending. */
  flexible: Array<{ t: LedgerTxn; amount: number }>;
  /** Card bills paid in the window that no statement line explains (counted as flexible on the last day). */
  remainder: number;
  fixedCharged: number;
  fixedItems: SpendingPace["fixed"]["items"];
}

export function monthSplit(txns: LedgerTxn[], opts: { month: string; dataUpTo: string; recurring: Recurring[]; rule?: (r: Recurring) => boolean }): MonthSplit {
  const rule = opts.rule ?? isFixedSeries;
  const { month } = opts;
  const n = daysIn(month);
  const monthEnd = `${month}-${pad(n)}`;
  const upTo = opts.dataUpTo < monthEnd ? opts.dataUpTo : monthEnd;
  const isFixed = fixedMatcher(opts.recurring, rule);
  const w = spendingInRange(txns, `${month}-01`, upTo);
  // Categories that net to spending this month (a category whose refunds outweigh it counts 0, as elsewhere).
  const positive = new Set([...w.sums.entries()].filter(([, v]) => v > 0).map(([k]) => k));
  let fixedCharged = 0;
  const chargedItems: SpendingPace["fixed"]["items"] = [];
  const flexible: Array<{ t: LedgerTxn; amount: number }> = [];
  for (const x of w.items) {
    const k = x.t.category ?? "ללא קטגוריה";
    if (!positive.has(k)) continue;
    if (isFixed(x.t)) {
      fixedCharged += x.amount;
      chargedItems.push({ payee: x.t.payee, category: x.t.category, amount: x.amount, date: x.t.date, charged: true, ...(x.t.key ? { key: x.t.key } : {}), account: x.t.account });
    } else flexible.push(x);
  }
  // A payee can have two series (two memberships), so count charges per payee and expect only the rest.
  const seen = new Map<string, number>();
  for (const c of chargedItems) seen.set(norm(c.payee), (seen.get(norm(c.payee)) ?? 0) + 1);
  const still = (r: Recurring) => { const k = norm(r.payee), left = seen.get(k) ?? 0; if (left > 0) { seen.set(k, left - 1); return false; } return true; };
  // Monthly series not charged under their own payee this month. One that was paid another way
  // (rent by bank transfer instead of the standing order) shows as a row in the same category with
  // about the same amount: that row is the fixed charge. Each row stands for one series at most, and
  // only a close amount counts, so a one-off in the same category stays flexible.
  const used = new Set<{ t: LedgerTxn; amount: number }>();
  const missing = opts.recurring.filter((r) => r.kind === "recurring" && rule(r) && still(r));
  const upcoming: SpendingPace["fixed"]["items"] = [];
  for (const r of missing) {
    const near = (a: number) => Math.abs(a - r.amount) <= Math.max(r.amount * 0.1, 1_000);
    const cand = flexible
      .filter((x) => !used.has(x) && r.category && x.t.category === r.category && near(x.amount))
      .sort((a, b) => Math.abs(a.amount - r.amount) - Math.abs(b.amount - r.amount))[0];
    if (cand) {
      used.add(cand);
      fixedCharged += cand.amount;
      chargedItems.push({ payee: cand.t.payee, category: cand.t.category, amount: cand.amount, date: cand.t.date, charged: true, insteadOf: r.payee });
    } else if (r.nextDate.slice(0, 7) === month) {
      upcoming.push({ payee: r.payee, category: r.category, amount: r.amount, date: r.nextDate, charged: false });
    }
  }
  // Card installments: the statement dates every payment by the purchase day, so a payment billed this
  // month sits in an earlier month's spending. List it as this month's fixed charge by its bill date
  // (charged when it was billed by now, expected otherwise); it isn't added to the line either way.
  const installments: SpendingPace["fixed"]["items"] = [];
  for (const r of opts.recurring.filter((x) => x.kind === "installment" && still(x))) {
    if (r.lastDate.slice(0, 7) === month) installments.push({ payee: r.payee, category: r.category, amount: r.amount, date: r.lastDate, charged: true, billedEarlier: true });
    else if ((r.remaining ?? 0) > 0 && r.nextDate.slice(0, 7) === month) installments.push({ payee: r.payee, category: r.category, amount: r.amount, date: r.nextDate, charged: false });
  }
  const fixedItems = [...chargedItems, ...upcoming, ...installments].sort((a, b) => b.amount - a.amount);
  return {
    month,
    daysInMonth: n,
    upTo,
    flexible: flexible.filter((x) => !used.has(x)),
    remainder: w.remainder > 0 && positive.has(CARD_REMAINDER) ? w.remainder : 0,
    fixedCharged,
    fixedItems,
  };
}

export function spendingPace(
  txns: LedgerTxn[],
  opts: { month: string; dataUpTo: string; completeUpTo: string | null; missingNote?: string | null; budget: number | null; recurring: Recurring[]; averageFlexible: number | null },
): SpendingPace {
  const split = monthSplit(txns, opts);
  const { month, upTo, fixedItems, fixedCharged } = split;
  const n = split.daysInMonth;
  const perDay = new Array(n + 1).fill(0);
  for (const x of split.flexible) perDay[Number(x.t.date.slice(8, 10))] += x.amount;
  // Card bills no statement explains go in on the last day drawn (their purchase days are unknown).
  perDay[Number(upTo.slice(8, 10))] += split.remainder;
  const fixedExpected = fixedItems.reduce((s, x) => s + x.amount, 0);
  const planBasis = opts.budget != null && opts.budget > 0 ? "budget" : "average";
  const flexibleBudget = Math.max(0, planBasis === "budget" ? opts.budget! - fixedExpected : opts.averageFlexible ?? 0);
  const lastDay = Number(upTo.slice(8, 10));
  const days: SpendingPace["days"] = [];
  let run = 0;
  for (let d = 1; d <= n; d++) {
    run += perDay[d];
    days.push({ day: d, date: `${month}-${pad(d)}`, spent: d <= lastDay ? run : null, plan: Math.round((flexibleBudget * d) / n) });
  }
  const flexibleSpent = days[lastDay - 1]?.spent ?? 0;
  const plannedByNow = Math.round((flexibleBudget * lastDay) / n);
  const partial = !!(opts.completeUpTo && opts.completeUpTo < upTo);
  return {
    month,
    daysInMonth: n,
    upTo,
    completeUpTo: opts.completeUpTo,
    partial,
    partialNote: partial ? opts.missingNote ?? "חסרות קניות בכרטיס בחלק מהחודש" : null,
    budget: opts.budget,
    planBasis,
    fixed: { expected: fixedExpected, charged: fixedCharged, items: fixedItems },
    flexibleBudget,
    flexibleSpent,
    leftToSpend: flexibleBudget - flexibleSpent,
    plannedByNow,
    aheadBy: flexibleSpent - plannedByNow,
    days,
  };
}
