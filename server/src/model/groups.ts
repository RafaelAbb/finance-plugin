import type { LedgerTxn } from "../ledger/model.js";
import { CARD_REMAINDER, UNCATEGORIZED } from "../dashboard/cards.js";

/**
 * Display groups: the few headings the tracking screen shows ("where did the money go"), each
 * standing for one or more stored categories. Grouping happens only when the screen is drawn: the
 * stored categories and transactions never change. The mapping lives on the instance and can be
 * changed; a category nobody mapped is placed by words in its name, and anything still unknown goes
 * to the "not classified" group, so nothing is ever left out of the sums.
 */
export interface Group {
  id: string;
  name: string;
  /** Mid-dark colour: white icon on it, and the bar on a light or dark page, both read clearly. */
  color: string;
  /** A Lucide icon name from assets/cat-icons.js. */
  icon: string;
}

/** A payee rule: rows of a category whose name contains `in`, from a payee containing one of `match` (|-separated), go to `group`. */
export interface PayeeRule {
  in: string;
  match: string;
  group: string;
}

export interface GroupMap {
  groups: Group[];
  /** Stored category name → group id. Takes precedence over the word defaults. */
  categories: Record<string, string>;
  payees: PayeeRule[];
}

export const NOT_CLASSIFIED = "none";
export const NO_DETAIL = "nodetail";

export const DEFAULT_GROUPS: Group[] = [
  { id: "home", name: "דיור", color: "#4a68e8", icon: "house" },
  { id: "bills", name: "חשבונות", color: "#6b7280", icon: "receipt" },
  { id: "food", name: "סופר", color: "#0b8a7e", icon: "shopping-cart" },
  { id: "eat", name: "מסעדות", color: "#b83f8f", icon: "utensils" },
  { id: "car", name: "רכב ותחבורה", color: "#2f7fc4", icon: "car" },
  { id: "body", name: "בריאות וטיפוח", color: "#4c8438", icon: "heart-pulse" },
  { id: "gym", name: "כושר", color: "#0b7599", icon: "dumbbell" },
  { id: "fun", name: "פנאי", color: "#7c5a48", icon: "ticket" },
  { id: "shop", name: "קניות", color: "#8455e0", icon: "shopping-bag" },
  { id: "trips", name: "חופשות", color: "#0e7f63", icon: "plane" },
  { id: "gifts", name: "מתנות ואירועים", color: "#a8467a", icon: "gift" },
  { id: "loan", name: "התחייבויות", color: "#5a6b9c", icon: "landmark" },
  { id: NOT_CLASSIFIED, name: "לא מסווג", color: "#7a7a85", icon: "circle-help" },
  { id: NO_DETAIL, name: "כרטיס בלי פירוט", color: "#8a8a94", icon: "credit-card" },
];

/** Words in a category name → group. Checked in order, so the more specific words come first. */
const CATEGORY_RULES: Array<[string[], string]> = [
  [[CARD_REMAINDER], NO_DETAIL],
  [["מחשבים", "אלקטרוניקה", "אופנה", "ביגוד", "בגדים", "ספרים", "דפוס", "קניות", "shopping", "fashion", "electronics"], "shop"],
  [["מזון", "סופר", "צריכה", "grocer"], "food"],
  [["מסעדות", "קפה", "ברים", "restaurant", "dining"], "eat"],
  [["דלק", "תחבורה", "רכב", "חניה", "fuel", "transport", "car"], "car"],
  [["כושר", "אגרוף", "חדר כושר", "gym", "fitness"], "gym"],
  [["פנאי", "בידור", "בילוי", "ספורט", "leisure", "entertainment"], "fun"],
  [["רפואה", "מרקחת", "בריאות", "קוסמטיקה", "טיפוח", "מספרה", "health", "pharmacy", "beauty"], "body"],
  [["משכנתא", "שכירות", "שכר דירה", "תחזוקת הבית", "עיצוב הבית", "הבית", "הדירה", "ריהוט", "חיות", "דיור", "mortgage", "rent", "housing", "pet"], "home"],
  [["חשמל", "גז", "מים", "עירייה", "ממשלה", "ארנונה", "ביטוח", "תקשורת", "עמלות", "m_a_x", "מוצרי מקס", "insurance", "utilities", "bills"], "bills"],
  [["הלוואה", "לימודים", "loan", "studies", "tuition"], "loan"],
  [["טיסות", "תיירות", "חופש", "travel", "flight", "vacation"], "trips"],
  [["מתנות", "אירועים", "gift", "event"], "gifts"],
  [["מזומן", "ביט", "העברת", "שונות", "לבירור", UNCATEGORIZED, "cash", "transfer", "misc"], NOT_CLASSIFIED],
];

