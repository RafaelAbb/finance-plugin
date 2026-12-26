/**
 * Prices with their real time, and the comparison of the portfolio with market indices.
 *
 * Quotes and index history come from Yahoo Finance's public chart endpoint (the same source the
 * investments engine already uses for these symbols), the dollar rate from the Bank of Israel
 * through Frankfurter. Everything here is information, not advice.
 */

export type Quote = {
  symbol: string;
  price: number;
  currency: string | null;
  /** The time of the price itself (ISO, UTC), as the exchange reports it; null when unknown. */
  time: string | null;
  exchange: string | null;
  timezone: string | null;
  /** The close of the trading day before the price's day. */
  prevClose: number | null;
  /** From the source's own trading hours: open now, or closed. */
  marketState: "open" | "closed" | null;
};

export type Close = { date: string; close: number };

type ChartJson = {
  chart?: {
    result?: Array<{
      meta?: {
        symbol?: string;
        currency?: string;
        exchangeName?: string;
        exchangeTimezoneName?: string;
        gmtoffset?: number;
        regularMarketPrice?: number;
        regularMarketTime?: number;
        chartPreviousClose?: number;
        previousClose?: number;
        currentTradingPeriod?: { regular?: { start?: number; end?: number } };
      };
      timestamp?: number[];
      indicators?: { quote?: Array<{ close?: Array<number | null> }>; adjclose?: Array<{ adjclose?: Array<number | null> }> };
    }>;
    error?: unknown;
  };
};

/** A unix time as the exchange's own calendar day. */
const localDay = (unix: number, gmtoffset: number) => new Date((unix + gmtoffset) * 1000).toISOString().slice(0, 10);

/** Reads Yahoo's chart answer: the latest price with its time, the previous close, and daily closes. */
export function parseChart(j: ChartJson, now = Date.now()): { quote: Quote; closes: Close[]; raw: Close[] } | null {
  const r = j.chart?.result?.[0];
  const m = r?.meta;
  if (!r || !m || typeof m.regularMarketPrice !== "number") return null;
  const off = m.gmtoffset ?? 0;
  const ts = r.timestamp ?? [];
  const adj = r.indicators?.adjclose?.[0]?.adjclose ?? r.indicators?.quote?.[0]?.close ?? [];
  const closes: Close[] = [];
  ts.forEach((t, i) => {
    const c = adj[i];
    if (typeof c === "number" && Number.isFinite(c) && c > 0) closes.push({ date: localDay(t, off), close: c });
  });
  // One close per day (the last one), oldest first.
  const byDay = new Map(closes.map((c) => [c.date, c]));
  const days = [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date));
  // The traded close (splits taken out, dividends not), for what a holding was worth on a day.
  const rawByDay = new Map<string, Close>();
  const plain = r.indicators?.quote?.[0]?.close ?? [];
  ts.forEach((t, i) => {
    const c = plain[i];
    if (typeof c === "number" && Number.isFinite(c) && c > 0) rawByDay.set(localDay(t, off), { date: localDay(t, off), close: c });
  });
  const rawDays = [...rawByDay.values()].sort((a, b) => a.date.localeCompare(b.date));
  const time = typeof m.regularMarketTime === "number" ? new Date(m.regularMarketTime * 1000).toISOString() : null;
  const priceDay = typeof m.regularMarketTime === "number" ? localDay(m.regularMarketTime, off) : null;
  const before = priceDay ? days.filter((d) => d.date < priceDay).at(-1) : undefined;
  const reg = m.currentTradingPeriod?.regular;
  const marketState = reg?.start && reg?.end ? (now / 1000 >= reg.start && now / 1000 < reg.end ? "open" : "closed") : null;
  return {
    quote: {
      symbol: m.symbol ?? "",
      price: m.regularMarketPrice,
      currency: m.currency ?? null,
      time,
      exchange: m.exchangeName ?? null,
      timezone: m.exchangeTimezoneName ?? null,
      prevClose: before?.close ?? m.previousClose ?? m.chartPreviousClose ?? null,
      marketState,
    },
    closes: days,
    raw: rawDays,
  };
}

/** The market a holding trades in, for the headline's "prices correct to" line. */
export const marketOf = (symbol: string, exchange: string | null) =>
  /\.TA$/i.test(symbol) || exchange === "TLV" ? "תל אביב" : "ארה״ב";

/** The close on the day or the nearest trading day before it, within `maxGap` days; else null (a gap). */
export function closeOn(closes: Close[], date: string, maxGap = 6): number | null {
  let lo = 0, hi = closes.length - 1, best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (closes[mid].date <= date) { best = mid; lo = mid + 1; } else hi = mid - 1;
  }
  if (best < 0) return null;
  const gap = (Date.parse(date) - Date.parse(closes[best].date)) / 86_400_000;
  return gap <= maxGap ? closes[best].close : null;
}

export type Activity = { date: string; type: string; quantity: number; unitPrice: number; fee: number; currency: string; symbol: string };

/** Money in a price currency to shekels: agorot (ILA) / 100, dollars at the day's rate. */
export function toIls(amount: number, currency: string, usdIls: number | null): number | null {
  if (currency === "ILS") return amount;
  if (currency === "ILA") return amount / 100;
  if (currency === "USD") return usdIls ? amount * usdIls : null;
  return null;
}

/**
 * What is held now and what it cost, by symbol, with the average cost method: a buy adds its price
 * and fee (in shekels at that day's dollar rate); a sale takes out its share of the average cost.
 * `missingFx` counts activities whose day had no rate (their cost is then left out).
 */
