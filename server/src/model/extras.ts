import type { LedgerTxn } from "../ledger/model.js";
import { addDays, monthlyTotals, previousMonth } from "../dashboard/cards.js";
import { classify } from "./views.js";

/** All money here is integer agorot unless a field says ILS. */

export interface RentalConfig {
  /** Income category of the rent (default הכנסה משכירות). */
  incomeCategory: string;
  /** Spending categories that belong to the property. */
  costCategories: string[];
  /** Payees whose rows belong to the property, whatever their category. */
  costPayees: string[];
  /** For a loan on the property: the share of each payment that is interest is unknown, so the whole payment counts unless set. */
  costsConfirmed: boolean;
  /** Property value in shekels, for the yield. */
  value: number | null;
}

export function parseRental(raw: string | undefined): RentalConfig {
  const base: RentalConfig = { incomeCategory: "הכנסה משכירות", costCategories: [], costPayees: [], costsConfirmed: false, value: null };
  if (!raw?.trim()) return base;
  try {
    const v = JSON.parse(raw) as Partial<RentalConfig>;
    return {
      incomeCategory: typeof v.incomeCategory === "string" ? v.incomeCategory : base.incomeCategory,
      costCategories: Array.isArray(v.costCategories) ? v.costCategories.map(String) : [],
      costPayees: Array.isArray(v.costPayees) ? v.costPayees.map(String) : [],
      costsConfirmed: v.costsConfirmed === true,
      value: typeof v.value === "number" && v.value > 0 ? v.value : null,
    };
  } catch {
    return base;
  }
}

/** The rented-out property: rent and its costs per month for 12 months, net, and the yield when its value is known. */
export function rentalView(txns: LedgerTxn[], asOf: string, cfg: RentalConfig) {
  const months: string[] = [];
  let m = asOf.slice(0, 7);
  for (let i = 0; i < 12; i++) {
    months.unshift(m);
    m = previousMonth(m);
  }
  const rent = new Map(months.map((x) => [x, 0]));
  const costs = new Map(months.map((x) => [x, 0]));
  for (const t of txns) {
    const mm = t.date.slice(0, 7);
    if (!rent.has(mm) || t.date > asOf) continue;
    const k = classify(t);
    if (k === "income" && t.category === cfg.incomeCategory) rent.set(mm, rent.get(mm)! + t.amount);
    if ((k === "spending" || k === "refund") && ((t.category && cfg.costCategories.includes(t.category)) || cfg.costPayees.includes(t.payee))) {
      costs.set(mm, costs.get(mm)! - t.amount);
    }
  }
  const rentYear = [...rent.values()].reduce((s, x) => s + x, 0);
  const costYear = [...costs.values()].reduce((s, x) => s + x, 0);
  const known = cfg.costsConfirmed;
  return {
    available: rentYear > 0,
    reason: rentYear > 0 ? undefined : `No income in the category ${cfg.incomeCategory} in the last 12 months.`,
    months: months.map((x) => ({ month: x, rent: rent.get(x)!, costs: known ? costs.get(x)! : null })),
    rent12: rentYear,
    costs12: known ? costYear : null,
    net12: known ? rentYear - costYear : null,
    grossYieldPct: cfg.value ? Math.round((rentYear / 100 / cfg.value) * 10000) / 100 : null,
    netYieldPct: known && cfg.value ? Math.round(((rentYear - costYear) / 100 / cfg.value) * 10000) / 100 : null,
    missing: [
      ...(known ? [] : ["which costs belong to the property (loan, property tax, insurance, repairs)"]),
      ...(cfg.value ? [] : ["the property's value, for the yield"]),
    ],
  };
}

/**
 * Cash above a safety buffer in the bank accounts: the lowest balance of the last 30 days against
 * `bufferMonths` months of average spending (last 6 whole months). Information only.
 */
