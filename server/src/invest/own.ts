import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { closeOn, type Close } from "../model/market.js";

/** One day of the portfolio's value: what it was worth, its gain, and the money put in so far (shekels). */
export interface ChartPoint {
  date: string;
  value: number;
  netPerformance: number;
  totalInvestment: number;
}

/**
 * One investment activity. dataSource YAHOO: a symbol with a market price feed (Tel Aviv stocks end in
 * .TA and are priced in agorot, ILA). MANUAL: a symbol starting GF_ for a fund with no feed, priced by hand.
 */
export interface ActivityInput {
  symbol: string;
  dataSource: "YAHOO" | "MANUAL";
  type: "BUY" | "SELL" | "DIVIDEND" | "FEE" | "INTEREST";
  date: string;
  quantity: number;
  unitPrice: number;
  currency: string;
  fee?: number;
  comment?: string;
}

/** What the server reads from its investments store. */
export interface Investments {
  readonly kind: "own";
  holdings(): Promise<Holding[]>;
  chart(range?: Range): Promise<{ points: ChartPoint[]; currentValue: number }>;
  pricePoints(dataSource: string, symbol: string): Promise<Array<{ date: string; price: number; from: "market" | "trade" }>>;
  activitiesFull(): Promise<Activity[]>;
  addActivities(activities: ActivityInput[]): Promise<number>;
  setManualPrices(prices: Array<{ symbol: string; date: string; price: number }>): Promise<{ updated: number; verified: number; rewritten: number; current: Array<{ symbol: string; marketPrice: number }> }>;
}
export type Range = "1d" | "wtd" | "mtd" | "ytd" | "1y" | "5y" | "max";
export interface Activity { id: string; accountId: string | null; date: string; type: string; quantity: number; unitPrice: number; fee: number; currency: string; comment: string | null; symbol: string; dataSource: string; name: string }
export interface Holding {
  name: string; symbol: string; dataSource: string; currency: string; quantity: number; marketPrice: number; value: number; investment: number;
  netPerformancePercent: number; gain: number | null; gainPercent: number; allocation: number; assetClass: string | null; assetSubClass: string | null;
  firstBought: string | null; dividend: number;
}

/** Daily prices and the dollar rate, from the server's market data (Yahoo, and the Bank of Israel through Frankfurter). */
export interface MarketFeed {
  /** Daily traded closes, the latest price and its currency; null when the feed has nothing. */
  history(symbol: string, from: string): Promise<{ currency: string | null; price: number | null; closes: Close[] } | null>;
  /** Bank of Israel dollar rate per business day from a date. */
  usd(from: string): Promise<Array<{ date: string; rate: number }>>;
}

type Row = Record<string, string | number | null>;
const day = (d: string) => d.slice(0, 10);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const todayIso = () => new Date().toISOString().slice(0, 10);

/**
 * The server's own investments: activities, asset names and classes, and hand-entered prices in its
 * SQLite file; holdings and value over time worked out from them with daily market prices.
 *
 * - Quantity: buys minus sells.
 * - A holding's price on a day: the feed's close on that day or the trading day before (a fund with
 *   no feed: the last price entered by hand, else its last trade price).
 * - Shekels: agorot (ILA) divided by 100, dollars at the Bank of Israel rate of the day.
 * - Investment: what the units still held cost, at average cost, in shekels at each purchase day's rate
 *   (fees left out); a sale takes out its units' average cost.
 * Written for this server.
 */
export class OwnInvestments implements Investments {
  readonly kind = "own" as const;
  private readonly db: DatabaseSync;
  constructor(path: string, private readonly feed: MarketFeed) {
    mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS inv_assets (symbol TEXT PRIMARY KEY, data_source TEXT NOT NULL, name TEXT NOT NULL, currency TEXT NOT NULL, asset_class TEXT, asset_sub_class TEXT);
      CREATE TABLE IF NOT EXISTS inv_activities (id TEXT PRIMARY KEY, symbol TEXT NOT NULL REFERENCES inv_assets(symbol), type TEXT NOT NULL, date TEXT NOT NULL,
        quantity REAL NOT NULL, unit_price REAL NOT NULL, fee REAL NOT NULL DEFAULT 0, currency TEXT NOT NULL, comment TEXT);
      CREATE TABLE IF NOT EXISTS inv_prices (symbol TEXT NOT NULL, date TEXT NOT NULL, price REAL NOT NULL, PRIMARY KEY (symbol, date));
      CREATE TABLE IF NOT EXISTS inv_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
  }
  private all(sql: string, ...p: Array<string | number | null>): Row[] {
    return this.db.prepare(sql).all(...p) as Row[];
  }
  private one(sql: string, ...p: Array<string | number | null>): Row | undefined {
    return this.db.prepare(sql).get(...p) as Row | undefined;
  }
  private run(sql: string, ...p: Array<string | number | null>) {
    this.db.prepare(sql).run(...p);
  }
  isEmpty() {
    return !this.one("SELECT 1 FROM inv_activities LIMIT 1");
  }
  getMeta(k: string) {
    return (this.one("SELECT value FROM inv_meta WHERE key = ?", k)?.value as string | undefined) ?? null;
  }
  setMeta(k: string, v: string) {
    this.run("INSERT INTO inv_meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", k, v);
  }
  counts() {
    const n = (t: string) => Number(this.one(`SELECT count(*) AS n FROM ${t}`)!.n);
    return { assets: n("inv_assets"), activities: n("inv_activities"), prices: n("inv_prices") };
  }
  close() {
    try {
      this.db.close();
    } catch {
      // already closed
    }
  }

