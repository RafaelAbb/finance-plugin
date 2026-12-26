import { createHash } from "node:crypto";
import { parseAmount } from "../vendor/penny/csv.js";
import { parseIsraeliDate } from "./dates.js";
import { readTable } from "./table.js";
import { cardBillIssuer, type CardIssuer } from "./transfers.js";

export type StatementSource = "leumi" | "isracard" | "max";
export type StatementKind = "bank" | "card";

export interface NormalizedTxn {
  /** YYYY-MM-DD, the transaction (purchase) date. */
  date: string;
  /** Integer agorot. Negative = money out. */
  amount: number;
  payee: string;
  notes?: string;
  /** Bank reference ("אסמכתא") when the file has one. */
  reference?: string;
  /** Running balance after this line, integer agorot (bank files only). */
  balance?: number;
  /** Category text the institution gave the line, if any. */
  sourceCategory?: string;
  /** Last 4 digits of the card, when the file says which card. */
  card?: string;
  /**
   * YYYY-MM-DD the card company charges this line to the bank account (the bill it belongs to), when
   * the file says so. Not part of the id: a line keeps its id whichever bill lists it.
   */
  chargeDate?: string;
  /** Set on a bank line that pays a credit card bill. */
  cardBillIssuer?: CardIssuer;
  /** Money moved, not spent or earned: buying securities, converting to foreign currency. */
  movement?: "investment" | "fx";
  /** Stable id for de-duplication across overlapping uploads. */
  importedId: string;
}

export interface ParsedStatement {
  source: StatementSource;
  kind: StatementKind;
  txns: NormalizedTxn[];
  skippedRows: number;
  warnings: string[];
  dateFrom?: string;
  dateTo?: string;
  /** Balance before the earliest line (agorot), when the file has a balance column. */
  openingBalance?: { date: string; amount: number };
}

type Field =
  | "date"
  | "processedDate"
  | "description"
  | "amount"
  | "originalAmount"
  | "originalCurrency"
  | "chargeCurrency"
  | "cardDigits"
  | "debit"
  | "credit"
  | "balance"
  | "identifier"
  | "memo"
  | "categoryRaw"
  | "installmentNumber"
  | "installmentTotal";

type ColumnWords = Partial<Record<Field, readonly string[]>>;

// Column words adapted from Penny's import presets (MIT, src/lib/import/presets.ts).
// Added: "ענף" (sector) as a card category column.
const CARD_COLUMNS: ColumnWords = {
  date: ["תאריך עסקה", "תאריך רכישה", "תאריך"],
  processedDate: ["תאריך חיוב", "תאריך ערך"],
  description: ["שם בית העסק", "בית עסק", "תיאור"],
  amount: ["סכום חיוב", "סכום"],
  originalAmount: ["סכום עסקה", "סכום מקורי"],
  originalCurrency: ["מטבע עסקה מקורי", "מטבע עסקה", "מטבע מקור"],
  chargeCurrency: ["מטבע חיוב"],
  cardDigits: ["4 ספרות אחרונות של כרטיס האשראי", "ספרות אחרונות", "מספר כרטיס"],
  installmentNumber: ["תשלום נוכחי"],
  installmentTotal: ["מס' תשלומים", "מספר תשלומים"],
  memo: ["הערות", "הערה", "פירוט נוסף"],
  identifier: ["אסמכתא", "מספר אסמכתא", "מספר שובר"],
  categoryRaw: ["קטגוריה", "סיווג", "ענף"],
};

const BANK_COLUMNS: ColumnWords = {
  date: ["תאריך", "תאריך תנועה", "תאריך פעולה"],
  processedDate: ["תאריך ערך", "תאריך חיוב"],
  description: ["תיאור", "תאור", "פרטים", "תיאור התנועה", "סוג תנועה"],
  amount: ["סכום", "סכום התנועה"],
  debit: ["חובה", "חיוב", "בחובה"],
  credit: ["זכות", "זיכוי", "בזכות"],
  memo: ["הערה", "הערות", "פירוט נוסף"],
  balance: ["יתרה", "יתרת חשבון", "יתרה בש\"ח", "יתרה מצטברת"],
  identifier: ["אסמכתא", "מספר אסמכתא"],
  categoryRaw: ["קטגוריה", "סיווג"],
};

const CARD_HINTS = ["שם בית העסק", "סכום חיוב", "סכום עסקה", "מס' תשלומים", "תאריך חיוב", "תאריך רכישה"];
const BANK_HINTS = ["יתרה", "חובה", "זכות", "אסמכתא", "תאריך ערך"];