export function excessCash(txns: LedgerTxn[], asOf: string, bankAccounts: string[], bufferMonths = 3) {
  const banks = new Set(bankAccounts);
  const rows = txns.filter((t) => banks.has(t.account)).sort((a, b) => (a.date < b.date ? -1 : 1));
  let bal = 0;
  let i = 0;
  const from = addDays(asOf, -30);
  while (i < rows.length && rows[i].date < from) bal += rows[i++].amount;
  let low = bal;
  while (i < rows.length && rows[i].date <= asOf) {
    bal += rows[i++].amount;
    if (rows[i - 1].date >= from) low = Math.min(low, bal);
  }
  const months = monthlyTotals(txns, asOf, 6).filter((x) => x.expenses > 0);
  const avg = months.length ? Math.round(months.reduce((s, x) => s + x.expenses, 0) / months.length) : null;
  const buffer = avg != null ? avg * bufferMonths : null;
  return {
    balance: bal,
    lowest30: low,
    averageMonthlySpending: avg,
    bufferMonths,
    buffer,
    excess: buffer != null ? Math.max(0, low - buffer) : null,
  };
}

export interface Goal {
  id: number;
  name: string;
  /** Shekels. */
  target: number;
  /** Where the progress comes from: manual, investments, netWorth, or account:<name>. */
  source: string;
  /** For manual goals, shekels saved so far. */
  current: number | null;
  deadline: string | null;
  createdAt: string;
}

/** Progress of each goal, its value at the end of each of the last 8 weeks, and the expected finish at that pace. */
export function goalsView(
  goals: Goal[],
  asOf: string,
  valueAt: (source: string, date: string) => number | null,
) {
  return goals.map((g) => {
    const weeks: Array<{ weekEnd: string; value: number | null }> = [];
    for (let i = 7; i >= 0; i--) {
      const d = addDays(asOf, -7 * i);
      weeks.push({ weekEnd: d, value: g.source === "manual" ? null : valueAt(g.source, d) });
    }
    const current = g.source === "manual" ? g.current ?? 0 : weeks.at(-1)!.value ?? 0;
    const known = weeks.filter((w) => w.value != null) as Array<{ weekEnd: string; value: number }>;
    const perWeek = known.length >= 2 ? (known.at(-1)!.value - known[0].value) / (known.length - 1) : null;
    const left = g.target - current;
    const eta = perWeek && perWeek > 0 && left > 0 ? addDays(asOf, Math.ceil(left / perWeek) * 7) : left <= 0 ? asOf : null;
    return {
      ...g,
      currentValue: Math.round(current * 100) / 100,
      progressPct: g.target > 0 ? Math.min(100, Math.round((current / g.target) * 1000) / 10) : 0,
      weeks,
      perWeek: perWeek != null ? Math.round(perWeek * 100) / 100 : null,
      expectedFinish: eta,
      onTrack: g.deadline && eta ? eta <= g.deadline : null,
    };
  });
}

export interface PensionProduct {
  provider: string;
  /** pension, gemel, hishtalmut, insurance-savings, investment-gemel */
  kind: string;
  name: string;
  /** Shekels. */
  balance: number;
  /** Percent of each deposit. */
  feeDeposit: number;
  /** Percent of the balance per year. */
  feeBalance: number;
  /** Shekels per month. */
  monthlyDeposit: number | null;
  track: string | null;
  asOf: string | null;
}

export interface PensionMarket {
  kind: string;
  feeDeposit: number;
  feeBalance: number;
  return5y: number | null;
  source: string;
  asOf: string;
}

/** Yearly fees of each product and how they compare with the market average for its kind. */
export function pensionView(products: PensionProduct[], market: PensionMarket[]) {
  const rows = products.map((p) => {
    const yearly = (p.balance * p.feeBalance) / 100 + ((p.monthlyDeposit ?? 0) * 12 * p.feeDeposit) / 100;
    const m = market.find((x) => x.kind === p.kind);
    const atMarket = m ? (p.balance * m.feeBalance) / 100 + ((p.monthlyDeposit ?? 0) * 12 * m.feeDeposit) / 100 : null;
    return {
      ...p,
      yearlyFees: Math.round(yearly),
      marketAverage: m ?? null,
      yearlyFeesAtMarket: atMarket != null ? Math.round(atMarket) : null,
      extraPerYear: atMarket != null ? Math.round(yearly - atMarket) : null,
    };
  });
  return {
    available: rows.length > 0,
    reason: rows.length ? undefined : "No pension or savings products recorded yet (the pension clearing house report, or the products entered by hand).",
    totalBalance: rows.reduce((s, r) => s + r.balance, 0),
    yearlyFees: rows.reduce((s, r) => s + r.yearlyFees, 0),
    products: rows,
    note: "Fees are shown against the average for each kind of product; the decision to move is the user's.",
  };
}

