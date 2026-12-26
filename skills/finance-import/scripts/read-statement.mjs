// Built from server/src/skill-reader (npm run build:skill-reader). Do not edit. Licence: PolyForm Noncommercial 1.0.0 (LICENSE). Includes code from Penny, MIT, (c) 2026 Sergey Bar (NOTICE.md).

// src/skill-reader/main.ts
import { createHash as createHash2 } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename } from "node:path";

// src/parse/insurance.ts
var norm = (s) => (s ?? "").replace(/\s+/g, " ").trim();
var HEADERS = {
  id: ["\u05EA\u05E2\u05D5\u05D3\u05EA \u05D6\u05D4\u05D5\u05EA", "\u05EA.\u05D6", "\u05EA.\u05D6."],
  main: ["\u05E2\u05E0\u05E3 \u05E8\u05D0\u05E9\u05D9"],
  sub: ["\u05E2\u05E0\u05E3 (\u05DE\u05E9\u05E0\u05D9)", "\u05E2\u05E0\u05E3 \u05DE\u05E9\u05E0\u05D9"],
  product: ["\u05E1\u05D5\u05D2 \u05DE\u05D5\u05E6\u05E8"],
  company: ["\u05D7\u05D1\u05E8\u05D4"],
  period: ["\u05EA\u05E7\u05D5\u05E4\u05EA \u05D1\u05D9\u05D8\u05D5\u05D7", "\u05EA\u05E7\u05D5\u05E4\u05EA \u05DB\u05D9\u05E1\u05D5\u05D9"],
  premium: ['\u05E4\u05E8\u05DE\u05D9\u05D4 \u05D1\u05E9"\u05D7', "\u05E4\u05E8\u05DE\u05D9\u05D4"],
  premiumType: ["\u05E1\u05D5\u05D2 \u05E4\u05E8\u05DE\u05D9\u05D4"],
  policy: ["\u05DE\u05E1\u05E4\u05E8 \u05E4\u05D5\u05DC\u05D9\u05E1\u05D4"],
  plan: ["\u05E1\u05D9\u05D5\u05D5\u05D2 \u05EA\u05DB\u05E0\u05D9\u05EA"]
};
function isInsurancePortfolio(rows) {
  return rows.some((r) => {
    const cells = r.map(norm);
    return HEADERS.id.some((h) => cells.includes(h)) && cells.includes("\u05D7\u05D1\u05E8\u05D4") && cells.some((c) => c.startsWith("\u05E4\u05E8\u05DE\u05D9\u05D4"));
  });
}
function categorize(main, sub, product) {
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
function usDate(s) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s.trim());
  if (!m) return null;
  const [, mo, d, y] = m;
  if (+mo < 1 || +mo > 12 || +d < 1 || +d > 31) return null;
  return `${y}-${mo.padStart(2, "0")}-${d.padStart(2, "0")}`;
}
function period(s) {
  const v = norm(s);
  if (!v || /מתחדש/.test(v)) return { start: null, end: null, renewing: /מתחדש/.test(v) };
  const [a, b] = v.split(/\s*-\s*/);
  return { start: usDate(a ?? ""), end: usDate(b ?? ""), renewing: false };
}
function agorot(s) {
  const v = norm(s).replace(/[,₪\s]/g, "");
  if (!v) return 0;
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
}
function parseInsuranceTable(rows, tag) {
  const warnings = [];
  const coverages = [];
  let asOf = null;
  let block = null;
  let col = {};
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
    if (HEADERS.id.some((h) => cells.includes(h)) && cells.includes("\u05D7\u05D1\u05E8\u05D4")) {
      col = {};
      for (const [key, names] of Object.entries(HEADERS)) {
        const i = cells.findIndex((c) => names.includes(c));
        if (i >= 0) col[key] = i;
      }
      if (!block) block = col.policy !== void 0 ? "policy" : "shaban";
      continue;
    }
    if (col.id === void 0 || !block) continue;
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
    const main = col.main !== void 0 ? cells[col.main] || null : null;
    const product = cells[col.product] ?? "";
    const policy = col.policy !== void 0 ? cells[col.policy] : "";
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
      planType: col.plan !== void 0 ? cells[col.plan] || null : null,
      category: categorize(main, sub, product)
    });
  }
  if (coverages.length === 0) warnings.push("No coverages were found in this file.");
  return { asOf, coverages, warnings };
}
var CATEGORY_HE = {
  shaban_package: '\u05D7\u05D1\u05D9\u05DC\u05EA \u05D4\u05E9\u05D1"\u05DF',
  surgery: "\u05E0\u05D9\u05EA\u05D5\u05D7\u05D9\u05DD",
  surgery_abroad: '\u05E0\u05D9\u05EA\u05D5\u05D7\u05D9\u05DD \u05D1\u05D7\u05D5"\u05DC',
  transplants: "\u05D4\u05E9\u05EA\u05DC\u05D5\u05EA",
  drugs: "\u05EA\u05E8\u05D5\u05E4\u05D5\u05EA",
  consultations_tests: "\u05D9\u05D9\u05E2\u05D5\u05E5 \u05D5\u05D1\u05D3\u05D9\u05E7\u05D5\u05EA",
  dental: "\u05E9\u05D9\u05E0\u05D9\u05D9\u05DD",
  complementary_medicine: "\u05E8\u05E4\u05D5\u05D0\u05D4 \u05DE\u05E9\u05DC\u05D9\u05DE\u05D4",
  critical_illness: "\u05DE\u05D7\u05DC\u05D5\u05EA \u05E7\u05E9\u05D5\u05EA",
  long_term_care: "\u05E1\u05D9\u05E2\u05D5\u05D3",
  life: "\u05D1\u05D9\u05D8\u05D5\u05D7 \u05D7\u05D9\u05D9\u05DD",
  disability: "\u05D0\u05D5\u05D1\u05D3\u05DF \u05DB\u05D5\u05E9\u05E8 \u05E2\u05D1\u05D5\u05D3\u05D4",
  personal_accidents: "\u05EA\u05D0\u05D5\u05E0\u05D5\u05EA \u05D0\u05D9\u05E9\u05D9\u05D5\u05EA",
  other: "\u05D0\u05D7\u05E8"
};
function insurancePicture(coverages, asOf, importedAt, today) {
  const byCompany = /* @__PURE__ */ new Map();
  for (const c of coverages) {
    const e = byCompany.get(c.company) ?? { monthly: 0, coverages: 0 };
    e.monthly += c.monthlyPremium;
    e.coverages += 1;
    byCompany.set(c.company, e);
  }
  const cats = /* @__PURE__ */ new Map();
  for (const c of coverages) cats.set(c.category, [...cats.get(c.category) ?? [], c]);
  const possibleOverlaps = [];
  for (const [category, list] of cats) {
    if (category === "shaban_package" || category === "other") continue;
    const byPerson = /* @__PURE__ */ new Map();
    for (const c of list) byPerson.set(c.insuredTag, [...byPerson.get(c.insuredTag) ?? [], c]);
    for (const own of byPerson.values()) {
      const sources = new Set(own.map((c) => c.block === "shaban" ? `shaban:${c.company}` : `policy:${c.policyTag ?? c.company}`));
      if (sources.size < 2) continue;
      const topUp = own.some((c) => /משלים/.test(c.subBranch));
      possibleOverlaps.push({
        category,
        label: CATEGORY_HE[category],
        holders: own.map((c) => `${c.subBranch} (${c.company})`),
        note: topUp ? '\u05D0\u05D7\u05D3 \u05D4\u05DB\u05D9\u05E1\u05D5\u05D9\u05D9\u05DD \u05DE\u05D5\u05D2\u05D3\u05E8 "\u05DE\u05E9\u05DC\u05D9\u05DD \u05E9\u05D1"\u05DF", \u05DB\u05DC\u05D5\u05DE\u05E8 \u05D1\u05E0\u05D5\u05D9 \u05DC\u05D4\u05E9\u05DC\u05D9\u05DD \u05D0\u05EA \u05D4\u05E9\u05D1"\u05DF \u05D5\u05DC\u05D0 \u05D1\u05D4\u05DB\u05E8\u05D7 \u05DB\u05E4\u05D5\u05DC. \u05DB\u05D3\u05D0\u05D9 \u05DC\u05D1\u05D3\u05D5\u05E7 \u05DE\u05D5\u05DC \u05D4\u05E1\u05D5\u05DB\u05DF \u05D0\u05D5 \u05D4\u05D7\u05D1\u05E8\u05D4.' : "\u05D0\u05D5\u05EA\u05D5 \u05E1\u05D5\u05D2 \u05DB\u05D9\u05E1\u05D5\u05D9 \u05DE\u05D5\u05E4\u05D9\u05E2 \u05D1\u05D9\u05D5\u05EA\u05E8 \u05DE\u05DE\u05E7\u05D5\u05DD \u05D0\u05D7\u05D3. \u05D9\u05D9\u05EA\u05DB\u05DF \u05E9\u05D6\u05D5 \u05DB\u05E4\u05D9\u05DC\u05D5\u05EA, \u05D5\u05DB\u05D3\u05D0\u05D9 \u05DC\u05D1\u05D3\u05D5\u05E7 \u05DE\u05D5\u05DC \u05D4\u05E1\u05D5\u05DB\u05DF \u05D0\u05D5 \u05D4\u05D7\u05D1\u05E8\u05D4."
      });
    }
  }
  const t0 = Date.parse(`${today}T00:00:00Z`);
  const endingSoon = coverages.filter((c) => c.periodEnd).map((c) => ({ subBranch: c.subBranch, company: c.company, periodEnd: c.periodEnd, daysLeft: Math.round((Date.parse(`${c.periodEnd}T00:00:00Z`) - t0) / 864e5) })).filter((c) => c.daysLeft >= 0 && c.daysLeft <= 60).sort((a, b) => a.daysLeft - b.daysLeft);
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
        monthlyPremium: c.monthlyPremium
      }))
    })),
    possibleOverlaps,
    endingSoon,
    amountsIn: "agorot (divide by 100 for shekels), per month"
  };
}

