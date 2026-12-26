import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  ACCOUNT_NAMES,
  CARD_BILL_CATEGORY,
  DETAIL_PREFIX,
  IMPORTED_GROUP,
  MOVEMENT_CATEGORIES,
  MOVEMENT_GROUP,
  MOVEMENT_NAMES,
  noteFor,
  OPENING_PAYEE,
  OPENING_PREFIX,
  type ImportResult,
  type LedgerTxn,
  type PayeeCategoryResult,
} from "./model.js";
import type { ParsedStatement } from "../parse/statement.js";
import { matchTransactions } from "../vendor/actual/match.js";
import { title } from "../vendor/actual/title.js";
import type { Ledger } from "./types.js";

/**
 * The ledger: transactions, accounts, categories, payee rules and budgets in one SQLite file. Its import
 * and category logic follows Actual Budget's (MIT, see NOTICE.md and src/vendor/actual):
 * - an import matches a row already in the same account by its imported id; a matched row keeps its
 *   own payee, category and notes (they are filled only where it has none), and nothing is doubled;
 * - payee rules set the category of new rows, a rule on payee and amount winning over the payee's own;
 * - imported payee names are put in title case and found again by name in any case, as Actual does;
 * - budgets are kept per category per month.
 * Rows flagged as transfers never count as spending or income.
 */
export interface OwnLedgerConfig {
  /** The SQLite file. */
  path: string;
  payeeCategories?: Array<{ payee: string; category: string; income?: boolean; amount?: number }>;
  monthlyBudgets?: { from_month: string; to_month: string; budgets: Array<{ category: string; amount: number }> };
}

type Row = Record<string, string | number | null>;
const key = (n: string) => n.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
const STARTING_BALANCE = /starting balance|יתר(ת|ות)? פתיחה/i;

export class OwnLedger implements Ledger {
  readonly kind = "own" as const;
  private readonly db: DatabaseSync;
  private settled = false;

