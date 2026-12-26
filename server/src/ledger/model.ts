import type { NormalizedTxn } from "../parse/statement.js";

// The ledger's shared shapes and names: what a transaction looks like to the rest of the server, and
// the fixed category and account names the importer and the views agree on.

/** Plain transaction shape the dashboard math works on (agorot, YYYY-MM-DD). */
export interface LedgerTxn {
  date: string;
  amount: number;
  account: string;
  payee: string;
  category: string | null;
  /** True when the category is an income category (salary, rent). */
  categoryIsIncome: boolean;
  isTransfer: boolean;
  isOpening: boolean;
  /** Card statement detail kept beside the bank's card bills: shows where card money went, never counted twice. */
  detailOnly: boolean;
  /** The id the row was imported with, when it came from a file (stable across re-imports). */
  importedId?: string;
  /** For card detail: the date of the bank bill that pays this line, when known (else the line's own date). */
  chargeDate?: string;
  /** The row's notes: foreign amount, installment, card number's last digits. */
  notes?: string;
  /** A key that names the row in either ledger (account and imported id), for edits from the table. */
  key?: string;
  /** Set when someone edited the row: the values the file gave, for the fields that were changed. */
  original?: { payee?: string; category?: string | null; amount?: number; date?: string; notes?: string | null };
}

export interface ImportResult {
  account: string;
  added: number;
  updated: number;
  /** Rows that were already in the budget (overlapping uploads). */
  duplicates: number;
  cardBills: number;
  categoriesCreated: string[];
  openingBalanceSet: boolean;
  errors: string[];
}

export const OPENING_PREFIX = "opening:";
export const OPENING_PAYEE = "יתרת פתיחה";
export const IMPORTED_GROUP = "מיובא מקבצים";
export const MOVEMENT_GROUP = "העברות (לא הוצאה)";
export const CARD_BILL_CATEGORY = "תשלום כרטיס אשראי";
/** Accounts named with this prefix hold card statement detail: where card money went, never counted twice. */
export const DETAIL_PREFIX = "פירוט ";
export const MOVEMENT_CATEGORIES: Record<string, string> = {
  // Money put into investments and shekels changed to foreign currency: shown apart, never spending or income.
  investment: "השקעות",
  fx: "המרות למט\"ח",
  // Money moved between the household's own accounts: neither income nor spending.
  own: "העברה בין חשבונות",
  // A loan paid out to the household: money in, but not income (repayments are spending).
  loan: "הלוואה שהתקבלה",
};
/** Older names of those two, still read as the same thing. */
export const LEGACY_MOVEMENTS: Record<string, string> = { "העברה להשקעות": MOVEMENT_CATEGORIES.investment, "המרת מט\"ח": MOVEMENT_CATEGORIES.fx };
export const MOVEMENT_NAMES = new Set([...Object.values(MOVEMENT_CATEGORIES), ...Object.keys(LEGACY_MOVEMENTS)]);

export const ACCOUNT_NAMES: Record<string, string> = {
  leumi: "לאומי עו\"ש",
  // Card statements go to detail accounts: the bank's card bill is the money that left.
  isracard: `${DETAIL_PREFIX}ישראכרט`,
  cal: "כאל",
  max: `${DETAIL_PREFIX}מקס`,
  diners: "דיינרס",
  other: "כרטיס אשראי אחר",
};

export interface PayeeCategoryResult {
  payee: string;
  category: string;
  income: boolean;
  updated: number;
  rule: "created" | "updated" | "kept";
}

export function noteFor(t: NormalizedTxn): string | undefined {
  const parts = [t.notes, t.card ? `כרטיס ${t.card}` : undefined].filter(Boolean);
  return parts.length ? parts.join(" · ") : undefined;
}