  /** Replaces everything with what another engine holds (activities, assets, hand-entered prices). */
  replaceAll(s: { activities: Activity[]; assets: Array<{ symbol: string; dataSource: string; name: string; currency: string; assetClass: string | null; assetSubClass: string | null }>; prices: Array<{ symbol: string; date: string; price: number }> }) {
    this.db.exec("BEGIN");
    try {
      for (const t of ["inv_prices", "inv_activities", "inv_assets"]) this.db.exec(`DELETE FROM ${t}`);
      for (const a of s.assets) this.run("INSERT OR REPLACE INTO inv_assets(symbol, data_source, name, currency, asset_class, asset_sub_class) VALUES (?, ?, ?, ?, ?, ?)", a.symbol, a.dataSource, a.name, a.currency, a.assetClass, a.assetSubClass);
      for (const a of s.activities) {
        if (!this.one("SELECT 1 FROM inv_assets WHERE symbol = ?", a.symbol)) this.run("INSERT INTO inv_assets(symbol, data_source, name, currency) VALUES (?, ?, ?, ?)", a.symbol, a.dataSource, a.name, a.currency);
        this.run("INSERT INTO inv_activities(id, symbol, type, date, quantity, unit_price, fee, currency, comment) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", a.id, a.symbol, a.type, a.date, a.quantity, a.unitPrice, a.fee, a.currency, a.comment);
      }
      for (const p of s.prices) this.run("INSERT OR REPLACE INTO inv_prices(symbol, date, price) VALUES (?, ?, ?)", p.symbol, day(p.date), p.price);
      this.setMeta("copied_at", new Date().toISOString());
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    return this.counts();
  }

  async activitiesFull(): Promise<Activity[]> {
    return this.all("SELECT a.*, s.data_source, s.name FROM inv_activities a JOIN inv_assets s ON s.symbol = a.symbol ORDER BY a.date, a.id").map((r) => ({
      id: String(r.id), accountId: null, date: String(r.date), type: String(r.type), quantity: Number(r.quantity), unitPrice: Number(r.unit_price), fee: Number(r.fee),
      currency: String(r.currency), comment: (r.comment as string | null) ?? null, symbol: String(r.symbol), dataSource: String(r.data_source), name: String(r.name),
    }));
  }

  async addActivities(activities: ActivityInput[]): Promise<number> {
    for (const a of activities) if (a.dataSource === "MANUAL" && !/^GF_/.test(a.symbol)) throw new Error(`Manual symbol "${a.symbol}" must start with GF_, for example GF_${a.symbol}`);
    let n = 0;
    for (const a of activities) {
      if (!this.one("SELECT 1 FROM inv_assets WHERE symbol = ?", a.symbol)) this.run("INSERT INTO inv_assets(symbol, data_source, name, currency) VALUES (?, ?, ?, ?)", a.symbol, a.dataSource, a.symbol, a.currency);
      // An id from the content, so the same activity sent twice is kept once.
      const id = `own:${a.symbol}|${a.type}|${a.date}|${a.quantity}|${a.unitPrice}|${a.fee ?? 0}`;
      if (this.one("SELECT 1 FROM inv_activities WHERE id = ?", id)) continue;
      this.run("INSERT INTO inv_activities(id, symbol, type, date, quantity, unit_price, fee, currency, comment) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", id, a.symbol, a.type, `${a.date}T00:00:00.000Z`, a.quantity, a.unitPrice, a.fee ?? 0, a.currency, a.comment ?? null);
      n++;
    }
    return n;
  }

  async setManualPrices(prices: Array<{ symbol: string; date: string; price: number }>) {
    const targets = prices.map((p) => {
      const a = this.one("SELECT symbol FROM inv_assets WHERE data_source = 'MANUAL' AND (symbol = ? OR name = ?)", p.symbol, p.symbol);
      if (!a) throw new Error(`No manual holding named ${p.symbol}`);
      return { ...p, id: String(a.symbol) };
    });
    for (const t of targets) this.run("INSERT OR REPLACE INTO inv_prices(symbol, date, price) VALUES (?, ?, ?)", t.id, day(t.date), t.price);
    const verified = targets.filter((t) => Number(this.one("SELECT price FROM inv_prices WHERE symbol = ? AND date = ?", t.id, day(t.date))?.price) === t.price).length;
    const ids = [...new Set(targets.map((t) => t.id))];
    const current = ids.map((id) => {
      const a = this.one("SELECT name FROM inv_assets WHERE symbol = ?", id);
      const p = this.one("SELECT price FROM inv_prices WHERE symbol = ? ORDER BY date DESC LIMIT 1", id);
      return { symbol: String(a?.name ?? id), marketPrice: Number(p?.price ?? 0) };
    });
    return { updated: targets.length, verified, rewritten: 0, current };
  }

  async pricePoints(_dataSource: string, symbol: string) {
    const points: Array<{ date: string; price: number; from: "market" | "trade" }> = [];
    for (const a of this.all("SELECT date, unit_price FROM inv_activities WHERE symbol = ? AND type IN ('BUY', 'SELL')", symbol)) points.push({ date: day(String(a.date)), price: Number(a.unit_price), from: "trade" });
    const asset = this.one("SELECT data_source FROM inv_assets WHERE symbol = ?", symbol);
    if (asset?.data_source === "MANUAL") {
      for (const p of this.all("SELECT date, price FROM inv_prices WHERE symbol = ?", symbol)) points.push({ date: String(p.date), price: Number(p.price), from: "market" });
    } else {
      const h = await this.feed.history(symbol, addDays(todayIso(), -10));
      const last = h?.closes.at(-1);
      if (last) points.push({ date: last.date, price: last.close, from: "market" });
    }
    return points.sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : x.from === "trade" ? -1 : 1));
  }

  // ---------- valuation ----------
  /** Price series per asset in its own currency, from `from` (feed closes, or hand-entered and trade prices). */
  private async series(from: string) {
    const assets = this.all("SELECT * FROM inv_assets");
    const out = new Map<string, { currency: string; closes: Close[]; latest: number | null; dataSource: string }>();
    for (const a of assets) {
      const symbol = String(a.symbol);
      if (a.data_source === "MANUAL") {
        const byDay = new Map<string, number>();
        for (const t of this.all("SELECT date, unit_price FROM inv_activities WHERE symbol = ? AND type IN ('BUY', 'SELL') ORDER BY date", symbol)) byDay.set(day(String(t.date)), Number(t.unit_price));
        for (const p of this.all("SELECT date, price FROM inv_prices WHERE symbol = ? ORDER BY date", symbol)) byDay.set(String(p.date), Number(p.price));
        const closes = [...byDay.entries()].map(([date, close]) => ({ date, close })).sort((x, y) => x.date.localeCompare(y.date));
        out.set(symbol, { currency: String(a.currency), closes, latest: closes.at(-1)?.close ?? null, dataSource: "MANUAL" });
      } else {
        const h = await this.feed.history(symbol, from);
        out.set(symbol, { currency: h?.currency ?? String(a.currency), closes: h?.closes ?? [], latest: h?.price ?? h?.closes.at(-1)?.close ?? null, dataSource: String(a.data_source) });
      }
    }
    return out;
  }
  private toShekels(currency: string, amount: number, usd: number | null): number | null {
    if (currency === "ILA") return amount / 100;
    if (currency === "USD") return usd ? amount * usd : null;
    return amount;
  }

  async holdings(): Promise<Holding[]> {
    const acts = await this.activitiesFull();
    if (!acts.length) return [];
    const first = day(acts[0].date);
    const [prices, usdSeries] = await Promise.all([this.series(addDays(todayIso(), -10)), this.feed.usd(addDays(first, -14))]);
    const usdOn = (d: string) => closeOn(usdSeries.map((x) => ({ date: x.date, close: x.rate })), d, 14);
    const usdNow = usdSeries.at(-1)?.rate ?? null;
    const by = new Map<string, Activity[]>();
    for (const a of acts) by.set(a.symbol, [...(by.get(a.symbol) ?? []), a]);
    const rows: Holding[] = [];
    for (const [symbol, list] of by) {
      const asset = this.one("SELECT * FROM inv_assets WHERE symbol = ?", symbol)!;
      let qty = 0, invest = 0, realized = 0, fees = 0, dividend = 0;
      let firstBought: string | null = null;
      for (const a of list) {
        const d = day(a.date);
        const shek = this.toShekels(a.currency, a.quantity * a.unitPrice, usdOn(d)) ?? 0;
        fees += this.toShekels(a.currency, a.fee, usdOn(d)) ?? 0;
        if (a.type === "BUY") {
          qty += a.quantity;
          invest += shek;
          firstBought ??= d;
        } else if (a.type === "SELL") {
          const avg = qty > 0 ? invest / qty : 0;
          invest -= avg * a.quantity;
          realized += shek - avg * a.quantity;
          qty -= a.quantity;
        } else if (a.type === "DIVIDEND" || a.type === "INTEREST") dividend += shek;
      }
      const p = prices.get(symbol);
      const price = p?.latest ?? 0;
      const value = this.toShekels(p?.currency ?? String(asset.currency), qty * price, usdNow) ?? 0;
      const gain = value - invest + realized + dividend - fees;
      rows.push({
        name: String(asset.name), symbol, dataSource: String(asset.data_source), currency: String(asset.currency), quantity: Math.round(qty * 1e8) / 1e8,
        marketPrice: price, value: Math.round(value * 100) / 100, investment: Math.round(invest * 100) / 100,
        netPerformancePercent: invest > 0 ? gain / invest : 0, gain: Math.round(gain * 100) / 100, gainPercent: invest > 0 ? gain / invest : 0, allocation: 0,
        assetClass: (asset.asset_class as string | null) ?? null, assetSubClass: (asset.asset_sub_class as string | null) ?? null, firstBought, dividend: Math.round(dividend * 100) / 100,
      });
    }
    const total = rows.filter((r) => r.quantity > 0).reduce((s, r) => s + r.value, 0);
    for (const r of rows) r.allocation = total > 0 && r.quantity > 0 ? r.value / total : 0;
    return rows.filter((r) => r.quantity > 0 || r.dividend > 0);
  }

  async chart(range: Range = "1y", opts: { fxToday?: boolean } = {}): Promise<{ points: ChartPoint[]; currentValue: number }> {
    const acts = await this.activitiesFull();
    if (!acts.length) return { points: [], currentValue: 0 };
    const end = todayIso();
    const first = day(acts[0].date);
    const now = new Date();
    const start =
      range === "1d" ? addDays(end, -1)
      : range === "wtd" ? addDays(end, -((now.getUTCDay() + 6) % 7))
      : range === "mtd" ? `${end.slice(0, 8)}01`
      : range === "ytd" ? `${end.slice(0, 4)}-01-01`
      : range === "1y" ? addDays(end, -365)
      : range === "5y" ? addDays(end, -5 * 365)
      : first;
    const from = start < first ? first : start;
    const [prices, usdSeries] = await Promise.all([this.series(addDays(from, -10)), this.feed.usd(addDays(first, -14))]);
    const usdCloses = usdSeries.map((x) => ({ date: x.date, close: x.rate }));
    const usdToday = usdSeries.at(-1)?.rate ?? null;
    const usdOn = (d: string) => (opts.fxToday ? usdToday : closeOn(usdCloses, d, 14));
    const points: ChartPoint[] = [];
    // Running state per holding, moved forward one day at a time.
    const state = new Map<string, { qty: number; invest: number }>();
    let realized = 0, fees = 0, dividends = 0, i = 0;
    const sorted = [...acts].sort((a, b) => a.date.localeCompare(b.date));
    for (let d = first; d <= end; d = addDays(d, 1)) {
      for (; i < sorted.length && day(sorted[i].date) <= d; i++) {
        const a = sorted[i];
        const s = state.get(a.symbol) ?? { qty: 0, invest: 0 };
        const shek = this.toShekels(a.currency, a.quantity * a.unitPrice, usdOn(d)) ?? 0;
        fees += this.toShekels(a.currency, a.fee, usdOn(d)) ?? 0;
        if (a.type === "BUY") {
          s.qty += a.quantity;
          s.invest += shek;
        } else if (a.type === "SELL") {
          const avg = s.qty > 0 ? s.invest / s.qty : 0;
          s.invest -= avg * a.quantity;
          realized += shek - avg * a.quantity;
          s.qty -= a.quantity;
        } else if (a.type === "DIVIDEND" || a.type === "INTEREST") dividends += shek;
        state.set(a.symbol, s);
      }
      if (d < from) continue;
      let value = 0, invest = 0;
      for (const [symbol, s] of state) {
        invest += s.invest;
        if (s.qty <= 0) continue;
        const p = prices.get(symbol);
        const close = p ? (p.dataSource === "MANUAL" ? closeOn(p.closes, d, 100000) : closeOn(p.closes, d, 10)) : null;
        const v = close != null ? this.toShekels(p!.currency, s.qty * close, usdOn(d)) : null;
        value += v ?? 0;
      }
      points.push({ date: d, value: Math.round(value * 100) / 100, totalInvestment: Math.round(invest * 100) / 100, netPerformance: Math.round((value - invest + realized + dividends - fees) * 100) / 100 });
    }
    const hs = await this.holdings();
    return { points, currentValue: Math.round(hs.reduce((s, h) => s + h.value, 0) * 100) / 100 };
  }
}
