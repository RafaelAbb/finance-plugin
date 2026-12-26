import { LEGACY_MOVEMENTS, MOVEMENT_CATEGORIES, type LedgerTxn } from "../ledger/model.js";
import { CARD_REMAINDER, previousMonth } from "../dashboard/cards.js";
import { monthSplit, type MonthSplit } from "./pace.js";
import type { Recurring } from "./recurring.js";
import { groupOf, NO_DETAIL, type GroupMap } from "./groups.js";

/**
 * Where the money went in a month, for tracking only (no budget, nothing "left"): the month's
 * everyday spending (everything but fixed charges) by display group, each group's share of it, and
 * how it compares with the same days of last month and with a usual month. Fixed charges are listed
 * apart and are never part of a group, so the groups add up exactly to the everyday spending.
 *
 * Comparisons use only complete days: when card files are missing after some day, the month is
 * compared up to that day, and when the missing days start before the month, it isn't compared at
 * all. A usual month is the average of the last 3 complete months before it.
 */
export interface TrackingGroup {
  id: string;
  name: string;
  color: string;
  icon: string;
  amount: number;
  /** Share of the month's everyday spending, in percent with one decimal. */
  percent: number;
  /** Stored categories in this group this month, biggest first. */
  categories: Array<{ name: string; amount: number }>;
  /** Spent up to the comparison day (null when the month can't be compared). */
  toCompare: number | null;
  /** Average of the usual months: the whole month, and up to the same day. */
  usual: number | null;
  usualSoFar: number | null;
  /** Clearly above usual up to the comparison day (at least 25% and ₪200 more, with 2 usual months or more). */
  aboveBy: number | null;
  /** fixed: a recurring charge shown in its group (its group isn't one of the fixed groups). */
  transactions: Array<{ date: string; payee: string; category: string; amount: number; fixed?: boolean; key?: string; account?: string }>;
}

/** Money put into investments and changed to foreign currency in a month: never spending, never income. */
export interface Invested {
  /** Net: what went in less what came back (sales, money returned). Negative when more came back. */
  amount: number;
  putIn: number;
  cameBack: number;
  categories: Array<{ name: string; amount: number; transactions: Array<{ date: string; payee: string; category: string; amount: number; key?: string; account?: string }> }>;
}
const INVEST_NAMES = [MOVEMENT_CATEGORIES.investment, MOVEMENT_CATEGORIES.fx];
const investName = (c: string | null | undefined) => (c ? (LEGACY_MOVEMENTS[c] ?? (INVEST_NAMES.includes(c) ? c : null)) : null);
export function investedIn(txns: LedgerTxn[], from: string, to: string): Invested {
  const by = new Map<string, Invested["categories"][number]>();
  let putIn = 0, cameBack = 0;
  for (const t of txns) {
    const name = investName(t.category);
    if (!name || t.isTransfer || t.isOpening || t.date < from || t.date > to) continue;
    if (t.amount < 0) putIn -= t.amount; else cameBack += t.amount;
    if (!by.has(name)) by.set(name, { name, amount: 0, transactions: [] });
    const c = by.get(name)!;
    c.amount -= t.amount;
    c.transactions.push({ date: t.date, payee: t.payee, category: name, amount: -t.amount, ...(t.key ? { key: t.key } : {}), account: t.account });
  }
  for (const c of by.values()) c.transactions.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  return { amount: putIn - cameBack, putIn, cameBack, categories: INVEST_NAMES.filter((n) => by.has(n)).map((n) => by.get(n)!) };
}