/**
 * Signs in the year's data that a tax refund may be due, for the user to check with the tax
 * authority's own refund tools. Never a ruling; each item names the evidence it rests on.
 */
export function taxChecklist(txns: LedgerTxn[], year: number) {
  const rows = txns.filter((t) => t.date.startsWith(String(year)));
  const items: Array<{ topic: string; why: string; evidence: string | null; likely: boolean }> = [];
  const income = rows.filter((t) => classify(t) === "income");
  const byPayee = new Map<string, Set<string>>();
  for (const t of income) {
    if (t.category !== "משכורת") continue;
    byPayee.set(t.payee, (byPayee.get(t.payee) ?? new Set()).add(t.date.slice(0, 7)));
  }
  const months = new Set([...byPayee.values()].flatMap((s) => [...s]));
  const employers = [...byPayee.keys()];
  items.push({
    topic: "יותר ממעסיק אחד בשנה, או מעבר עבודה",
    why: "כשיש כמה מעסיקים בלי תיאום מס, לרוב מנוכה יותר מס מהנדרש.",
    evidence: employers.length > 1 ? `${employers.length} משלמי משכורת השנה` : null,
    likely: employers.length > 1,
  });
  items.push({
    topic: "חודשים בלי משכורת",
    why: "נקודות הזיכוי מתחלקות על פני השנה; חודשים בלי עבודה יכולים להוביל להחזר.",
    evidence: months.size && months.size < 12 ? `משכורת ב-${months.size} מתוך 12 חודשים` : null,
    likely: months.size > 0 && months.size < 11,
  });
  const reserve = income.filter((t) => t.category === "מילואים").length;
  items.push({
    topic: "שירות מילואים",
    why: "ימי מילואים מזכים בנקודות זיכוי נוספות בתנאים מסוימים.",
    evidence: reserve ? `${reserve} תשלומי מילואים השנה` : null,
    likely: reserve > 0,
  });
  const donations = rows.filter((t) => classify(t) === "spending" && /תרומ/.test(`${t.category ?? ""} ${t.payee}`));
  items.push({
    topic: "תרומות למוסדות מוכרים (סעיף 46)",
    why: "35% מהתרומה חוזרים כזיכוי, מעל סכום מינימלי, עם קבלות.",
    evidence: donations.length ? `${donations.length} תשלומים שנראים כתרומה` : null,
    likely: donations.length > 0,
  });
  const lifeIns = rows.filter((t) => classify(t) === "spending" && /חיים|ריסק|אובדן כושר/.test(`${t.payee} ${t.notes ?? ""}`));
  items.push({
    topic: "ביטוח חיים פרטי או אובדן כושר עבודה",
    why: "פרמיות שמשולמות באופן פרטי יכולות לזכות בזיכוי או ניכוי.",
    evidence: lifeIns.length ? `${lifeIns.length} תשלומים שנראים כביטוח חיים או אובדן כושר` : null,
    likely: lifeIns.length > 0,
  });
  items.push({
    topic: "סיום תואר אקדמי",
    why: "בשנה שאחרי סיום תואר ראשון יש נקודות זיכוי.",
    evidence: null,
    likely: false,
  });
  return {
    year,
    items,
    note: "רשימת בדיקה בלבד, לא קביעה. את הזכאות בודקים בכלים הרשמיים של רשות המסים או עם מייצג מורשה.",
  };
}