export function costBasis(acts: Activity[], fxOn: (date: string) => number | null) {
  // cost: shekels at each purchase day's rate, fees in. localCost: the price paid in dollars (USD) or
  // shekels (ILS and ILA, agorot turned into shekels), fees out, which is how a bank's screen shows
  // "change since purchase". localCurrency is null when one holding was bought in more than one.
  const out = new Map<string, { quantity: number; cost: number; fees: number; missingFx: number; localCost: number; localCurrency: "USD" | "ILS" | null }>();
  for (const a of [...acts].sort((x, y) => x.date.localeCompare(y.date))) {
    if (a.type !== "BUY" && a.type !== "SELL") continue;
    const p = out.get(a.symbol) ?? { quantity: 0, cost: 0, fees: 0, missingFx: 0, localCost: 0, localCurrency: undefined as unknown as "USD" | "ILS" | null };
    const day = a.date.slice(0, 10);
    const fx = a.currency === "USD" ? fxOn(day) : null;
    if (a.type === "BUY") {
      const amt = toIls(a.quantity * a.unitPrice, a.currency, fx);
      const fee = toIls(a.fee || 0, a.currency, fx) ?? 0;
      if (amt == null) p.missingFx++;
      else { p.cost += amt + fee; p.fees += fee; }
      const lc = a.currency === "USD" ? "USD" : a.currency === "ILS" || a.currency === "ILA" ? "ILS" : null;
      p.localCurrency = p.localCurrency === undefined ? lc : p.localCurrency === lc ? lc : null;
      p.localCost += a.quantity * a.unitPrice / (a.currency === "ILA" ? 100 : 1);
      p.quantity += a.quantity;
    } else if (p.quantity > 0) {
      const share = Math.min(1, a.quantity / p.quantity);
      p.cost -= p.cost * share;
      p.localCost -= p.localCost * share;
      p.quantity = Math.max(0, p.quantity - a.quantity);
    }
    out.set(a.symbol, p);
  }
  for (const p of out.values()) if (p.localCurrency === undefined) p.localCurrency = null;
  return out;
}

/** Money put in (buys, with fees) or taken out (sales, after fees) on each day, in shekels. */
export function cashFlows(acts: Activity[], fxOn: (date: string) => number | null): Array<{ date: string; amount: number }> {
  const byDay = new Map<string, number>();
  for (const a of acts) {
    if (a.type !== "BUY" && a.type !== "SELL") continue;
    const day = a.date.slice(0, 10);
    const fx = a.currency === "USD" ? fxOn(day) : null;
    const gross = toIls(a.quantity * a.unitPrice, a.currency, fx);
    const fee = toIls(a.fee || 0, a.currency, fx) ?? 0;
    if (gross == null) continue;
    const amt = a.type === "BUY" ? gross + fee : -(gross - fee);
    byDay.set(day, (byDay.get(day) ?? 0) + amt);
  }
  return [...byDay.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([date, amount]) => ({ date, amount: Math.round(amount * 100) / 100 }));
}

/**
 * What the portfolio would be worth had the same money gone into an index on the same days: start
 * with the portfolio's value on the first day drawn, then each later buy adds index units at that
 * day's close and each sale takes units out. Index levels in dollars are turned into shekels with
 * each day's rate. A day with no index close (or no rate) is a gap (null), never filled in.
 */
export function indexLine(
  days: Array<{ date: string; value: number }>,
  flows: Array<{ date: string; amount: number }>,
  closes: Close[],
  fxOn: ((date: string) => number | null) | null,
): Array<{ date: string; value: number | null }> {
  const start = days.find((d) => d.value > 0);
  if (!start) return days.map((d) => ({ date: d.date, value: null }));
  const lvl = (date: string) => {
    const c = closeOn(closes, date);
    if (c == null) return null;
    if (!fxOn) return c;
    const fx = fxOn(date);
    return fx ? c * fx : null;
  };
  const l0 = lvl(start.date);
  if (l0 == null) return days.map((d) => ({ date: d.date, value: null }));
  let units = start.value / l0;
  let fi = 0;
  while (fi < flows.length && flows[fi].date <= start.date) fi++;
  return days.map((d) => {
    if (d.date < start.date) return { date: d.date, value: null };
    while (fi < flows.length && flows[fi].date <= d.date) {
      const at = lvl(flows[fi].date) ?? lvl(d.date);
      if (at) units += flows[fi].amount / at;
      fi++;
    }
    const l = lvl(d.date);
    return { date: d.date, value: l == null ? null : Math.round(units * l * 100) / 100 };
  });
}

/** A rate on a day: the latest published on or before it (the Bank of Israel publishes on business days). */
export function rateOn(series: Array<{ date: string; rate: number }>) {
  const closes = series.map((s) => ({ date: s.date, close: s.rate }));
  return (date: string) => closeOn(closes, date, 7);
}

export type Benchmark = { name: string; symbols: string[]; totalReturn?: string[] };

/** The default comparison: Nasdaq 100 and S&P 500 with dividends where a series exists, and TA-125. */
export const DEFAULT_BENCHMARKS: Benchmark[] = [
  { name: "נאסד״ק 100", symbols: ["^XNDX", "^NDX"], totalReturn: ["^XNDX"] },
  { name: "S&P 500", symbols: ["^SP500TR", "^GSPC"], totalReturn: ["^SP500TR"] },
  { name: "ת״א 125", symbols: ["^TA125.TA"] },
];