// src/parse/statement.ts
import { createHash } from "node:crypto";

// src/vendor/penny/csv.ts
function parseCsv(text) {
  const clean = text.replace(/^\uFEFF/, "");
  const delimiter = detectDelimiter(clean);
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (quoted) {
      if (ch === '"' && clean[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field.trim() === "") quoted = true;
    else if (ch === delimiter) {
      row.push(field.trim());
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && clean[i + 1] === "\n") i++;
      row.push(field.trim());
      if (row.some((f) => f !== "")) rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  row.push(field.trim());
  if (row.some((f) => f !== "")) rows.push(row);
  return rows;
}
function countOutsideQuotes(line, delimiter) {
  let count = 0;
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"' && (quoted || i === 0 || line[i - 1] === delimiter)) quoted = !quoted;
    else if (ch === delimiter && !quoted) count++;
  }
  return count;
}
function detectDelimiter(text) {
  const lines2 = text.split(/\r?\n/).filter((line) => line.trim() !== "").slice(0, 12);
  let best = ",";
  let bestScore = -1;
  for (const delimiter of [",", ";", "	", "|"]) {
    const counts = lines2.map((line) => countOutsideQuotes(line, delimiter)).filter((n) => n > 0);
    if (counts.length === 0) continue;
    const freq = /* @__PURE__ */ new Map();
    for (const n of counts) freq.set(n, (freq.get(n) ?? 0) + 1);
    let mode = 0;
    let modeCount = 0;
    for (const [n, seen] of freq) {
      if (seen > modeCount || seen === modeCount && n > mode) {
        mode = n;
        modeCount = seen;
      }
    }
    const score = modeCount * 100 + Math.min(mode, 20);
    if (score > bestScore) {
      bestScore = score;
      best = delimiter;
    }
  }
  return best;
}
function parseAmount(s) {
  if (!s) return null;
  let t = s.replace(/\u2212/g, "-").replace(/[^\d.,()\-]/g, "");
  if (!t) return null;
  const negative = /^\(.*\)$/.test(t) || (t.match(/-/g)?.length ?? 0) % 2 === 1;
  t = t.replace(/[()\-]/g, "");
  if (!/\d/.test(t)) return null;
  const lastComma = t.lastIndexOf(",");
  const lastDot = t.lastIndexOf(".");
  if (lastComma >= 0 && lastDot >= 0) {
    t = lastComma > lastDot ? t.replace(/\./g, "").replace(",", ".") : t.replace(/,/g, "");
  } else if (lastComma >= 0) {
    const parts = t.split(",");
    const decimals = parts[parts.length - 1].length;
    t = parts.length === 2 && decimals <= 2 ? `${parts[0]}.${parts[1]}` : t.replace(/,/g, "");
  } else if ((t.match(/\./g)?.length ?? 0) > 1) {
    t = t.replace(/\./g, "");
  }
  const n = Number(t);
  return t && Number.isFinite(n) ? negative ? -n : n : null;
}
function decodeStatementText(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (b.length === 0) return "";
  if (b[0] === 255 && b[1] === 254) return new TextDecoder("utf-16le").decode(b);
  if (b[0] === 254 && b[1] === 255) return new TextDecoder("utf-16be").decode(b);
  if (b[0] === 239 && b[1] === 187 && b[2] === 191) {
    return new TextDecoder("utf-8").decode(b.subarray(3));
  }
  const sample = b.subarray(0, Math.min(b.length, 4096));
  let odd = 0;
  let high = 0;
  for (let i = 1; i < sample.length; i += 2) {
    odd++;
    if (sample[i] === 0 || sample[i] < 9) high++;
  }
  if (odd > 0 && high / odd > 0.6) {
    return new TextDecoder("utf-16le").decode(b);
  }
  const utf8 = new TextDecoder("utf-8").decode(b);
  if (!utf8.includes("\uFFFD")) return utf8;
  try {
    return new TextDecoder("windows-1255").decode(b);
  } catch {
    return utf8;
  }
}
function sniffFileKind(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (b[0] === 80 && b[1] === 75) return "xlsx";
  if (b[0] === 208 && b[1] === 207 && b[2] === 17 && b[3] === 224) return "xls";
  if (b[0] === 37 && b[1] === 80 && b[2] === 68 && b[3] === 70) return "pdf";
  return "text";
}

// src/parse/dates.ts
var EXCEL_EPOCH_UTC = Date.UTC(1899, 11, 30);
var pad = (n) => String(n).padStart(2, "0");
function isoFromParts(y, m, d) {
  if (y < 100) y += y >= 70 ? 1900 : 2e3;
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}
function parseIsraeliDate(raw) {
  if (!raw) return null;
  const s = raw.trim();
  if (!s) return null;
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const serial = Math.floor(Number(s));
    if (serial < 2e4 || serial > 8e4) return null;
    const dt = new Date(EXCEL_EPOCH_UTC + serial * 864e5);
    return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
  }
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (m) return isoFromParts(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2}|\d{4})\b/.exec(s);
  if (m) return isoFromParts(+m[3], +m[2], +m[1]);
  return null;
}

