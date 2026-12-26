import type { LedgerTxn } from "./model.js";
import type { Ledger } from "./types.js";

export interface LedgerCheck {
  name: string;
  ok: boolean;
  /** Short and free of names and amounts of single rows, so it can go to the log. */
  detail: string;
}
export interface LedgerComparison {
  ok: boolean;
  checkedAt: string;
  firstMonth: string | null;
  lastMonth: string | null;
  checks: LedgerCheck[];
}

const monthsBetween = (a: string, b: string) => {
  const out: string[] = [];
  for (let m = a; m <= b; ) {
    out.push(m);
    const [y, mo] = m.split("-").map(Number);
    m = mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, "0")}`;
  }
  return out;
};
const rowKey = (t: LedgerTxn) => [t.account, t.date, t.amount, t.payee, t.category ?? "", t.categoryIsIncome ? 1 : 0, t.isTransfer ? 1 : 0, t.isOpening ? 1 : 0, t.importedId ?? "", t.notes ?? ""].join("\u0001");
const sh = (agorot: number) => (agorot / 100).toFixed(2);

/**
 * Compares two ledgers on everything the server reads from them: every row (account, date, amount,
 * payee, category, flags, imported id, notes), every account's balance, every month's total per
 * category, the category lists, every month's budgets and the uncategorized payees. Used to check a
 * backup or a copy against the live ledger: both should be identical.
 */
export async function compareLedgers(a: Ledger, b: Ledger, names: [string, string] = ["before", "now"]): Promise<LedgerComparison> {
  const checks: LedgerCheck[] = [];
  const [ra, rb] = await Promise.all([a.ledger("1900-01-01", "2999-12-31"), b.ledger("1900-01-01", "2999-12-31")]);
  checks.push({ name: "transaction count", ok: ra.length === rb.length, detail: `${names[0]} ${ra.length}, ${names[1]} ${rb.length}` });

  // Every row, as a multiset: rows only in one of the two.
  const count = new Map<string, number>();
  for (const t of ra) count.set(rowKey(t), (count.get(rowKey(t)) ?? 0) + 1);
  for (const t of rb) count.set(rowKey(t), (count.get(rowKey(t)) ?? 0) - 1);
  let onlyA = 0, onlyB = 0;
  for (const v of count.values()) v > 0 ? (onlyA += v) : (onlyB -= v);
  checks.push({ name: "every row identical", ok: onlyA === 0 && onlyB === 0, detail: onlyA || onlyB ? `${onlyA} rows only in ${names[0]}, ${onlyB} only in ${names[1]}` : "all rows match" });

  // The same imported ids in each account (what a re-import is matched by).
  const ids = (rows: LedgerTxn[]) => new Set(rows.filter((t) => t.importedId).map((t) => `${t.account}\u0001${t.importedId}`));
  const ia = ids(ra), ib = ids(rb);
  const missing = [...ia].filter((x) => !ib.has(x)).length, extra = [...ib].filter((x) => !ia.has(x)).length;
  checks.push({ name: "imported ids per account", ok: missing === 0 && extra === 0, detail: `${ia.size} ids; ${missing} missing in ${names[1]}, ${extra} extra` });

  const [aa, ab] = await Promise.all([a.accounts(), b.accounts()]);
  const balA = new Map(aa.map((x) => [x.name, x.balance])), balB = new Map(ab.map((x) => [x.name, x.balance]));
  const accNames = [...new Set([...balA.keys(), ...balB.keys()])];
  const badAcc = accNames.filter((n) => balA.get(n) !== balB.get(n));
  checks.push({ name: "account balances", ok: badAcc.length === 0, detail: `${accNames.length} accounts; ${badAcc.length} differ${badAcc.length ? ` (by ${badAcc.map((n) => sh((balB.get(n) ?? 0) - (balA.get(n) ?? 0))).join(", ")})` : ""}` });

  // Every month's net total per category (spending, income, movements alike).
  const byMonthCat = (rows: LedgerTxn[]) => {
    const m = new Map<string, number>();
    for (const t of rows) {
      const k = `${t.date.slice(0, 7)}\u0001${t.category ?? ""}\u0001${t.account}`;
      m.set(k, (m.get(k) ?? 0) + t.amount);
    }
    return m;
  };
  const ma = byMonthCat(ra), mb = byMonthCat(rb);
  const cells = [...new Set([...ma.keys(), ...mb.keys()])];
  const badCells = cells.filter((k) => (ma.get(k) ?? 0) !== (mb.get(k) ?? 0));
  const months = [...new Set(cells.map((k) => k.split("\u0001")[0]))].sort();
  checks.push({ name: "every month and category (per account)", ok: badCells.length === 0, detail: `${months.length} months, ${cells.length} month-category-account cells; ${badCells.length} differ` });

  const [ca, cb] = await Promise.all([a.categories(), b.categories()]);
  const sameList = (x: string[], y: string[]) => x.length === y.length && x.every((v, i) => v === y[i]);
  checks.push({ name: "category lists", ok: sameList(ca.spending, cb.spending) && sameList(ca.income, cb.income), detail: `spending ${ca.spending.length}/${cb.spending.length}, income ${ca.income.length}/${cb.income.length}` });

  // Budgets of every month with data, and a year ahead.
  const first = months[0] ?? null, last = months[months.length - 1] ?? null;
  let budgetMonths = 0, badBudget = 0;
  if (first && last) {
    const [y, mo] = last.split("-").map(Number);
    for (const m of monthsBetween(first, `${y + 1}-${String(mo).padStart(2, "0")}`)) {
      const [x, z] = await Promise.all([a.budgets(m), b.budgets(m)]);
      budgetMonths++;
      const keys = new Set([...x.keys(), ...z.keys()]);
      if ([...keys].some((k) => x.get(k) !== z.get(k))) badBudget++;
    }
  }
  checks.push({ name: "budgets per month", ok: badBudget === 0, detail: `${budgetMonths} months; ${badBudget} differ` });

  const [ua, ub] = await Promise.all([a.uncategorizedPayees("1900-01-01", "2999-12-31", 1000, true), b.uncategorizedPayees("1900-01-01", "2999-12-31", 1000, true)]);
  const uKey = (x: { payee: string; account: string; total: number; count: number }) => `${x.account}\u0001${x.payee}\u0001${x.total}\u0001${x.count}`;
  const us = new Set(ua.map(uKey));
  const uDiff = ub.filter((x) => !us.has(uKey(x))).length + Math.max(0, ua.length - ub.length);
  checks.push({ name: "uncategorized payees", ok: ua.length === ub.length && uDiff === 0, detail: `${ua.length}/${ub.length} payees; ${uDiff} differ` });

  return { ok: checks.every((c) => c.ok), checkedAt: new Date().toISOString(), firstMonth: first, lastMonth: last, checks };
}
