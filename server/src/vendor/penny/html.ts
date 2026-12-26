// Vendored from Penny (https://github.com/Sergey-Bar/Penny, MIT, commit fde879ce), (c) 2026 Sergey Bar.
// See NOTICE.md. Changes: none unless noted.
// Changes: only parseHtmlTable and its helpers were copied from src/lib/file-import.ts.
import { elements } from "./xlsx.js";

/**
 * Rows of every <table> in an HTML page. Some Israeli banks download "Excel" files that are
 * really HTML tables saved with an .xls name.
 */
/** Drops every "<...>" and any unclosed "<..." so no "<" survives; a real "<" in a cell arrives as &lt;. */
const stripTags = (s: string) =>
  s
    .split("<")
    .map((part, i) => (i === 0 ? part : part.slice(part.indexOf(">") + 1 || part.length)))
    .join("")
    .replace(/>/g, "");

const MAX_SPAN = 50;
const MAX_CELLS = 2_000_000;
const ENTITIES: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"' };

// shortcut: regex parsing, no nested tables or rowspan; fine for bank exports, switch to DOMParser if one breaks.
export function parseHtmlTable(html: string): string[][] {
  const text = (s: string) =>
    stripTags(s.replace(/<br\s*\/?>/gi, " "))
      // One pass, so "&amp;lt;" stays "&lt;" instead of turning into "<".
      .replace(/&(nbsp|amp|lt|gt|quot|#\d+);/g, (_, e: string) =>
        e[0] === "#" ? String.fromCodePoint(Number(e.slice(1))) : ENTITIES[e],
      )
      .replace(/\s+/g, " ")
      .trim();
  // Changed here: cells are found in one pass (the row is split at each "<td"/"<th", so a cell that is
  // never closed costs no rescanning), colspan is capped, and the page has a cell budget.
  const rows: string[][] = [];
  let cells = 0;
  for (const tr of elements(html, "tr")) {
    const row: string[] = [];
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
      if (cells > MAX_CELLS) throw new Error("This page is too large to be a statement.");
    }
    if (row.some((c) => c)) rows.push(row);
  }
  return rows;
}
