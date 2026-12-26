/** Excel's day 0 is 1899-12-30 (it counts the phantom 1900-02-29). */
const EXCEL_EPOCH_UTC = Date.UTC(1899, 11, 30);

const pad = (n: number) => String(n).padStart(2, "0");

function isoFromParts(y: number, m: number, d: number): string | null {
  if (y < 100) y += y >= 70 ? 1900 : 2000;
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

/**
 * Israeli exports write day first ("31/12/2026", "31.12.26"). xlsx cells can also arrive as an
 * Excel serial ("46387"). ISO dates are accepted too. Returns YYYY-MM-DD or null.
 */
export function parseIsraeliDate(raw: string | undefined): string | null {
  if (!raw) return null;
  const s = raw.trim();
  if (!s) return null;
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const serial = Math.floor(Number(s));
    if (serial < 20000 || serial > 80000) return null;
    const dt = new Date(EXCEL_EPOCH_UTC + serial * 86_400_000);
    return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
  }
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (m) return isoFromParts(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2}|\d{4})\b/.exec(s);
  if (m) return isoFromParts(+m[3], +m[2], +m[1]);
  return null;
}

/** True for a real calendar day written YYYY-MM-DD (so "2025-13-01" or "2025-02-30" is refused). */
export function isIsoDate(v: unknown): v is string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const [y, m, d] = v.split("-").map(Number);
  return y >= 1900 && y <= 2999 && isoFromParts(y, m, d) === v;
}
