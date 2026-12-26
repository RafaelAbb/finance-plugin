import { currentSpace, log, logDetail } from "./log.js";
import { isWalletName, isWalletPayment } from "./model/wallet.js";
import { serverVersion, updateNotice, type UpdateChecker } from "./updates.js";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import type { LedgerTxn } from "./ledger/model.js";
import { MOVEMENT_CATEGORIES } from "./ledger/model.js";
const TRANSFER_CATEGORY = MOVEMENT_CATEGORIES.own;
import type { Ledger } from "./ledger/types.js";
import {
  addDays,
  expensesByCategory,
  incomeVsExpenses,
  investmentsVsLastWeek,
  netWorthTrend,
  spendingInRange,
  spendingTotal,
} from "./dashboard/cards.js";
import type { ChartPoint } from "./invest/own.js";
import type { Investments, MarketFeed } from "./invest/own.js";
import { insurancePicture, parseInsuranceTable } from "./parse/insurance.js";
import { type StatementSource } from "./parse/statement.js";
import { readUpload } from "./parse/read-upload.js";
import { fetchNews, type NewsTarget } from "./reports/news.js";
import { accountsSummary, budgetVsActual, categoryBreakdown, classify, coverage, coverageNote, type BreakdownPeriod, dataHealth, queryTransactions, type TxnQuery } from "./model/views.js";
import { getProbableCategory, LEARN_LATEST, LEARN_WINDOW_DAYS } from "./vendor/actual/learn.js";
import { rowKeys } from "./ledger/edited.js";
import { heDate, monthlyTotals, previousMonth } from "./dashboard/cards.js";
import { cardCycles, detectRecurring, forecast } from "./model/recurring.js";
import { monthSplit, spendingPace } from "./model/pace.js";
import { trackingView } from "./model/tracking.js";
import { categoryGroup, groupOf, normalizeMap, type GroupMap, type PayeeRule } from "./model/groups.js";
import { affordability, matchPlanned, openPlanned, suggestAmount } from "./model/planning.js";
import { cashFlows, closeOn, costBasis, DEFAULT_BENCHMARKS, indexLine, marketOf, parseChart, rateOn, type Benchmark, type Close, type Quote } from "./model/market.js";
import { assignStyles, CATEGORY_ICONS, CATEGORY_PALETTE, type StyleMap } from "./model/catstyle.js";
import type { PlannedStatus } from "./store/db.js";
import { excessCash, goalsView, parseRental, pensionView, rentalView, taxChecklist, type PensionMarket, type PensionProduct } from "./model/extras.js";
import type { Alert } from "./reports/weekly.js";
import { findAlerts, priceJumps, renderWeekly, stalePrices, weekSummary, type ManualHolding, type WeeklyReportData } from "./reports/weekly.js";
import type { Store } from "./store/db.js";

export const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;

export const today = () => new Date().toISOString().slice(0, 10);

