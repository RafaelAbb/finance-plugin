import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

/** A statement PDF with more pages than this is not a household statement. */
const MAX_PAGES = 400;

interface Item {
  text: string;
  x: number;
  right: number;
  y: number;
}

const BIDI = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** Text items of one page grouped into lines (same baseline), each line right-to-left. */
function lines(items: Item[]): Item[][] {
  const sorted = [...items].sort((a, b) => b.y - a.y || b.x - a.x);
  const out: Item[][] = [];
  for (const it of sorted) {
    const line = out.at(-1);
    if (line && Math.abs(line[0].y - it.y) <= 2.5) line.push(it);
    else out.push([it]);
  }
  for (const l of out) l.sort((a, b) => b.x - a.x);
  return out;
}

/** Joins pieces that sit right next to each other ("י" + "תרה" + "מצטברת"). */
function mergeAdjacent(line: Item[], maxGap = 6): Item[] {
  const out: Item[] = [];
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

const looksLikeHeader = (cells: string[]) =>
  cells.some((c) => c.includes("תאריך")) && cells.some((c) => /חובה|זכות|סכום|יתרה/.test(c));

/**
 * Turns a text PDF whose pages hold a table (a bank statement printout) into rows of cells, using
 * each page's header row to decide which column every text piece belongs to. Pages without a
 * header keep the last header's columns. Scanned PDFs (images only) give no rows.
 */
export async function readPdfTable(bytes: Uint8Array): Promise<string[][]> {
  const task = getDocument({ data: bytes.slice(), useSystemFonts: true });
  const doc = await task.promise;
  try {
    if (doc.numPages > MAX_PAGES) throw new Error(`PDF has ${doc.numPages} pages; this is not a statement.`);
    const rows: string[][] = [];
    let columns: Array<{ name: string; center: number }> | null = null;
    let headerEmitted = false;
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      const items: Item[] = [];
      for (const raw of content.items) {
        if (!("str" in raw)) continue;
        const text = raw.str.replace(BIDI, "").trim();
        if (!text || text === "₪") continue;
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
        // Each piece goes to the header column whose center is nearest.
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
