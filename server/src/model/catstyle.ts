/**
 * A fixed colour and icon for every category, the same wherever the category shows.
 *
 * Colours come from one palette that leaves out red, orange and amber, which the page keeps for
 * budget warnings. They are handed out once and stored on the instance, so a category keeps its
 * colour when ranks or months change; the biggest categories are handed out first so that the ones
 * seen side by side most often get the most different colours. Icon names are Lucide icons
 * (assets/cat-icons.js), picked from common words in the category name, else a stable fallback.
 */

/** Mid-dark shades, so a white icon on them and the dot on a light or dark page both read clearly. */
export const CATEGORY_PALETTE = [
  "#2563eb", // blue
  "#65a30d", // lime
  "#c026d3", // fuchsia
  "#0d9488", // teal
  "#7c3aed", // violet
  "#16a34a", // green
  "#db2777", // pink
  "#0891b2", // cyan
  "#4f46e5", // indigo
  "#047857", // emerald
  "#9333ea", // purple
  "#0369a1", // sky
  "#4d7c0f", // olive
  "#a21caf", // magenta
  "#0f766e", // pine
  "#1d4ed8", // royal
];

/** Words (Hebrew and English, lower case) → Lucide icon. The first rule that matches wins. */
const ICON_RULES: Array<[string[], string]> = [
  [["משכנתא", "mortgage"], "landmark"],
  [["שכירות", "שכר דירה", "rent", "דיור", "housing"], "house"],
  [["הלוואה", "loan"], "hand-coins"],
  [["עמלות", "fees", "bank"], "receipt"],
  [["עירייה", "ארנונה", "ממשלה", "מיסים", "מס ", "tax", "government"], "building-2"],
  [["דלק", "fuel", "gas station"], "fuel"],
  [["מחשבים", "מחשב", "אלקטרוניקה", "computer", "electronics"], "monitor"],
  [["חשמל", "electric"], "zap"],
  [["גז"], "flame"],
  [["מים", "water"], "droplet"],
  [["ביטוח", "insurance"], "shield"],
  [["רפואה", "בתי מרקחת", "מרקחת", "pharmacy", "health", "בריאות", "רופא"], "pill"],
  [["תקשורת", "סלולר", "אינטרנט", "phone", "internet", "telecom"], "smartphone"],
  [["לימודים", "חינוך", "studies", "education", "school"], "graduation-cap"],
  [["ספרים", "ספר", "books", "book"], "book-open"],
  [["טיסות", "תיירות", "חופשה", "חופשות", "travel", "flight", "vacation"], "plane"],
  [["תחבורה ציבורית", "public transport"], "bus"],
  [["רכב", "תחבורה", "חניה", "car", "transport"], "car"],
  [["מזון", "סופר", "צריכה", "grocer", "food"], "shopping-cart"],
  [["מסעדות", "restaurant", "dining"], "utensils"],
  [["קפה", "coffee", "ברים", "bar"], "coffee"],
  [["אופנה", "ביגוד", "בגדים", "fashion", "clothing"], "shirt"],
  [["מתנות", "אירועים", "gift", "event"], "gift"],
  [["פנאי", "בילוי", "בידור", "leisure", "entertainment"], "ticket"],
  [["כושר", "ספורט", "אגרוף", "fitness", "sport", "gym"], "dumbbell"],
  [["מוזיקה", "music"], "music"],
  [["משחקים", "games", "gaming"], "gamepad-2"],
  [["ילדים", "תינוק", "kids", "baby", "child"], "baby"],
  [["חיות", "וטרינר", "pet"], "paw-print"],
  [["תחזוקת הבית", "תיקונים", "שיפוץ", "maintenance", "repair"], "wrench"],
  [["ריהוט", "עיצוב", "בית", "furniture", "home"], "sofa"],
  [["טיפוח", "יופי", "קוסמטיקה", "beauty", "care"], "sparkles"],
  [["מספרה", "haircut"], "scissors"],
  [["מנויים", "סטרימינג", "subscription", "streaming"], "tv"],
  [["תרומות", "donation", "charity"], "heart-handshake"],
  [["משכורת", "שכר", "salary", "income", "הכנסה", "מילואים", "מענקים", "מענק", "מלגות", "מלגה", "grant"], "wallet"],
  [["העבר", "המרת", "מט\"ח", "מטבע", "transfer", "exchange"], "arrow-left-right"],
  [["מזומן", "cash", "atm"], "banknote"],
  [["ביט", "paybox", "bit"], "send"],
  [["השקעות", "ניירות ערך", "invest"], "trending-up"],
  [["חיסכון", "פיקדון", "saving"], "piggy-bank"],
  [["אשראי", "credit"], "credit-card"],
  [["עבודה", "עסק", "business", "work"], "briefcase"],
  [["שונות", "אחר", "misc", "other"], "ellipsis"],
];
const FALLBACK_ICONS = ["tag", "shapes", "box", "star", "bookmark", "circle-dot", "leaf", "key-round"];
export const CATEGORY_ICONS = [...new Set([...ICON_RULES.map((r) => r[1]), ...FALLBACK_ICONS, "party-popper", "hammer", "stethoscope", "shopping-bag", "heart-pulse", "circle-help"])];

