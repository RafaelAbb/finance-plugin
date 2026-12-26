import type { NewsItem } from "./weekly.js";

/**
 * Recent news on the household's holdings, from free public RSS feeds with no key: Yahoo Finance's
 * headline feed for a stock ticker, and Google News search for anything else (a fund's name). Every
 * item keeps its publisher and link so a report can cite it. Nothing here is advice.
 */

export interface NewsTarget {
  /** How the holding is called in the report. */
  label: string;
  /** A stock ticker Yahoo knows (e.g. NVDA, TEVA.TA), or null. */
  ticker: string | null;
  /** Search words for Google News, or null. */
  query: string | null;
}

const decode = (s: string) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .trim();

const tag = (xml: string, name: string) => {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(xml);
  return m ? decode(m[1]) : null;
};

/** Items of an RSS 2.0 feed. */
export function parseRss(xml: string): Array<{ title: string; url: string; source: string | null; published: string | null }> {
  const items: Array<{ title: string; url: string; source: string | null; published: string | null }> = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const body = m[1];
    const title = tag(body, "title");
    const url = tag(body, "link");
    if (!title || !url || !/^https:\/\//.test(url)) continue;
    const pub = tag(body, "pubDate");
    const d = pub ? new Date(pub) : null;
    items.push({
      title,
      url,
      source: tag(body, "source"),
      published: d && !Number.isNaN(d.getTime()) ? d.toISOString().slice(0, 10) : null,
    });
  }
  return items;
}

const hostName = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
};

/** Hebrew words in the query: search Israeli Hebrew news; otherwise English. */
const googleUrl = (q: string) =>
  /[\u0590-\u05FF]/.test(q)
    ? `https://news.google.com/rss/search?q=${encodeURIComponent(`${q} when:7d`)}&hl=he&gl=IL&ceid=IL:he`
    : `https://news.google.com/rss/search?q=${encodeURIComponent(`${q} when:7d`)}&hl=en-US&gl=US&ceid=US:en`;

/** Pages that describe a security rather than report news: quote, profile and fund pages. */
const NOT_NEWS = /\/(quote|quotes|profile|funds?|etf|symbol)\/|stock price|price today|quote|profile|holdings|fund facts|overview|ציטוט|פרופיל|נתוני קרן/i;

/** Fund families whose name alone says nothing about one fund. */
const FUND_BRANDS = /^(ishares|vanguard|spdr|invesco|schwab|fidelity|xtrackers|amundi|lyxor|wisdomtree|direxion|proshares|קסם|תכלית|הראל|מגדל|פסגות|מור|אילים|איילון|אנליסט|מיטב|ילין|אי\.?בי\.?אי|הפניקס|כלל|מנורה|אלטשולר)$/i;

/**
 * What a news title must hold to be about the holding: the ticker without its exchange suffix, or
 * the holding's full name (its search words, or its label without a company suffix). A fund is not
 * matched by its brand alone ("iShares" names hundreds of funds), so a name of several words must
 * appear whole.
 */
export function newsNeedles(t: NewsTarget): string[] {
  const out = new Set<string>();
  if (t.ticker) out.add(t.ticker.replace(/\.[A-Z]+$/, ""));
  const clean = (x: string) =>
    x
      .replace(/["'״׳]/g, "")
      .replace(/\s+(inc|corp|corporation|ltd|plc|co|holdings|group|בע"?מ)\.?$/i, "")
      .replace(/\s+/g, " ")
      .trim();
  for (const text of [t.query, t.label]) {
    const name = clean(text ?? "");
    if (name.replace(/[^\p{L}\p{N}]/gu, "").length >= 3) out.add(name);
  }
  // A listed company is called by the first word of its name ("Meta" for Meta Platforms), unless
  // that word is a fund family's brand.
  const first = clean(t.label).split(" ")[0] ?? "";
  if (t.ticker && first.length >= 4 && !FUND_BRANDS.test(first)) out.add(first);
  return [...out];
}

export function isAboutHolding(title: string, url: string, t: NewsTarget): boolean {
  if (NOT_NEWS.test(url) || NOT_NEWS.test(title)) return false;
  const plain = title.replace(/["'״׳]/g, "").replace(/\s+/g, " ");
  return newsNeedles(t).some((n) => {
    if (/^[A-Z0-9]{1,6}$/.test(n)) return new RegExp(`(^|[^A-Za-z0-9])\\$?${n}([^A-Za-z0-9]|$)`).test(plain);
    return plain.toLowerCase().includes(n.toLowerCase());
  });
}

export async function fetchNews(
  targets: NewsTarget[],
  since: string,
  opts: { perHolding?: number; fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<{ items: NewsItem[]; checked: string[]; errors: string[] }> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const per = opts.perHolding ?? 2;
  const items: NewsItem[] = [];
  const checked: string[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();
  const get = async (url: string) => {
    const res = await fetchImpl(url, {
      headers: { "user-agent": "finance-plugin/0.1 (+rss reader)", accept: "application/rss+xml, application/xml, text/xml" },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 8000),
    });
    if (!res.ok) throw new Error(`${hostName(url)} answered ${res.status}`);
    return parseRss(await res.text());
  };
  await Promise.all(
    targets.map(async (t) => {
      const found: NewsItem[] = [];
      try {
        if (t.ticker) {
          for (const it of await get(
            `https://feeds.finance.yahoo.com/rss/2.0/headline?s=${encodeURIComponent(t.ticker)}&region=US&lang=en-US`,
          )) {
            found.push({ holding: t.label, title: it.title, url: it.url, source: it.source ?? hostName(it.url), published: it.published });
          }
        }
        if (t.query && found.length < per) {
          for (const it of await get(googleUrl(t.query))) {
            // Google News titles end with " - Publisher".
            const title = it.source && it.title.endsWith(` - ${it.source}`) ? it.title.slice(0, -(it.source.length + 3)) : it.title;
            found.push({ holding: t.label, title, url: it.url, source: it.source ?? hostName(it.url), published: it.published });
          }
        }
        checked.push(t.label);
      } catch (e) {
        errors.push(`${t.label}: ${(e as Error).message}`);
      }
      // Only items that name the company or its ticker in the title; feeds also return related tickers and profile pages.
      const fresh = found
        .filter((n) => (!n.published || n.published >= since) && isAboutHolding(n.title, n.url, t))
        .sort((a, b) => (b.published ?? "").localeCompare(a.published ?? ""));
      let n = 0;
      for (const it of fresh) {
        const k = it.title.toLowerCase();
        if (seen.has(k) || n >= per) continue;
        seen.add(k);
        items.push(it);
        n++;
      }
    }),
  );
  items.sort((a, b) => a.holding.localeCompare(b.holding) || (b.published ?? "").localeCompare(a.published ?? ""));
  return { items, checked, errors };
}