// src/vendor/penny/xlsx.ts
var decodeXml = (s) => s.replace(
  /&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi,
  (_, e) => e[0] === "#" ? String.fromCodePoint(
    e[1] === "x" || e[1] === "X" ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1))
  ) : { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }[e.toLowerCase()]
);
var MAX_UNCOMPRESSED = 200 * 1024 * 1024;
var MAX_RATIO = 100;
var MAX_ROWS = 2e5;
var MAX_COLS = 256;
var MAX_CELLS = 2e6;
async function readBoundedStream(stream, limit) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  try {
    for (; ; ) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) {
        await reader.cancel().catch(() => void 0);
        throw new Error("zipBomb");
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return { text, bytes };
  } finally {
    reader.releaseLock();
  }
}
async function unzip(bytes, limits = {}) {
  const maxUncompressed = limits.maxUncompressed ?? MAX_UNCOMPRESSED;
  const maxRatio = limits.maxRatio ?? MAX_RATIO;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) === 101010256) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("not a zip file");
  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  const files = /* @__PURE__ */ new Map();
  let total = 0;
  let loaded = 0;
  for (let n = 0; n < count; n++) {
    if (view.getUint32(p, true) !== 33639248) throw new Error("bad zip directory");
    const method = view.getUint16(p + 10, true);
    const compressed = view.getUint32(p + 20, true);
    const uncompressed = view.getUint32(p + 24, true);
    total += uncompressed;
    if (total > maxUncompressed || compressed > 0 && uncompressed / compressed > maxRatio)
      throw new Error("zipBomb");
    const nameLen = view.getUint16(p + 28, true);
    const local = view.getUint32(p + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + view.getUint16(p + 30, true) + view.getUint16(p + 32, true);
    let cached = null;
    files.set(name, {
      compressed,
      load: async () => {
        if (cached !== null) return cached;
        const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
        const data = bytes.slice(start, start + compressed);
        if (method === 0) {
          if (loaded + data.length > maxUncompressed) throw new Error("zipBomb");
          loaded += data.length;
          cached = unprefix(new TextDecoder().decode(data));
          return cached;
        }
        if (method !== 8) throw new Error(`unsupported zip method ${method}`);
        const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
        const result = await readBoundedStream(stream, maxUncompressed - loaded);
        loaded += result.bytes;
        cached = unprefix(result.text);
        return cached;
      }
    });
  }
  return files;
}
var unprefix = (xml) => xml.replace(/<(\/?)[A-Za-z_][\w.-]*:(?=[A-Za-z_])/g, "<$1");
var colIndex = (ref) => {
  let n = 0;
  for (const ch of ref.replace(/\d+$/, "")) n = n * 26 + ch.charCodeAt(0) - 64;
  return n - 1;
};
async function sheetIndex(files) {
  const workbook = await files.get("xl/workbook.xml")?.load();
  const rels = await files.get("xl/_rels/workbook.xml.rels")?.load();
  const targets = /* @__PURE__ */ new Map();
  for (const rel of rels?.matchAll(/<Relationship\b[^>]*>/g) ?? []) {
    const id = /\bId="([^"]+)"/.exec(rel[0])?.[1];
    const target = /\bTarget="([^"]+)"/.exec(rel[0])?.[1];
    if (id && target) targets.set(id, target.replace(/^\/?xl\//, ""));
  }
  const out = [];
  for (const sheet of workbook?.matchAll(/<sheet\b[^>]*>/g) ?? []) {
    const tag = sheet[0];
    const name = decodeXml(/\bname="([^"]*)"/.exec(tag)?.[1] ?? "");
    const state = /\bstate="([^"]*)"/.exec(tag)?.[1];
    const rid = /\br:id="([^"]+)"/.exec(tag)?.[1];
    const target = rid ? targets.get(rid) : void 0;
    const file = target ? `xl/${target}` : [...files.keys()].filter((k) => /^xl\/worksheets\/[^/]+\.xml$/.test(k)).sort((a, b) => a.localeCompare(b, "en", { numeric: true }))[out.length];
    if (file && files.has(file))
      out.push({
        name: name || `Sheet${out.length + 1}`,
        file,
        hidden: state === "hidden" || state === "veryHidden"
      });
  }
  if (out.length > 0) return out;
  return [...files.keys()].filter((k) => /^xl\/worksheets\/[^/]+\.xml$/.test(k)).sort((a, b) => a.localeCompare(b, "en", { numeric: true })).map((file, i) => ({ name: `Sheet${i + 1}`, file, hidden: false }));
}
function* elements(xml, tag) {
  const open = `<${tag}`;
  const close = `</${tag}>`;
  let i = 0;
  let noClose = false;
  while ((i = xml.indexOf(open, i)) !== -1) {
    const start = i + open.length;
    if (/\w/.test(xml[start] ?? "")) {
      i = start;
      continue;
    }
    const gt = xml.indexOf(">", start);
    if (gt === -1) return;
    if (xml[gt - 1] === "/") {
      yield { attrs: xml.slice(start, gt - 1) };
      i = gt + 1;
      continue;
    }
    const end = noClose ? -1 : xml.indexOf(close, gt + 1);
    if (end === -1) {
      noClose = true;
      i = gt + 1;
      continue;
    }
    yield { attrs: xml.slice(start, gt), inner: xml.slice(gt + 1, end) };
    i = end + close.length;
  }
}
var textRuns = (xml) => [...elements(xml, "t")].map((t) => t.inner ?? "").join("");
async function readSheet(xml, shared, maxRows = MAX_ROWS) {
  let cells = 0;
  const rows = [];
  let seen = 0;
  for (const rowEl of elements(xml, "row")) {
    if (++seen > maxRows) throw new Error("tooManyRows");
    const row = [];
    for (const c of elements(rowEl.inner ?? "", "c")) {
      const attrs = c.attrs;
      const inner = c.inner ?? "";
      const ref = /\br="([A-Z]+\d*)"/.exec(attrs)?.[1];
      const type = /\bt="(\w+)"/.exec(attrs)?.[1];
      const v = elements(inner, "v").next().value?.inner;
      let text = "";
      if (type === "s") text = shared[Number(v)] ?? "";
      else if (type === "inlineStr") text = decodeXml(textRuns(inner));
      else if (v != null) text = decodeXml(v);
      const i = ref ? colIndex(ref) : row.length;
      if (i >= MAX_COLS) continue;
      if (++cells > MAX_CELLS) throw new Error("This spreadsheet is too large to be a statement.");
      while (row.length < i) row.push("");
      row[i] = text.trim();
    }
    if (row.some((f) => f !== "")) rows.push(row);
  }
  return rows;
}
async function readXlsxWorkbook(input, limits = {}) {
  const files = await unzip(input instanceof Uint8Array ? input : new Uint8Array(input), limits);
  const workbookXml = await files.get("xl/workbook.xml")?.load();
  const date1904 = /<workbookPr\b[^>]*\bdate1904="(?:1|true)"/i.test(workbookXml ?? "");
  const shared = [];
  const ss = await files.get("xl/sharedStrings.xml")?.load();
  for (const si of elements(ss ?? "", "si")) {
    const body = si.inner ?? "";
    const ph = body.search(/<rPh\b/);
    shared.push(decodeXml(textRuns(ph === -1 ? body : body.slice(0, ph))));
  }
  const entries = await sheetIndex(files);
  const maxRows = limits.maxRows ?? MAX_ROWS;
  const sheets = [];
  let remaining = maxRows;
  for (const entry of entries) {
    const xml = await files.get(entry.file).load();
    const rows = await readSheet(xml, shared, remaining);
    remaining -= rows.length;
    if (remaining < 0) throw new Error("tooManyRows");
    sheets.push({ name: entry.name, hidden: entry.hidden, rows });
  }
  if (sheets.length === 0) throw new Error("no worksheet");
  return { sheets, date1904 };
}
async function readXlsx(input, limits = {}) {
  const workbook = await readXlsxWorkbook(input, limits);
  return workbook.sheets.flatMap((sheet) => sheet.rows);
}

