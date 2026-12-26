import { describe, expect, it } from "vitest";
import { cashFlows, closeOn, costBasis, indexLine, parseChart } from "../../src/model/market.js";

const day = (d: string) => Date.parse(d + "T20:00:00Z") / 1000;

describe("market data", () => {
  it("reads the price with its time and the previous close from a chart answer", () => {
    const j = {
      chart: {
        result: [{
          meta: { symbol: "NVDA", currency: "USD", exchangeName: "NMS", gmtoffset: -18000, regularMarketPrice: 140, regularMarketTime: day("2026-12-23"), currentTradingPeriod: { regular: { start: day("2026-12-24") - 23400, end: day("2026-12-24") } } },
          timestamp: [day("2026-12-21"), day("2026-12-22"), day("2026-12-23")],
          indicators: { quote: [{ close: [130, 135, 140] }] },
        }],
      },
    };
    const r = parseChart(j, Date.parse("2026-12-24T08:00:00Z"))!;
    expect(r.quote.time).toBe("2026-12-23T20:00:00.000Z");
    expect(r.quote.prevClose).toBe(135);
    expect(r.quote.marketState).toBe("closed");
    expect(r.closes.map((c) => c.date)).toEqual(["2026-12-21", "2026-12-22", "2026-12-23"]);
  });

  it("leaves a long gap in the index as a gap", () => {
    const closes = [{ date: "2026-01-01", close: 100 }, { date: "2026-02-01", close: 110 }];
    expect(closeOn(closes, "2026-01-04")).toBe(100);
    expect(closeOn(closes, "2026-01-20")).toBeNull();
  });

  it("cost of what is held now: average cost with fees, dollars at the purchase day's rate", () => {
    const fx = (d: string) => (d === "2026-01-05" ? 3.5 : d === "2026-03-01" ? 3.0 : 3.2);
    const acts = [
      { date: "2026-01-05T00:00:00Z", type: "BUY", quantity: 10, unitPrice: 100, fee: 2, currency: "USD", symbol: "X" },
      { date: "2026-03-01T00:00:00Z", type: "BUY", quantity: 10, unitPrice: 100, fee: 2, currency: "USD", symbol: "X" },
      { date: "2026-04-01T00:00:00Z", type: "SELL", quantity: 5, unitPrice: 150, fee: 2, currency: "USD", symbol: "X" },
      { date: "2026-02-01T00:00:00Z", type: "BUY", quantity: 4, unitPrice: 2500, fee: 500, currency: "ILA", symbol: "Y.TA" },
    ];
    const b = costBasis(acts, fx);
    // X: 3507 + 3006 = 6513 for 20 units; a quarter sold keeps three quarters.
    expect(b.get("X")!.quantity).toBe(15);
    expect(Math.round(b.get("X")!.cost * 100) / 100).toBe(4884.75);
    expect(b.get("Y.TA")!.cost).toBe(105);
    // In the holding's own currency, fees out: 2000 paid for 20, three quarters still held.
    expect(b.get("X")!.localCost).toBe(1500);
    expect(b.get("Y.TA")!.localCost).toBe(100);
    expect(b.get("X")!.localCurrency).toBe("USD");
    expect(b.get("Y.TA")!.localCurrency).toBe("ILS");
    expect(cashFlows(acts, fx).find((f) => f.date === "2026-04-01")!.amount).toBe(-(750 * 3.2 - 2 * 3.2));
  });

  it("a Tel Aviv fund stored in shekels while its price feed quotes agorot keeps its cost in shekels", () => {
    // Bought as a hand-priced fund in shekels, later moved to a feed that quotes it in agorot (ILA).
    const acts = [
      { date: "2026-05-01T00:00:00Z", type: "BUY", quantity: 0.5, unitPrice: 20000, fee: 10, currency: "ILS", symbol: "F.TA" },
      { date: "2026-08-01T00:00:00Z", type: "BUY", quantity: 0.25, unitPrice: 29649.6, fee: 11, currency: "ILS", symbol: "F.TA" },
    ];
    const f = costBasis(acts, () => null).get("F.TA")!;
    expect(f.localCurrency).toBe("ILS");
    expect(f.localCost).toBe(17412.4);
    // Same holding, the other way: shekels at purchase plus fees.
    expect(Math.round(f.cost * 100) / 100).toBe(17433.4);
    expect(Math.round((f.cost - f.fees) * 100) / 100).toBe(f.localCost);
  });

  it("index line: same money on the same days, sales out, starts at the portfolio's value", () => {
    const days = [{ date: "2026-01-01", value: 1000 }, { date: "2026-01-02", value: 2100 }, { date: "2026-01-05", value: 2000 }];
    const closes = [{ date: "2026-01-01", close: 10 }, { date: "2026-01-02", close: 11 }, { date: "2026-01-05", close: 12 }];
    const line = indexLine(days, [{ date: "2026-01-02", amount: 1100 }], closes, null);
    // 100 units, then 100 more at 11; at 12 that is 2400.
    expect(line.map((p) => p.value)).toEqual([1000, 2200, 2400]);
    const usd = indexLine(days, [], closes, (d) => (d === "2026-01-01" ? 4 : 2));
    expect(usd[0].value).toBe(1000);
    expect(usd[2].value).toBe(Math.round((1000 / 40) * 24 * 100) / 100);
  });
});
