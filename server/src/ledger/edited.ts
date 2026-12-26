import type { LedgerTxn } from "./model.js";
import type { ParsedStatement } from "../parse/statement.js";
import type { Store } from "../store/db.js";
import type { Ledger } from "./types.js";

/**
 * Edits made in the table, laid over whichever ledger the server reads. The ledger keeps the values
 * from the files; the edit is kept apart (by account and imported id), so it can be taken back, a
 * file sent again matches the stored row by its id and adds nothing, and the edit stays on top of it.
 * Every figure the server works out (cards, the ring, balances) uses the edited values.
 */
export function rowKeys(rows: LedgerTxn[]): string[] {
  const seen = new Map<string, number>();
  return rows.map((t) => {
    if (t.importedId) return `${t.account}\u0001${t.importedId}`;
    const base = `${t.account}\u0001${t.date}\u0001${t.amount}\u0001${t.payee}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return `${base}\u0001${n}`;
  });
}

export class EditedLedger implements Ledger {
  readonly kind;
  constructor(readonly inner: Ledger, private readonly store: Store, private readonly incomeCategories: () => Promise<Set<string>>) {
    this.kind = inner.kind;
  }

  private async apply(rows: LedgerTxn[]): Promise<LedgerTxn[]> {
    const edits = this.store.txnEdits();
    const keys = rowKeys(rows);
    if (!edits.size) return rows.map((t, i) => ({ ...t, key: keys[i] }));
    const income = edits.size && [...edits.values()].some((e) => e.category != null) ? await this.incomeCategories() : new Set<string>();
    return rows.map((t, i) => {
      const e = edits.get(keys[i]);
      if (!e) return { ...t, key: keys[i] };
      const original: NonNullable<LedgerTxn["original"]> = {};
      const out: LedgerTxn = { ...t, key: keys[i] };
      if (e.payee != null && e.payee !== t.payee) (original.payee = t.payee), (out.payee = e.payee);
      if (e.category != null && e.category !== t.category) (original.category = t.category), (out.category = e.category), (out.categoryIsIncome = income.has(e.category));
      if (e.amount != null && e.amount !== t.amount) (original.amount = t.amount), (out.amount = e.amount);
      if (e.date != null && e.date !== t.date) (original.date = t.date), (out.date = e.date);
      if (e.notes != null && e.notes !== (t.notes ?? "")) (original.notes = t.notes ?? null), (out.notes = e.notes || undefined);
      return Object.keys(original).length ? { ...out, original } : out;
    });
  }

  async ledger(from: string, to: string): Promise<LedgerTxn[]> {
    const edits = this.store.txnEdits();
    // An edited date can move a row into or out of the range, so read everything when dates were edited.
    const anyDate = [...edits.values()].some((e) => e.date != null);
    const rows = await this.apply(await this.inner.ledger(anyDate ? "1900-01-01" : from, anyDate ? "2999-12-31" : to));
    return anyDate ? rows.filter((t) => t.date >= from && t.date <= to) : rows;
  }
  async accounts() {
    const list = await this.inner.accounts();
    const edits = this.store.txnEdits();
    if (![...edits.values()].some((e) => e.amount != null)) return list;
    const rows = await this.apply(await this.inner.ledger("1900-01-01", "2999-12-31"));
    const delta = new Map<string, number>();
    for (const t of rows) if (t.original?.amount != null) delta.set(t.account, (delta.get(t.account) ?? 0) + t.amount - t.original.amount);
    return list.map((a) => ({ ...a, balance: a.balance + (delta.get(a.name) ?? 0) }));
  }
  async uncategorizedPayees(from: string, to: string, limit = 30, includeMoneyIn = false) {
    if (!this.store.txnEdits().size) return this.inner.uncategorizedPayees(from, to, limit, includeMoneyIn);
    const rows = await this.ledger(from, to);
    const sums = new Map<string, { payee: string; account: string; total: number; count: number; moneyIn: number }>();
    for (const r of rows) {
      if (r.category || r.isTransfer || r.isOpening || (!includeMoneyIn && r.amount >= 0)) continue;
      const k = `${r.account}\u0000${r.payee}`;
      const s = sums.get(k) ?? { payee: r.payee, account: r.account, total: 0, count: 0, moneyIn: 0 };
      s.total += r.amount;
      s.count++;
      if (r.amount > 0) s.moneyIn++;
      sums.set(k, s);
    }
    return [...sums.values()].sort((a, b) => Math.abs(b.total) - Math.abs(a.total)).slice(0, limit);
  }

  // Everything else goes straight through.
  warmUp() { return this.inner.warmUp(); }
  close() { return this.inner.close(); }
  importStatement(p: ParsedStatement, o?: { dryRun?: boolean }) { return this.inner.importStatement(p, o); }
  addMissedCardLines(r: Parameters<Ledger["addMissedCardLines"]>[0]) { return this.inner.addMissedCardLines(r); }
  setPayeeCategory(p: string, c: string, i?: boolean, o?: { ruleOnly?: boolean }) { return this.inner.setPayeeCategory(p, c, i, o); }
  mergeCategories(s: string[], t: string, o?: { group?: string }) { return this.inner.mergeCategories(s, t, o); }
  moveRows(r: Parameters<Ledger["moveRows"]>[0], t: string, o?: { income?: boolean; group?: string }) { return this.inner.moveRows(r, t, o); }
  retireCategory(n: string) { return this.inner.retireCategory(n); }
  setPayeeCategories(x: Parameters<Ledger["setPayeeCategories"]>[0]) { return this.inner.setPayeeCategories(x); }
  payeeRules() { return this.inner.payeeRules(); }
  removePayeeRules(p: string[]) { return this.inner.removePayeeRules(p); }
  restorePayeeRules(r: Parameters<Ledger["restorePayeeRules"]>[0]) { return this.inner.restorePayeeRules(r); }
  setMonthlyBudgets(x: Array<{ category: string; amount: number }>, f: string, t: string) { return this.inner.setMonthlyBudgets(x, f, t); }
  categories() { return this.inner.categories(); }
  budgets(m: string) { return this.inner.budgets(m); }
  addTransactions(a: string, x: Parameters<Ledger["addTransactions"]>[1]) { return this.inner.addTransactions(a, x); }
  categorizeTransactions(x: Parameters<Ledger["categorizeTransactions"]>[0]) { return this.inner.categorizeTransactions(x); }
}