export interface Tracking {
  month: string;
  daysInMonth: number;
  upTo: string;
  completeUpTo: string | null;
  partial: boolean;
  partialNote: string | null;
  /** Spending in the ring up to upTo (everything but fixed charges); the groups add up to it. */
  total: number;
  /** The ring and the fixed-charges row together. */
  monthTotal: number;
  /** The last day both this month and last month are compared to, or null when no day of the month is complete. */
  compareUpTo: string | null;
  thisMonthToCompare: number | null;
  lastMonthSameDays: number | null;
  usualMonths: string[];
  groups: TrackingGroup[];
  /** Groups clearly above their usual, the biggest gap first. */
  above: Array<{ id: string; name: string; by: number }>;
  /** Fixed charges, each with the group it belongs to (shown under its group when the row is opened). */
  fixed: { expected: number; charged: number; items: Array<MonthSplit["fixedItems"][number] & { group: string; groupName: string; color: string; icon: string }> };
  /** Investments and currency exchange this month (up to upTo), and the whole of last month's net. */
  invested: Invested & { lastMonth: number };
}

const pad = (n: number) => String(n).padStart(2, "0");
const daysIn = (m: string) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).getUTCDate();
const end = (m: string) => `${m}-${pad(daysIn(m))}`;
/** The same day of another month, or that month's last day when it is shorter. */
const sameDay = (m: string, day: number) => `${m}-${pad(Math.min(day, daysIn(m)))}`;

type Item = MonthSplit["fixedItems"][number];
/** A row shown in the ring: everyday spending, or a recurring charge whose group isn't a fixed one. */
interface RingRow { group: string; date: string; payee: string; category: string; amount: number; fixed: boolean; key?: string; account?: string }

/**
 * Splits a month between the ring and the fixed-charges row. Every fixed charge (a monthly charge
 * seen 3 months in a row, or a card installment) is in the fixed row, whatever its group; everything
 * else is in the ring. Every amount lands in exactly one of the two.
 */
function place(split: MonthSplit, map: GroupMap): { ring: RingRow[]; fixed: Array<Item & { group: string }> } {
  const ring: RingRow[] = split.flexible.map((x) => ({ group: groupOf(map, x.t), date: x.t.date, payee: x.t.payee, category: x.t.category ?? "ללא קטגוריה", amount: x.amount, fixed: false, ...(x.t.key ? { key: x.t.key } : {}), account: x.t.account }));
  if (split.remainder) ring.push({ group: NO_DETAIL, date: split.upTo, payee: "חיובי כרטיס שאין להם פירוט", category: CARD_REMAINDER, amount: split.remainder, fixed: false });
  const fixed = split.fixedItems.map((it) => ({ ...it, group: groupOf(map, { category: it.category, payee: it.payee }) }));
  return { ring, fixed };
}

function byGroup(split: MonthSplit, map: GroupMap): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of place(split, map).ring) out.set(r.group, (out.get(r.group) ?? 0) + r.amount);
  return out;
}
const sum = (m: Map<string, number>) => [...m.values()].reduce((a, b) => a + b, 0);