const norm = (value: string) =>
  value
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/[\s"'׳״:*()₪%]+/g, " ")
    .trim()
    .toLowerCase();

const matchesHeader = (cell: string, key: string): boolean =>
  cell === key ||
  (key.length <= 3 ? cell.split(" ").includes(key) : cell.length <= 40 && cell.includes(key));

function hintScore(row: string[], hints: string[]): number {
  const cells = row.map(norm);
  return hints.filter((h) => cells.some((c) => matchesHeader(c, norm(h)))).length;
}

/** A header row names a date column plus at least one other known column. */
function isHeaderRow(row: string[]): boolean {
  const cells = row.map(norm).filter(Boolean);
  if (!cells.some((c) => c.includes("תאריך") || c === "date")) return false;
  return hintScore(row, [...CARD_HINTS, ...BANK_HINTS, "תיאור", "סכום"]) >= 2;
}

function mapColumns(words: ColumnWords, header: string[]): Partial<Record<Field, number>> {
  const map: Partial<Record<Field, number>> = {};
  const used = new Set<number>();
  const cols = header.map(norm);
  for (const [field, list] of Object.entries(words) as [Field, readonly string[]][]) {
    let found = -1;
    for (const word of list) {
      const key = norm(word);
      found = cols.findIndex((c, i) => !used.has(i) && c === key);
      if (found >= 0) break;
    }
    if (found < 0) {
      for (const word of list) {
        const key = norm(word);
        found = cols.findIndex((c, i) => !used.has(i) && matchesHeader(c, key));
        if (found >= 0) break;
      }
    }
    if (found >= 0) {
      map[field] = found;
      used.add(found);
    }
  }
  return map;
}

const toAgorot = (n: number) => Math.round(n * 100);
const ILS = /₪|ש"ח|ש״ח|\bils\b|\bnis\b/i;

/** Bank lines that move money to investments or foreign currency rather than spend it. */
function movementOf(payee: string): "investment" | "fx" | undefined {
  if (/(קני[תה]|מכיר[תה])\s*ני"?ע/.test(payee)) return "investment";
  if (/המרת.*מט"?ח/.test(payee)) return "fx";
  return undefined;
}
const cell = (row: string[], i: number | undefined) => (i == null ? "" : (row[i] ?? "").trim());

/** "כרטיס ... 1234" in a title line above the table. */
function cardDigits(row: string[]): string | undefined {
  const text = row.join(" ");
  if (!/כרטיס|card/i.test(text)) return undefined;
  // A standalone group of 4 digits; dates ("12/2026", "01.12.2026") and longer numbers don't count.
  const groups = [...text.matchAll(/(?<!\d)(?<!\d[/.\-])(\d{4})(?![\d/.\-]\d|\d)/g)].map((m) => m[1]);
  return groups.at(-1);
}

function detectSource(table: string[][], hint?: StatementSource | "auto"): StatementSource | null {
  if (hint && hint !== "auto") return hint;
  let card = 0;
  let bank = 0;
  for (const row of table.slice(0, 60)) {
    if (!isHeaderRow(row)) continue;
    card = Math.max(card, hintScore(row, CARD_HINTS));
    bank = Math.max(bank, hintScore(row, BANK_HINTS));
  }
  if (card === 0 && bank === 0) return null;
  if (card <= bank) return "leumi";
  return table.slice(0, 60).some((row) => hintScore(row, MAX_HINTS) >= 2) ? "max" : "isracard";
}

/** Columns found in Max's "transaction-details" export and not in Isracard's. */
const MAX_HINTS = ["4 ספרות אחרונות של כרטיס האשראי", "מפתח דיסקונט", "מועדון הנחות", "אופן ביצוע ההעסקה"];

/**
 * Card statement ids share one namespace ("isracard", from before Max exports were told apart), so a
 * file uploaded before and after that change gets the same ids and is not imported twice.
 */
const idNamespace = (source: StatementSource) => (source === "leumi" ? "leumi" : "isracard");

function makeIds(txns: Omit<NormalizedTxn, "importedId">[], statementSource: StatementSource): NormalizedTxn[] {
  const seen = new Map<string, number>();
  const source = idNamespace(statementSource);
  return txns.map((t) => {
    const base = [source, t.card ?? "", t.date, t.amount, t.payee, t.reference ?? ""].join("|");
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    const importedId = `${source}:${createHash("sha256").update(`${base}|${n}`).digest("hex").slice(0, 24)}`;
    return { ...t, importedId };
  });
}

const HEBREW_MONTHS = ["ינואר", "פברואר", "מרץ", "אפריל", "מאי", "יוני", "יולי", "אוגוסט", "ספטמבר", "אוקטובר", "נובמבר", "דצמבר"];

/** The bill date in a card statement's title block ("לחיוב ב-02.12" with "דצמבר 2026"), if any. */
export function statementChargeDate(table: string[][]): string | undefined {
  let dm: [number, number] | null = null;
  let my: [number, number] | null = null;
  for (const row of table.slice(0, 15)) {
    const text = row.join(" ");
    const c = /לחיוב\s*ב-?\s*(\d{1,2})[./](\d{1,2})/.exec(text);
    if (c && !dm) dm = [Number(c[1]), Number(c[2])];
    const m = new RegExp(`(${HEBREW_MONTHS.join("|")})\\s+(20\\d{2})`).exec(text);
    if (m && !my) my = [HEBREW_MONTHS.indexOf(m[1]) + 1, Number(m[2])];
  }
  if (!dm || !my) return undefined;
  const [day, month] = dm;
  let year = my[1];
  if (month === 12 && my[0] === 1) year--;
  else if (month === 1 && my[0] === 12) year++;
  if (day < 1 || day > 31 || month < 1 || month > 12) return undefined;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Years of one account fit well inside this; each row costs work, so a file with more is refused. */
export const MAX_STATEMENT_ROWS = 20_000;

/** Rows of a Leumi or Isracard export → normalized transactions. Pure apart from reading bytes. */
export function parseStatementTable(
  table: string[][],
  sourceHint?: StatementSource | "auto",
): ParsedStatement {
  if (table.length > MAX_STATEMENT_ROWS) {
    throw new Error(`This file has more than ${MAX_STATEMENT_ROWS.toLocaleString("en-US")} rows. Export a shorter period and upload it in parts.`);
  }
  const source = detectSource(table, sourceHint);
  if (!source) {
    throw new Error(
      "Could not find a transactions table in this file (no header row with a date and amount column).",
    );
  }
  const kind: StatementKind = source === "leumi" ? "bank" : "card";
  const words = kind === "card" ? CARD_COLUMNS : BANK_COLUMNS;
  const warnings: string[] = [];
  const out: Omit<NormalizedTxn, "importedId">[] = [];
  let map: Partial<Record<Field, number>> | null = null;
  let card: string | undefined;
  let skipped = 0;
  let sawForeignWithoutIls = 0;
  let foreignWallet = 0;
  // Isracard statements: "לחיוב ב-02.12" in the title block and the statement month ("דצמבר 2026");
  // lines in the "עסקאות למועד חיוב" section belong to that bill. Other sections (future charges,
  // off-cycle or immediate debits) are charged on other dates, which the file doesn't give.
  const statementCharge = kind === "card" ? statementChargeDate(table) : undefined;
  let section: "bill" | "other" | null = null;

  for (const row of table) {
    const joined = row.join(" ").trim();
    if (/עסקאות למועד חיוב/.test(joined)) section = "bill";
    else if (/עסקאות (בחיוב|שטרם)/.test(joined)) section = "other";
    if (isHeaderRow(row)) {
      map = mapColumns(words, row);
      if (map.date == null || map.description == null) map = null;
      continue;
    }
    if (!map) {
      card = cardDigits(row) ?? card;
      continue;
    }
    const date = parseIsraeliDate(cell(row, map.date));
    if (!date) {
      // Section titles ("עסקאות בחו\"ל"), totals ("סה\"כ") and card titles between tables.
      card = cardDigits(row) ?? card;
      if (row.some((c) => c.trim())) skipped++;
      continue;
    }
    const payee = cell(row, map.description).replace(/\s+/g, " ");
    let amount: number | null = null;
    if (kind === "bank") {
      if (map.debit != null || map.credit != null) {
        const debit = parseAmount(cell(row, map.debit)) ?? 0;
        const credit = parseAmount(cell(row, map.credit)) ?? 0;
        amount = debit === 0 && credit === 0 ? null : credit - Math.abs(debit);
      } else {
        amount = parseAmount(cell(row, map.amount));
      }
    } else {
      // Card files list a charge as a positive number; a refund is negative.
      const chargeCurrency = cell(row, map.chargeCurrency);
      if (chargeCurrency && !ILS.test(chargeCurrency)) {
        // Charged in dollars or euros from the card's foreign-currency wallet. The shekel cost of
        // filling the wallet is its own line ("רכישת מט\"ח"), so these rows would count twice.
        foreignWallet++;
        continue;
      }
      let charge = parseAmount(cell(row, map.amount));
      if (charge == null) {
        const currency = cell(row, map.originalCurrency);
        const original = parseAmount(cell(row, map.originalAmount));
        if (original != null && (!currency || ILS.test(currency))) charge = original;
        else if (original != null) sawForeignWithoutIls++;
      }
      amount = charge == null ? null : -charge;
    }
    if (amount == null || !payee) {
      skipped++;
      continue;
    }
    const notesParts: string[] = [];
    const memo = cell(row, map.memo);
    if (memo) notesParts.push(memo);
    const instN = cell(row, map.installmentNumber);
    const instT = cell(row, map.installmentTotal);
    if (instN && instT && instT !== "0" && instT !== "1") notesParts.push(`תשלום ${instN} מתוך ${instT}`);
    const currency = cell(row, map.originalCurrency);
    const original = cell(row, map.originalAmount);
    if (kind === "card" && currency && !ILS.test(currency) && original) {
      notesParts.push(`${original} ${currency}`);
    }
    const balanceRaw = parseAmount(cell(row, map.balance));
    const reference = cell(row, map.identifier) || undefined;
    const txn: Omit<NormalizedTxn, "importedId"> = {
      date,
      amount: toAgorot(amount),
      payee,
      ...(notesParts.length ? { notes: notesParts.join(" · ") } : {}),
      ...(reference ? { reference } : {}),
      ...(balanceRaw != null ? { balance: toAgorot(balanceRaw) } : {}),
      ...(cell(row, map.categoryRaw) ? { sourceCategory: cell(row, map.categoryRaw) } : {}),
      ...(kind === "card" && (cell(row, map.cardDigits) || card) ? { card: cell(row, map.cardDigits) || card } : {}),
    };
    if (kind === "card") {
      const rowCharge = parseIsraeliDate(cell(row, map.processedDate));
      const chargeDate = rowCharge ?? (statementCharge && section !== "other" ? statementCharge : undefined);
      if (chargeDate) txn.chargeDate = chargeDate;
    }
    if (kind === "bank") {
      const issuer = cardBillIssuer(payee);
      if (issuer && txn.amount < 0) txn.cardBillIssuer = issuer;
      const movement = movementOf(payee);
      if (movement) txn.movement = movement;
    }
    out.push(txn);
  }

  if (out.length === 0) {
    throw new Error("Found the table header but no transaction rows could be read.");
  }
  if (foreignWallet > 0) {
    warnings.push(
      `${foreignWallet} rows charged in foreign currency from the card's foreign-currency wallet were left out; the shekel cost of filling the wallet is counted instead.`,
    );
  }
  if (sawForeignWithoutIls > 0) {
    warnings.push(
      `${sawForeignWithoutIls} foreign-currency rows had no shekel charge amount yet and were skipped.`,
    );
  }

  const txns = makeIds(out, source);
  const dates = txns.map((t) => t.date).sort();
  const result: ParsedStatement = {
    source,
    kind,
    txns,
    skippedRows: skipped,
    warnings,
    dateFrom: dates[0],
    dateTo: dates[dates.length - 1],
  };

  if (kind === "bank") {
    const opening = openingBalanceOf(txns);
    if (opening) result.openingBalance = opening;
    else warnings.push("No balance column found, so the account's opening balance is unknown.");
  }
  return result;
}

/**
 * Balance before the earliest line. Files list newest-first or oldest-first; the earliest-dated
 * line whose balance is consistent with its amount is the anchor.
 */
function openingBalanceOf(txns: NormalizedTxn[]): { date: string; amount: number } | undefined {
  const withBalance = txns.filter((t) => t.balance != null);
  if (withBalance.length === 0) return undefined;
  const earliestDate = withBalance.map((t) => t.date).sort()[0];
  const sameDay = withBalance.filter((t) => t.date === earliestDate);
  // Within one day the order is the file's; choose the line whose balance minus its amount is not
  // explained by another same-day line's balance (that one came first).
  const times = new Map<number, number>();
  for (const t of sameDay) times.set(t.balance!, (times.get(t.balance!) ?? 0) + 1);
  // A line of zero has its own balance before it, so its own does not count.
  const first = sameDay.find((t) => (times.get(t.balance! - t.amount) ?? 0) === (t.amount === 0 ? 1 : 0)) ?? sameDay[0];
  const d = new Date(`${earliestDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return { date: d.toISOString().slice(0, 10), amount: first.balance! - first.amount };
}

export async function parseStatement(
  bytes: Uint8Array,
  sourceHint?: StatementSource | "auto",
): Promise<ParsedStatement> {
  return parseStatementTable(await readTable(bytes), sourceHint);
}