// src/vendor/penny/html.ts
var stripTags = (s) => s.split("<").map((part, i) => i === 0 ? part : part.slice(part.indexOf(">") + 1 || part.length)).join("").replace(/>/g, "");
var MAX_SPAN = 50;
var MAX_CELLS2 = 2e6;
var ENTITIES = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"' };
function parseHtmlTable(html) {
  const text = (s) => stripTags(s.replace(/<br\s*\/?>/gi, " ")).replace(
    /&(nbsp|amp|lt|gt|quot|#\d+);/g,
    (_, e) => e[0] === "#" ? String.fromCodePoint(Number(e.slice(1))) : ENTITIES[e]
  ).replace(/\s+/g, " ").trim();
  const rows = [];
  let cells = 0;
  for (const tr of elements(html, "tr")) {
    const row = [];
    const parts = (tr.inner ?? "").split(/<t[dh](?=[\s>\/])/i).slice(1);
    for (const part of parts) {
      const gt = part.indexOf(">");
      if (gt === -1) continue;
      const attrs = part.slice(0, gt);
      const rest = part.slice(gt + 1);
      const close = rest.search(/<\/t[dh]>/i);
      row.push(text(close === -1 ? rest : rest.slice(0, close)));
      const rawSpan = Number(/colspan="?(\d+)/i.exec(attrs)?.[1] ?? 1);
      const span = Number.isFinite(rawSpan) ? Math.min(MAX_SPAN, Math.max(1, Math.trunc(rawSpan))) : 1;
      for (let k = span; k > 1; k--) row.push("");
      cells += span;
      if (cells > MAX_CELLS2) throw new Error("This page is too large to be a statement.");
    }
    if (row.some((c) => c)) rows.push(row);
  }
  return rows;
}

// src/skill-reader/no-pdf.ts
function getDocument() {
  throw new Error("This reader can't open PDF files. Use the bank's xlsx, CSV or .xls export, or send the PDF to the finance server.");
}

// src/parse/pdf.ts
var MAX_PAGES = 400;
var BIDI = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
function lines(items) {
  const sorted = [...items].sort((a, b) => b.y - a.y || b.x - a.x);
  const out = [];
  for (const it of sorted) {
    const line = out.at(-1);
    if (line && Math.abs(line[0].y - it.y) <= 2.5) line.push(it);
    else out.push([it]);
  }
  for (const l of out) l.sort((a, b) => b.x - a.x);
  return out;
}
function mergeAdjacent(line, maxGap = 6) {
  const out = [];
  for (const it of line) {
    const prev = out.at(-1);
    const gap = prev ? prev.x - it.right : Infinity;
    if (prev && gap <= maxGap) {
      prev.text = gap > 2 ? `${prev.text} ${it.text}` : prev.text + it.text;
      prev.x = it.x;
    } else out.push({ ...it });
  }
  return out;
}
var looksLikeHeader = (cells) => cells.some((c) => c.includes("\u05EA\u05D0\u05E8\u05D9\u05DA")) && cells.some((c) => /חובה|זכות|סכום|יתרה/.test(c));
async function readPdfTable(bytes) {
  const task = getDocument({ data: bytes.slice(), useSystemFonts: true });
  const doc = await task.promise;
  try {
    if (doc.numPages > MAX_PAGES) throw new Error(`PDF has ${doc.numPages} pages; this is not a statement.`);
    const rows = [];
    let columns = null;
    let headerEmitted = false;
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      const items = [];
      for (const raw of content.items) {
        if (!("str" in raw)) continue;
        const text = raw.str.replace(BIDI, "").trim();
        if (!text || text === "\u20AA") continue;
        const x = raw.transform[4];
        items.push({ text, x, right: x + raw.width, y: raw.transform[5] });
      }
      for (const line of lines(items)) {
        const merged = mergeAdjacent(line);
        const texts = merged.map((m) => m.text);
        if (looksLikeHeader(texts)) {
          columns = merged.map((m) => ({ name: m.text, center: (m.x + m.right) / 2 }));
          if (!headerEmitted) {
            rows.push(columns.map((c) => c.name));
            headerEmitted = true;
          }
          continue;
        }
        if (!columns) {
          rows.push(texts);
          continue;
        }
        const cells = columns.map(() => "");
        for (const m of line) {
          const center = (m.x + m.right) / 2;
          let best = 0;
          for (let i = 1; i < columns.length; i++) {
            if (Math.abs(columns[i].center - center) < Math.abs(columns[best].center - center)) best = i;
          }
          cells[best] = cells[best] ? `${cells[best]} ${m.text}` : m.text;
        }
        rows.push(cells);
      }
      page.cleanup();
    }
    return rows;
  } finally {
    await task.destroy();
  }
}

// src/parse/table.ts
var UnsupportedFileError = class extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
  code;
};
async function readTable(bytes) {
  if (bytes.length === 0) throw new UnsupportedFileError("empty", "The file is empty.");
  const kind = sniffFileKind(bytes);
  if (kind === "xlsx") return readXlsx(bytes);
  if (kind === "pdf") {
    const rows = await readPdfTable(bytes);
    if (rows.length === 0) {
      throw new UnsupportedFileError(
        "pdf",
        "This PDF has no readable text (it may be a scan). Export the transactions as Excel or CSV instead."
      );
    }
    return rows;
  }
  const text = decodeStatementText(bytes);
  if (/<table/i.test(text)) return parseHtmlTable(text);
  if (kind === "xls") {
    throw new UnsupportedFileError(
      "xls-binary",
      "This is an old binary Excel (.xls) file, which the importer cannot read yet. Open it in Excel or LibreOffice and save it as .xlsx or CSV, then upload again."
    );
  }
  return parseCsv(text);
}