  constructor(private readonly cfg: OwnLedgerConfig) {
    mkdirSync(dirname(cfg.path), { recursive: true });
    this.db = new DatabaseSync(cfg.path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS accounts (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, offbudget INTEGER NOT NULL DEFAULT 0, closed INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS categories (id INTEGER PRIMARY KEY, name TEXT NOT NULL, is_income INTEGER NOT NULL DEFAULT 0, grp TEXT NOT NULL DEFAULT '', hidden INTEGER NOT NULL DEFAULT 0, UNIQUE(name, is_income));
      CREATE TABLE IF NOT EXISTS payees (id INTEGER PRIMARY KEY, name TEXT NOT NULL, lname TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS payees_lname ON payees(lname);
      CREATE TABLE IF NOT EXISTS transactions (
        id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id), date TEXT NOT NULL, amount INTEGER NOT NULL,
        payee_id INTEGER REFERENCES payees(id), imported_payee TEXT, imported_id TEXT, category_id INTEGER REFERENCES categories(id),
        notes TEXT, transfer INTEGER NOT NULL DEFAULT 0, cleared INTEGER NOT NULL DEFAULT 1);
      CREATE INDEX IF NOT EXISTS tx_imported ON transactions(account_id, imported_id);
      CREATE INDEX IF NOT EXISTS tx_date ON transactions(date);
      CREATE INDEX IF NOT EXISTS tx_payee ON transactions(payee_id);
      CREATE TABLE IF NOT EXISTS rules (id INTEGER PRIMARY KEY, payee_id INTEGER NOT NULL REFERENCES payees(id), amount INTEGER, category_id INTEGER NOT NULL REFERENCES categories(id));
      CREATE TABLE IF NOT EXISTS budget_months (month TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS budgets (month TEXT NOT NULL, category_id INTEGER NOT NULL REFERENCES categories(id), amount INTEGER NOT NULL, PRIMARY KEY (month, category_id));
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
  }

  // ---------- small helpers ----------
  private all(sql: string, ...p: Array<string | number | null>): Row[] {
    return this.db.prepare(sql).all(...p) as Row[];
  }
  private one(sql: string, ...p: Array<string | number | null>): Row | undefined {
    return this.db.prepare(sql).get(...p) as Row | undefined;
  }
  private run(sql: string, ...p: Array<string | number | null>): number {
    return Number(this.db.prepare(sql).run(...p).lastInsertRowid);
  }
  private tx<T>(fn: () => T): T {
    this.db.exec("BEGIN");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  getMeta(k: string): string | null {
    return (this.one("SELECT value FROM meta WHERE key = ?", k)?.value as string | undefined) ?? null;
  }
  setMeta(k: string, v: string) {
    this.run("INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", k, v);
  }
  /** True until something has been imported into it. */
  isEmpty(): boolean {
    return !this.one("SELECT 1 FROM transactions LIMIT 1") && !this.one("SELECT 1 FROM accounts LIMIT 1");
  }
  counts() {
    return OwnLedger.countIn(this.db);
  }
  /** Row counts and the sum of all amounts of a ledger file, opened read only (to test a backup). */
  static countsOf(path: string) {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      return OwnLedger.countIn(db);
    } finally {
      db.close();
    }
  }
  private static countIn(db: DatabaseSync) {
    const n = (t: string) => Number((db.prepare(`SELECT count(*) AS n FROM ${t}`).get() as Row).n);
    const total = Number((db.prepare("SELECT coalesce(sum(amount), 0) AS s FROM transactions").get() as Row).s);
    const has = (t: string) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
    const inv = has("inv_activities") ? { investmentActivities: n("inv_activities"), handEnteredPrices: n("inv_prices") } : {};
    return { accounts: n("accounts"), categories: n("categories"), payees: n("payees"), transactions: n("transactions"), rules: n("rules"), budgets: n("budgets"), amountSum: total, ...inv };
  }

  private accountId(name: string, offbudget = false): number {
    const r = this.one("SELECT id FROM accounts WHERE name = ?", name);
    if (r) return Number(r.id);
    return this.run("INSERT INTO accounts(name, offbudget) VALUES (?, ?)", name, offbudget ? 1 : 0);
  }
  /** A spending category by name, created in `group` when missing (movement names in the movements group). */
  private spendingCategory(name: string, group = IMPORTED_GROUP): { id: number; created: boolean } {
    const r = this.one("SELECT id FROM categories WHERE name = ? AND is_income = 0", name);
    if (r) return { id: Number(r.id), created: false };
    const grp = MOVEMENT_NAMES.has(name) ? MOVEMENT_GROUP : group;
    return { id: this.run("INSERT INTO categories(name, is_income, grp) VALUES (?, 0, ?)", name, grp), created: true };
  }
  private incomeCategory(name: string): number {
    const r = this.one("SELECT id FROM categories WHERE name = ? AND is_income = 1", name);
    if (r) return Number(r.id);
    const grp = (this.one("SELECT grp FROM categories WHERE is_income = 1 LIMIT 1")?.grp as string | undefined) ?? "Income";
    return this.run("INSERT INTO categories(name, is_income, grp) VALUES (?, 1, ?)", name, grp);
  }
  private startingBalanceCategory(): number {
    for (const c of this.all("SELECT id, name FROM categories WHERE is_income = 1")) if (STARTING_BALANCE.test(String(c.name))) return Number(c.id);
    return this.incomeCategory("יתרות פתיחה");
  }
  /** A payee by name in any case (as Actual matches them), else a new one with the name in title case. */
  private payeeId(name: string): number | null {
    const trimmed = name.trim();
    if (!trimmed) return null;
    const t = title(trimmed);
    const r = this.one("SELECT id FROM payees WHERE lname = ? ORDER BY id LIMIT 1", t.toLowerCase());
    if (r) return Number(r.id);
    return this.run("INSERT INTO payees(name, lname) VALUES (?, ?)", t, t.toLowerCase());
  }
  /** The category the rules give a new row: a payee-and-amount rule first, then the payee's own rule. */
  private ruleCategory(payeeId: number | null, amount: number): number | null {
    if (payeeId == null) return null;
    const withAmount = this.one("SELECT category_id FROM rules WHERE payee_id = ? AND amount = ? ORDER BY id DESC LIMIT 1", payeeId, amount);
    if (withAmount) return Number(withAmount.category_id);
    const own = this.one("SELECT category_id FROM rules WHERE payee_id = ? AND amount IS NULL ORDER BY id DESC LIMIT 1", payeeId);
    return own ? Number(own.category_id) : null;
  }

  // ---------- start ----------
  async warmUp(): Promise<void> {
    if (this.settled) return;
    this.settled = true;
    // Opening-balance rows go in the starting-balance category, so they never show as uncategorized.
    const opening = this.all("SELECT id FROM transactions WHERE imported_id LIKE ? AND category_id IS NULL AND transfer = 0", `${OPENING_PREFIX}%`);
    if (opening.length) {
      const cat = this.startingBalanceCategory();
      for (const r of opening) this.run("UPDATE transactions SET category_id = ? WHERE id = ?", cat, Number(r.id));
    }
    // Each payee setting is applied once (a later change on the page or a category plan is not put
    // back on the next start); a payee not seen yet is tried again on the next start.
    if (this.cfg.payeeCategories?.length) {
      const markFile = join(dirname(this.cfg.path), "own-settings-payees.json");
      const done = new Set<string>(existsSync(markFile) ? (JSON.parse(readFileSync(markFile, "utf8")) as string[]) : []);
      const ordered = [...this.cfg.payeeCategories].sort((a, b) => Number(a.amount != null) - Number(b.amount != null));
      for (const it of ordered) {
        const k = createHash("sha256").update(JSON.stringify(it)).digest("hex");
        if (done.has(k)) continue;
        try {
          if (it.amount != null) this.applyAmountCategory(it.payee, Math.round(it.amount * 100), it.category);
          else this.applyPayeeCategory(it.payee, it.category, it.income);
          done.add(k);
        } catch {
          // A payee not seen yet: the setting applies again on the next start.
        }
      }
      try { writeFileSync(markFile, JSON.stringify([...done])); } catch { /* applied again next start */ }
    }
    // Budgets from the settings are applied once per distinct value.
    if (this.cfg.monthlyBudgets) {
      const b = this.cfg.monthlyBudgets;
      const mark = createHash("sha256").update(JSON.stringify(b)).digest("hex");
      const markFile = join(dirname(this.cfg.path), "own-settings-budgets.sha256");
      const applied = existsSync(markFile) ? readFileSync(markFile, "utf8").trim() : null;
      if (applied !== mark) {
        this.applyMonthlyBudgets(b.budgets.map((x) => ({ category: x.category, amount: Math.round(x.amount * 100) })), b.from_month, b.to_month);
        try {
          writeFileSync(markFile, mark);
        } catch {
          // applied again next start, which is harmless
        }
      }
    }
  }

  async close(): Promise<void> {
    try {
      this.db.close();
    } catch {
      // already closed
    }
  }

  // ---------- import ----------
  async importStatement(parsed: ParsedStatement, opts: { dryRun?: boolean } = {}): Promise<ImportResult> {
    const accountName = ACCOUNT_NAMES[parsed.source];
    const cardBills = parsed.txns.filter((t) => t.cardBillIssuer).length;
    if (opts.dryRun && !this.one("SELECT 1 FROM accounts WHERE name = ?", accountName)) {
      return { account: accountName, added: parsed.txns.length, updated: 0, duplicates: 0, cardBills, categoriesCreated: [], openingBalanceSet: !!parsed.openingBalance, errors: [] };
    }
    const work = () => {
      if (parsed.source === "max") this.renameLegacyCardAccount(parsed);
      if (parsed.source === "isracard") this.moveMaxOutOfIsracardAccount(parsed);
      const accountId = this.accountId(accountName);
      const created: string[] = [];
      const catFor = (name: string, group?: string): number | null => {
        if (opts.dryRun) return (this.one("SELECT id FROM categories WHERE name = ? AND is_income = 0", name)?.id as number | undefined) ?? null;
        const c = this.spendingCategory(name, group);
        if (c.created) created.push(name);
        return c.id;
      };
      if (parsed.kind === "bank" && !opts.dryRun) for (const n of [CARD_BILL_CATEGORY, ...Object.values(MOVEMENT_CATEGORIES)]) this.spendingCategory(n, MOVEMENT_GROUP);
      type In = { date: string; amount: number; importedId: string | null; payee: string; notes: string | null; category: number | null };
      const rows: In[] = parsed.txns.map((t) => ({
        date: t.date,
        amount: t.amount,
        importedId: t.importedId,
        payee: t.payee,
        notes: noteFor(t) ?? null,
        category: t.cardBillIssuer ? catFor(CARD_BILL_CATEGORY, MOVEMENT_GROUP) : t.movement ? catFor(MOVEMENT_CATEGORIES[t.movement], MOVEMENT_GROUP) : t.sourceCategory ? catFor(t.sourceCategory) : null,
      }));
      let openingBalanceSet = false;
      if (parsed.openingBalance) {
        const opening = this.one("SELECT id, date FROM transactions WHERE account_id = ? AND imported_id LIKE ?", accountId, `${OPENING_PREFIX}%`);
        const earliest = this.one("SELECT min(date) AS d FROM transactions WHERE account_id = ? AND (imported_id IS NULL OR imported_id NOT LIKE ?)", accountId, `${OPENING_PREFIX}%`)?.d as string | null | undefined;
        if (opening && String(opening.date) > parsed.openingBalance.date) {
          if (!opts.dryRun) this.run("UPDATE transactions SET date = ?, amount = ? WHERE id = ?", parsed.openingBalance.date, parsed.openingBalance.amount, Number(opening.id));
          openingBalanceSet = true;
        } else if (!opening && (!earliest || earliest > parsed.openingBalance.date)) {
          rows.push({ date: parsed.openingBalance.date, amount: parsed.openingBalance.amount, importedId: `${OPENING_PREFIX}${parsed.source}`, payee: OPENING_PAYEE, notes: "יתרה לפני השורה הראשונה בקובץ", category: opts.dryRun ? null : this.startingBalanceCategory() });
          openingBalanceSet = true;
        }
      }
      // Match against rows already stored: imported id first, then a nearby row with the same amount
      // (Actual's matching, src/vendor/actual/match.ts).
      let added = 0, updated = 0;
      const payeeOf = (name: string) => opts.dryRun ? ((this.one("SELECT id FROM payees WHERE lname = ? ORDER BY id LIMIT 1", title(name.trim()).toLowerCase())?.id as number | undefined) ?? null) : this.payeeId(name);
      const withPayee = rows.map((row) => ({ ...row, payeeId: payeeOf(row.payee) }));
      const matches = matchTransactions(
        withPayee,
        (row) => (this.one("SELECT id FROM transactions WHERE account_id = ? AND imported_id = ?", accountId, row.importedId)?.id as number | undefined) ?? null,
        (row, from, to) => this.all("SELECT id, date, imported_id, payee_id FROM transactions WHERE account_id = ? AND date >= ? AND date <= ? AND amount = ?", accountId, from, to, row.amount)
          .map((r) => ({ id: Number(r.id), date: String(r.date), importedId: (r.imported_id as string | null) ?? null, payeeId: (r.payee_id as number | null) ?? null })),
      );
      const plans = withPayee.map((row, i) => ({
        row,
        match: matches[i] == null ? undefined : this.one("SELECT id, payee_id, category_id, notes, imported_payee, imported_id FROM transactions WHERE id = ?", matches[i]),
        payeeId: row.payeeId,
      }));
      for (const p of plans) {
        const payeeId = p.payeeId;
        const category = this.ruleCategory(payeeId, p.row.amount) ?? p.row.category;
        // Actual keeps the file's own spelling as the imported payee; the payee itself is in title case.
        const importedPayee = p.row.payee.trim() || null;
        if (p.match) {
          const m = p.match;
          const next = {
            payee: (m.payee_id as number | null) ?? payeeId,
            category: (m.category_id as number | null) ?? category,
            notes: (m.notes as string | null) || p.row.notes || null,
            importedPayee: importedPayee ?? (m.imported_payee as string | null),
            importedId: p.row.importedId ?? (m.imported_id as string | null),
          };
          const changed = next.payee !== m.payee_id || next.category !== m.category_id || next.notes !== m.notes || next.importedPayee !== m.imported_payee || next.importedId !== m.imported_id;
          if (changed) {
            updated++;
            if (!opts.dryRun) this.run("UPDATE transactions SET payee_id = ?, category_id = ?, notes = ?, imported_payee = ?, imported_id = ? WHERE id = ?", next.payee, next.category, next.notes, next.importedPayee, next.importedId, Number(m.id));
          }
        } else {
          added++;
          if (!opts.dryRun) {
            this.run(
              "INSERT INTO transactions(account_id, date, amount, payee_id, imported_payee, imported_id, category_id, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
              accountId, p.row.date, p.row.amount, payeeId, importedPayee, p.row.importedId, category, p.row.notes,
            );
          }
        }
      }
      return { account: accountName, added, updated, duplicates: Math.max(0, rows.length - added - updated), cardBills, categoriesCreated: created, openingBalanceSet, errors: [] as string[] };
    };
    if (opts.dryRun) {
      // A preview runs the same steps inside a transaction that is rolled back.
      this.db.exec("BEGIN");
      try {
        return work();
      } finally {
        this.db.exec("ROLLBACK");
      }
    }
    return this.tx(work);
  }

  /** Max exports used to land in the Isracard detail account: rename it when a Max file meets its rows. */
  private renameLegacyCardAccount(parsed: ParsedStatement) {
    if (this.one("SELECT 1 FROM accounts WHERE name = ?", ACCOUNT_NAMES.max)) return;
    const legacy = this.one("SELECT id FROM accounts WHERE name = ?", ACCOUNT_NAMES.isracard);
    if (!legacy) return;
    const ids = new Set(parsed.txns.map((t) => t.importedId));
    const rows = this.all("SELECT imported_id FROM transactions WHERE account_id = ?", Number(legacy.id));
    if (rows.some((r) => r.imported_id && ids.has(String(r.imported_id)))) this.run("UPDATE accounts SET name = ? WHERE id = ?", ACCOUNT_NAMES.max, Number(legacy.id));
  }
  /** An earlier Max upload sitting in the Isracard detail account moves out before an Isracard file lands. */
  private moveMaxOutOfIsracardAccount(parsed: ParsedStatement) {
    if (this.one("SELECT 1 FROM accounts WHERE name = ?", ACCOUNT_NAMES.max)) return;
    const legacy = this.one("SELECT id FROM accounts WHERE name = ?", ACCOUNT_NAMES.isracard);
    if (!legacy || parsed.txns.some((t) => t.sourceCategory)) return;
    const rows = this.all("SELECT category_id, notes FROM transactions WHERE account_id = ?", Number(legacy.id));
    if (rows.length === 0) return;
    const incomingCards = new Set(parsed.txns.map((t) => t.card).filter(Boolean));
    const rowCards = new Set(rows.map((r) => /כרטיס (\d{4})/.exec(String(r.notes ?? ""))?.[1]).filter(Boolean));
    const categorized = rows.filter((r) => r.category_id != null).length / rows.length;
    const sharesCard = [...rowCards].some((c) => incomingCards.has(c));
    if (categorized >= 0.9 && rowCards.size > 0 && !sharesCard) this.run("UPDATE accounts SET name = ? WHERE id = ?", ACCOUNT_NAMES.max, Number(legacy.id));
  }

  // ---------- reads ----------
  async ledger(from: string, to: string): Promise<LedgerTxn[]> {
    const rows = this.all(
      `SELECT t.date, t.amount, a.name AS account, coalesce(p.name, t.imported_payee, '') AS payee, c.name AS category, c.is_income AS inc,
              t.transfer, t.imported_id, t.notes
         FROM transactions t JOIN accounts a ON a.id = t.account_id
         LEFT JOIN payees p ON p.id = t.payee_id LEFT JOIN categories c ON c.id = t.category_id
        WHERE a.closed = 0 AND t.date >= ? AND t.date <= ?
        ORDER BY a.id, t.date DESC, t.id DESC`,
      from, to,
    );
    return rows.map((r) => ({
      date: String(r.date),
      amount: Number(r.amount),
      account: String(r.account),
      payee: String(r.payee ?? ""),
      category: (r.category as string | null) ?? null,
      categoryIsIncome: !!r.inc,
      isTransfer: !!r.transfer,
      isOpening: String(r.imported_id ?? "").startsWith(OPENING_PREFIX),
      detailOnly: String(r.account).startsWith(DETAIL_PREFIX),
      ...(r.imported_id ? { importedId: String(r.imported_id) } : {}),
      ...(r.notes ? { notes: String(r.notes) } : {}),
    }));
  }

  async accounts() {
    return this.all("SELECT a.name, coalesce(sum(t.amount), 0) AS balance FROM accounts a LEFT JOIN transactions t ON t.account_id = a.id WHERE a.closed = 0 GROUP BY a.id ORDER BY a.id").map((r) => ({
      name: String(r.name),
      balance: Number(r.balance),
      cardDetail: String(r.name).startsWith(DETAIL_PREFIX),
    }));
  }

  async uncategorizedPayees(from: string, to: string, limit = 30, includeMoneyIn = false) {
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

  async categories() {
    const spending: string[] = [], income: string[] = [];
    // Internal ones (card bills, movements, opening balances) are never offered in a list.
    for (const c of this.all("SELECT name, is_income FROM categories WHERE hidden = 0")) {
      const n = String(c.name);
      if (MOVEMENT_NAMES.has(n) || n === CARD_BILL_CATEGORY || STARTING_BALANCE.test(n)) continue;
      (c.is_income ? income : spending).push(n);
    }
    return { spending: spending.sort((a, b) => a.localeCompare(b, "he")), income: income.sort((a, b) => a.localeCompare(b, "he")) };
  }

  /** Budget months: those recorded, and every month from the first data to a year ahead. */
  private budgetMonths(): string[] {
    const set = new Set(this.all("SELECT month FROM budget_months").map((r) => String(r.month)));
    const first = this.one("SELECT min(date) AS d FROM transactions")?.d as string | null | undefined;
    if (first) {
      const now = new Date();
      const last = `${now.getUTCFullYear() + 1}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
      for (let m = first.slice(0, 7); m <= last; ) {
        set.add(m);
        const [y, mo] = m.split("-").map(Number);
        m = mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, "0")}`;
      }
    }
    return [...set].sort();
  }

  async budgets(month: string): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    if (!this.budgetMonths().includes(month)) return out;
    for (const r of this.all("SELECT c.name, b.amount FROM budgets b JOIN categories c ON c.id = b.category_id WHERE b.month = ? AND c.is_income = 0 AND c.hidden = 0 AND b.amount > 0", month)) {
      out.set(String(r.name), Number(r.amount));
    }
    return out;
  }

  // ---------- writes ----------
  async setMonthlyBudgets(items: Array<{ category: string; amount: number }>, fromMonth: string, toMonth: string) {
    return this.tx(() => this.applyMonthlyBudgets(items, fromMonth, toMonth));
  }
  private applyMonthlyBudgets(items: Array<{ category: string; amount: number }>, fromMonth: string, toMonth: string) {
    const months = this.budgetMonths().filter((m) => m >= fromMonth && m <= toMonth);
    const found: Array<{ id: number; category: string; amount: number }> = [];
    const notFound: string[] = [];
    for (const it of items) {
      const c = this.one("SELECT id FROM categories WHERE name = ? AND is_income = 0", it.category);
      if (c) found.push({ id: Number(c.id), category: it.category, amount: it.amount });
      else notFound.push(it.category);
    }
    for (const m of months) {
      this.run("INSERT OR IGNORE INTO budget_months(month) VALUES (?)", m);
      for (const f of found) this.run("INSERT INTO budgets(month, category_id, amount) VALUES (?, ?, ?) ON CONFLICT(month, category_id) DO UPDATE SET amount = excluded.amount", m, f.id, f.amount);
    }
    return { months: months.length ? { from: months[0], to: months[months.length - 1], count: months.length } : null, categories: found.map((f) => ({ category: f.category, amount: f.amount })), notFound };
  }

  async setPayeeCategory(payeeName: string, categoryName: string, income?: boolean, opts: { ruleOnly?: boolean } = {}): Promise<PayeeCategoryResult> {
    return this.tx(() => this.applyPayeeCategory(payeeName, categoryName, income, opts.ruleOnly));
  }
  async setPayeeCategories(items: Array<{ payee: string; category: string; income?: boolean }>) {
    const results: Array<PayeeCategoryResult | { payee: string; error: string }> = [];
    for (const it of items) {
      try {
        results.push(this.tx(() => this.applyPayeeCategory(it.payee, it.category, it.income)));
      } catch (e) {
        results.push({ payee: it.payee, error: (e as Error).message });
      }
    }
    return results;
  }
  async payeeRules() {
    return this.all("SELECT p.name AS payee, r.amount AS amount, c.name AS category FROM rules r JOIN payees p ON p.id = r.payee_id JOIN categories c ON c.id = r.category_id ORDER BY p.name, r.amount")
      .map((r) => ({ payee: String(r.payee), amount: r.amount == null ? null : Number(r.amount), category: String(r.category) }));
  }
  async removePayeeRules(payees: string[]) {
    return this.tx(() => {
      const removed: Array<{ payee: string; amount: number | null; category: string }> = [];
      const notFound: string[] = [];
      for (const name of payees) {
        const ids = this.payeesNamed(name);
        const rules = ids.length ? this.all(`SELECT r.id, p.name AS payee, r.amount, c.name AS category FROM rules r JOIN payees p ON p.id = r.payee_id JOIN categories c ON c.id = r.category_id WHERE r.payee_id IN (${ids.map(() => "?").join(",")})`, ...ids) : [];
        if (!rules.length) { notFound.push(name); continue; }
        for (const r of rules) {
          this.run("DELETE FROM rules WHERE id = ?", Number(r.id));
          removed.push({ payee: String(r.payee), amount: r.amount == null ? null : Number(r.amount), category: String(r.category) });
        }
      }
      return { removed, notFound };
    });
  }
  async restorePayeeRules(rules: Array<{ payee: string; amount: number | null; category: string }>) {
    return this.tx(() => {
      let restored = 0;
      const notFound: string[] = [];
      for (const r of rules) {
        const ids = this.payeesNamed(r.payee);
        const cat = this.one("SELECT id FROM categories WHERE name = ? ORDER BY is_income LIMIT 1", r.category);
        if (!ids.length || !cat) { notFound.push(r.payee); continue; }
        for (const p of ids) {
          const has = r.amount == null
            ? this.one("SELECT 1 FROM rules WHERE payee_id = ? AND amount IS NULL AND category_id = ?", p, Number(cat.id))
            : this.one("SELECT 1 FROM rules WHERE payee_id = ? AND amount = ? AND category_id = ?", p, r.amount, Number(cat.id));
          if (has) continue;
          this.run("INSERT INTO rules(payee_id, amount, category_id) VALUES (?, ?, ?)", p, r.amount, Number(cat.id));
          restored++;
        }
      }
      return { restored, notFound };
    });
  }
  private payeesNamed(payeeName: string): number[] {
    const exact = this.all("SELECT id FROM payees WHERE name = ?", payeeName);
    if (exact.length) return exact.map((r) => Number(r.id));
    return this.all("SELECT id, name FROM payees").filter((p) => key(String(p.name)) === key(payeeName)).map((r) => Number(r.id));
  }
  private applyPayeeCategory(payeeName: string, categoryName: string, income?: boolean, ruleOnly = false): PayeeCategoryResult {
    const ids = this.payeesNamed(payeeName);
    if (!ids.length) throw new Error(`No payee named "${payeeName}"`);
    const mine = this.all(`SELECT id, category_id, amount FROM transactions WHERE transfer = 0 AND payee_id IN (${ids.map(() => "?").join(",")})`, ...ids);
    const asIncome = MOVEMENT_NAMES.has(categoryName) ? false : (income ?? (mine.length > 0 && mine.every((t) => Number(t.amount) > 0)));
    const categoryId = asIncome ? this.incomeCategory(categoryName) : this.spendingCategory(categoryName).id;
    let updated = 0;
    for (const t of ruleOnly ? [] : mine) {
      if (t.category_id !== categoryId) {
        this.run("UPDATE transactions SET category_id = ? WHERE id = ?", categoryId, Number(t.id));
        updated++;
      }
    }
    let rule: PayeeCategoryResult["rule"] = "kept";
    for (const p of ids) {
      const r = this.one("SELECT id, category_id FROM rules WHERE payee_id = ? AND amount IS NULL ORDER BY id LIMIT 1", p);
      if (!r) {
        this.run("INSERT INTO rules(payee_id, amount, category_id) VALUES (?, NULL, ?)", p, categoryId);
        rule = "created";
      } else if (Number(r.category_id) !== categoryId) {
        this.run("UPDATE rules SET category_id = ? WHERE id = ?", categoryId, Number(r.id));
        if (rule === "kept") rule = "updated";
      }
    }
    return { payee: payeeName, category: categoryName, income: asIncome, updated, rule };
  }
  async mergeCategories(sources: string[], target: string, opts: { group?: string } = {}) {
    return this.tx(() => {
      const byName = (n: string) => this.all("SELECT id, name, is_income, grp FROM categories WHERE name = ?", n);
      let tgt = byName(target).sort((a, b) => Number(a.is_income) - Number(b.is_income))[0];
      let renamed: string | null = null;
      const src = sources.filter((s) => s !== target).flatMap(byName);
      if (!tgt) {
        const allIncome = src.length > 0 && src.every((c) => Number(c.is_income) === 1);
        const first = src.find((c) => Number(c.is_income) === (allIncome ? 1 : 0));
        if (first && !opts.group) {
          this.run("UPDATE categories SET name = ? WHERE id = ?", target, Number(first.id));
          renamed = String(first.name);
          tgt = { ...first, name: target };
        } else {
          const grp = opts.group ?? (src.find((c) => !Number(c.is_income))?.grp as string | undefined) ?? IMPORTED_GROUP;
          const id = this.run("INSERT INTO categories(name, is_income, grp) VALUES (?, ?, ?)", target, allIncome ? 1 : 0, grp);
          tgt = { id, name: target, is_income: allIncome ? 1 : 0, grp };
        }
      }
      const tid = Number(tgt.id);
      // A target that was there but hidden is shown again (a renamed source keeps its own setting).
      if (!renamed && !MOVEMENT_NAMES.has(target)) this.run("UPDATE categories SET hidden = 0 WHERE id = ?", tid);
      let moved = 0;
      const removed: string[] = [];
      for (const c of src) {
        const id = Number(c.id);
        if (id === tid) continue;
        moved += Number(this.one("SELECT count(*) AS n FROM transactions WHERE category_id = ?", id)?.n ?? 0);
        this.run("UPDATE transactions SET category_id = ? WHERE category_id = ?", tid, id);
        this.run("UPDATE rules SET category_id = ? WHERE category_id = ?", tid, id);
        // As Actual does: a spending source's budget is added to a spending target's, month by month.
        if (!Number(c.is_income) && !Number(tgt.is_income)) {
          this.run("INSERT INTO budgets(month, category_id, amount) SELECT month, ?, amount FROM budgets WHERE category_id = ? AND true ON CONFLICT(month, category_id) DO UPDATE SET amount = amount + excluded.amount", tid, id);
        }
        this.run("DELETE FROM budgets WHERE category_id = ?", id);
        this.run("DELETE FROM categories WHERE id = ?", id);
        removed.push(`${c.name}${Number(c.is_income) ? " (income)" : ""}`);
      }
      // Rules that now say the same thing twice.
      this.run("DELETE FROM rules WHERE id NOT IN (SELECT min(id) FROM rules GROUP BY payee_id, coalesce(amount, 'x'), category_id)");
      return { target, moved, removed, renamed };
    });
  }
  async moveRows(rows: Array<{ account: string; importedId: string }>, target: string, opts: { income?: boolean; group?: string } = {}) {
    return this.tx(() => {
      const t = opts.income === undefined
        ? this.one("SELECT id FROM categories WHERE name = ? ORDER BY is_income LIMIT 1", target)
        : this.one("SELECT id FROM categories WHERE name = ? AND is_income = ?", target, opts.income ? 1 : 0);
      const tid = t ? Number(t.id) : opts.income ? this.incomeCategory(target) : this.spendingCategory(target, opts.group).id;
      this.run("UPDATE categories SET hidden = 0 WHERE id = ?", tid);
      let n = 0;
      for (const r of rows) {
        n += Number((this.db.prepare("UPDATE transactions SET category_id = ? WHERE imported_id = ? AND account_id = (SELECT id FROM accounts WHERE name = ?) AND coalesce(category_id, -1) <> ?").run(tid, r.importedId, r.account, tid) as { changes: number | bigint }).changes);
      }
      return n;
    });
  }
  async retireCategory(name: string): Promise<"removed" | "hidden" | "missing"> {
    return this.tx(() => {
      const cs = this.all("SELECT id FROM categories WHERE name = ?", name);
      if (!cs.length) return "missing";
      let out: "removed" | "hidden" = "removed";
      for (const c of cs) {
        const id = Number(c.id);
        const used = Number(this.one("SELECT count(*) AS n FROM transactions WHERE category_id = ?", id)?.n ?? 0) + Number(this.one("SELECT count(*) AS n FROM rules WHERE category_id = ?", id)?.n ?? 0);
        if (used || STARTING_BALANCE.test(name)) {
          this.run("UPDATE categories SET hidden = 1 WHERE id = ?", id);
          out = "hidden";
        } else {
          this.run("DELETE FROM budgets WHERE category_id = ?", id);
          this.run("DELETE FROM categories WHERE id = ?", id);
        }
      }
      return out;
    });
  }
  private applyAmountCategory(payeeName: string, amount: number, categoryName: string): number {
    const ids = this.all("SELECT id FROM payees WHERE name = ?", payeeName).map((r) => Number(r.id));
    if (!ids.length) throw new Error(`No payee named "${payeeName}"`);
    const categoryId = this.spendingCategory(categoryName).id;
    let updated = 0;
    for (const t of this.all(`SELECT id, category_id FROM transactions WHERE transfer = 0 AND amount = ? AND payee_id IN (${ids.map(() => "?").join(",")})`, amount, ...ids)) {
      if (t.category_id !== categoryId) {
        this.run("UPDATE transactions SET category_id = ? WHERE id = ?", categoryId, Number(t.id));
        updated++;
      }
    }
    for (const p of ids) {
      if (!this.one("SELECT 1 FROM rules WHERE payee_id = ? AND amount = ? AND category_id = ?", p, amount, categoryId)) this.run("INSERT INTO rules(payee_id, amount, category_id) VALUES (?, ?, ?)", p, amount, categoryId);
    }
    return updated;
  }

  async addTransactions(accountName: string, txns: Array<{ date: string; amount: number; payee: string; category?: string; notes?: string }>) {
    if (accountName.startsWith(DETAIL_PREFIX) || Object.values(ACCOUNT_NAMES).includes(accountName)) {
      throw new Error(`"${accountName}" is a statement account; hand-entered rows go in an account of their own`);
    }
    return this.tx(() => {
      const accountId = this.accountId(accountName);
      const seen = new Map<string, number>();
      let added = 0;
      for (const t of txns) {
        let category: number | null = null;
        if (t.category) category = t.amount > 0 && !MOVEMENT_NAMES.has(t.category) ? this.incomeCategory(t.category) : this.spendingCategory(t.category).id;
        const base = [accountName, t.date, t.amount, t.payee, t.notes ?? ""].join("|");
        const n = (seen.get(base) ?? 0) + 1;
        seen.set(base, n);
        const importedId = `manual:${createHash("sha256").update(`${base}|${n}`).digest("hex").slice(0, 24)}`;
        if (this.one("SELECT 1 FROM transactions WHERE account_id = ? AND imported_id = ?", accountId, importedId)) continue;
        const payeeId = this.payeeId(t.payee);
        this.run(
          "INSERT INTO transactions(account_id, date, amount, payee_id, imported_payee, imported_id, category_id, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          accountId, t.date, t.amount, payeeId, t.payee.trim() || null, importedId, category ?? this.ruleCategory(payeeId, t.amount), t.notes ?? null,
        );
        added++;
      }
      return { account: accountName, added, alreadyThere: txns.length - added, errors: [] as unknown[] };
    });
  }

  async addMissedCardLines(rows: Array<{ date: string; amount: number; payee: string; notes?: string; importedId: string }>) {
    return this.tx(() => {
      let added = 0, skipped = 0;
      const where = new Map<string, number>();
      const have = new Set<string>();
      for (const r of this.all("SELECT t.imported_id, t.account_id FROM transactions t JOIN accounts a ON a.id = t.account_id WHERE a.name LIKE ? AND t.imported_id IS NOT NULL", `${DETAIL_PREFIX}%`)) {
        where.set(String(r.imported_id), Number(r.account_id));
        have.add(String(r.imported_id));
      }
      for (const r of rows) {
        const account = where.get(r.importedId.split("~")[0]);
        if (account == null || have.has(r.importedId)) {
          skipped++;
          continue;
        }
        const payeeId = this.payeeId(r.payee);
        this.run(
          "INSERT INTO transactions(account_id, date, amount, payee_id, imported_payee, imported_id, category_id, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          account, r.date, r.amount, payeeId, r.payee.trim() || null, r.importedId, this.ruleCategory(payeeId, r.amount), r.notes ?? null,
        );
        have.add(r.importedId);
        added++;
      }
      return { added, skipped };
    });
  }

  async categorizeTransactions(items: Array<{ date: string; amount: number; payee: string; category: string; notes?: string }>) {
    return this.tx(() => {
      const pool = this.all("SELECT t.id, t.date, t.amount, coalesce(p.name, '') AS payee, t.notes FROM transactions t LEFT JOIN payees p ON p.id = t.payee_id WHERE t.transfer = 0").map((t) => ({
        id: Number(t.id), date: String(t.date), amount: Number(t.amount), payee: key(String(t.payee)), notes: (t.notes as string | null) ?? null,
      }));
      const used = new Set<number>();
      const days = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;
      const results: object[] = [];
      for (const it of items) {
        const want = key(it.payee);
        const match = pool
          .filter((t) => !used.has(t.id) && t.amount === it.amount && days(t.date, it.date) <= 3 && (t.payee.includes(want) || want.includes(t.payee)))
          .sort((x, y) => days(x.date, it.date) - days(y.date, it.date))[0];
        if (!match) {
          results.push({ ...it, error: "no matching transaction" });
          continue;
        }
        used.add(match.id);
        const categoryId = it.amount > 0 && !MOVEMENT_NAMES.has(it.category) ? this.incomeCategory(it.category) : this.spendingCategory(it.category).id;
        const notes = it.notes && !(match.notes ?? "").includes(it.notes) ? [match.notes, it.notes].filter(Boolean).join(" · ") : null;
        if (notes) this.run("UPDATE transactions SET category_id = ?, notes = ? WHERE id = ?", categoryId, notes, match.id);
        else this.run("UPDATE transactions SET category_id = ? WHERE id = ?", categoryId, match.id);
        results.push({ date: match.date, amount: it.amount, payee: it.payee, category: it.category, updated: true });
      }
      return results;
    });
  }

  /** A consistent copy of the file (for the daily backup), written next to it or where asked. */
  backupTo(path: string) {
    mkdirSync(dirname(path), { recursive: true });
    this.db.exec(`VACUUM INTO '${path.replace(/'/g, "''")}'`);
  }
}