export function trackingView(
  txns: LedgerTxn[],
  opts: { month: string; dataUpTo: string; completeUpTo: string | null; missingNote?: string | null; recurringAsOf: (date: string) => Recurring[]; map: GroupMap },
): Tracking {
  const { month, map } = opts;
  const split = (m: string, to: string) => monthSplit(txns, { month: m, dataUpTo: to, recurring: opts.recurringAsOf(to) });
  const monthEnd = end(month);
  const upTo = opts.dataUpTo < monthEnd ? opts.dataUpTo : monthEnd;
  const cur = split(month, upTo);
  const groups = byGroup(cur, map);
  const total = sum(groups);
  const partial = !!(opts.completeUpTo && opts.completeUpTo < upTo);

  // The comparison day: the last day of the month whose data is complete.
  let compareUpTo: string | null = upTo;
  if (partial) compareUpTo = opts.completeUpTo! >= `${month}-01` ? opts.completeUpTo! : null;
  const day = compareUpTo ? Number(compareUpTo.slice(8, 10)) : 0;
  const whole = compareUpTo === monthEnd;
  const cmpGroups = compareUpTo ? (compareUpTo === upTo ? groups : byGroup(split(month, compareUpTo), map)) : null;
  const prev = previousMonth(month);
  const lastSame = compareUpTo ? sum(byGroup(split(prev, whole ? end(prev) : sameDay(prev, day)), map)) : null;

  // Usual months: the last 3 complete months before this one (looking back at most 6).
  const usual: Array<{ month: string; full: Map<string, number>; soFar: Map<string, number> | null }> = [];
  let p = prev;
  for (let i = 0; i < 6 && usual.length < 3; i++, p = previousMonth(p)) {
    if (opts.completeUpTo && end(p) > opts.completeUpTo) continue;
    const full = byGroup(split(p, end(p)), map);
    if (sum(full) <= 0) continue;
    const soFar = compareUpTo ? (whole ? full : byGroup(split(p, sameDay(p, day)), map)) : null;
    usual.push({ month: p, full, soFar });
  }
  const avg = (vals: number[]) => (vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : null);

  const meta = new Map(map.groups.map((g) => [g.id, g]));
  const placed = place(cur, map);
  const items = new Map<string, RingRow[]>();
  for (const r of placed.ring) {
    if (!items.has(r.group)) items.set(r.group, []);
    items.get(r.group)!.push(r);
  }
  const out: TrackingGroup[] = [];
  for (const [id, amount] of groups) {
    if (!amount) continue;
    const g = meta.get(id)!;
    const cats = new Map<string, number>();
    for (const x of items.get(id) ?? []) cats.set(x.category, (cats.get(x.category) ?? 0) + x.amount);
    const toCompare = cmpGroups ? cmpGroups.get(id) ?? 0 : null;
    const u = avg(usual.map((m) => m.full.get(id) ?? 0));
    const uSoFar = compareUpTo ? avg(usual.map((m) => m.soFar!.get(id) ?? 0)) : null;
    const gap = toCompare != null && uSoFar != null ? toCompare - uSoFar : null;
    const aboveBy = gap != null && usual.length >= 2 && id !== NO_DETAIL && gap >= 20_000 && toCompare! >= uSoFar! * 1.25 ? gap : null;
    const tx = (items.get(id) ?? [])
      .map((x) => ({ date: x.date, payee: x.payee, category: x.category, amount: x.amount, ...(x.fixed ? { fixed: true } : {}), ...(x.key ? { key: x.key } : {}), ...(x.account ? { account: x.account } : {}) }))
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.amount - a.amount));
    out.push({
      id,
      name: g.name,
      color: g.color,
      icon: g.icon,
      amount,
      percent: total > 0 ? Math.round((amount / total) * 1000) / 10 : 0,
      categories: [...cats.entries()].map(([name, a]) => ({ name, amount: a })).sort((a, b) => b.amount - a.amount),
      toCompare,
      usual: u,
      usualSoFar: uSoFar,
      aboveBy,
      transactions: tx,
    });
  }
  out.sort((a, b) => b.amount - a.amount);
  const fixedExpected = placed.fixed.reduce((s, x) => s + x.amount, 0);
  const fixedCharged = placed.fixed.filter((x) => x.charged).reduce((s, x) => s + x.amount, 0);
  return {
    month,
    daysInMonth: daysIn(month),
    upTo,
    completeUpTo: opts.completeUpTo,
    partial,
    partialNote: partial ? opts.missingNote ?? "חסרות קניות בכרטיס בחלק מהחודש" : null,
    total,
    compareUpTo,
    thisMonthToCompare: cmpGroups ? sum(cmpGroups) : null,
    lastMonthSameDays: lastSame,
    usualMonths: usual.map((u) => u.month),
    groups: out,
    above: out.filter((g) => g.aboveBy != null).map((g) => ({ id: g.id, name: g.name, by: g.aboveBy! })).sort((a, b) => b.by - a.by),
    fixed: {
      expected: fixedExpected,
      charged: fixedCharged,
      items: placed.fixed.map((x) => ({ ...x, groupName: meta.get(x.group)?.name ?? x.group, color: meta.get(x.group)?.color ?? "#7a7a85", icon: meta.get(x.group)?.icon ?? "tag" })),
    },
    monthTotal: total + fixedExpected,
    invested: { ...investedIn(txns, `${month}-01`, upTo), lastMonth: investedIn(txns, `${prev}-01`, end(prev)).amount },
  };
}