/** The finance operations every transport (MCP, HTTP, CLI) shares. */
const nextMonth = (m: string) => { const [y, mo] = m.split("-").map(Number); return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, "0")}`; };

export class FinanceService {
  /** Row counts, the last backup and the last check against a backup, set by the server at start. */
  storage: { status(): unknown } | null = null;
  /** The daily look for a newer release; set on the first space only, whose owner runs the server. */
  updates: UpdateChecker | null = null;

  /**
   * Accounts that hold payments only, with the money that funded them kept nowhere (for example a
   * payment app's balance): their rows count as spending, but their balance is not real money, so it
   * stays out of net worth and balances. From FINANCE_SPEND_ONLY_ACCOUNTS (comma separated names).
   */
  spendOnlyAccounts: Set<string>;
  private forNetWorth = (rows: LedgerTxn[]) => rows.filter((t) => !this.spendOnlyAccounts.has(t.account));

  /**
   * `env`: the settings this instance reads (the process's variables for the server's first space; a new
   * space gets none of them, so one household's settings never apply to another's).
   */
  constructor(
    readonly store: Store,
    readonly books: Ledger,
    public investments: Investments | null,
    readonly env: Record<string, string | undefined> = process.env,
  ) {
    this.spendOnlyAccounts = new Set((env.FINANCE_SPEND_ONLY_ACCOUNTS ?? "").split(",").map((s) => s.trim()).filter(Boolean));
    this.rental = parseRental(env.FINANCE_RENTAL);
  }

  async importFile(args: {
    author: string;
    fileName: string;
    bytes: Uint8Array;
    source?: StatementSource | "auto";
    dryRun?: boolean;
  }) {
    if (args.bytes.length > MAX_UPLOAD_BYTES) throw new Error("File is larger than 15 MB; this is not a statement export.");
    const content = await readUpload(args.bytes, args.source ?? "auto");
    if (content.kind === "insurance") return this.importInsurance(args, content.rows);
    const parsed = content.parsed;
    this.separateRepeatedCardLines(parsed);
    // A card company's own category name that was renamed or merged here goes to the new name.
    const aliases = this.categoryAliases();
    for (const t of parsed.txns) if (t.sourceCategory && aliases[t.sourceCategory]) t.sourceCategory = aliases[t.sourceCategory];
    const result = await this.books.importStatement(parsed, { dryRun: args.dryRun });
    if (!args.dryRun) await this.linkWalletPayments().catch((e) => console.error(`wallet link failed: ${(e as Error).message}`));
    if (!args.dryRun) {
      this.store.recordChargeDates(parsed.txns.flatMap((t) => (t.chargeDate ? [[t.importedId, t.chargeDate] as [string, string]] : [])));
    }
    if (!args.dryRun) {
      this.store.logImport({
        author: args.author,
        fileName: args.fileName.slice(0, 200),
        source: parsed.source,
        added: result.added,
        duplicates: result.duplicates,
        dateFrom: parsed.dateFrom ?? null,
        dateTo: parsed.dateTo ?? null,
      });
    }
    if (!args.dryRun && result.added > 0) this.scheduleAfterImport();
    const warnings = [...parsed.warnings, ...result.errors];
    if (parsed.kind === "bank" && result.cardBills > 0) {
      warnings.push(
        `${result.cardBills} card bill payments count as spending in the totals. Card statements add the detail of where that money went.`,
      );
    }
    return {
      dryRun: !!args.dryRun,
      source: parsed.source,
      kind: parsed.kind,
      account: result.account,
      rowsInFile: parsed.txns.length,
      added: result.added,
      updated: result.updated,
      alreadyImported: result.duplicates,
      skippedRows: parsed.skippedRows,
      dateFrom: parsed.dateFrom,
      dateTo: parsed.dateTo,
      cardBills: result.cardBills,
      categoriesCreated: result.categoriesCreated,
      openingBalanceSet: result.openingBalanceSet,
      warnings,
    };
  }

  private async investmentChart(): Promise<{ points: ChartPoint[] | null; reason?: string }> {
    if (!this.investments) return { points: null, reason: "Investments are not set up on this server." };
    try {
      const { points } = await this.investments.chart("1y");
      const meaningful = points.filter((p) => p.value > 0);
      return meaningful.length ? { points } : { points: null, reason: "No investments recorded yet." };
    } catch (e) {
      return { points: null, reason: `Investments could not be read: ${(e as Error).message}` };
    }
  }

  /** The four opening cards. `asOf` defaults to today; `dataUpTo` tells the reader how fresh the data is. */
  /** An insurance-portfolio export (הר הביטוח). ID and policy numbers become tags; see parse/insurance.ts. */
  private importInsurance(args: { author: string; fileName: string; dryRun?: boolean }, rows: string[][]) {
    const parsed = parseInsuranceTable(rows, (kind, value) => this.store.tag(kind, value));
    if (!args.dryRun && parsed.coverages.length) {
      this.store.saveInsurance({ author: args.author, fileName: args.fileName.slice(0, 200), asOf: parsed.asOf, coverages: parsed.coverages });
    }
    const picture = insurancePicture(parsed.coverages, parsed.asOf, null, today());
    return {
      dryRun: !!args.dryRun,
      kind: "insurance" as const,
      source: "insurance-portfolio",
      account: "תיק ביטוחי",
      asOf: parsed.asOf,
      coverages: parsed.coverages.length,
      added: parsed.coverages.length,
      monthlyTotal: picture.monthlyTotal,
      possibleOverlaps: picture.possibleOverlaps.length,
      endingSoon: picture.endingSoon.length,
      warnings: parsed.warnings,
    };
  }

  /** The short insurance figures the dashboard shows; get_insurance has the full picture. */
  private insuranceSummary() {
    const latest = this.store.latestInsurance();
    if (!latest) return { available: false as const };
    const pic = insurancePicture(latest.coverages, latest.asOf, latest.importedAt, today());
    return {
      available: true as const,
      asOf: pic.asOf,
      insuredPeople: pic.insuredPeople,
      note: "Totals are for the people in the uploaded file only; other insurance payments may exist (get_insurance lists payments seen in the bank and cards).",
      monthlyTotal: pic.monthlyTotal,
      byCompany: pic.byCompany,
      coverages: latest.coverages.length,
      possibleOverlaps: pic.possibleOverlaps.map((o) => ({ label: o.label, note: o.note })),
      endingSoon: pic.endingSoon,
    };
  }

  async insurance() {
    const latest = this.store.latestInsurance();
    const payments = await this.insurancePayments(latest?.coverages.map((c) => c.company) ?? []);
    if (!latest) return { picture: null, reason: "No insurance-portfolio file has been uploaded yet.", paymentsSeen: payments };
    const picture = insurancePicture(latest.coverages, latest.asOf, latest.importedAt, today());
    return {
      picture,
      scope: `The file lists ${picture.insuredPeople} insured ${picture.insuredPeople === 1 ? "person" : "people"}: it is the portfolio of whoever downloaded it, not necessarily the whole household. Payments below that don't match a company in the file are outside it.`,
      paymentsSeen: payments,
    };
  }

  /** Insurance and health-fund payments seen in the bank and card rows over the last 3 months, monthly average per payee. */
  private async insurancePayments(fileCompanies: string[]) {
    const to = today();
    const from = addDays(to, -92);
    const rows = (await this.ledgerWithCharges(from, to)).filter(
      (t) => t.amount < 0 && !t.isTransfer && (t.category === "ביטוח" || /ביטוח|הפניקס|הראל|מגדל|כלל |מנורה|איילון|הכשרה|מכבי|כללית|מאוחדת|לאומית|ליברה|AIG|ווישור|9 ?מיליון|שירביט/i.test(t.payee)),
    );
    const by = new Map<string, number>();
    for (const t of rows) by.set(t.payee, (by.get(t.payee) ?? 0) - t.amount);
    const short = (c: string) => c.replace(/(חברה לביטוח|לביטוח|בע"מ|בעמ|ביטוח)/g, "").trim().split(/\s+/)[0] ?? c;
    const keys = fileCompanies.map(short).filter((k) => k.length >= 2);
    return [...by.entries()]
      .map(([payee, total]) => ({ payee, monthly: Math.round(total / 3), inFile: keys.some((k) => payee.includes(k)) }))
      .sort((a, b) => b.monthly - a.monthly);
  }

  /**
   * A card line's id comes from its date, amount and payee, so a later installment with the same
   * purchase date and amount, listed on a later bill, gets the id of the earlier one and would be
   * dropped as a duplicate. A line whose id is already recorded under a different bill date is that
   * later installment: it gets an id of its own. The same line listed twice (overlapping exports)
   * has the same bill date and stays one line.
   */
  private separateRepeatedCardLines(parsed: { kind: string; txns: Array<{ importedId: string; chargeDate?: string }> }) {
    if (parsed.kind !== "card") return;
    const known = this.store.chargeDates();
    for (const t of parsed.txns) {
      if (!t.chargeDate) continue;
      const seen = known.get(t.importedId);
      if (seen && seen !== t.chargeDate) t.importedId = `${t.importedId}~${t.chargeDate}`;
    }
  }

  /**
   * One-time fill of card bill dates for lines imported before bill dates were kept, from a compact
   * spec in the host's variables (FINANCE_CARD_BACKFILL, gzip+base64 JSON, may be split across
   * FINANCE_CARD_BACKFILL_1.._n): { v: 1, charges: { "YYYY-MM-DD": base64 of 6-byte id prefixes },
   * rows: lines an earlier import dropped }. Matches the first 12 hex digits of each card line's id.
   * Logs counts only. Safe to repeat; the variable can be removed once it has run.
   */
  async applyCardBackfill(raw: string): Promise<void> {
    const spec = JSON.parse(gunzipSync(Buffer.from(raw, "base64")).toString("utf8")) as {
      v: number;
      charges: Record<string, string>;
      rows?: Array<{ date: string; amount: number; payee: string; notes?: string; importedId: string; chargeDate: string }>;
    };
    if (spec.v !== 1) throw new Error("unknown backfill version");
    const byPrefix = new Map<string, string>();
    for (const [date, b64] of Object.entries(spec.charges)) {
      const hex = Buffer.from(b64, "base64").toString("hex");
      for (let i = 0; i + 12 <= hex.length; i += 12) byPrefix.set(hex.slice(i, i + 12), date);
    }
    const added = spec.rows?.length ? await this.books.addMissedCardLines(spec.rows) : { added: 0, skipped: 0 };
    const rows = await this.books.ledger("1900-01-01", "2999-12-31");
    const pairs: Array<[string, string]> = [];
    let card = 0;
    const matched = new Set<string>();
    for (const r of rows) {
      if (!r.detailOnly || !r.importedId) continue;
      card++;
      const m = /^[a-z]+:([0-9a-f]{12})[0-9a-f]{12}$/.exec(r.importedId);
      const date = m ? byPrefix.get(m[1]) : undefined;
      if (date) {
        pairs.push([r.importedId, date]);
        matched.add(m![1]);
      }
    }
    for (const x of spec.rows ?? []) pairs.push([x.importedId, x.chargeDate]);
    const before = this.store.chargeDates().size;
    this.store.recordChargeDates(pairs);
    const after = this.store.chargeDates().size;
    log(
      `card backfill: ${card} card lines, ${pairs.length} matched, ${after - before} bill dates recorded, ` +
        `${added.added} missed lines added, ${byPrefix.size - matched.size} in the spec not found`,
    );
  }

  /** The whole ledger up to a date, with each card line's bill date where it is known. */
  async ledgerWithCharges(from: string, to: string): Promise<LedgerTxn[]> {
    const rows = await this.books.ledger(from, to);
    const charges = this.store.chargeDates();
    for (const r of rows) {
      const c = r.importedId && charges.get(r.importedId);
      if (c) r.chargeDate = c;
    }
    return rows;
  }

  async dashboard(asOf = today()) {
    const all: LedgerTxn[] = await this.ledgerWithCharges("1900-01-01", asOf);
    const lastTxnDate = all.filter((t) => !t.isOpening).map((t) => t.date).sort().at(-1) ?? null;
    const inv = await this.investmentChart();
    const lastImport = this.store.lastImports(1)[0] ?? null;
    return {
      asOf,
      dataUpTo: lastTxnDate,
      lastImportAt: lastImport?.createdAt ?? null,
      currency: "ILS",
      amountsIn: "agorot (divide by 100 for shekels); investment values are in shekels",
      incomeVsExpenses: incomeVsExpenses(all, asOf),
      expensesByCategory: expensesByCategory(all, asOf),
      netWorth: netWorthTrend(this.forNetWorth(all), asOf, inv.points),
      investments: await this.investmentsCard(inv.points, inv.reason),
      insurance: this.insuranceSummary(),
    };
  }

  private afterImportTimer: NodeJS.Timeout | null = null;
  /** Minutes to wait after the last upload before the alerts check and weekly report run (uploads come in batches). */
  afterImportDelayMs = 10 * 60_000;

  /** After a batch of uploads: save new alerts, then a weekly report. Runs once, 10 minutes after the last upload. */
  scheduleAfterImport() {
    if (this.afterImportDelayMs <= 0) return;
    if (this.afterImportTimer) clearTimeout(this.afterImportTimer);
    this.afterImportTimer = setTimeout(() => {
      this.afterImportTimer = null;
      void this.runAfterImport().catch((e) => console.error(`after-import step failed: ${(e as Error).message}`));
    }, this.afterImportDelayMs);
    this.afterImportTimer.unref?.();
  }

  async runAfterImport() {
    const alerts = await this.saveNewAlerts("server");
    const report = await this.weeklyReport({ save: true, author: "server" });
    log(`after import: ${alerts.saved} new alerts saved, weekly report ${report.saved ? `#${report.saved.id} saved` : "not saved"}`);
  }

  /** The last date with data (not today), the date reports and alerts are counted up to. */
  private async dataEnd(asOf?: string): Promise<{ all: LedgerTxn[]; to: string; dataUpTo: string | null }> {
    const end = asOf ?? today();
    const all = await this.ledgerWithCharges("1900-01-01", end);
    const dataUpTo = all.filter((t) => !t.isOpening && !t.detailOnly).map((t) => t.date).sort().at(-1) ?? null;
    return { all, to: asOf ?? dataUpTo ?? end, dataUpTo };
  }

  /** Findings for the week up to `asOf` (default: the last day with data). */
  async alerts(asOf?: string) {
    const { all, to, dataUpTo } = await this.dataEnd(asOf);
    const budgets = await this.books.budgets(to.slice(0, 7)).catch(() => new Map<string, number>());
    const from = addDays(to, -6);
    const alerts = [...findAlerts(all, from, to, budgets), ...this.recurringAlerts(all, from, to)];
    const cash = excessCash(all, to, this.bankAccounts(all), Number(this.env.FINANCE_CASH_BUFFER_MONTHS) || 3);
    if (cash.excess && cash.excess >= 500_000) {
      alerts.push({
        key: `cash:${to.slice(0, 7)}`,
        kind: "excess-cash",
        severity: "medium",
        title: "יותר מזומן בעו\"ש מהנדרש לביטחון",
        detail: `היתרה הנמוכה ב-30 הימים האחרונים ₪${Math.round(cash.lowest30 / 100).toLocaleString("en-US")}, מעל ${cash.bufferMonths} חודשי הוצאה (₪${Math.round((cash.buffer ?? 0) / 100).toLocaleString("en-US")}) בכ-₪${Math.round(cash.excess / 100).toLocaleString("en-US")}. מידע בלבד, לא ייעוץ.`,
        amount: cash.excess,
      });
    }
    // Insurance coverages that end within 30 days, one alert per company and end date.
    const ins = this.insuranceSummary();
    if (ins.available) {
      const groups = new Map<string, Array<{ subBranch: string; company: string; periodEnd: string; daysLeft: number }>>();
      for (const e of ins.endingSoon.filter((x) => x.daysLeft >= 0 && x.daysLeft <= 30)) {
        const k = `${e.company}|${e.periodEnd}`;
        groups.set(k, [...(groups.get(k) ?? []), e]);
      }
      for (const [k, list] of groups) {
        const e = list[0];
        alerts.push({
          key: `insend:${k}`,
          kind: "insurance-ending",
          severity: e.daysLeft <= 14 ? "high" : "medium",
          title: list.length > 1 ? `${list.length} כיסויי ביטוח ב${e.company} מסתיימים ב-${heDate(e.periodEnd)}` : `ביטוח מסתיים ב-${heDate(e.periodEnd)}: ${e.subBranch}`,
          detail: `${list.map((x) => x.subBranch).join(", ")} (${e.company}), עוד ${e.daysLeft} ימים. כדאי לבדוק מול החברה אם הם מתחדשים. לפי קובץ הר הביטוח האחרון.`,
          date: e.periodEnd,
        });
      }
    }
    const rank = { high: 0, medium: 1 };
    alerts.sort((a, b) => rank[a.severity] - rank[b.severity] || (b.amount ?? 0) - (a.amount ?? 0));
    return { from, to, dataUpTo, alerts };
  }

  /** A recurring charge that went up more than 5%, or a new one, charged inside [from, to]. */
  private recurringAlerts(all: LedgerTxn[], from: string, to: string): Alert[] {
    const out: Alert[] = [];
    const ils = (a: number) => `₪${Math.round(a / 100).toLocaleString("en-US")}`;
    for (const r of detectRecurring(all, to)) {
      if (r.kind !== "recurring" || r.lastDate < from || r.lastDate > to) continue;
      if (r.increased && r.previousAmount) {
        out.push({
          key: `rise:${r.account}:${r.payee}:${r.lastDate}`,
          kind: "price-rise",
          severity: "medium",
          title: `חיוב קבוע התייקר: ${r.payee}`,
          detail: `${ils(r.lastAmount)} ב-${heDate(r.lastDate)}, לעומת ${ils(r.previousAmount)} בפעם הקודמת (${r.changePct}%+)`,
          date: r.lastDate,
          payee: r.payee,
          amount: r.lastAmount,
          category: r.category ?? undefined,
        });
      } else if (r.isNew) {
        out.push({
          key: `newrec:${r.account}:${r.payee}`,
          kind: "new-recurring",
          severity: "medium",
          title: `חיוב קבוע חדש: ${r.payee}`,
          detail: `${ils(r.amount)} כל ${r.every === "month" ? "חודש" : r.every === "week" ? "שבוע" : r.every === "year" ? "שנה" : r.every}, ${r.count} חיובים, האחרון ב-${heDate(r.lastDate)}`,
          date: r.lastDate,
          payee: r.payee,
          amount: r.amount,
          category: r.category ?? undefined,
        });
      }
    }
    return out;
  }

  async recurringView() {
    const { all, to } = await this.dataEnd();
    const list = detectRecurring(all, to);
    return {
      asOf: to,
      monthlyTotal: list.filter((r) => r.kind === "recurring").reduce((s, r) => s + r.monthly, 0),
      installmentsMonthly: list.filter((r) => r.kind === "installment").reduce((s, r) => s + r.monthly, 0),
      items: list,
    };
  }

  /** The bank accounts a forecast follows: on-budget accounts that aren't card statements or payment-only accounts. */
  private bankAccounts(all: LedgerTxn[]) {
    return [...new Set(all.filter((t) => !t.detailOnly && !this.spendOnlyAccounts.has(t.account)).map((t) => t.account))];
  }

  async forecastView(days = 30) {
    const { all, to } = await this.dataEnd();
    const f = forecast(all, to, this.bankAccounts(all), days, today());
    // Confirmed planned costs not paid yet come off the balance from their date.
    const planned = openPlanned((await this.plannedView()).items).filter((p) => p.date > f.from && p.date <= f.to);
    if (planned.length) {
      for (const p of planned) {
        (f.upcoming as Array<{ date: string; payee: string; amount: number; kind: string }>).push({ date: p.date, payee: p.title, amount: -p.amount!, kind: "planned" });
        for (const pt of f.points) if (pt.date >= p.date) pt.balance -= p.amount!;
      }
      f.upcoming.sort((a, b) => a.date.localeCompare(b.date));
      f.lowest = f.points.reduce((lo, pt) => (pt.balance < lo.balance ? pt : lo), f.points[0]);
      f.assumptions.push("כולל הוצאות מתוכננות שאושרו ועוד לא שולמו.");
    }
    return { ...f, cards: cardCycles(all, to) };
  }

  /**
   * A fixed colour and icon per category, kept on this instance: new categories get one the first
   * time they are seen (the biggest by the last 12 months' amounts first), and keep it afterwards.
   */
  async categoryStyles() {
    const stored = JSON.parse(this.store.getMeta("category_styles") ?? "{}") as StyleMap;
    const to = today();
    const from = `${Number(to.slice(0, 4)) - 1}${to.slice(4)}`;
    const size = new Map<string, number>();
    try {
      for (const t of await this.books.ledger(from, to)) {
        if (!t.category || t.isTransfer || t.isOpening) continue;
        size.set(t.category, (size.get(t.category) ?? 0) + Math.abs(t.amount));
      }
      const cats = await this.books.categories().catch(() => ({ spending: [] as string[], income: [] as string[] }));
      for (const c of [...cats.spending, ...cats.income]) if (!size.has(c)) size.set(c, 0);
    } catch {
      /* the stored map is still good */
    }
    for (const c of ["אשראי ללא פירוט", "ללא קטגוריה"]) if (!size.has(c)) size.set(c, 0);
    const ordered = [...size.entries()].sort((a, b) => b[1] - a[1]).map((e) => e[0]);
    const { styles, added } = assignStyles(ordered, stored);
    if (added.length) this.store.setMeta("category_styles", JSON.stringify(styles));
    return { styles, palette: CATEGORY_PALETTE, icons: CATEGORY_ICONS };
  }

  /** Changes one category's colour (from the palette) or icon (from the icon list); a value left out stays. */
  async setCategoryStyle(category: string, patch: { color?: string; icon?: string }) {
    const { styles } = await this.categoryStyles();
    const cur = styles[category];
    if (!cur) throw new Error(`unknown category: ${category}`);
    if (patch.color && !CATEGORY_PALETTE.includes(patch.color.toLowerCase())) throw new Error(`color must be one of: ${CATEGORY_PALETTE.join(", ")}`);
    if (patch.icon && !CATEGORY_ICONS.includes(patch.icon)) throw new Error(`icon must be one of: ${CATEGORY_ICONS.join(", ")}`);
    styles[category] = { color: patch.color?.toLowerCase() ?? cur.color, icon: patch.icon ?? cur.icon };
    this.store.setMeta("category_styles", JSON.stringify(styles));
    return { category, ...styles[category] };
  }

  /** Payee rules from the instance's settings (FINANCE_GROUP_RULES, a JSON list of {in, match, group}). */
  private groupRules(): PayeeRule[] {
    try {
      const v = JSON.parse(this.env.FINANCE_GROUP_RULES ?? "[]");
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  }

  /** The display groups and which stored category goes to which, with categories no rule placed. */
  async groupMap() {
    const map = normalizeMap(JSON.parse(this.store.getMeta("category_groups") ?? "null") as Partial<GroupMap> | null, this.groupRules());
    const cats = await this.books.categories().catch(() => ({ spending: [] as string[], income: [] as string[] }));
    const names = [...new Set([...cats.spending, "ללא קטגוריה", "אשראי ללא פירוט"])];
    const placed = names.map((c) => ({ category: c, ...categoryGroup(map, c) }));
    return { ...map, placed, unplaced: placed.filter((x) => !x.mapped).map((x) => x.category) };
  }

  /**
   * Changes the grouping: moves stored categories to a group (by group id or name), renames a group
   * or adds one. Stored categories and transactions don't change; only what the tracking screen shows.
   */
  async setGroupMap(args: { move?: Array<{ category: string; group: string }>; rename?: Array<{ group: string; name: string }>; add?: Array<{ name: string; color?: string; icon?: string }>; payees?: Array<{ in: string; match: string; group: string }>; removePayees?: string[] }) {
    const map = normalizeMap(JSON.parse(this.store.getMeta("category_groups") ?? "null") as Partial<GroupMap> | null, this.groupRules());
    const find = (g: string) => map.groups.find((x) => x.id === g || x.name === g);
    for (const a of args.add ?? []) {
      if (find(a.name)) continue;
      const id = `g${Date.now().toString(36)}${map.groups.length}`;
      if (a.icon && !CATEGORY_ICONS.includes(a.icon)) throw new Error(`icon must be one of: ${CATEGORY_ICONS.join(", ")}`);
      map.groups.push({ id, name: a.name.trim(), color: a.color && /^#[0-9a-f]{6}$/i.test(a.color) ? a.color : CATEGORY_PALETTE[map.groups.length % CATEGORY_PALETTE.length], icon: a.icon ?? "tag" });
    }
    for (const r of args.rename ?? []) {
      const g = find(r.group);
      if (!g) throw new Error(`unknown group: ${r.group}`);
      g.name = r.name.trim();
    }
    for (const m of args.move ?? []) {
      const g = find(m.group);
      if (!g) throw new Error(`unknown group: ${m.group}`);
      map.categories[m.category] = g.id;
    }
    for (const r of args.payees ?? []) {
      const g = find(r.group);
      if (!g) throw new Error(`unknown group: ${r.group}`);
      map.payees = map.payees.filter((x) => !(x.in === r.in && x.match === r.match));
      map.payees.unshift({ in: r.in.trim(), match: r.match.trim(), group: g.id });
    }
    if (args.removePayees?.length) map.payees = map.payees.filter((x) => !args.removePayees!.includes(x.match));
    const fromSettings = new Set(this.groupRules().map((r) => `${r.in}|${r.match}`));
    this.store.setMeta("category_groups", JSON.stringify({ groups: map.groups, categories: map.categories, payees: map.payees.filter((r) => !fromSettings.has(`${r.in}|${r.match}`)) }));
    return this.groupMap();
  }

  /**
   * Which fixed charges of a month the 3-months-in-a-row rule added or took out, against the rule used
   * before it (any steady series). Categories and amounts only, for the start-up log.
   */
  async fixedRuleChange(month: string) {
    const { all, to } = await this.dataEnd();
    const end = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
    const asOf = end < to ? end : to;
    const rec = detectRecurring(all, asOf);
    const now = monthSplit(all, { month, dataUpTo: asOf, recurring: rec });
    const before = monthSplit(all, { month, dataUpTo: asOf, recurring: rec, rule: (r) => r.kind === "installment" || r.kind === "recurring" });
    const k = (x: { payee: string; amount: number; date: string | null }) => `${x.payee}|${x.amount}|${x.date}`;
    const a = new Set(now.fixedItems.map(k)), b = new Set(before.fixedItems.map(k));
    const fmt = (x: { category: string | null; amount: number }) => `${x.category ?? "ללא קטגוריה"} ${(x.amount / 100).toFixed(2)}`;
    return { became: now.fixedItems.filter((x) => !b.has(k(x))).map(fmt), stopped: before.fixedItems.filter((x) => !a.has(k(x))).map(fmt) };
  }

  /**
   * Every row, as the table shows it: filters (account, group, category, month, free text, kind),
   * sorting by date or amount, and pages. Each row carries its key (for edits), its kind, its group,
   * and, when edited, the values the file gave. Card bills from the bank are rows too (kind card-bill).
   */
  async rows(q: { account?: string; group?: string; category?: string; month?: string; q?: string; kind?: string; sort?: "date" | "amount"; dir?: "asc" | "desc"; offset?: number; limit?: number; editedOnly?: boolean }) {
    const all = await this.ledgerWithCharges("1900-01-01", "2999-12-31");
    const map = normalizeMap(JSON.parse(this.store.getMeta("category_groups") ?? "null") as Partial<GroupMap> | null, this.groupRules());
    const meta = new Map(map.groups.map((g) => [g.id, g]));
    const needle = q.q?.trim().toLowerCase();
    const rows = all
      .filter((t) => !t.isOpening)
      .map((t) => ({ t, kind: classify(t), group: groupOf(map, t) }))
      .filter((r) => !q.account || r.t.account === q.account)
      .filter((r) => !q.group || r.group === q.group)
      .filter((r) => !q.category || (r.t.category ?? "ללא קטגוריה") === q.category)
      .filter((r) => !q.month || r.t.date.startsWith(q.month))
      .filter((r) => !q.kind || r.kind === q.kind)
      .filter((r) => !q.editedOnly || !!r.t.original)
      .filter((r) => !needle || r.t.payee.toLowerCase().includes(needle) || (r.t.notes ?? "").toLowerCase().includes(needle) || String(Math.abs(r.t.amount) / 100).includes(needle));
    const dir = q.dir === "asc" ? 1 : -1;
    rows.sort(q.sort === "amount" ? (a, b) => dir * (Math.abs(a.t.amount) - Math.abs(b.t.amount)) : (a, b) => dir * (a.t.date < b.t.date ? -1 : a.t.date > b.t.date ? 1 : 0));
    const offset = Math.max(0, q.offset ?? 0), limit = Math.min(Math.max(1, q.limit ?? 50), 500);
    const months = [...new Set(all.map((t) => t.date.slice(0, 7)))].sort().reverse();
    return {
      total: rows.length,
      offset,
      rows: rows.slice(offset, offset + limit).map(({ t, kind, group }) => ({
        key: t.key, date: t.date, chargeDate: t.chargeDate ?? null, account: t.account, payee: t.payee, category: t.category, amount: t.amount, notes: t.notes ?? null, kind,
        wallet: isWalletPayment(t),
        group, groupName: meta.get(group)?.name ?? group, color: meta.get(group)?.color ?? null, icon: meta.get(group)?.icon ?? null, original: t.original ?? null,
      })),
      facets: {
        accounts: [...new Set(all.map((t) => t.account))].sort(),
        groups: map.groups.map((g) => ({ id: g.id, name: g.name, color: g.color, icon: g.icon })),
        categories: [...new Set(all.map((t) => t.category ?? "ללא קטגוריה"))].sort((a, b) => a.localeCompare(b, "he")),
        months,
      },
    };
  }

  /**
   * Edits one row: payee, category, amount (agorot), date or note. The file's values stay in the
   * ledger, so the edit can be taken back and a re-import neither overwrites it nor doubles the row.
   * The answer says how many other rows of the same merchant have another category, to offer moving them too.
   * A wallet payment (Bit, PayBox) changes only that row: no payee rule is learned from it.
   */
  async editRow(key: string, patch: { payee?: string; category?: string; amount?: number; date?: string; notes?: string }, by: string) {
    const raw = await this.rawRow(key);
    if (patch.payee !== undefined && !patch.payee.trim()) throw new Error("payee can't be empty");
    if (patch.date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(patch.date)) throw new Error("date must be YYYY-MM-DD");
    if (patch.amount !== undefined && (!Number.isInteger(patch.amount) || patch.amount === 0)) throw new Error("amount must be a whole number of agorot, not 0");
    if (patch.category !== undefined) patch = { ...patch, category: await this.pickedCategory(patch.category) };
    // A field set back to the file's own value is no longer an edit.
    const same = <T>(v: T | undefined, orig: T) => (v === undefined ? undefined : v === orig ? null : v);
    this.store.setTxnEdit(key, {
      payee: same(patch.payee?.trim(), raw.payee),
      category: same(patch.category, raw.category),
      amount: same(patch.amount, raw.amount),
      date: same(patch.date, raw.date),
      notes: same(patch.notes?.trim(), raw.notes ?? ""),
    }, by);
    this.invalidateInvestments();
    let sameMerchant = 0;
    let learned: { payee: string; category: string; rule: string } | null = null;
    const wallet = isWalletPayment(raw);
    if (patch.category !== undefined && !wallet) {
      const all = await this.books.ledger("1900-01-01", "2999-12-31");
      const payee = raw.payee;
      sameMerchant = all.filter((t) => t.key !== key && (t.original?.payee ?? t.payee) === payee && t.category !== patch.category && !t.isTransfer).length;
      learned = await this.learnPayeeCategory(all, key, raw);
    }
    return { row: await this.findRow(key), merchant: patch.category !== undefined && !wallet ? { payee: raw.payee, otherRows: sameMerchant } : null, learned, wallet };
  }

  // ---------- the category list ----------
  /**
   * A category picked on a page: an old name (renamed or merged since the page was opened) becomes
   * its new name; a name that is in neither list is refused, so an open page never brings one back.
   */
  async pickedCategory(name: string): Promise<string> {
    const al = this.categoryAliases();
    let n = name;
    for (let i = 0; i < 10 && al[n]; i++) n = al[n];
    const cats = await this.books.categories();
    if (![...cats.spending, ...cats.income].includes(n)) throw new Error(`הקטגוריה "${name}" לא קיימת יותר. אפשר לרענן את הדף ולבחור מהרשימה.`);
    return n;
  }
  categoryAliases(): Record<string, string> {
    return JSON.parse(this.store.getMeta("category_aliases") ?? "{}") as Record<string, string>;
  }
  /** Everything that names categories follows a rename or merge: later imports, groups, styles, the essential list, edits. */
  private followCategory(from: string, to: string) {
    const al = this.categoryAliases();
    for (const k of Object.keys(al)) if (al[k] === from) al[k] = to;
    if (from !== to) al[from] = to;
    delete al[to];
    this.store.setMeta("category_aliases", JSON.stringify(al));
    const groups = JSON.parse(this.store.getMeta("category_groups") ?? "null") as { categories?: Record<string, string> } | null;
    if (groups?.categories && from in groups.categories) {
      if (!(to in groups.categories)) groups.categories[to] = groups.categories[from];
      delete groups.categories[from];
      this.store.setMeta("category_groups", JSON.stringify(groups));
    }
    const styles = JSON.parse(this.store.getMeta("category_styles") ?? "{}") as Record<string, unknown>;
    if (from in styles) {
      if (!(to in styles)) styles[to] = styles[from];
      delete styles[from];
      this.store.setMeta("category_styles", JSON.stringify(styles));
    }
    const ess = this.store.getMeta("essential_categories");
    if (ess) {
      const list = JSON.parse(ess) as string[];
      if (list.includes(from)) this.store.setMeta("essential_categories", JSON.stringify([...new Set(list.map((c) => (c === from ? to : c)))]));
    }
    this.store.renameCategoryRefs(from, to);
  }
  /** Merges categories into one (the first is renamed when the target is new). Rows, rules and every reference move. */
  async mergeCategories(sources: string[], target: string, opts: { group?: string } = {}) {
    const r = await this.books.mergeCategories(sources, target, opts);
    for (const s of sources) if (s !== target) this.followCategory(s, target);
    this.invalidateInvestments();
    return r;
  }
  async renameCategory(from: string, to: string) {
    const cats = await this.books.categories();
    if (![...cats.spending, ...cats.income].includes(from)) throw new Error(`No category named "${from}"`);
    if ([...cats.spending, ...cats.income].includes(to)) throw new Error(`"${to}" exists already; merge instead`);
    return this.mergeCategories([from], to);
  }
  async retireCategory(name: string) {
    const r = await this.books.retireCategory(name);
    return { name, result: r };
  }
  /**
   * Payments made from a wallet account (Bit, PayBox: FINANCE_SPEND_ONLY_ACCOUNTS) are recorded there
   * with their own payee and category. The card or bank line that paid the wallet (same amount, within
   * 5 days, a payee that names the wallet) is then marked as a transfer, so it is not counted twice.
   * Done as an edit over the row, so the file's value stays underneath and can be restored.
   */
  async linkWalletPayments(): Promise<number> {
    const wallets = [...this.spendOnlyAccounts];
    if (!wallets.length) return 0;
    const all = await this.books.ledger("1900-01-01", "2999-12-31");
    const day = (d: string) => Date.parse(d) / 86_400_000;
    const walletRe = /\bbit\b|ביט|paybox|פייבוקס/i;
    const lines = all.filter((t) => !wallets.includes(t.account) && t.amount < 0 && !t.isTransfer && t.key && walletRe.test(t.payee) && !(t.original && "category" in t.original));
    const used = new Set<string>();
    let n = 0;
    for (const w of all.filter((t) => wallets.includes(t.account) && t.amount < 0)) {
      const hit = lines.find((l) => !used.has(l.key!) && l.amount === w.amount && Math.abs(day(l.date) - day(w.date)) <= 5);
      if (!hit) continue;
      used.add(hit.key!);
      if (hit.category === TRANSFER_CATEGORY) continue;
      this.store.setTxnEdit(hit.key!, { category: TRANSFER_CATEGORY }, "wallet-link");
      n++;
    }
    if (n) log(`wallet payments: ${n} card or bank lines that paid a wallet payment marked as transfers`);
    return n;
  }
  /**
   * A category plan, applied once (its id is remembered). Steps run in order:
   *  merge {from: [...], to, group?}   rows, rules and references move; the first source is renamed when "to" is new
   *  split {from, match, to}           rows of "from" whose payee matches the pattern move to "to"; their payees get a rule
   *  group {from, group, to}           rows of "from" that the screen puts in a display group move to "to"; their payees get a rule
   *  payee {payee, to}                 all rows of a payee move, with a rule for later imports
 *  payeeRule {payee, to}             only the payee's rule for later imports changes; its rows stay
 *  create {to}                       a new, empty spending category
   *  retire {name}                     removed when empty, else hidden
   */
  async applyCategoryPlan(plan: { id: string; steps: Array<Record<string, unknown>> }, journalDir?: string) {
    const done = JSON.parse(this.store.getMeta("category_plans_done") ?? "[]") as string[];
    if (done.includes(plan.id)) return { id: plan.id, skipped: true, log: [] as string[] };
    const out: string[] = [];
    // The way back: every row's category before the plan, the category lists and the settings that name categories.
    const before = await this.books.ledger("1900-01-01", "2999-12-31");
    const journal = {
      id: plan.id,
      at: new Date().toISOString(),
      categories: await this.books.categories(),
      rows: before.filter((t) => t.importedId).map((t) => ({ account: t.account, importedId: t.importedId!, category: t.category ?? null, income: !!t.categoryIsIncome })),
      meta: Object.fromEntries(["category_aliases", "category_groups", "category_styles", "essential_categories"].map((k) => [k, this.store.getMeta(k)])),
      edits: [...this.store.txnEdits().entries()].filter(([, e]) => e.category != null).map(([key, e]) => ({ key, category: e.category })),
      budgets: await this.budgetSnapshot(before),
    };
    if (journalDir) {
      mkdirSync(journalDir, { recursive: true });
      writeFileSync(join(journalDir, `category-plan-${plan.id.replace(/[^\w.-]/g, "_")}.json`), JSON.stringify(journal));
    }
    this.store.setMeta(`category_plan_journal:${plan.id}`, JSON.stringify({ ...journal, rows: undefined, rowsFile: journalDir ? `category-plan-${plan.id.replace(/[^\w.-]/g, "_")}.json` : null }));
    const rowsOf = async () => (await this.books.ledger("1900-01-01", "2999-12-31")).filter((t) => t.importedId);
    const moveWithRules = async (rows: LedgerTxn[], to: string) => {
      const n = await this.books.moveRows(rows.map((t) => ({ account: t.account, importedId: t.importedId! })), to);
      const cats = await this.books.categories();
      for (const p of new Set(rows.map((t) => t.payee))) await this.books.setPayeeCategory(p, to, cats.income.includes(to), { ruleOnly: true });
      return n;
    };
    for (const s of plan.steps) {
      if (s.op === "merge") {
        const r = await this.mergeCategories(s.from as string[], String(s.to), s.group ? { group: String(s.group) } : {});
        out.push(`merge → ${r.target}: ${r.moved} rows moved${r.renamed ? `, renamed from ${r.renamed}` : ""}${r.removed.length ? `, removed ${r.removed.join(", ")}` : ""}`);
      } else if (s.op === "split") {
        const re = new RegExp(String(s.match), "i");
        const rows = (await rowsOf()).filter((t) => t.category === s.from && re.test(t.payee));
        out.push(`split ${s.from} → ${s.to}: ${await moveWithRules(rows, String(s.to))} rows, ${new Set(rows.map((t) => t.payee)).size} payees`);
      } else if (s.op === "group") {
        const map = normalizeMap(JSON.parse(this.store.getMeta("category_groups") ?? "null") as Partial<GroupMap> | null, this.groupRules());
        const rows = (await rowsOf()).filter((t) => t.category === s.from && groupOf(map, t) === s.group);
        out.push(`group ${s.group} of ${s.from} → ${s.to}: ${await moveWithRules(rows, String(s.to))} rows, ${new Set(rows.map((t) => t.payee)).size} payees`);
      } else if (s.op === "payee") {
        const rows = (await rowsOf()).filter((t) => t.payee === s.payee);
        out.push(`payee → ${s.to}: ${await moveWithRules(rows, String(s.to))} rows`);
      } else if (s.op === "create") {
        await this.books.moveRows([], String(s.to));
        out.push(`create ${s.to}`);
      } else if (s.op === "payeeRule") {
        try {
          const r = await this.books.setPayeeCategory(String(s.payee), String(s.to), false, { ruleOnly: true });
          out.push(`payee rule → ${s.to}: ${r.rule}`);
        } catch (e) {
          out.push(`payee rule → ${s.to}: skipped (${(e as Error).message})`);
        }
      } else if (s.op === "retire") {
        out.push(`retire ${s.name}: ${(await this.books.retireCategory(String(s.name)))}`);
      } else throw new Error(`unknown step ${String(s.op)}`);
    }
    this.store.setMeta("category_plans_done", JSON.stringify([...done, plan.id]));
    this.invalidateInvestments();
    return { id: plan.id, skipped: false, log: out };
  }
  /** Every month's budgets, from the first month with rows to a year after the last (as the comparison checks them). */
  private async budgetSnapshot(rows: LedgerTxn[]) {
    const out: Record<string, Record<string, number>> = {};
    const ms = rows.map((t) => t.date.slice(0, 7)).sort();
    if (!ms.length) return out;
    const last = ms[ms.length - 1];
    const end = `${Number(last.slice(0, 4)) + 1}${last.slice(4)}`;
    for (let m = ms[0]; m <= end; m = nextMonth(m)) {
      const b = await this.books.budgets(m);
      if (b.size) out[m] = Object.fromEntries(b);
    }
    return out;
  }
  /** Puts every row back in the category it had before a plan, and the settings that name categories. Payee rules stay as they are. */
  async revertCategoryPlan(id: string, journalDir: string) {
    const file = join(journalDir, `category-plan-${id.replace(/[^\w.-]/g, "_")}.json`);
    const j = JSON.parse(readFileSync(file, "utf8")) as { categories: { spending: string[]; income: string[] }; rows: Array<{ account: string; importedId: string; category: string | null; income: boolean }>; meta: Record<string, string | null>; edits: Array<{ key: string; category: string }>; budgets?: Record<string, Record<string, number>> };
    const now = await this.books.ledger("1900-01-01", "2999-12-31");
    const cur = new Map(now.filter((t) => t.importedId).map((t) => [`${t.account}\u0001${t.importedId}`, t]));
    const byCat = new Map<string, { income: boolean; rows: Array<{ account: string; importedId: string }> }>();
    for (const r of j.rows) {
      if (!r.category) continue;
      const t = cur.get(`${r.account}\u0001${r.importedId}`);
      if (!t || (t.category === r.category && !!t.categoryIsIncome === r.income)) continue;
      const k = `${r.income ? 1 : 0}\u0001${r.category}`;
      if (!byCat.has(k)) byCat.set(k, { income: r.income, rows: [] });
      byCat.get(k)!.rows.push({ account: r.account, importedId: r.importedId });
    }
    let moved = 0;
    for (const [k, v] of byCat) moved += await this.books.moveRows(v.rows, k.split("\u0001")[1], { income: v.income });
    const had = new Set([...j.categories.spending, ...j.categories.income]);
    const nowCats = await this.books.categories();
    const retired: string[] = [];
    for (const c of [...nowCats.spending, ...nowCats.income]) if (!had.has(c)) retired.push(`${c}: ${await this.books.retireCategory(c)}`);
    // Budgets as they were: each month's amounts back, and 0 where a category had none.
    let budgetMonths = 0;
    if (j.budgets) {
      const nowRows = await this.books.ledger("1900-01-01", "2999-12-31");
      const after = await this.budgetSnapshot(nowRows);
      for (const m of new Set([...Object.keys(j.budgets), ...Object.keys(after)])) {
        const was = j.budgets[m] ?? {}, is = after[m] ?? {};
        const items = [...new Set([...Object.keys(was), ...Object.keys(is)])].filter((c) => (was[c] ?? 0) !== (is[c] ?? 0)).map((c) => ({ category: c, amount: was[c] ?? 0 }));
        if (items.length) { await this.books.setMonthlyBudgets(items, m, m); budgetMonths++; }
      }
    }
    for (const [k, v] of Object.entries(j.meta)) if (v != null) this.store.setMeta(k, v);
    for (const e of j.edits) this.store.setTxnEdit(e.key, { category: e.category }, "plan-revert");
    const done = (JSON.parse(this.store.getMeta("category_plans_done") ?? "[]") as string[]).filter((x) => x !== id);
    this.store.setMeta("category_plans_done", JSON.stringify(done));
    this.invalidateInvestments();
    return { id, moved, retired, budgetMonths };
  }

  /**
   * Actual's category learning (src/vendor/actual/learn.ts): after a row's category changes, if 3 of
   * the payee's latest 5 rows share a category, that becomes the payee's rule for rows imported
   * later. Stored rows are not changed.
   */
  private async learnPayeeCategory(all: LedgerTxn[], key: string, raw: LedgerTxn) {
    const from = addDays(raw.date, -LEARN_WINDOW_DAYS), to = addDays(new Date().toISOString().slice(0, 10), LEARN_WINDOW_DAYS);
    const mine = all
      .filter((t) => (t.original?.payee ?? t.payee) === raw.payee && !t.isTransfer && !t.isOpening && (t.original?.date ?? t.date) >= from && (t.original?.date ?? t.date) <= to)
      .sort((x, y) => (x.date < y.date ? 1 : x.date > y.date ? -1 : 0))
      .slice(0, LEARN_LATEST);
    if (!mine.some((t) => t.key === key)) return null;
    const category = getProbableCategory(mine);
    if (!category) return null;
    const cats = await this.books.categories();
    const r = await this.books.setPayeeCategory(raw.payee, category, cats.income.includes(category), { ruleOnly: true });
    return r.rule === "kept" ? null : { payee: raw.payee, category, rule: r.rule };
  }

  /** Takes an edit back (all fields, or the ones named): the row shows the file's values again. */
  async revertRow(key: string, fields?: Array<"payee" | "category" | "amount" | "date" | "notes">, by = "") {
    await this.rawRow(key);
    const all = ["payee", "category", "amount", "date", "notes"] as const;
    const patch: Record<string, null> = {};
    for (const f of fields?.length ? fields : all) patch[f] = null;
    this.store.setTxnEdit(key, patch, by || "revert");
    return { row: await this.findRow(key) };
  }

  /** Puts every row of a merchant in a category, now and on later imports, and drops single-row category edits of it. */
  async applyMerchantCategory(payee: string, picked: string, by: string) {
    if (isWalletName(payee)) throw new Error(walletRuleRefusal(payee));
    const category = await this.pickedCategory(picked);
    const r = await this.books.setPayeeCategory(payee, category);
    const all = await this.books.ledger("1900-01-01", "2999-12-31");
    let cleared = 0;
    for (const t of all) {
      if ((t.original?.payee ?? t.payee) === payee && t.original && "category" in t.original && t.key) {
        this.store.setTxnEdit(t.key, { category: null }, by);
        cleared++;
      }
    }
    return { ...r, singleEditsCleared: cleared };
  }

  /** A payee rule for a merchant (every later row in one category); never for a wallet app. */
  async setPayeeCategory(payee: string, category: string, income?: boolean) {
    if (isWalletName(payee)) throw new Error(walletRuleRefusal(payee));
    return this.books.setPayeeCategory(payee, category, income);
  }
  async setPayeeCategories(items: Array<{ payee: string; category: string; income?: boolean }>) {
    const wallets = items.filter((i) => isWalletName(i.payee));
    const rest = await this.books.setPayeeCategories(items.filter((i) => !isWalletName(i.payee)));
    return [...rest, ...wallets.map((w) => ({ payee: w.payee, error: walletRuleRefusal(w.payee) }))];
  }

  /** The payee rules that set a category on later imports (one per payee, or per payee and amount). */
  async payeeRules() {
    return (await this.books.payeeRules()).map((r) => ({ ...r, wallet: isWalletName(r.payee) }));
  }
  /** Removes the payee rules of these payees (rows already stored keep their category); returns what was removed, for the way back. */
  async removePayeeRules(payees: string[]) {
    return this.books.removePayeeRules(payees);
  }
  /** The way back from removePayeeRules: its list, put back as it was (wallet names included). */
  async restorePayeeRules(rules: Array<{ payee: string; amount: number | null; category: string }>) {
    return this.books.restorePayeeRules(rules);
  }

  private async findRow(key: string) {
    const all = await this.books.ledger("1900-01-01", "2999-12-31");
    return all.find((t) => t.key === key) ?? null;
  }
  /** The row as the ledger holds it (the file's values, before any edit). */
  private async rawRow(key: string): Promise<LedgerTxn> {
    const inner = (this.books as { inner?: Ledger }).inner ?? this.books;
    const rows = await inner.ledger("1900-01-01", "2999-12-31");
    const keys = rowKeys(rows);
    const i = keys.indexOf(key);
    if (i < 0) throw new Error("no such row");
    return rows[i];
  }

  /** Where the money went in a month, by display group (tracking only, no budget). */
  async trackingMonth(month?: string) {
    const { all, to } = await this.dataEnd();
    const cov = coverage(all, to, this.spendOnlyAccounts);
    const m = month && /^\d{4}-\d{2}$/.test(month) && month <= to.slice(0, 7) ? month : to.slice(0, 7);
    const map = normalizeMap(JSON.parse(this.store.getMeta("category_groups") ?? "null") as Partial<GroupMap> | null, this.groupRules());
    const cache = new Map<string, ReturnType<typeof detectRecurring>>();
    const recurringAsOf = (d: string) => { if (!cache.has(d)) cache.set(d, detectRecurring(all, d)); return cache.get(d)!; };
    const first = all.reduce((a, t) => (!t.isOpening && t.date < a ? t.date : a), to);
    return { ...trackingView(all, { month: m, dataUpTo: to, completeUpTo: cov.completeUpTo, missingNote: coverageNote(cov), recurringAsOf, map }), missing: cov.missing.map((x) => ({ source: x.account.replace(/^פירוט\s+/, ""), last: x.last })), firstMonth: first.slice(0, 7), lastMonth: to.slice(0, 7), empty: all.every((t) => t.isOpening) };
  }

  /** Categories never suggested as a place to cut: the instance's own list, plus every category with a fixed charge. */
  essentialCategories(): string[] {
    const stored = this.store.getMeta("essential_categories");
    if (stored) return JSON.parse(stored) as string[];
    return (this.env.FINANCE_ESSENTIAL_CATEGORIES ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  }

  setEssentialCategories(list: string[]) {
    this.store.setMeta("essential_categories", JSON.stringify([...new Set(list.map((x) => x.trim()).filter(Boolean))]));
    return { essential: this.essentialCategories() };
  }

  /**
   * Planned costs (from the calendar or by hand). Confirmed ones whose real charge has arrived are
   * marked done here, so they stop counting.
   */
  async plannedView() {
    const { all } = await this.dataEnd();
    const list = this.store.plannedExpenses();
    for (const [id, m] of matchPlanned(all, list)) this.store.updatePlanned(id, { status: "done", matched: m });
    const items = this.store.plannedExpenses();
    const open = openPlanned(items);
    return {
      calendarCheckedAt: this.store.getMeta("calendar_checked_at"),
      items,
      openTotal: open.reduce((s, p) => s + p.amount!, 0),
      waitingForAmount: items.filter((p) => p.status === "suggested").length,
    };
  }

  /**
   * Adds planned costs, or updates the ones already known (by ref). With window, items of that
   * source in the window that this read no longer returned are marked cancelled.
   */
  async addPlanned(args: { source: string; items: Array<{ title: string; date: string; ref?: string; category?: string; keywords?: string[]; amount?: number }>; window?: { from: string; to: string } }, by: string) {
    const { all, to } = await this.dataEnd();
    const rows = args.items.map((it) => {
      const s = it.amount == null ? suggestAmount(all, to, { keywords: it.keywords, category: it.category }) : null;
      return { title: it.title.slice(0, 60), date: it.date, category: it.category ?? null, amount: it.amount ?? null, suggestedAmount: s?.amount ?? null, basedOn: s?.basedOn ?? 0, source: args.source, sourceRef: it.ref ?? null };
    });
    const res = this.store.upsertPlanned(rows, by);
    const cancelled = args.window ? this.store.cancelMissing(args.source, args.window.from, args.window.to, rows.map((r) => r.sourceRef).filter((x): x is string => !!x)) : 0;
    if (args.source === "calendar") this.store.setMeta("calendar_checked_at", new Date().toISOString());
    return { results: res.map((r, i) => ({ ...r, title: rows[i].title, date: rows[i].date, suggestedAmount: rows[i].suggestedAmount, basedOnRows: rows[i].basedOn })), cancelled };
  }

  updatePlanned(id: number, patch: { title?: string; date?: string; amount?: number | null; category?: string | null; status?: PlannedStatus }) {
    if (patch.status === "confirmed") {
      const cur = this.store.plannedExpenses().find((p) => p.id === id);
      if (!cur) throw new Error(`No planned expense ${id}`);
      if ((patch.amount ?? cur.amount) == null) throw new Error("Confirming needs an amount");
    }
    const r = this.store.updatePlanned(id, patch);
    if (!r) throw new Error(`No planned expense ${id}`);
    return r;
  }

  /**
   * Whether a cost fits: what is left of the month's flexible budget after fixed charges still due
   * and confirmed planned costs, the category's own budget, where the money could come from (never
   * an essential category) and the bank's lowest balance in the next 30 days.
   */
  async canAfford(args: { amount: number; category?: string | null; date?: string }) {
    const { all, to } = await this.dataEnd();
    const d = args.date && /^\d{4}-\d{2}-\d{2}$/.test(args.date) ? args.date : today();
    const m = d.slice(0, 7), cur = to.slice(0, 7);
    if (m < cur) throw new Error("Only this month or a later one");
    const recurring = detectRecurring(all, to);
    const planned = openPlanned((await this.plannedView()).items).filter((p) => p.date.slice(0, 7) === m);
    const plannedByCategory = new Map<string, number>();
    for (const p of planned) if (p.category) plannedByCategory.set(p.category, (plannedByCategory.get(p.category) ?? 0) + p.amount!);
    const budgets = await this.books.budgets(m).catch(() => new Map<string, number>());
    let left: number, partial = false, partialNote: string | null = null;
    if (m === cur) {
      const p = await this.paceView(m);
      left = p.leftAfterPlanned;
      partial = p.partial;
      partialNote = p.partialNote;
    } else {
      const fixed = recurring.filter((r) => (r.kind === "recurring" && r.every === "month") || (r.kind === "installment" && (r.remaining ?? 0) > 0)).reduce((s, r) => s + r.amount, 0);
      const budget = [...budgets.values()].reduce((a, b) => a + b, 0);
      const flex = budget > 0 ? budget - fixed : (await this.paceView()).averageFlexible ?? 0;
      left = flex - planned.reduce((s, p) => s + p.amount!, 0);
    }
    const rows = budgetVsActual(all, m, m === cur ? to : `${m}-01`, budgets).rows.map((r) => (m === cur ? r : { ...r, spent: 0 }));
    const essential = new Set([...this.essentialCategories(), ...recurring.filter((r) => r.category).map((r) => r.category!)]);
    let bankLow: { date: string; balance: number } | null = null;
    const fc = await this.forecastView(30);
    if (d <= fc.to) {
      const after = fc.points.filter((pt) => pt.date >= d);
      if (after.length) bankLow = after.reduce((lo, pt) => (pt.balance < lo.balance ? pt : lo), after[0]);
    }
    return affordability({ amount: args.amount, date: d, category: args.category ?? null, left, budgetRows: rows, plannedByCategory, essential, bankLow, partial, partialNote });
  }


  rental: ReturnType<typeof parseRental>;

  async rentalView() {
    const { all, to } = await this.dataEnd();
    return rentalView(all, to, this.rental);
  }

  async excessCashView() {
    const { all, to } = await this.dataEnd();
    const months = Number(this.env.FINANCE_CASH_BUFFER_MONTHS) || 3;
    return excessCash(all, to, this.bankAccounts(all), months);
  }

  async goalsView() {
    const { all, to } = await this.dataEnd();
    const chart = (await this.investmentChart()).points;
    const cash = this.forNetWorth(all).filter((t) => !t.detailOnly);
    const valueAt = (source: string, date: string): number | null => {
      const inv = () => {
        if (!chart) return null;
        let v = 0;
        for (const p of chart) {
          if (p.date > date) break;
          v = p.value;
        }
        return v;
      };
      if (source === "investments") return inv();
      const cashAt = (acct?: string) => cash.filter((t) => t.date <= date && (!acct || t.account === acct)).reduce((s, t) => s + t.amount, 0) / 100;
      if (source === "netWorth") return cashAt() + (inv() ?? 0);
      if (source.startsWith("account:")) return cashAt(source.slice(8));
      return null;
    };
    const goals = this.store.goals();
    return {
      available: goals.length > 0,
      reason: goals.length ? undefined : "No savings goals set yet.",
      goals: goalsView(goals, to, valueAt),
    };
  }

  pensionView() {
    return pensionView(this.store.pensionProducts<PensionProduct>(), this.store.pensionMarket<PensionMarket>());
  }

  async taxView(year?: number) {
    const y = year ?? Number(today().slice(0, 4)) - 1;
    const all = await this.ledgerWithCharges(`${y}-01-01`, `${y}-12-31`);
    return taxChecklist(all, y);
  }

  /** Saves each alert not raised before as its own report (kind "alert"). */
  async saveNewAlerts(author: string, asOf?: string) {
    const { alerts } = await this.alerts(asOf);
    const fresh = this.store.newAlertKeys(alerts.map((a) => a.key));
    let saved = 0;
    for (const a of alerts) {
      if (!fresh.has(a.key)) continue;
      this.store.writeReport({ author, kind: "alert", title: a.title, body: a.detail, data: a });
      saved++;
    }
    return { found: alerts.length, saved, alerts: alerts.filter((a) => fresh.has(a.key)) };
  }

  /** Holdings with what to search for, for any agent that brings news; and the search words kept on the server. */
  async newsTargets(): Promise<{ targets: Array<NewsTarget & { symbol: string; dataSource: string; value: number }>; reason?: string }> {
    if (!this.investments) return { targets: [], reason: "Investments are not set up on this server." };
    const terms = this.store.newsTerms();
    const holdings = await this.investments.holdings();
    return {
      targets: holdings
        .filter((h) => h.quantity > 0)
        .sort((a, b) => b.value - a.value)
        .map((h) => {
          const term = terms.get(h.symbol) ?? terms.get(h.name) ?? null;
          const isManual = h.dataSource === "MANUAL";
          return {
            symbol: h.symbol,
            dataSource: h.dataSource,
            value: h.value,
            label: term ?? h.name,
            ticker: isManual ? null : h.symbol,
            query: term ?? (isManual ? null : h.name),
          };
        }),
    };
  }

  async news(days = 7) {
    const { targets, reason } = await this.newsTargets();
    if (!targets.length) return { items: [], checked: [], errors: reason ? [reason] : [], missingSearchWords: [] as string[] };
    if (this.env.FINANCE_NEWS?.trim() === "0") return { items: [], checked: [], errors: ["News is switched off on this server (FINANCE_NEWS=0)."], missingSearchWords: [] as string[] };
    const missing = targets.filter((t) => !t.ticker && !t.query).map((t) => t.symbol);
    const res = await fetchNews(targets, addDays(today(), -days));
    return { ...res, missingSearchWords: missing };
  }

  /** Hand-entered prices that jumped inside [from, to] after a long gap: their catch-up is not the period's gain. */
  private async manualHoldings(): Promise<ManualHolding[]> {
    if (!this.investments) return [];
    const holdings = (await this.investments.holdings()).filter((h) => h.dataSource === "MANUAL" && h.quantity > 0);
    const manual: ManualHolding[] = [];
    for (const h of holdings) manual.push({ ...h, name: this.holdingName(h), points: await this.investments.pricePoints(h.dataSource, h.symbol) });
    return manual;
  }

  private async stale(from: string, to: string): Promise<{ list: ReturnType<typeof stalePrices>; checked: boolean }> {
    if (!this.investments) return { list: [], checked: true };
    try {
      return { list: stalePrices(await this.manualHoldings(), from, to), checked: true };
    } catch (e) {
      log(`price dates could not be read: ${(e as Error).message}`);
      return { list: [], checked: false };
    }
  }

  /** Steps in the investment value over the last year that are a hand-entered price catching up. */
  async priceSteps(since = addDays(today(), -366)) {
    try {
      return priceJumps(await this.manualHoldings(), since);
    } catch {
      return [];
    }
  }

  /** The weekly report's numbers and body; saved as kind "weekly" when `save` is set. */
  async weeklyReport(args: { asOf?: string; save?: boolean; author?: string; withNews?: boolean } = {}) {
    const { all, to, dataUpTo } = await this.dataEnd(args.asOf);
    const week = weekSummary(all, to);
    const month = incomeVsExpenses(all, to);
    const budgets = await this.books.budgets(to.slice(0, 7)).catch(() => new Map<string, number>());
    const mtd = spendingInRange(all, `${to.slice(0, 7)}-01`, to).sums;
    const budgetRows = [...budgets.entries()]
      .map(([category, budget]) => {
        const spent = Math.max(0, mtd.get(category) ?? 0);
        return { category, budget, spent, pct: Math.round((spent / budget) * 100) };
      })
      .sort((a, b) => b.pct - a.pct);
    const budgetTotal = budgetRows.reduce((s, b) => s + b.budget, 0) || null;
    // Net worth on the same basis and date as the dashboard: bank balances up to the last day with
    // data, investments at today's value.
    const nwDate = today();
    const nw = netWorthTrend(this.forNetWorth(all), nwDate, (await this.investmentChart()).points, 1).current.total;
    const cov = coverage(all, to, this.spendOnlyAccounts);
    const last = this.store.lastReport("weekly");
    const lastNw = (last?.data as { netWorth?: number } | undefined)?.netWorth;
    const inv = investmentsVsLastWeek((await this.investmentChart()).points, (await this.investmentChart()).reason);
    const stale = inv.available && inv.weekAgoDate && inv.asOf ? await this.stale(inv.weekAgoDate, inv.asOf) : { list: [], checked: true };
    const catchUp = stale.list.reduce((s, x) => s + x.catchUp, 0);
    const news = args.withNews === false ? { items: [], checked: [], errors: [] } : await this.news(7).catch((e) => ({ items: [], checked: [], errors: [(e as Error).message] }));
    const data: WeeklyReportData = {
      asOf: to,
      dataUpTo,
      week,
      month: { month: month.month, income: month.income, expenses: month.expenses, net: month.net, budgetTotal },
      budgets: budgetRows,
      netWorth: { total: nw, changeSinceLastReport: typeof lastNw === "number" ? nw - lastNw : null, date: nwDate, cashUpTo: dataUpTo },
      coverage: cov,
      investments: {
        available: inv.available,
        reason: inv.reason,
        value: inv.valueNow,
        gainWeek: inv.gainWeek,
        gainWeekAdjusted: inv.gainWeek != null ? Math.round((inv.gainWeek - catchUp) * 100) / 100 : undefined,
        stalePrices: stale.list,
        pricesChecked: stale.checked,
      },
      alerts: (await this.alerts(to)).alerts,
      news: { items: news.items, checked: news.checked, errors: news.errors },
    };
    const body = renderWeekly(data);
    const title = `דוח שבועי ${heDate(week.range[0])} עד ${heDate(week.range[1])}`;
    const saved = args.save
      ? this.store.writeReport({
          author: args.author ?? "server",
          kind: "weekly",
          title,
          body,
          data: {
            ...data,
            income: data.month.income,
            expenses: data.month.expenses,
            net: data.month.net,
            netWorth: nw,
            investmentsValue: data.investments.value ?? null,
            topCategories: week.topCategories,
          },
        })
      : null;
    // A few lines any agent can send to a chat as they are.
    const ilsS = (a: number) => `₪${Math.round(a / 100).toLocaleString("en-US")}`;
    const note = coverageNote(cov);
    const short = [
      ...(note ? [`הנתונים חלקיים: ${note}, ולכן ההוצאות נמוכות מהאמת ואין השוואה.`] : []),
      note ? `השבוע: הוצאות ידועות ${ilsS(week.spending)}.` : `השבוע: הוצאות ${ilsS(week.spending)} (שבוע קודם ${ilsS(week.previousSpending)}).`,
      `החודש עד ${heDate(to)}: הוצאות ${note ? "ידועות " : ""}${ilsS(month.expenses)}${budgetTotal && !note ? ` מתוך תקציב ${ilsS(budgetTotal)}` : ""}${note ? "" : `, נטו ${month.net >= 0 ? "+" : "−"}${ilsS(Math.abs(month.net))}`}.`,
      data.alerts.length ? `${data.alerts.length} דברים לתשומת לב, הראשון: ${data.alerts[0].title}.` : "אין חריגות השבוע.",
    ].join("\n");
    return { title, body, short, data, saved: saved ? { id: saved.id, createdAt: saved.createdAt } : null };
  }

  /**
   * Card 4 with the week's gain as the market's: a hand-entered price that was updated after a long
   * gap is the price catching up on earlier weeks, so its jump is shown apart and left out.
   */
  private async investmentsCard(points: ChartPoint[] | null, reason?: string) {
    const card = investmentsVsLastWeek(points, reason);
    if (!card.available || !card.weekAgoDate || !card.asOf || card.gainWeek == null) return card;
    const stale = await this.stale(card.weekAgoDate, card.asOf);
    const catchUp = Math.round(stale.list.reduce((s, x) => s + x.catchUp, 0) * 100) / 100;
    const gain = Math.round((card.gainWeek - catchUp) * 100) / 100;
    return {
      ...card,
      gainWeek: gain,
      gainWeekPct: card.valueWeekAgo ? Math.round((gain / card.valueWeekAgo) * 10000) / 100 : null,
      gainWeekWithCatchUp: card.gainWeek,
      priceCatchUp: catchUp,
      stalePrices: stale.list.map((x) => ({ name: x.name, updatedDate: x.updatedDate, previousDate: x.previousDate, catchUp: x.catchUp })),
      pricesChecked: stale.checked,
    };
  }

  /** Holdings with readable names (the code stays in "code"). */
  async holdings() {
    if (!this.investments) throw new Error("Investments are not set up on this server.");
    return (await this.investments.holdings()).map((h) => {
      const name = this.holdingName(h);
      return { ...h, name, code: name !== h.name ? h.name : null };
    });
  }

  /** Readable name for a holding: the name kept on the server, else the one it was recorded with. */
  private holdingName(h: { symbol: string; name: string }) {
    const names = this.store.holdingNames();
    return names.get(h.symbol) ?? names.get(h.name) ?? h.name;
  }

  private portfolioCache: { at: number; range: string; value: unknown } | null = null;

  /** Drops the investment figures kept for 5 minutes, after prices, names or activities change. */
  invalidateInvestments() {
    this.portfolioCache = null;
  }

  private fxCache: { at: number; value: { rate: number; date: string; source: string } | null } | null = null;
  /**
   * The Bank of Israel representative dollar rate, through the free Frankfurter API (provider BOI).
   * Kept 6 hours; null when it can't be read.
   */
  async boiUsdRate(): Promise<{ rate: number; date: string; source: string } | null> {
    if (this.fxCache && Date.now() - this.fxCache.at < 6 * 3600_000) return this.fxCache.value;
    let value: { rate: number; date: string; source: string } | null = null;
    try {
      const res = await fetch("https://api.frankfurter.dev/v2/rate/usd/ils?providers=BOI", { signal: AbortSignal.timeout(8000), headers: { accept: "application/json" } });
      if (res.ok) {
        const j = (await res.json()) as { rate?: number; date?: string } | Array<{ rate?: number; date?: string }>;
        const r = Array.isArray(j) ? j[0] : j;
        if (r && typeof r.rate === "number" && r.rate > 1 && r.rate < 10 && typeof r.date === "string") value = { rate: r.rate, date: r.date.slice(0, 10), source: "בנק ישראל, שער יציג" };
      }
    } catch {
      value = null;
    }
    this.fxCache = { at: Date.now(), value };
    return value;
  }

  /** Yahoo's public chart endpoint for one symbol: the price with its time, and daily closes. */
  private chartCache = new Map<string, { at: number; value: { quote: Quote; closes: Close[]; raw: Close[] } | null }>();
  async yahooChart(symbol: string, range: string, maxAgeMs: number) {
    const key = `${symbol}|${range}`;
    const hit = this.chartCache.get(key);
    if (hit && Date.now() - hit.at < maxAgeMs) return hit.value;
    let value: { quote: Quote; closes: Close[]; raw: Close[] } | null = null;
    try {
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=1d&includePrePost=false`;
      const res = await fetch(url, { signal: AbortSignal.timeout(10_000), headers: { accept: "application/json", "user-agent": "Mozilla/5.0 (finance-plugin)" } });
      if (res.ok) value = parseChart((await res.json()) as never);
      else logDetail(`market data: ${symbol} answered ${res.status}`);
    } catch (e) {
      logDetail(`market data: ${symbol} failed: ${(e as Error).message}`);
    }
    this.chartCache.set(key, { at: Date.now(), value });
    return value;
  }

  /** Daily prices and the dollar rate for the server's own investments engine (same sources as the page). */
  marketFeed(): MarketFeed {
    return {
      history: async (symbol, from) => {
        const days = (Date.now() - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
        const range = days <= 5 ? "5d" : days <= 85 ? "3mo" : days <= 360 ? "1y" : days <= 725 ? "2y" : days <= 1820 ? "5y" : "max";
        const ch = await this.yahooChart(symbol, range, 60 * 60_000);
        return ch ? { currency: ch.quote.currency, price: ch.quote.price, closes: ch.raw } : null;
      },
      usd: (from) => this.boiUsdSeries(from),
    };
  }

  /** The Bank of Israel dollar rate for every business day from a date, through Frankfurter. */
  private fxSeriesCache: { at: number; from: string; value: Array<{ date: string; rate: number }> } | null = null;
  async boiUsdSeries(from: string): Promise<Array<{ date: string; rate: number }>> {
    if (this.fxSeriesCache && this.fxSeriesCache.from <= from && Date.now() - this.fxSeriesCache.at < 6 * 3600_000) return this.fxSeriesCache.value;
    let value: Array<{ date: string; rate: number }> = [];
    try {
      const url = `https://api.frankfurter.dev/v2/rates?from=${from}&to=${today()}&base=usd&quotes=ils&providers=BOI`;
      const res = await fetch(url, { signal: AbortSignal.timeout(10_000), headers: { accept: "application/json" } });
      if (res.ok) {
        const j = (await res.json()) as unknown;
        const list = (Array.isArray(j) ? j : (j as { rates?: unknown[] }).rates ?? []) as Array<{ date?: string; rate?: number; quote?: string }>;
        value = list.filter((r) => typeof r.rate === "number" && r.rate > 1 && r.rate < 10 && typeof r.date === "string" && (!r.quote || r.quote === "ILS"))
          .map((r) => ({ date: r.date!.slice(0, 10), rate: r.rate! })).sort((a, b) => a.date.localeCompare(b.date));
      } else log(`dollar rate history answered ${res.status}`);
    } catch (e) {
      log(`dollar rate history failed: ${(e as Error).message}`);
    }
    if (value.length) this.fxSeriesCache = { at: Date.now(), from, value };
    return value;
  }

  /** The indices drawn beside the portfolio: the instance's own list, else Nasdaq 100, S&P 500 and TA-125. */
  benchmarks(): Benchmark[] {
    const raw = this.store.getMeta("benchmarks") ?? this.env.FINANCE_BENCHMARKS;
    if (raw) {
      try {
        const list = JSON.parse(raw) as Benchmark[];
        if (Array.isArray(list)) return list.filter((b) => b && b.name && Array.isArray(b.symbols) && b.symbols.length);
      } catch { /* fall back to the default */ }
    }
    return DEFAULT_BENCHMARKS;
  }

  setBenchmarks(list: Benchmark[]) {
    this.store.setMeta("benchmarks", JSON.stringify(list));
    this.portfolioCache = null;
    return { benchmarks: this.benchmarks() };
  }

  /** FINANCE_HOLDING_CLASSES: JSON {"<symbol or name>": "EQUITY" | "FIXED_INCOME" | ...}, for holdings that have no class of their own. */
  holdingClasses: Record<string, string> = (() => {
    try {
      return JSON.parse(this.env.FINANCE_HOLDING_CLASSES || "{}") as Record<string, string>;
    } catch {
      return {};
    }
  })();

  /**
   * The investments for the dashboard: holdings with readable
   * names, value, cost, gain and allocation, the date of each price, and value over time for a range.
   */
  async portfolio(range: "1d" | "wtd" | "mtd" | "ytd" | "1y" | "5y" | "max" = "1y") {
    if (!this.investments) return { available: false as const, reason: "Investments are not set up on this server." };
    if (this.portfolioCache && this.portfolioCache.range === range && Date.now() - this.portfolioCache.at < 5 * 60_000) {
      return this.portfolioCache.value as never;
    }
    const inv = this.investments;
    try {
      const [holdings, chart, boi, acts] = await Promise.all([inv.holdings(), inv.chart(range), this.boiUsdRate(), inv.activitiesFull().catch(() => [])]);
      const open = holdings.filter((h) => h.quantity > 0);
      const firstAct = acts.map((a) => a.date.slice(0, 10)).sort()[0] ?? chart.points[0]?.date ?? today();
      // From two weeks earlier, so a purchase on a weekend or holiday still finds the rate before it.
      const fxSeries = await this.boiUsdSeries(new Date(Date.parse(firstAct) - 14 * 86_400_000).toISOString().slice(0, 10));
      const fxOn = fxSeries.length ? rateOn(fxSeries) : () => null;
      const basis = costBasis(acts, fxOn);
      type Row = {
        name: string; symbol: string; code: string | null; priceSource: "manual" | "feed"; currency: string; quantity: number; price: number;
        priceTime: string | null; priceDate: string | null; market: string; marketState: "open" | "closed" | null; prevClose: number | null;
        dailyChange: number | null; dailyChangePercent: number | null; fxRate: number | null; value: number; cost: number; costSource: string;
        fees: number | null; gain: number | null; gainPercent: number | null; costWithFx: number; gainWithFx: number; gainWithFxPercent: number | null;
        engineGain: number | null; engineCost: number; allocation: number;
        assetClass: string; firstBought: string | null;
      };
      const rows: Row[] = [];
      const quotes = new Map(await Promise.all(open.filter((h) => h.dataSource === "YAHOO").map(async (h) => [h.symbol, (await this.yahooChart(h.symbol, "5d", 5 * 60_000))?.quote ?? null] as const)));
      // Dollar holdings at the Bank of Israel representative rate, as Israeli banks show them; the
      // rate the investments store worked with is kept beside it, so a gap can be explained.
      let fxAdjustment = 0;
      let engineUsdRate: number | null = null;
      for (const h of open) {
        let priceDate: string | null = null;
        try {
          const pts = (await inv.pricePoints(h.dataSource, h.symbol)).filter((p) => p.from === "market");
          priceDate = pts.at(-1)?.date ?? null;
        } catch {
          priceDate = null;
        }
        if (h.currency === "USD" && h.quantity > 0 && h.marketPrice > 0) engineUsdRate = Math.round((h.value / (h.quantity * h.marketPrice)) * 10000) / 10000;
        const usd = boi ? boi.rate : engineUsdRate;
        // The price with its own time where the feed gives one; a hand-entered price has only a date.
        const q = quotes.get(h.symbol) ?? null;
        const cur = q?.currency ?? h.currency;
        const unit = (x: number) => (cur === "ILA" ? x / 100 : cur === "USD" ? (usd ? x * usd : NaN) : x);
        const price = q ? q.price : h.marketPrice;
        let value = h.value;
        if (q && Number.isFinite(unit(h.quantity * q.price))) value = Math.round(unit(h.quantity * q.price) * 100) / 100;
        else if (h.currency === "USD" && boi && h.marketPrice > 0) value = Math.round(h.quantity * h.marketPrice * boi.rate * 100) / 100;
        fxAdjustment += value - h.value;
        // Change since purchase: value now minus what the units held now cost (average cost, fees
        // included, dollars at the rate of each purchase day), as a percent of that cost.
        const b = basis.get(h.symbol);
        const matches = !!b && Math.abs(b.quantity - h.quantity) < 1e-6;
        // As a bank shows it: the price paid in the holding's own currency (fees out), in shekels at today's rate.
        const local = matches ? (b!.localCurrency === "USD" ? (usd ? b!.localCost * usd : null) : b!.localCurrency === "ILS" ? b!.localCost : null) : null;
        let bankCost = local != null && Number.isFinite(local) ? Math.round(local * 100) / 100 : null;
        // In shekels at each purchase day's rate, fees in: also counts what the dollar did since each purchase.
        const fxCost = matches && b!.missingFx === 0 ? Math.round(b!.cost * 100) / 100 : null;
        // A shekel holding has one cost either way, apart from the fees: if the two disagree, something
        // in the data is off, so the headline figure is not shown and the gap goes to the log.
        let costCheckFailed = false;
        if (bankCost != null && fxCost != null && b!.localCurrency === "ILS" && Math.abs(fxCost - b!.fees - bankCost) > 1) {
          logDetail(`portfolio: ${h.symbol} cost ${bankCost} vs ${fxCost} minus fees ${b!.fees} disagree; change since purchase not shown`);
          bankCost = null;
          costCheckFailed = true;
        }
        const cost = bankCost ?? h.investment;
        const costFrom = bankCost != null ? "activities" : costCheckFailed ? "unchecked" : "engine";
        const daily = q && q.prevClose ? unit(h.quantity * (q.price - q.prevClose)) : null;
        rows.push({
          name: this.holdingName(h),
          symbol: h.symbol,
          code: h.name !== this.holdingName(h) ? h.name : null,
          priceSource: h.dataSource === "MANUAL" ? "manual" : "feed",
          currency: cur,
          quantity: h.quantity,
          price,
          priceTime: q?.time ?? null,
          priceDate: q?.time ? q.time.slice(0, 10) : priceDate,
          market: marketOf(h.symbol, q?.exchange ?? null),
          marketState: q?.marketState ?? null,
          prevClose: q?.prevClose ?? null,
          dailyChange: daily != null && Number.isFinite(daily) ? Math.round(daily * 100) / 100 : null,
          dailyChangePercent: q && q.prevClose ? Math.round(((q.price - q.prevClose) / q.prevClose) * 10000) / 100 : null,
          fxRate: cur === "USD" ? usd : null,
          value,
          cost,
          costSource: costFrom,
          fees: b ? Math.round(b.fees * 100) / 100 : null,
          gain: costCheckFailed ? null : Math.round((value - cost) * 100) / 100,
          gainPercent: !costCheckFailed && cost > 0 ? Math.round(((value - cost) / cost) * 10000) / 100 : null,
          costWithFx: fxCost ?? cost,
          gainWithFx: Math.round((value - (fxCost ?? cost)) * 100) / 100,
          gainWithFxPercent: (fxCost ?? cost) > 0 ? Math.round(((value - (fxCost ?? cost)) / (fxCost ?? cost)) * 10000) / 100 : null,
          // The engine's own figure, kept apart: it also counts gains already taken in sales, fees and currency moves.
          engineGain: h.gain != null ? Math.round((h.gain + (value - h.value)) * 100) / 100 : null,
          engineCost: h.investment,
          allocation: Math.round(h.allocation * 10000) / 100,
          // Hand-entered holdings often have no class: the class kept in settings, else unclassified.
          assetClass: h.assetClass ?? this.holdingClasses[h.symbol] ?? this.holdingClasses[h.name] ?? "UNCLASSIFIED",
          firstBought: h.firstBought,
        });
      }
      rows.sort((a, b) => b.value - a.value);
      const value = rows.reduce((s, r) => s + r.value, 0);
      for (const r of rows) r.allocation = value > 0 ? Math.round((r.value / value) * 10000) / 100 : 0;
      const cost = rows.reduce((s, r) => s + r.cost, 0);
      const pts = chart.points;
      const first = pts.find((p) => p.value > 0) ?? pts[0];
      const last = pts.at(-1);
      // The price time per market: the oldest price among that market's holdings, and whether it is closed.
      const markets = [...new Set(rows.map((r) => r.market))].map((m) => {
        const rs = rows.filter((r) => r.market === m);
        const timed = rs.filter((r) => r.priceTime).map((r) => r.priceTime!).sort();
        return {
          market: m,
          oldestPriceTime: timed[0] ?? null,
          oldestPriceDate: timed.length ? null : rs.map((r) => r.priceDate).filter(Boolean).sort()[0] ?? null,
          closed: rs.some((r) => r.marketState === "closed") ? true : rs.some((r) => r.marketState === "open") ? false : null,
          handEntered: rs.filter((r) => r.priceSource === "manual").map((r) => ({ name: r.name, priceDate: r.priceDate })),
        };
      });
      const known = rows.filter((r) => r.dailyChange != null);
      const dailyChange = known.reduce((s, r) => s + r.dailyChange!, 0);
      const prevValue = known.reduce((s, r) => s + r.value - r.dailyChange!, 0);
      // The comparison lines on the value chart.
      const flows = cashFlows(acts, fxOn);
      const days = pts.map((p) => ({ date: p.date, value: p.value }));
      const startDay = days.find((d) => d.value > 0)?.date ?? null;
      const yRange = range === "5y" || range === "max" ? "max" : range === "1y" || range === "ytd" ? "2y" : "3mo";
      const benchmarks = await Promise.all(this.benchmarks().map(async (bm) => {
        let line: Array<{ date: string; value: number | null }> | null = null;
        let levels: Array<{ date: string; level: number | null }> = [];
        let flowLevels: Array<{ date: string; amount: number; level: number | null }> = [];
        let used: string | null = null;
        let usdIndex = false;
        const tried: string[] = [];
        for (const sym of bm.symbols) {
          tried.push(sym);
          const ch = await this.yahooChart(sym, yRange, 60 * 60_000);
          if (!ch || ch.closes.length < 2) continue;
          usdIndex = ch.quote.currency === "USD";
          if (usdIndex && !fxSeries.length) continue;
          line = indexLine(days, flows, ch.closes, usdIndex ? fxOn : null);
          // The index level in shekels per day and on each money day, so the page can start the line on any day it draws.
          const lv = (d: string) => { const c = closeOn(ch.closes, d); if (c == null) return null; if (!usdIndex) return c; const f = fxOn(d); return f ? Math.round(c * f * 10000) / 10000 : null; };
          levels = days.map((d) => ({ date: d.date, level: lv(d.date) }));
          flowLevels = flows.map((f) => ({ ...f, level: lv(f.date) }));
          used = sym;
          break;
        }
        const lastPt = line ? [...line].reverse().find((p) => p.value != null) : undefined;
        // On the chart's last day the portfolio is the headline value (prices now, dollar at the Bank of Israel rate).
        const portAt = lastPt ? (lastPt.date === days.at(-1)?.date ? value : days.find((d) => d.date === lastPt.date)?.value ?? null) : null;
        return {
          name: bm.name,
          symbol: used,
          available: !!line,
          reason: line ? null : `no history from ${tried.join(", ")}`,
          totalReturn: used ? (bm.totalReturn ?? []).includes(used) : null,
          inDollars: usdIndex,
          points: line ?? [],
          levels,
          flows: flowLevels,
          last: lastPt && portAt != null ? { date: lastPt.date, value: lastPt.value, portfolio: portAt, gap: Math.round((portAt - lastPt.value!) * 100) / 100, gapPercent: lastPt.value ? Math.round(((portAt - lastPt.value!) / lastPt.value!) * 10000) / 100 : null } : null,
        };
      }));
      const out = {
        available: true as const,
        range,
        value,
        // The prices' own dates: the newest and the oldest among the holdings, and the time per market.
        pricesAsOf: rows.map((r) => r.priceDate).filter(Boolean).sort().at(-1) ?? null,
        oldestPriceDate: rows.map((r) => r.priceDate).filter(Boolean).sort()[0] ?? null,
        markets,
        fx: {
          usd: boi ? boi.rate : engineUsdRate,
          date: boi ? boi.date : null,
          source: boi ? boi.source : "השער של מערכת ההשקעות",
          engineRate: engineUsdRate,
          adjustment: Math.round(fxAdjustment * 100) / 100,
        },
        cost,
        // The total only when every holding's change since purchase could be worked out.
        gain: rows.some((r) => r.gain == null) ? null : Math.round((value - cost) * 100) / 100,
        gainPercent: rows.some((r) => r.gain == null) || !(cost > 0) ? null : Math.round(((value - cost) / cost) * 10000) / 100,
        costWithFx: Math.round(rows.reduce((s, r) => s + r.costWithFx, 0) * 100) / 100,
        gainWithFx: Math.round((value - rows.reduce((s, r) => s + r.costWithFx, 0)) * 100) / 100,
        gainWithFxPercent: (() => { const c = rows.reduce((s, r) => s + r.costWithFx, 0); return c > 0 ? Math.round(((value - c) / c) * 10000) / 100 : null; })(),
        engineGain: Math.round(rows.reduce((s, r) => s + (r.engineGain ?? 0), 0) * 100) / 100,
        dailyChange: known.length ? Math.round(dailyChange * 100) / 100 : null,
        dailyChangePercent: known.length && prevValue > 0 ? Math.round((dailyChange / prevValue) * 10000) / 100 : null,
        dailyChangeLeavesOut: rows.filter((r) => r.dailyChange == null).map((r) => r.name),
        rangeGain: first && last ? Math.round((last.netPerformance - first.netPerformance) * 100) / 100 : null,
        benchmarks,
        benchmarkStart: startDay,
        flows: startDay ? flows.filter((f) => f.date > startDay) : flows,
        holdings: rows,
        // The last point is the headline value, so the page never shows two values for today.
        chart: pts.map((p, i) => ({ date: p.date, value: i === pts.length - 1 && p.value > 0 ? value : p.value, invested: p.totalInvestment, gain: p.netPerformance })),
        byClass: Object.entries(
          rows.reduce<Record<string, number>>((acc, r) => {
            const k = r.assetClass;
            acc[k] = (acc[k] ?? 0) + r.value;
            return acc;
          }, {}),
        ).map(([assetClass, v]) => ({ assetClass, value: v, share: value > 0 ? Math.round((v / value) * 1000) / 10 : 0 })),
        // The same list as the dashboard and the weekly report: hand-entered prices updated this week after a long gap.
        stalePrices: (await (async () => {
          const wk = investmentsVsLastWeek(pts, undefined);
          return wk.available && wk.weekAgoDate && wk.asOf ? this.stale(wk.weekAgoDate, wk.asOf) : { list: [] as Awaited<ReturnType<FinanceService["stale"]>>["list"] };
        })()).list.map((x) => ({ name: x.name, updatedDate: x.updatedDate, previousDate: x.previousDate, catchUp: x.catchUp })),
        // Hand-entered prices not updated for over a month.
        oldPrices: rows.filter((r) => r.priceSource === "manual" && r.priceDate && Date.parse(r.priceDate) < Date.now() - 31 * 86_400_000).map((r) => ({ name: r.name, priceDate: r.priceDate })),
      };
      this.portfolioCache = { at: Date.now(), range, value: out };
      return out;
    } catch (e) {
      return { available: false as const, reason: `Investments could not be read: ${(e as Error).message}` };
    }
  }

  async accountsView(asOf = today()) {
    return accountsSummary(await this.ledgerWithCharges("1900-01-01", asOf)).map((a) =>
      this.spendOnlyAccounts.has(a.name)
        ? { ...a, balance: null, spendOnly: true, note: "Payments only: the money that funded them isn't recorded, so there is no real balance; its rows count as spending and it stays out of net worth." }
        : { ...a, spendOnly: false },
    );
  }

  async transactionsView(q: Partial<TxnQuery> & { from?: string; to?: string }) {
    const to = q.to ?? today();
    const from = q.from ?? addDays(to, -30);
    return queryTransactions(await this.ledgerWithCharges("1900-01-01", to), { ...q, from, to });
  }

  async budgetView(month?: string) {
    const { all, to } = await this.dataEnd();
    const m = month ?? to.slice(0, 7);
    const budgets = await this.books.budgets(m).catch(() => new Map<string, number>());
    const b = budgetVsActual(all, m, to, budgets);
    // Categories paid by a fixed charge (rent, mortgage): reaching their budget is the plan, not a warning.
    const fixed = new Set(detectRecurring(all, to).filter((r) => r.category).map((r) => r.category!));
    return { ...b, rows: b.rows.map((r) => ({ ...r, fixed: fixed.has(r.category) })) };
  }

  /**
   * The month's spending pace: flexible spending day by day against an even pace to the month's
   * flexible budget (budget minus fixed charges), and what is left to spend.
   */
  async paceView(month?: string) {
    const { all, to } = await this.dataEnd();
    const cov = coverage(all, to, this.spendOnlyAccounts);
    const m = month && /^\d{4}-\d{2}$/.test(month) && month <= to.slice(0, 7) ? month : to.slice(0, 7);
    const end = (mm: string) => { const d = new Date(Date.UTC(Number(mm.slice(0, 4)), Number(mm.slice(5, 7)), 0)); return d.toISOString().slice(0, 10); };
    const asOf = end(m) < to ? end(m) : to;
    const budgets = await this.books.budgets(m).catch(() => new Map<string, number>());
    const budget = [...budgets.values()].reduce((a, b) => a + b, 0);
    // With no budget, the plan is the average flexible spending of the 3 months before (complete ones only).
    const prior: number[] = [];
    let p = previousMonth(m);
    for (let i = 0; i < 6 && prior.length < 3; i++, p = previousMonth(p)) {
      if (cov.completeUpTo && end(p) > cov.completeUpTo) continue;
      const r = spendingPace(all, { month: p, dataUpTo: end(p), completeUpTo: null, budget: null, recurring: detectRecurring(all, end(p)), averageFlexible: 0 });
      if (r.flexibleSpent > 0) prior.push(r.flexibleSpent);
    }
    const averageFlexible = prior.length ? Math.round(prior.reduce((a, b) => a + b, 0) / prior.length) : null;
    const pace = spendingPace(all, { month: m, dataUpTo: asOf, completeUpTo: cov.completeUpTo, missingNote: coverageNote(cov), budget: budget > 0 ? budget : null, recurring: detectRecurring(all, asOf), averageFlexible });
    // Confirmed planned costs of the month not paid yet: they come off what is left.
    const planned = openPlanned((await this.plannedView()).items).filter((p) => p.date.slice(0, 7) === m);
    const plannedTotal = planned.reduce((s, p) => s + p.amount!, 0);
    return {
      ...pace,
      planned: { total: plannedTotal, items: planned.map((p) => ({ id: p.id, title: p.title, date: p.date, amount: p.amount, category: p.category })) },
      leftAfterPlanned: pace.leftToSpend - plannedTotal,
      averageFlexible,
      averageMonths: prior.length,
    };
  }

  /**
   * Spending or income by category for a period, with averages per complete month, and a baseline
   * (the last 6 complete months) to compare with when the period itself has no complete month.
   */
  async categoryBreakdownView(args: { kind?: "spending" | "income"; period?: BreakdownPeriod; from?: string; to?: string; withTransactions?: boolean } = {}) {
    const { all, to } = await this.dataEnd();
    const cov = coverage(all, to, this.spendOnlyAccounts);
    const kind = args.kind ?? "spending";
    const main = categoryBreakdown(all, { kind, period: args.period ?? "this-month", dataUpTo: to, completeUpTo: cov.completeUpTo, from: args.from, to: args.to, missingNote: coverageNote(cov), withTransactions: args.withTransactions });
    // Baseline: the 6 months before the last complete one, inclusive.
    let last = previousMonth(to.slice(0, 7));
    while (cov.completeUpTo && `${last}-28` > cov.completeUpTo) last = previousMonth(last);
    let first = last;
    for (let i = 0; i < 5; i++) first = previousMonth(first);
    const lastDay = new Date(Date.UTC(Number(last.slice(0, 4)), Number(last.slice(5, 7)), 0)).toISOString().slice(0, 10);
    const base = categoryBreakdown(all, { kind, period: "custom", dataUpTo: to, completeUpTo: cov.completeUpTo, from: `${first}-01`, to: lastDay });
    const baseBy = new Map(base.rows.map((r) => [r.category, r.monthlyAverage]));
    return {
      ...main,
      dataUpTo: to,
      coverage: { completeUpTo: cov.completeUpTo, missing: cov.missing },
      baseline: { from: base.from, to: base.to, months: base.completeMonths.length, monthlyAverage: base.monthlyAverage, monthlyAverageWithoutOneOff: base.monthlyAverageWithoutOneOff },
      rows: main.rows.map((r) => ({ ...r, baselineMonthly: baseBy.get(r.category) ?? 0 })),
    };
  }

  async monthsView(months = 24) {
    const { all, to } = await this.dataEnd();
    const current = incomeVsExpenses(all, to);
    const past = monthlyTotals(all, to, months - 1);
    return { through: to, months: [...past, { month: current.month, income: current.income, expenses: current.expenses, net: current.net, partial: true }] };
  }

  /** This server's version and, for the first space, whether a newer release is out. */
  serverStatus() {
    if (!this.updates || currentSpace() !== null) return { version: serverVersion(), updates: "managed by the server's owner", newerVersion: null };
    return updateNotice(this.updates.status());
  }

  async health() {
    const { all, to } = await this.dataEnd();
    const budgets = await this.books.budgets(to.slice(0, 7)).catch(() => new Map<string, number>());
    const h = dataHealth(all, to, budgets);
    return { ...h, accounts: h.accounts.map((a) => (this.spendOnlyAccounts.has(a.name) ? { ...a, balance: null, spendOnly: true } : a)) };
  }

  /** Everything the dashboard page shows, in one call. */
  async overview(range: "1d" | "wtd" | "mtd" | "ytd" | "1y" | "5y" | "max" = "1y") {
    const [cards, budget, months, portfolio, alerts, health] = await Promise.all([
      this.dashboard(),
      this.budgetView(),
      this.monthsView(24),
      this.portfolio(range),
      this.alerts(),
      this.health(),
    ]);
    const weekly = this.store.lastReport("weekly");
    const [recurring, fc, rental, goals, cash] = await Promise.all([
      this.recurringView(),
      this.forecastView(30),
      this.rentalView(),
      this.goalsView(),
      this.excessCashView(),
    ]);
    const { all, to } = await this.dataEnd();
    const weeklySpending: Array<{ weekStart: string; expenses: number }> = [];
    for (let i = 7; i >= 0; i--) {
      const end = addDays(to, -7 * i);
      weeklySpending.push({ weekStart: addDays(end, -6), expenses: spendingTotal(spendingInRange(all, addDays(end, -6), end)) });
    }
    // Net worth at each of the last 9 week ends (cash in the budget's accounts plus investments).
    const cashRows = this.forNetWorth(all).filter((t) => !t.detailOnly);
    const chart = (await this.investmentChart()).points;
    const invAt = (d: string) => {
      let v = 0;
      for (const p of chart ?? []) {
        if (p.date > d) break;
        v = p.value;
      }
      return Math.round(v * 100);
    };
    const netWorthWeeks: Array<{ weekEnd: string; total: number }> = [];
    for (let i = 8; i >= 0; i--) {
      const d = addDays(to, -7 * i);
      netWorthWeeks.push({ weekEnd: d, total: cashRows.filter((t) => t.date <= d).reduce((s, t) => s + t.amount, 0) + invAt(d) });
    }
    const last = this.store.lastReport("weekly");
    const news = ((last?.data as { news?: { items?: unknown[] } } | undefined)?.news?.items ?? []) as unknown[];
    // The investments card's value on the same dollar rate as the holdings list.
    const fxAdj = portfolio.available ? (portfolio as { fx?: { adjustment?: number } }).fx?.adjustment ?? 0 : 0;
    const investments = cards.investments.available && cards.investments.valueNow != null && fxAdj
      ? { ...cards.investments, valueNow: Math.round((cards.investments.valueNow + fxAdj) * 100) / 100, fxAdjustment: fxAdj }
      : cards.investments;
    return {
      ...cards,
      investments,
      coverage: coverage(all, to, this.spendOnlyAccounts),
      weekly: weeklySpending,
      netWorthWeeks,
      priceSteps: await this.priceSteps(),
      news,
      recurring,
      forecast: fc,
      rental,
      goals,
      cash,
      pension: this.pensionView(),
      budget,
      months: months.months,
      portfolio,
      alerts: alerts.alerts,
      health: { issues: health.issues, missingCardMonths: health.missingCardMonths, accounts: health.accounts },
      latestWeekly: weekly ? { id: weekly.id, title: weekly.title, createdAt: weekly.createdAt, body: weekly.body } : null,
    };
  }

  transactions(args: { from: string; to: string; account?: string; category?: string; search?: string; limit?: number }) {
    return this.books.ledger(args.from, args.to).then((rows) =>
      rows
        .filter((r) => !args.account || r.account === args.account)
        .filter((r) => !args.category || (r.category ?? "ללא קטגוריה") === args.category)
        .filter((r) => !args.search || r.payee.includes(args.search))
        .sort((a, b) => (a.date < b.date ? 1 : -1))
        .slice(0, Math.min(args.limit ?? 100, 500)),
    );
  }

  uncategorized(days = 90, includeMoneyIn = false, limit = 30) {
    const to = today();
    return this.books.uncategorizedPayees(addDays(to, -days), to, limit, includeMoneyIn);
  }
}

const walletRuleRefusal = (payee: string) =>
  `"${payee}" is a wallet app (Bit, PayBox): each payment goes to someone else, so its rows are categorized one at a time, not by one rule for all.`;