// src/parse/transfers.ts
var ISSUER_PATTERNS = [
  ["isracard", /ישראכרט/i],
  ["isracard", /ישרא[\s־-]?כארד/i],
  ["isracard", /אמקס/i],
  ["isracard", /אמריקן\s*אקספרס/i],
  ["isracard", /\bISRACARD\b/i],
  ["isracard", /\bAMEX\b/i],
  ["isracard", /\bAMERICAN\s+EXPRESS\b/i],
  // Match כאל / כ.א.ל / כ א ל / כ-א-ל (Israeli abbreviation for Cal credit).
  ["cal", /כ[\s.\-־]?א[\s.\-־]?ל/i],
  ["cal", /\bCAL\b/i],
  ["max", /מקס[\s־-]*איט/i],
  ["max", /(^|\s)מקס(\s|$)/],
  ["max", /לאומי[\s־-]*קארד/i],
  // Leumi's debit card is issued by Max: each charge also appears in Max's statement as an
  // immediate charge (חיוב עסקות מיידי), so it is a card payment like a monthly bill.
  ["max", /לאומי[\s־-]*דביט/i],
  ["max", /\bMAX\b/i],
  ["diners", /דיינרס/i],
  ["diners", /\bDINERS\b/i],
  ["other", /ויזה/i],
  ["other", /מקסימום/i],
  ["other", /מאסטרקארד/i],
  ["other", /תשלום\s*אשראי/i],
  ["other", /כרטיס\s*אשראי/i],
  ["other", /חיוב\s*כרטיס/i],
  ["other", /חיוב\s*לכרטיס/i],
  ["other", /\bVISA\b/i],
  ["other", /\bMASTERCARD\b/i]
];
function cardBillIssuer(description) {
  const normalized = description.replace(/\s+/g, " ").trim();
  if (!normalized) return null;
  for (const [issuer, pattern] of ISSUER_PATTERNS) if (pattern.test(normalized)) return issuer;
  return null;
}