/** Exact category names that a word rule would place wrong ("ספר" is a barber, not books). */
const EXACT: Record<string, string> = { "ספר": "body", "מעבר בין חשבונות": "none" };

export const DEFAULT_PAYEE_RULES: PayeeRule[] = [
  // Fuel, electricity and gas share one stored category: the bills go to bills, the rest is the car.
  { in: "דלק", match: "חשמל|אמישראגז|סופרגז|פזגז|דור גז|electric", group: "bills" },
  // Leisure holds the gym and coaching too; fitness is self-improvement, so it has its own group.
  { in: "פנאי", match: "gym|ג'ים|ג׳ים|אגרוף|כושר|fitness|boxing|מאמן|coach", group: "gym" },
];

export function defaultGroupMap(): GroupMap {
  return { groups: DEFAULT_GROUPS.map((g) => ({ ...g })), categories: {}, payees: DEFAULT_PAYEE_RULES.map((r) => ({ ...r })) };
}

/** The group a category goes to by default, from words in its name; null when no word matches. */
export function groupByWords(category: string): string | null {
  if (EXACT[category]) return EXACT[category];
  const c = category.toLowerCase();
  for (const [words, g] of CATEGORY_RULES) if (words.some((w) => c.includes(w.toLowerCase()))) return g;
  return null;
}

/**
 * A stored map, with any missing default group added back, so an old map still knows every id.
 * Payee rules from the instance's settings (`extraRules`, e.g. FINANCE_GROUP_RULES) come first, so a
 * rule that names a person or a shop stays on the instance and out of the plugin's code.
 */
export function normalizeMap(stored: Partial<GroupMap> | null | undefined, extraRules: PayeeRule[] = []): GroupMap {
  const d = defaultGroupMap();
  const extra = extraRules.filter((r) => r && r.in && r.match && r.group).map((r) => {
    const g = (stored?.groups ?? d.groups).find((x) => x.id === r.group || x.name === r.group);
    return { in: r.in, match: r.match, group: g?.id ?? r.group };
  });
  if (!stored) return { ...d, payees: [...extra, ...d.payees] };
  const groups = Array.isArray(stored.groups) && stored.groups.length ? stored.groups.filter((g) => g && g.id && g.name) : d.groups;
  for (const g of d.groups) if (!groups.some((x) => x.id === g.id)) groups.push(g);
  return {
    groups,
    categories: stored.categories && typeof stored.categories === "object" ? { ...stored.categories } : {},
    payees: [...extra, ...(Array.isArray(stored.payees) ? stored.payees.filter((r) => r && r.in && r.match && r.group) : d.payees)],
  };
}

/** The group of a category (no payee rule), and whether the map named it or words placed it. */
export function categoryGroup(map: GroupMap, category: string | null): { group: string; mapped: boolean } {
  const name = category ?? UNCATEGORIZED;
  const known = new Set(map.groups.map((g) => g.id));
  const set = map.categories[name];
  if (set && known.has(set)) return { group: set, mapped: true };
  const w = groupByWords(name);
  return { group: w && known.has(w) ? w : NOT_CLASSIFIED, mapped: !!w };
}

/** The group a transaction row is shown under. */
export function groupOf(map: GroupMap, t: Pick<LedgerTxn, "category" | "payee">): string {
  const cat = t.category ?? UNCATEGORIZED;
  const known = new Set(map.groups.map((g) => g.id));
  // A category the map names on purpose wins over payee rules, so moving a category moves all of it.
  if (!map.categories[cat]) {
    const payee = (t.payee ?? "").toLowerCase();
    for (const r of map.payees) {
      if (!known.has(r.group) || !cat.includes(r.in)) continue;
      if (r.match.split("|").map((s) => s.trim().toLowerCase()).filter(Boolean).some((s) => payee.includes(s))) return r.group;
    }
  }
  return categoryGroup(map, cat).group;
}
