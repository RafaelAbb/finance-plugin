/**
 * Reads the insurance-portfolio export of Israel's Capital Market Authority ("הר הביטוח" /
 * "כלי מסביר ביטוח"). The sheet holds blocks, each opened by a title row and a header row:
 * the health-fund supplementary plan (שב"ן) and the insurance policies.
 *
 * ID numbers and policy numbers are never kept: each becomes a short keyed tag (see `tag`), so
 * coverages of one person or one policy can still be grouped.
 */

export type InsuranceBlock = "shaban" | "policy";

export interface Coverage {
  block: InsuranceBlock;
  insuredTag: string;
  mainBranch: string | null;
  subBranch: string;
  productType: string;
  company: string;
  periodStart: string | null;
  periodEnd: string | null;
  renewing: boolean;
  /** In agorot, as the file states it. */
  premium: number;
  premiumType: string;
  /** Premium per month in agorot (yearly premiums divided by 12). */
  monthlyPremium: number;
  policyTag: string | null;
  planType: string | null;
  category: CoverageCategory;
}

export type CoverageCategory =
  | "shaban_package"
  | "surgery"
  | "surgery_abroad"
  | "transplants"
  | "drugs"
  | "consultations_tests"
  | "dental"
  | "complementary_medicine"
  | "critical_illness"
  | "long_term_care"
  | "life"
  | "disability"
  | "personal_accidents"
  | "other";

export interface ParsedInsurance {
  asOf: string | null;
  coverages: Coverage[];
  warnings: string[];
}

const norm = (s: string | undefined | null) => (s ?? "").replace(/\s+/g, " ").trim();

const HEADERS: Record<string, string[]> = {
  id: ["תעודת זהות", "ת.ז", "ת.ז."],
  main: ["ענף ראשי"],
  sub: ["ענף (משני)", "ענף משני"],
  product: ["סוג מוצר"],
  company: ["חברה"],
  period: ["תקופת ביטוח", "תקופת כיסוי"],
  premium: ['פרמיה בש"ח', "פרמיה"],
  premiumType: ["סוג פרמיה"],
  policy: ["מספר פוליסה"],
  plan: ["סיווג תכנית"],
};

/** True when the rows look like this export: a header row with ID, company and premium columns. */
export function isInsurancePortfolio(rows: string[][]): boolean {
  return rows.some((r) => {
    const cells = r.map(norm);
    return HEADERS.id.some((h) => cells.includes(h)) && cells.includes("חברה") && cells.some((c) => c.startsWith("פרמיה"));
  });
}