// src/parse/statement.ts
var CARD_COLUMNS = {
  date: ["\u05EA\u05D0\u05E8\u05D9\u05DA \u05E2\u05E1\u05E7\u05D4", "\u05EA\u05D0\u05E8\u05D9\u05DA \u05E8\u05DB\u05D9\u05E9\u05D4", "\u05EA\u05D0\u05E8\u05D9\u05DA"],
  processedDate: ["\u05EA\u05D0\u05E8\u05D9\u05DA \u05D7\u05D9\u05D5\u05D1", "\u05EA\u05D0\u05E8\u05D9\u05DA \u05E2\u05E8\u05DA"],
  description: ["\u05E9\u05DD \u05D1\u05D9\u05EA \u05D4\u05E2\u05E1\u05E7", "\u05D1\u05D9\u05EA \u05E2\u05E1\u05E7", "\u05EA\u05D9\u05D0\u05D5\u05E8"],
  amount: ["\u05E1\u05DB\u05D5\u05DD \u05D7\u05D9\u05D5\u05D1", "\u05E1\u05DB\u05D5\u05DD"],
  originalAmount: ["\u05E1\u05DB\u05D5\u05DD \u05E2\u05E1\u05E7\u05D4", "\u05E1\u05DB\u05D5\u05DD \u05DE\u05E7\u05D5\u05E8\u05D9"],
  originalCurrency: ["\u05DE\u05D8\u05D1\u05E2 \u05E2\u05E1\u05E7\u05D4 \u05DE\u05E7\u05D5\u05E8\u05D9", "\u05DE\u05D8\u05D1\u05E2 \u05E2\u05E1\u05E7\u05D4", "\u05DE\u05D8\u05D1\u05E2 \u05DE\u05E7\u05D5\u05E8"],
  chargeCurrency: ["\u05DE\u05D8\u05D1\u05E2 \u05D7\u05D9\u05D5\u05D1"],
  cardDigits: ["4 \u05E1\u05E4\u05E8\u05D5\u05EA \u05D0\u05D7\u05E8\u05D5\u05E0\u05D5\u05EA \u05E9\u05DC \u05DB\u05E8\u05D8\u05D9\u05E1 \u05D4\u05D0\u05E9\u05E8\u05D0\u05D9", "\u05E1\u05E4\u05E8\u05D5\u05EA \u05D0\u05D7\u05E8\u05D5\u05E0\u05D5\u05EA", "\u05DE\u05E1\u05E4\u05E8 \u05DB\u05E8\u05D8\u05D9\u05E1"],
  installmentNumber: ["\u05EA\u05E9\u05DC\u05D5\u05DD \u05E0\u05D5\u05DB\u05D7\u05D9"],
  installmentTotal: ["\u05DE\u05E1' \u05EA\u05E9\u05DC\u05D5\u05DE\u05D9\u05DD", "\u05DE\u05E1\u05E4\u05E8 \u05EA\u05E9\u05DC\u05D5\u05DE\u05D9\u05DD"],
  memo: ["\u05D4\u05E2\u05E8\u05D5\u05EA", "\u05D4\u05E2\u05E8\u05D4", "\u05E4\u05D9\u05E8\u05D5\u05D8 \u05E0\u05D5\u05E1\u05E3"],
  identifier: ["\u05D0\u05E1\u05DE\u05DB\u05EA\u05D0", "\u05DE\u05E1\u05E4\u05E8 \u05D0\u05E1\u05DE\u05DB\u05EA\u05D0", "\u05DE\u05E1\u05E4\u05E8 \u05E9\u05D5\u05D1\u05E8"],
  categoryRaw: ["\u05E7\u05D8\u05D2\u05D5\u05E8\u05D9\u05D4", "\u05E1\u05D9\u05D5\u05D5\u05D2", "\u05E2\u05E0\u05E3"]
};
var BANK_COLUMNS = {
  date: ["\u05EA\u05D0\u05E8\u05D9\u05DA", "\u05EA\u05D0\u05E8\u05D9\u05DA \u05EA\u05E0\u05D5\u05E2\u05D4", "\u05EA\u05D0\u05E8\u05D9\u05DA \u05E4\u05E2\u05D5\u05DC\u05D4"],
  processedDate: ["\u05EA\u05D0\u05E8\u05D9\u05DA \u05E2\u05E8\u05DA", "\u05EA\u05D0\u05E8\u05D9\u05DA \u05D7\u05D9\u05D5\u05D1"],
  description: ["\u05EA\u05D9\u05D0\u05D5\u05E8", "\u05EA\u05D0\u05D5\u05E8", "\u05E4\u05E8\u05D8\u05D9\u05DD", "\u05EA\u05D9\u05D0\u05D5\u05E8 \u05D4\u05EA\u05E0\u05D5\u05E2\u05D4", "\u05E1\u05D5\u05D2 \u05EA\u05E0\u05D5\u05E2\u05D4"],
  amount: ["\u05E1\u05DB\u05D5\u05DD", "\u05E1\u05DB\u05D5\u05DD \u05D4\u05EA\u05E0\u05D5\u05E2\u05D4"],
  debit: ["\u05D7\u05D5\u05D1\u05D4", "\u05D7\u05D9\u05D5\u05D1", "\u05D1\u05D7\u05D5\u05D1\u05D4"],
  credit: ["\u05D6\u05DB\u05D5\u05EA", "\u05D6\u05D9\u05DB\u05D5\u05D9", "\u05D1\u05D6\u05DB\u05D5\u05EA"],
  memo: ["\u05D4\u05E2\u05E8\u05D4", "\u05D4\u05E2\u05E8\u05D5\u05EA", "\u05E4\u05D9\u05E8\u05D5\u05D8 \u05E0\u05D5\u05E1\u05E3"],
  balance: ["\u05D9\u05EA\u05E8\u05D4", "\u05D9\u05EA\u05E8\u05EA \u05D7\u05E9\u05D1\u05D5\u05DF", '\u05D9\u05EA\u05E8\u05D4 \u05D1\u05E9"\u05D7', "\u05D9\u05EA\u05E8\u05D4 \u05DE\u05E6\u05D8\u05D1\u05E8\u05EA"],
  identifier: ["\u05D0\u05E1\u05DE\u05DB\u05EA\u05D0", "\u05DE\u05E1\u05E4\u05E8 \u05D0\u05E1\u05DE\u05DB\u05EA\u05D0"],
  categoryRaw: ["\u05E7\u05D8\u05D2\u05D5\u05E8\u05D9\u05D4", "\u05E1\u05D9\u05D5\u05D5\u05D2"]
};
var CARD_HINTS = ["\u05E9\u05DD \u05D1\u05D9\u05EA \u05D4\u05E2\u05E1\u05E7", "\u05E1\u05DB\u05D5\u05DD \u05D7\u05D9\u05D5\u05D1", "\u05E1\u05DB\u05D5\u05DD \u05E2\u05E1\u05E7\u05D4", "\u05DE\u05E1' \u05EA\u05E9\u05DC\u05D5\u05DE\u05D9\u05DD", "\u05EA\u05D0\u05E8\u05D9\u05DA \u05D7\u05D9\u05D5\u05D1", "\u05EA\u05D0\u05E8\u05D9\u05DA \u05E8\u05DB\u05D9\u05E9\u05D4"];
var BANK_HINTS = ["\u05D9\u05EA\u05E8\u05D4", "\u05D7\u05D5\u05D1\u05D4", "\u05D6\u05DB\u05D5\u05EA", "\u05D0\u05E1\u05DE\u05DB\u05EA\u05D0", "\u05EA\u05D0\u05E8\u05D9\u05DA \u05E2\u05E8\u05DA"];
var norm2 = (value) => value.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "").replace(/[\s"'׳״:*()₪%]+/g, " ").trim().toLowerCase();
var matchesHeader = (cell2, key) => cell2 === key || (key.length <= 3 ? cell2.split(" ").includes(key) : cell2.length <= 40 && cell2.includes(key));
function hintScore(row, hints) {
  const cells = row.map(norm2);
  return hints.filter((h) => cells.some((c) => matchesHeader(c, norm2(h)))).length;
}
function isHeaderRow(row) {
  const cells = row.map(norm2).filter(Boolean);
  if (!cells.some((c) => c.includes("\u05EA\u05D0\u05E8\u05D9\u05DA") || c === "date")) return false;
  return hintScore(row, [...CARD_HINTS, ...BANK_HINTS, "\u05EA\u05D9\u05D0\u05D5\u05E8", "\u05E1\u05DB\u05D5\u05DD"]) >= 2;
}
function mapColumns(words, header) {
  const map = {};
  const used = /* @__PURE__ */ new Set();
  const cols = header.map(norm2);
  for (const [field, list] of Object.entries(words)) {
    let found = -1;
    for (const word of list) {
      const key = norm2(word);
      found = cols.findIndex((c, i) => !used.has(i) && c === key);
      if (found >= 0) break;
    }
    if (found < 0) {
      for (const word of list) {
        const key = norm2(word);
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
var toAgorot = (n) => Math.round(n * 100);
var ILS = /₪|ש"ח|ש״ח|\bils\b|\bnis\b/i;
function movementOf(payee) {
  if (/(קני[תה]|מכיר[תה])\s*ני"?ע/.test(payee)) return "investment";
  if (/המרת.*מט"?ח/.test(payee)) return "fx";
  return void 0;
}
var cell = (row, i) => i == null ? "" : (row[i] ?? "").trim();
function cardDigits(row) {
  const text = row.join(" ");
  if (!/כרטיס|card/i.test(text)) return void 0;
  const groups = [...text.matchAll(/(?<!\d)(?<!\d[/.\-])(\d{4})(?![\d/.\-]\d|\d)/g)].map((m) => m[1]);
  return groups.at(-1);
}
function detectSource(table, hint) {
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
var MAX_HINTS = ["4 \u05E1\u05E4\u05E8\u05D5\u05EA \u05D0\u05D7\u05E8\u05D5\u05E0\u05D5\u05EA \u05E9\u05DC \u05DB\u05E8\u05D8\u05D9\u05E1 \u05D4\u05D0\u05E9\u05E8\u05D0\u05D9", "\u05DE\u05E4\u05EA\u05D7 \u05D3\u05D9\u05E1\u05E7\u05D5\u05E0\u05D8", "\u05DE\u05D5\u05E2\u05D3\u05D5\u05DF \u05D4\u05E0\u05D7\u05D5\u05EA", "\u05D0\u05D5\u05E4\u05DF \u05D1\u05D9\u05E6\u05D5\u05E2 \u05D4\u05D4\u05E2\u05E1\u05E7\u05D4"];
var idNamespace = (source) => source === "leumi" ? "leumi" : "isracard";
function makeIds(txns, statementSource) {
  const seen = /* @__PURE__ */ new Map();
  const source = idNamespace(statementSource);
  return txns.map((t) => {
    const base = [source, t.card ?? "", t.date, t.amount, t.payee, t.reference ?? ""].join("|");
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    const importedId = `${source}:${createHash("sha256").update(`${base}|${n}`).digest("hex").slice(0, 24)}`;
    return { ...t, importedId };
  });
}
var HEBREW_MONTHS = ["\u05D9\u05E0\u05D5\u05D0\u05E8", "\u05E4\u05D1\u05E8\u05D5\u05D0\u05E8", "\u05DE\u05E8\u05E5", "\u05D0\u05E4\u05E8\u05D9\u05DC", "\u05DE\u05D0\u05D9", "\u05D9\u05D5\u05E0\u05D9", "\u05D9\u05D5\u05DC\u05D9", "\u05D0\u05D5\u05D2\u05D5\u05E1\u05D8", "\u05E1\u05E4\u05D8\u05DE\u05D1\u05E8", "\u05D0\u05D5\u05E7\u05D8\u05D5\u05D1\u05E8", "\u05E0\u05D5\u05D1\u05DE\u05D1\u05E8", "\u05D3\u05E6\u05DE\u05D1\u05E8"];
function statementChargeDate(table) {
  let dm = null;
  let my = null;
  for (const row of table.slice(0, 15)) {
    const text = row.join(" ");
    const c = /לחיוב\s*ב-?\s*(\d{1,2})[./](\d{1,2})/.exec(text);
    if (c && !dm) dm = [Number(c[1]), Number(c[2])];
    const m = new RegExp(`(${HEBREW_MONTHS.join("|")})\\s+(20\\d{2})`).exec(text);
    if (m && !my) my = [HEBREW_MONTHS.indexOf(m[1]) + 1, Number(m[2])];
  }
  if (!dm || !my) return void 0;
  const [day, month] = dm;
  let year = my[1];
  if (month === 12 && my[0] === 1) year--;
  else if (month === 1 && my[0] === 12) year++;
  if (day < 1 || day > 31 || month < 1 || month > 12) return void 0;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}
var MAX_STATEMENT_ROWS = 2e4;
function parseStatementTable(table, sourceHint) {
  if (table.length > MAX_STATEMENT_ROWS) {
    throw new Error(`This file has more than ${MAX_STATEMENT_ROWS.toLocaleString("en-US")} rows. Export a shorter period and upload it in parts.`);
  }
  const source = detectSource(table, sourceHint);
  if (!source) {
    throw new Error(
      "Could not find a transactions table in this file (no header row with a date and amount column)."
    );
  }
  const kind = source === "leumi" ? "bank" : "card";
  const words = kind === "card" ? CARD_COLUMNS : BANK_COLUMNS;
  const warnings = [];
  const out = [];
  let map = null;
  let card;
  let skipped = 0;
  let sawForeignWithoutIls = 0;
  let foreignWallet = 0;
  const statementCharge = kind === "card" ? statementChargeDate(table) : void 0;
  let section = null;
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
      card = cardDigits(row) ?? card;
      if (row.some((c) => c.trim())) skipped++;
      continue;
    }
    const payee = cell(row, map.description).replace(/\s+/g, " ");
    let amount = null;
    if (kind === "bank") {
      if (map.debit != null || map.credit != null) {
        const debit = parseAmount(cell(row, map.debit)) ?? 0;
        const credit = parseAmount(cell(row, map.credit)) ?? 0;
        amount = debit === 0 && credit === 0 ? null : credit - Math.abs(debit);
      } else {
        amount = parseAmount(cell(row, map.amount));
      }
    } else {
      const chargeCurrency = cell(row, map.chargeCurrency);
      if (chargeCurrency && !ILS.test(chargeCurrency)) {
        foreignWallet++;
        continue;
      }
      let charge = parseAmount(cell(row, map.amount));
      if (charge == null) {
        const currency2 = cell(row, map.originalCurrency);
        const original2 = parseAmount(cell(row, map.originalAmount));
        if (original2 != null && (!currency2 || ILS.test(currency2))) charge = original2;
        else if (original2 != null) sawForeignWithoutIls++;
      }
      amount = charge == null ? null : -charge;
    }
    if (amount == null || !payee) {
      skipped++;
      continue;
    }
    const notesParts = [];
    const memo = cell(row, map.memo);
    if (memo) notesParts.push(memo);
    const instN = cell(row, map.installmentNumber);
    const instT = cell(row, map.installmentTotal);
    if (instN && instT && instT !== "0" && instT !== "1") notesParts.push(`\u05EA\u05E9\u05DC\u05D5\u05DD ${instN} \u05DE\u05EA\u05D5\u05DA ${instT}`);
    const currency = cell(row, map.originalCurrency);
    const original = cell(row, map.originalAmount);
    if (kind === "card" && currency && !ILS.test(currency) && original) {
      notesParts.push(`${original} ${currency}`);
    }
    const balanceRaw = parseAmount(cell(row, map.balance));
    const reference = cell(row, map.identifier) || void 0;
    const txn = {
      date,
      amount: toAgorot(amount),
      payee,
      ...notesParts.length ? { notes: notesParts.join(" \xB7 ") } : {},
      ...reference ? { reference } : {},
      ...balanceRaw != null ? { balance: toAgorot(balanceRaw) } : {},
      ...cell(row, map.categoryRaw) ? { sourceCategory: cell(row, map.categoryRaw) } : {},
      ...kind === "card" && (cell(row, map.cardDigits) || card) ? { card: cell(row, map.cardDigits) || card } : {}
    };
    if (kind === "card") {
      const rowCharge = parseIsraeliDate(cell(row, map.processedDate));
      const chargeDate = rowCharge ?? (statementCharge && section !== "other" ? statementCharge : void 0);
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
      `${foreignWallet} rows charged in foreign currency from the card's foreign-currency wallet were left out; the shekel cost of filling the wallet is counted instead.`
    );
  }
  if (sawForeignWithoutIls > 0) {
    warnings.push(
      `${sawForeignWithoutIls} foreign-currency rows had no shekel charge amount yet and were skipped.`
    );
  }
  const txns = makeIds(out, source);
  const dates = txns.map((t) => t.date).sort();
  const result = {
    source,
    kind,
    txns,
    skippedRows: skipped,
    warnings,
    dateFrom: dates[0],
    dateTo: dates[dates.length - 1]
  };
  if (kind === "bank") {
    const opening = openingBalanceOf(txns);
    if (opening) result.openingBalance = opening;
    else warnings.push("No balance column found, so the account's opening balance is unknown.");
  }
  return result;
}
function openingBalanceOf(txns) {
  const withBalance = txns.filter((t) => t.balance != null);
  if (withBalance.length === 0) return void 0;
  const earliestDate = withBalance.map((t) => t.date).sort()[0];
  const sameDay = withBalance.filter((t) => t.date === earliestDate);
  const times = /* @__PURE__ */ new Map();
  for (const t of sameDay) times.set(t.balance, (times.get(t.balance) ?? 0) + 1);
  const first = sameDay.find((t) => (times.get(t.balance - t.amount) ?? 0) === (t.amount === 0 ? 1 : 0)) ?? sameDay[0];
  const d = /* @__PURE__ */ new Date(`${earliestDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return { date: d.toISOString().slice(0, 10), amount: first.balance - first.amount };
}

// src/skill-reader/main.ts
var VERSION = "1";
function args(argv) {
  const files = [];
  let month = null, rows = false, source = "auto", find = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--month") month = argv[++i] ?? null;
    else if (a === "--rows") rows = true;
    else if (a === "--find") find = (argv[++i] ?? "").split(",").map((w) => w.trim()).filter(Boolean).slice(0, 12);
    else if (a === "--source") source = argv[++i] ?? "auto";
    else if (a === "--help" || a === "-h") return null;
    else files.push(a);
  }
  if (month && !/^\d{4}-\d{2}$/.test(month)) throw new Error("--month takes YYYY-MM");
  return { files, month, rows, source, find };
}
var add = (m, k, v) => m.set(k, (m.get(k) ?? 0) + v);
async function read(paths, o = {}) {
  const files = [];
  let insurance = null;
  const seen = /* @__PURE__ */ new Set();
  const all = [];
  for (const p of paths) {
    const name = basename(p);
    try {
      const table = await readTable(new Uint8Array(readFileSync(p)));
      if (isInsurancePortfolio(table)) {
        const tag = (kind, value) => createHash2("sha256").update(`${kind}:${value}`).digest("hex").slice(0, 10);
        const ins = parseInsuranceTable(table, tag);
        insurance = insurancePicture(ins.coverages, ins.asOf, null, (/* @__PURE__ */ new Date()).toISOString().slice(0, 10));
        files.push({ file: name, kind: "insurance", asOf: ins.asOf, coverages: ins.coverages.length, warnings: ins.warnings });
        continue;
      }
      const s = parseStatementTable(table, o.source ?? "auto");
      let dup = 0;
      for (const t of s.txns) {
        if (seen.has(t.importedId)) {
          dup++;
          continue;
        }
        seen.add(t.importedId);
        all.push({ ...t, file: name, kind: s.kind, institution: s.source });
      }
      files.push({ file: name, institution: s.source, kind: s.kind, from: s.dateFrom ?? null, to: s.dateTo ?? null, rows: s.txns.length, alreadyInAnotherFile: dup, skippedRows: s.skippedRows, warnings: s.warnings });
    } catch (e) {
      files.push({ file: name, error: e.message });
    }
  }
  const inMonth = (d) => !o.month || (d ?? "").startsWith(o.month);
  const bankMonths = /* @__PURE__ */ new Map();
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
  const cardMonths = /* @__PURE__ */ new Map();
  for (const r of all.filter((x) => x.kind === "card")) {
    const m = (r.chargeDate ?? r.date).slice(0, 7);
    if (o.month && m !== o.month) continue;
    const c = cardMonths.get(m) ?? { total: 0, rows: 0, byCategory: /* @__PURE__ */ new Map() };
    c.total += r.amount;
    c.rows++;
    add(c.byCategory, r.sourceCategory?.trim() || "(no category in the file)", r.amount);
    cardMonths.set(m, c);
  }
  const sorted = (m) => [...m.entries()].sort(([a], [b]) => a.localeCompare(b));
  const out = {
    reader: { name: "finance statement reader", version: VERSION, amounts: "integer agorot, negative = money out" },
    files,
    bank: sorted(bankMonths).map(([month, b]) => ({ month, ...b, net: b.moneyIn + b.moneyOut })),
    cards: sorted(cardMonths).map(([month, c]) => ({
      month,
      total: c.total,
      rows: c.rows,
      byCategory: [...c.byCategory.entries()].sort((a, b) => a[1] - b[1]).map(([category, amount]) => ({ category, amount }))
    })),
    howToUse: [
      "Use one source for each figure. Money in, money out and net come from `bank` only.",
      "`cards` breaks the card bills down. Those bills are already in the bank's money out, so never add card totals to bank totals.",
      "Card months are by the bank charge date when the file gives one, otherwise by purchase date, so they may not match the bank's month exactly.",
      "`moved` is buying securities or changing currency: not spending, not income."
    ],
    cannot: [
      "No categories but the card company's own, no payee rules and no edits: those live on the finance server.",
      "No history beyond these files, no investments, insurance or reports, and no comparison with earlier weeks unless those files are given too.",
      "No PDF files: use the xlsx, CSV or .xls export.",
      "From an insurance file: what it lists (companies, coverages, monthly premiums), not the policies' terms or sums insured."
    ]
  };
  const none = /* @__PURE__ */ new Map();
  for (const r of all) {
    if (r.sourceCategory?.trim() || r.cardBillIssuer || r.movement || r.amount >= 0) continue;
    if (!inMonth(r.kind === "card" ? r.chargeDate ?? r.date : r.date)) continue;
    const e = none.get(r.payee) ?? { total: 0, rows: 0 };
    e.total += r.amount;
    e.rows++;
    none.set(r.payee, e);
  }
  out.payeesWithoutCategory = [...none.entries()].sort((x, y) => x[1].total - y[1].total).map(([payee, e]) => ({ payee, ...e }));
  if (insurance) out.insurance = insurance;
  if (o.find?.length) {
    const words = o.find.map((w) => w.toLowerCase());
    const hits = all.filter((r) => r.amount < 0 && !r.movement && !r.cardBillIssuer && words.some((w) => r.payee.toLowerCase().includes(w)));
    out.found = { words: o.find, rows: hits.length, total: hits.reduce((t, r) => t + r.amount, 0), lines: hits.map((r) => ({ date: r.date, amount: r.amount, payee: r.payee, kind: r.kind })) };
  }
  if (o.rows) {
    out.transactions = all.filter((r) => inMonth(r.kind === "card" ? r.chargeDate ?? r.date : r.date)).sort((a, b) => a.date.localeCompare(b.date)).map((r) => ({ date: r.date, amount: r.amount, payee: r.payee, kind: r.kind, file: r.file, category: r.sourceCategory ?? null, chargeDate: r.chargeDate ?? null, cardBill: r.cardBillIssuer ? true : void 0, moved: r.movement ?? void 0 }));
  }
  return out;
}
var isMain = process.argv[1] && /read-statement\.mjs$|skill-reader[\\/]main\.ts$/.test(process.argv[1]);
if (isMain) {
  let a;
  try {
    a = args(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
  if (!a || !a.files.length) {
    console.error("Usage: node read-statement.mjs <file>... [--month YYYY-MM] [--rows] [--find word,word] [--source auto|leumi|isracard|max]");
    process.exit(a ? 2 : 0);
  }
  read(a.files, a).then(
    (r) => console.log(JSON.stringify(r, null, 2)),
    (e) => {
      console.error(e.message);
      process.exit(1);
    }
  );
}
export {
  read
};
