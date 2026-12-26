import type { ImportResult, LedgerTxn, PayeeCategoryResult } from "./model.js";
import type { ParsedStatement } from "../parse/statement.js";

/**
 * Where transactions, categories, payee rules and budgets are kept: the server's own SQLite file
 * (OwnLedger), with the table's hand edits on top (EditedLedger). The service talks only to this.
 */
export interface Ledger {
  readonly kind: "own";
  warmUp(): Promise<void>;
  close(): Promise<void>;
  importStatement(parsed: ParsedStatement, opts?: { dryRun?: boolean }): Promise<ImportResult>;
  ledger(from: string, to: string): Promise<LedgerTxn[]>;
  addMissedCardLines(rows: Array<{ date: string; amount: number; payee: string; notes?: string; importedId: string }>): Promise<{ added: number; skipped: number }>;
  accounts(): Promise<Array<{ name: string; balance: number; cardDetail: boolean }>>;
  uncategorizedPayees(from: string, to: string, limit?: number, includeMoneyIn?: boolean): Promise<Array<{ payee: string; account: string; total: number; count: number; moneyIn: number }>>;
  /** Moves the payee's rows to the category and sets its rule; with ruleOnly, sets only the rule (for rows imported later). */
  setPayeeCategory(payeeName: string, categoryName: string, income?: boolean, opts?: { ruleOnly?: boolean }): Promise<PayeeCategoryResult>;
  setPayeeCategories(items: Array<{ payee: string; category: string; income?: boolean }>): Promise<Array<PayeeCategoryResult | { payee: string; error: string }>>;
  /** Payee rules: the category a later import of that payee (and amount, when set) gets. */
  payeeRules(): Promise<Array<{ payee: string; amount: number | null; category: string }>>;
  removePayeeRules(payees: string[]): Promise<{ removed: Array<{ payee: string; amount: number | null; category: string }>; notFound: string[] }>;
  /** Puts back rules exactly as removePayeeRules listed them. */
  restorePayeeRules(rules: Array<{ payee: string; amount: number | null; category: string }>): Promise<{ restored: number; notFound: string[] }>;
  setMonthlyBudgets(items: Array<{ category: string; amount: number }>, fromMonth: string, toMonth: string): Promise<{ months: { from: string; to: string; count: number } | null; categories: Array<{ category: string; amount: number }>; notFound: string[] }>;
  categories(): Promise<{ spending: string[]; income: string[] }>;
  budgets(month: string): Promise<Map<string, number>>;
  addTransactions(accountName: string, txns: Array<{ date: string; amount: number; payee: string; category?: string; notes?: string }>): Promise<{ account: string; added: number; alreadyThere: number; errors: unknown[] }>;
  /**
   * Moves every row and rule of each source category into the target (budgets are added, spending into
   * spending), nothing else,
   * then removes the source. The target is the first source
   * renamed when it doesn't exist yet. Same-named income and spending categories are both taken.
   */
  mergeCategories(sources: string[], target: string, opts?: { group?: string }): Promise<{ target: string; moved: number; removed: string[]; renamed: string | null }>;
  /** Puts the named rows (by account and imported id) in a category; returns how many moved. */
  moveRows(rows: Array<{ account: string; importedId: string }>, target: string, opts?: { income?: boolean; group?: string }): Promise<number>;
  /** Removes an empty category, or hides one that still has rows (it keeps them, out of the lists). */
  retireCategory(name: string): Promise<"removed" | "hidden" | "missing">;
  categorizeTransactions(items: Array<{ date: string; amount: number; payee: string; category: string; notes?: string }>): Promise<object[]>;
}