function hash(s: string): number {
  let h = 2166136261;
  for (const ch of s) h = Math.imul(h ^ ch.codePointAt(0)!, 16777619) >>> 0;
  return h;
}

/**
 * Whole words only, so a short word doesn't match inside a longer one ("ביט" in "הביטחון"). A
 * word may carry one Hebrew prefix letter (ו ה ב ל מ ש כ), and a rule word of 4 letters or more
 * also matches the start of a longer word (העבר → העברה, העברות). A rule with a space or a quote
 * mark matches as written anywhere in the name.
 */
function hasWord(name: string, tokens: string[], w: string): boolean {
  if (/[\s"']/.test(w)) return name.includes(w);
  return tokens.some((t) => {
    const forms = /^[והבלמשכ]/.test(t) && t.length > w.length ? [t, t.slice(1)] : [t];
    return forms.some((f) => f === w || (w.length >= 4 && f.startsWith(w)));
  });
}

export function iconFor(category: string): string {
  const name = category.toLowerCase();
  const tokens = name.split(/[^\p{L}\p{N}_]+/u).filter(Boolean);
  for (const [words, icon] of ICON_RULES) if (words.some((w) => hasWord(name, tokens, w))) return icon;
  return FALLBACK_ICONS[hash(category) % FALLBACK_ICONS.length];
}

export type CategoryStyle = { color: string; icon: string };
export type StyleMap = Record<string, CategoryStyle>;

/**
 * Keeps every stored style and gives each new category one: the palette colour used least so
 * far (ties: palette order), and its icon. `ordered` lists the categories, biggest first.
 */
export function assignStyles(ordered: string[], stored: StyleMap): { styles: StyleMap; added: string[] } {
  const styles: StyleMap = { ...stored };
  const uses = new Map(CATEGORY_PALETTE.map((c) => [c, 0]));
  for (const s of Object.values(styles)) if (uses.has(s.color)) uses.set(s.color, uses.get(s.color)! + 1);
  const added: string[] = [];
  for (const cat of ordered) {
    if (!cat || styles[cat]) continue;
    let best = CATEGORY_PALETTE[0];
    for (const c of CATEGORY_PALETTE) if (uses.get(c)! < uses.get(best)!) best = c;
    uses.set(best, uses.get(best)! + 1);
    styles[cat] = { color: best, icon: iconFor(cat) };
    added.push(cat);
  }
  return { styles, added };
}

/** A colour for a name never assigned (used only until the page loads the stored map). */
export function fallbackColor(category: string): string {
  return CATEGORY_PALETTE[hash(category) % CATEGORY_PALETTE.length];
}