export function categorize(main: string | null, sub: string, product: string): CoverageCategory {
  const t = `${main ?? ""} ${sub} ${product}`;
  if (/חבילת כיסויים/.test(sub)) return "shaban_package";
  if (/(ניתוח|נתוח)/.test(t) && /חו["״]ל/.test(t)) return "surgery_abroad";
  if (/(ניתוח|נתוח)/.test(t)) return "surgery";
  if (/השתל/.test(t)) return "transplants";
  if (/תרופ/.test(t)) return "drugs";
  if (/שיניים/.test(t)) return "dental";
  if (/רפואה משלימה/.test(t)) return "complementary_medicine";
  if (/(ייעוץ|ייעוצים|יעוץ|בדיקות)/.test(t)) return "consultations_tests";
  if (/מחלות קשות/.test(t)) return "critical_illness";
  if (/סיעוד/.test(t)) return "long_term_care";
  if (/אובדן כושר/.test(t)) return "disability";
  if (/תאונות/.test(t)) return "personal_accidents";
  if (/(חיים|ריסק)/.test(t)) return "life";
  return "other";
}

/** The export writes dates as month/day/year (e.g. "6/1/2023 - 1/1/2027"). */
function usDate(s: string): string | null {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s.trim());
  if (!m) return null;
  const [, mo, d, y] = m;
  if (+mo < 1 || +mo > 12 || +d < 1 || +d > 31) return null;
  return `${y}-${mo.padStart(2, "0")}-${d.padStart(2, "0")}`;
}

function period(s: string): { start: string | null; end: string | null; renewing: boolean } {
  const v = norm(s);
  if (!v || /מתחדש/.test(v)) return { start: null, end: null, renewing: /מתחדש/.test(v) };
  const [a, b] = v.split(/\s*-\s*/);
  return { start: usDate(a ?? ""), end: usDate(b ?? ""), renewing: false };
}

function agorot(s: string): number | null {
  const v = norm(s).replace(/[,₪\s]/g, "");
  if (!v) return 0;
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
}

export function parseInsuranceTable(rows: string[][], tag: (kind: string, value: string) => string): ParsedInsurance {
  const warnings: string[] = [];
  const coverages: Coverage[] = [];
  let asOf: string | null = null;
  let block: InsuranceBlock | null = null;
  let col: Record<string, number> = {};

  for (const raw of rows) {
    const cells = raw.map(norm);
    const joined = cells.join(" ");
    if (/הופקו מאתר/.test(joined)) {
      block = /שב"?ן|שב״ן/.test(joined) ? "shaban" : "policy";
      const d = cells.map(usDate).find(Boolean);
      if (d) asOf = d;
      col = {};
      continue;
    }
    if (HEADERS.id.some((h) => cells.includes(h)) && cells.includes("חברה")) {
      col = {};
      for (const [key, names] of Object.entries(HEADERS)) {
        const i = cells.findIndex((c) => names.includes(c));
        if (i >= 0) col[key] = i;
      }
      if (!block) block = col.policy !== undefined ? "policy" : "shaban";
      continue;
    }
    if (col.id === undefined || !block) continue;
    const id = cells[col.id] ?? "";
    if (!/^\d{5,10}$/.test(id)) continue;
    const sub = cells[col.sub] ?? "";
    const company = cells[col.company] ?? "";
    if (!sub || !company) continue;
    const premium = agorot(cells[col.premium] ?? "");
    if (premium === null) {
      warnings.push(`A coverage with an unreadable premium was skipped (${sub}).`);
      continue;
    }
    const premiumType = cells[col.premiumType] ?? "";
    const p = period(cells[col.period] ?? "");
    const main = col.main !== undefined ? cells[col.main] || null : null;
    const product = cells[col.product] ?? "";
    const policy = col.policy !== undefined ? cells[col.policy] : "";
    coverages.push({
      block,
      insuredTag: tag("insured", id),
      mainBranch: main,
      subBranch: sub,
      productType: product,
      company,
      periodStart: p.start,
      periodEnd: p.end,
      renewing: p.renewing,
      premium,
      premiumType,
      monthlyPremium: /שנתית/.test(premiumType) ? Math.round(premium / 12) : premium,
      policyTag: policy ? tag("policy", policy) : null,
      planType: col.plan !== undefined ? cells[col.plan] || null : null,
      category: categorize(main, sub, product),
    });
  }
  if (coverages.length === 0) warnings.push("No coverages were found in this file.");
  return { asOf, coverages, warnings };
}

const CATEGORY_HE: Record<CoverageCategory, string> = {
  shaban_package: 'חבילת השב"ן',
  surgery: "ניתוחים",
  surgery_abroad: 'ניתוחים בחו"ל',
  transplants: "השתלות",
  drugs: "תרופות",
  consultations_tests: "ייעוץ ובדיקות",
  dental: "שיניים",
  complementary_medicine: "רפואה משלימה",
  critical_illness: "מחלות קשות",
  long_term_care: "סיעוד",
  life: "ביטוח חיים",
  disability: "אובדן כושר עבודה",
  personal_accidents: "תאונות אישיות",
  other: "אחר",
};

export interface InsurancePicture {
  asOf: string | null;
  importedAt: string | null;
  monthlyTotal: number;
  /** How many insured people the file covers (the file is per person or per family member who downloaded it). */
  insuredPeople: number;
  byCompany: Array<{ company: string; monthly: number; coverages: number }>;
  byCategory: Array<{
    category: CoverageCategory;
    label: string;
    coverages: Array<Pick<Coverage, "subBranch" | "company" | "block" | "productType" | "periodEnd" | "renewing" | "monthlyPremium">>;
  }>;
  possibleOverlaps: Array<{ category: CoverageCategory; label: string; holders: string[]; note: string }>;
  endingSoon: Array<{ subBranch: string; company: string; periodEnd: string; daysLeft: number }>;
  amountsIn: string;
}

/**
 * The picture the skills present: totals, coverage by category, where one person holds the same
 * kind of coverage in more than one place, and coverages whose period ends soon. Overlaps are
 * leads to check with the insurer, not conclusions: a top-up plan over the health fund's plan is
 * built to sit on top of it.
 */
export function insurancePicture(coverages: Coverage[], asOf: string | null, importedAt: string | null, today: string): InsurancePicture {
  const byCompany = new Map<string, { monthly: number; coverages: number }>();
  for (const c of coverages) {
    const e = byCompany.get(c.company) ?? { monthly: 0, coverages: 0 };
    e.monthly += c.monthlyPremium;
    e.coverages += 1;
    byCompany.set(c.company, e);
  }
  const cats = new Map<CoverageCategory, Coverage[]>();
  for (const c of coverages) cats.set(c.category, [...(cats.get(c.category) ?? []), c]);

  const possibleOverlaps: InsurancePicture["possibleOverlaps"] = [];
  for (const [category, list] of cats) {
    if (category === "shaban_package" || category === "other") continue;
    const byPerson = new Map<string, Coverage[]>();
    for (const c of list) byPerson.set(c.insuredTag, [...(byPerson.get(c.insuredTag) ?? []), c]);
    for (const own of byPerson.values()) {
      const sources = new Set(own.map((c) => (c.block === "shaban" ? `shaban:${c.company}` : `policy:${c.policyTag ?? c.company}`)));
      if (sources.size < 2) continue;
      const topUp = own.some((c) => /משלים/.test(c.subBranch));
      possibleOverlaps.push({
        category,
        label: CATEGORY_HE[category],
        holders: own.map((c) => `${c.subBranch} (${c.company})`),
        note: topUp
          ? 'אחד הכיסויים מוגדר "משלים שב"ן", כלומר בנוי להשלים את השב"ן ולא בהכרח כפול. כדאי לבדוק מול הסוכן או החברה.'
          : "אותו סוג כיסוי מופיע ביותר ממקום אחד. ייתכן שזו כפילות, וכדאי לבדוק מול הסוכן או החברה.",
      });
    }
  }

  const t0 = Date.parse(`${today}T00:00:00Z`);
  const endingSoon = coverages
    .filter((c) => c.periodEnd)
    .map((c) => ({ subBranch: c.subBranch, company: c.company, periodEnd: c.periodEnd!, daysLeft: Math.round((Date.parse(`${c.periodEnd}T00:00:00Z`) - t0) / 86400000) }))
    .filter((c) => c.daysLeft >= 0 && c.daysLeft <= 60)
    .sort((a, b) => a.daysLeft - b.daysLeft);

  return {
    asOf,
    importedAt,
    monthlyTotal: coverages.reduce((s, c) => s + c.monthlyPremium, 0),
    insuredPeople: new Set(coverages.map((c) => c.insuredTag)).size,
    byCompany: [...byCompany].map(([company, e]) => ({ company, ...e })).sort((a, b) => b.monthly - a.monthly),
    byCategory: [...cats].map(([category, list]) => ({
      category,
      label: CATEGORY_HE[category],
      coverages: list.map((c) => ({
        subBranch: c.subBranch,
        company: c.company,
        block: c.block,
        productType: c.productType,
        periodEnd: c.periodEnd,
        renewing: c.renewing,
        monthlyPremium: c.monthlyPremium,
      })),
    })),
    possibleOverlaps,
    endingSoon,
    amountsIn: "agorot (divide by 100 for shekels), per month",
  };
}
