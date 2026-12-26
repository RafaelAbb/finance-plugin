import type { LedgerTxn } from "../ledger/model.js";
import { addDays } from "../dashboard/cards.js";
import type { PlannedExpense } from "../store/db.js";
import { classify } from "./views.js";

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : Math.round((s[s.length / 2 - 1] + s[s.length / 2]) / 2)) : 0;
};

/**
 * What past spending suggests for a planned cost: the median of the latest few spending rows whose
 * payee contains one of the keywords (or, with no keyword match, in the given category), over the
 * last 18 months. Null when nothing similar was spent: no amount is made up.
 */
export function suggestAmount(txns: LedgerTxn[], asOf: string, opts: { keywords?: string[]; category?: string | null }): { amount: number; basedOn: number } | null {
  const since = addDays(asOf, -548);
  const spend = txns.filter((t) => t.date >= since && t.date <= asOf && t.amount < 0 && classify(t) === "spending");
  const kws = (opts.keywords ?? []).map((k) => k.trim().toLowerCase()).filter((k) => k.length >= 2);
  let rows = kws.length ? spend.filter((t) => kws.some((k) => t.payee.toLowerCase().includes(k))) : [];
  if (!rows.length && opts.category) rows = spend.filter((t) => t.category === opts.category);
  if (!rows.length) return null;
  const latest = rows.sort((a, b) => b.date.localeCompare(a.date)).slice(0, 5).map((t) => -t.amount);
  return { amount: median(latest), basedOn: latest.length };
}

/**
 * Finds the real charge of a confirmed planned cost, so it isn't counted twice once it arrives: a
 * spending row from 3 days before to 10 days after its date, within 35% of its amount, in its
 * category when it has one. Each row pays one planned cost at most.
 */
export function matchPlanned(txns: LedgerTxn[], planned: PlannedExpense[]): Map<number, string> {
  const used = new Set<LedgerTxn>();
  const out = new Map<number, string>();
  for (const p of planned.filter((x) => x.status === "confirmed" && x.amount != null).sort((a, b) => a.date.localeCompare(b.date))) {
    const lo = addDays(p.date, -3), hi = addDays(p.date, 10);
    const cand = txns
      .filter((t) => !used.has(t) && t.date >= lo && t.date <= hi && t.amount < 0 && classify(t) === "spending" && (!p.category || t.category === p.category))
      .filter((t) => Math.abs(-t.amount - p.amount!) <= p.amount! * 0.35)
      .sort((a, b) => Math.abs(-a.amount - p.amount!) - Math.abs(-b.amount - p.amount!))[0];
    if (cand) {
      used.add(cand);
      out.set(p.id, `${cand.date}|${cand.payee}|${-cand.amount}`);
    }
  }
  return out;
}

/** Planned costs that still count: confirmed, with an amount, not yet paid. */
export const openPlanned = (planned: PlannedExpense[]) => planned.filter((p) => p.status === "confirmed" && p.amount != null && !p.matched);

export interface Affordability {
  amount: number;
  date: string;
  month: string;
  category: string | null;
  /** fits: within what is left this month (and the category, when it has a budget); tight: fits the month but goes past the category's budget. */
  verdict: "fits" | "tight" | "doesnt-fit";
  /** Left of the month's flexible budget before and after this cost (after fixed charges still due and confirmed planned costs). */
  leftBefore: number;
  leftAfter: number;
  category_: { budget: number; spent: number; planned: number; leftAfter: number } | null;
  /** Where the money could come from: categories with budget room, never an essential one. */
  cutFrom: Array<{ category: string; room: number; cut: number }>;
  /** The bank's lowest balance in the next 30 days after this cost, when the date is within them. */
  bankLowAfter: { date: string; balance: number } | null;
  partial: boolean;
  notes: string[];
}

export function affordability(opts: {
  amount: number;
  date: string;
  category: string | null;
  /** Left of the month's flexible budget, after confirmed planned costs. */
  left: number;
  budgetRows: Array<{ category: string; budget: number | null; spent: number }>;
  plannedByCategory: Map<string, number>;
  essential: Set<string>;
  bankLow: { date: string; balance: number } | null;
  partial: boolean;
  partialNote: string | null;
}): Affordability {
  const { amount, category } = opts;
  const leftAfter = opts.left - amount;
  const row = category ? opts.budgetRows.find((r) => r.category === category) : undefined;
  const cat =
    row && row.budget != null && row.budget > 0
      ? { budget: row.budget, spent: row.spent, planned: opts.plannedByCategory.get(row.category) ?? 0, leftAfter: row.budget - row.spent - (opts.plannedByCategory.get(row.category) ?? 0) - amount }
      : null;
  const verdict = leftAfter < 0 ? "doesnt-fit" : cat && cat.leftAfter < 0 ? "tight" : "fits";
  // The amount to find elsewhere: what the month lacks, or what the category lacks.
  const need = verdict === "doesnt-fit" ? -leftAfter : verdict === "tight" ? -cat!.leftAfter : 0;
  const cutFrom: Affordability["cutFrom"] = [];
  if (need > 0) {
    const rooms = opts.budgetRows
      .filter((r) => r.budget != null && r.budget > 0 && r.category !== category && !opts.essential.has(r.category))
      .map((r) => ({ category: r.category, room: r.budget! - r.spent - (opts.plannedByCategory.get(r.category) ?? 0) }))
      .filter((r) => r.room > 0)
      .sort((a, b) => b.room - a.room);
    let rest = need;
    for (const r of rooms) {
      if (rest <= 0 || cutFrom.length >= 3) break;
      const cut = Math.min(r.room, rest);
      cutFrom.push({ ...r, cut });
      rest -= cut;
    }
  }
  const notes: string[] = [];
  if (opts.partial) notes.push(`${opts.partialNote ?? "חסרות קניות בכרטיס"}: ההוצאות של החודש נמוכות מהאמת, ולכן מה שנשאר גבוה מהאמת.`);
  if (need > 0 && cutFrom.reduce((s, c) => s + c.cut, 0) < need) notes.push("אין מספיק מקום בקטגוריות שאינן חיוניות כדי לכסות את כל הסכום.");
  const bankLowAfter = opts.bankLow ? { date: opts.bankLow.date, balance: opts.bankLow.balance - amount } : null;
  if (bankLowAfter && bankLowAfter.balance < 0) notes.push("היתרה בבנק צפויה לרדת מתחת לאפס בחודש הקרוב אם ההוצאה הזו תצא.");
  return { amount, date: opts.date, month: opts.date.slice(0, 7), category, verdict, leftBefore: opts.left, leftAfter, category_: cat, cutFrom, bankLowAfter, partial: opts.partial, notes };
}
