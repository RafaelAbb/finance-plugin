/**
 * The statement reader the skills use when no finance server is connected: it reads bank and card
 * export files with the server's own parsers and prints what they hold, with the totals worked out
 * here, so an agent never adds figures up itself. Built into one file that runs on Node 22 with no
 * install (skills/finance-import/scripts/read-statement.mjs, by `npm run build:skill-reader`).
 *
 *   node read-statement.mjs <file>... [--month YYYY-MM] [--rows] [--find word,word] [--source auto|leumi|isracard|max]
 *
 * Also reads the insurance-portfolio export (הר הביטוח): ID and policy numbers become short tags.
 *
 * Amounts are integer agorot, as on the server. Nothing is written anywhere; the output goes to stdout.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { insurancePicture, isInsurancePortfolio, parseInsuranceTable, type InsurancePicture } from "../parse/insurance.js";
import { parseStatementTable, type NormalizedTxn, type StatementSource } from "../parse/statement.js";
import { readTable } from "../parse/table.js";

const VERSION = "1";

type Row = NormalizedTxn & { file: string; kind: "bank" | "card"; institution: StatementSource };

function args(argv: string[]) {
  const files: string[] = [];
  let month: string | null = null, rows = false, source: StatementSource | "auto" = "auto", find: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--month") month = argv[++i] ?? null;
    else if (a === "--rows") rows = true;
    else if (a === "--find") find = (argv[++i] ?? "").split(",").map((w) => w.trim()).filter(Boolean).slice(0, 12);
    else if (a === "--source") source = (argv[++i] ?? "auto") as StatementSource | "auto";
    else if (a === "--help" || a === "-h") return null;
    else files.push(a);
  }
  if (month && !/^\d{4}-\d{2}$/.test(month)) throw new Error("--month takes YYYY-MM");
  return { files, month, rows, source, find };
}

const add = (m: Map<string, number>, k: string, v: number) => m.set(k, (m.get(k) ?? 0) + v);

export async function read(paths: string[], o: { month?: string | null; rows?: boolean; source?: StatementSource | "auto"; find?: string[] } = {}) {
  const files: Array<Record<string, unknown>> = [];
  let insurance: InsurancePicture | null = null;
  const seen = new Set<string>();
  const all: Row[] = [];
  for (const p of paths) {
    const name = basename(p);
    try {
      const table = await readTable(new Uint8Array(readFileSync(p)));
      if (isInsurancePortfolio(table)) {
        const tag = (kind: string, value: string) => createHash("sha256").update(`${kind}:${value}`).digest("hex").slice(0, 10);
        const ins = parseInsuranceTable(table, tag);
        insurance = insurancePicture(ins.coverages, ins.asOf, null, new Date().toISOString().slice(0, 10));
        files.push({ file: name, kind: "insurance", asOf: ins.asOf, coverages: ins.coverages.length, warnings: ins.warnings });
        continue;
      }
      const s = parseStatementTable(table, o.source ?? "auto");
      let dup = 0;
      for (const t of s.txns) {
        if (seen.has(t.importedId)) { dup++; continue; }
        seen.add(t.importedId);
        all.push({ ...t, file: name, kind: s.kind, institution: s.source });
      }
      files.push({ file: name, institution: s.source, kind: s.kind, from: s.dateFrom ?? null, to: s.dateTo ?? null, rows: s.txns.length, alreadyInAnotherFile: dup, skippedRows: s.skippedRows, warnings: s.warnings });
    } catch (e) {
      files.push({ file: name, error: (e as Error).message });
    }
  }
  const inMonth = (d: string | undefined) => !o.month || (d ?? "").startsWith(o.month);
  // The bank: money in and out by month. A card bill is spending, once; money moved (securities,
  // currency) is shown apart and is not spending.
  const bankMonths = new Map<string, { moneyIn: number; moneyOut: number; cardBills: number; moved: number; rows: number }>();
  for (const r of all.filter((x) => x.kind === "bank" && inMonth(x.date))) {
    const m = r.date.slice(0, 7);
    const b = bankMonths.get(m) ?? { moneyIn: 0, moneyOut: 0, cardBills: 0, moved: 0, rows: 0 };
    b.rows++;
    if (r.movement) b.moved += r.amount;
    else if (r.amount >= 0) b.moneyIn += r.amount;
    else b.moneyOut += r.amount;
    if (r.cardBillIssuer) b.cardBills += r.amount;
    bankMonths.set(m, b);
  }
  // The cards: what the card lines were, by the card company's own category, by the month they are
  // charged to the bank (when the file says) or bought.
  const cardMonths = new Map<string, { total: number; rows: number; byCategory: Map<string, number> }>();
  for (const r of all.filter((x) => x.kind === "card")) {
    const m = (r.chargeDate ?? r.date).slice(0, 7);
    if (o.month && m !== o.month) continue;
    const c = cardMonths.get(m) ?? { total: 0, rows: 0, byCategory: new Map<string, number>() };
    c.total += r.amount;
    c.rows++;
    add(c.byCategory, r.sourceCategory?.trim() || "(no category in the file)", r.amount);
    cardMonths.set(m, c);
  }
  const sorted = <T>(m: Map<string, T>) => [...m.entries()].sort(([a], [b]) => a.localeCompare(b));
  const out: Record<string, unknown> = {
    reader: { name: "finance statement reader", version: VERSION, amounts: "integer agorot, negative = money out" },
    files,
    bank: sorted(bankMonths).map(([month, b]) => ({ month, ...b, net: b.moneyIn + b.moneyOut })),
    cards: sorted(cardMonths).map(([month, c]) => ({
      month, total: c.total, rows: c.rows,
      byCategory: [...c.byCategory.entries()].sort((a, b) => a[1] - b[1]).map(([category, amount]) => ({ category, amount })),
    })),
    howToUse: [
      "Use one source for each figure. Money in, money out and net come from `bank` only.",
      "`cards` breaks the card bills down. Those bills are already in the bank's money out, so never add card totals to bank totals.",
      "Card months are by the bank charge date when the file gives one, otherwise by purchase date, so they may not match the bank's month exactly.",
      "`moved` is buying securities or changing currency: not spending, not income.",
    ],
    cannot: [
      "No categories but the card company's own, no payee rules and no edits: those live on the finance server.",
      "No history beyond these files, no investments, insurance or reports, and no comparison with earlier weeks unless those files are given too.",
      "No PDF files: use the xlsx, CSV or .xls export.",
      "From an insurance file: what it lists (companies, coverages, monthly premiums), not the policies' terms or sums insured.",
    ],
  };
  // Payees with no category in their file (bank lines never have one), with their totals: what the
  // categorize skill proposes categories for. Card bills and money moved are left out.
  const none = new Map<string, { total: number; rows: number }>();
  for (const r of all) {
    if (r.sourceCategory?.trim() || r.cardBillIssuer || r.movement || r.amount >= 0) continue;
    if (!inMonth(r.kind === "card" ? (r.chargeDate ?? r.date) : r.date)) continue;
    const e = none.get(r.payee) ?? { total: 0, rows: 0 };
    e.total += r.amount;
    e.rows++;
    none.set(r.payee, e);
  }
  out.payeesWithoutCategory = [...none.entries()].sort((x, y) => x[1].total - y[1].total).map(([payee, e]) => ({ payee, ...e }));
  if (insurance) out.insurance = insurance;
  // Past spending on something: the rows whose payee holds any of the words, and their total.
  if (o.find?.length) {
    const words = o.find.map((w) => w.toLowerCase());
    const hits = all.filter((r) => r.amount < 0 && !r.movement && !r.cardBillIssuer && words.some((w) => r.payee.toLowerCase().includes(w)));
    out.found = { words: o.find, rows: hits.length, total: hits.reduce((t, r) => t + r.amount, 0), lines: hits.map((r) => ({ date: r.date, amount: r.amount, payee: r.payee, kind: r.kind })) };
  }
  if (o.rows) {
    out.transactions = all
      .filter((r) => inMonth(r.kind === "card" ? (r.chargeDate ?? r.date) : r.date))
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((r) => ({ date: r.date, amount: r.amount, payee: r.payee, kind: r.kind, file: r.file, category: r.sourceCategory ?? null, chargeDate: r.chargeDate ?? null, cardBill: r.cardBillIssuer ? true : undefined, moved: r.movement ?? undefined }));
  }
  return out;
}

const isMain = process.argv[1] && /read-statement\.mjs$|skill-reader[\\/]main\.ts$/.test(process.argv[1]);
if (isMain) {
  let a: ReturnType<typeof args>;
  try {
    a = args(process.argv.slice(2));
  } catch (e) {
    console.error((e as Error).message);
    process.exit(2);
  }
  if (!a || !a.files.length) {
    console.error("Usage: node read-statement.mjs <file>... [--month YYYY-MM] [--rows] [--find word,word] [--source auto|leumi|isracard|max]");
    process.exit(a ? 2 : 0);
  }
  read(a.files, a).then(
    (r) => console.log(JSON.stringify(r, null, 2)),
    (e) => {
      console.error((e as Error).message);
      process.exit(1);
    },
  );
}
