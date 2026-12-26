import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import { OwnInvestments } from "../../src/invest/own.js";
import { EditedLedger } from "../../src/ledger/edited.js";
import { OwnLedger } from "../../src/ledger/own.js";
import { FinanceService } from "../../src/service.js";
import { Store } from "../../src/store/db.js";
describe("odd query values", () => {
  it("answer quickly: no bad month or date makes a request loop", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fz-"));
    const store = new Store(join(dir, "f.db")); const own = new OwnLedger({ path: join(dir, "l.db") });
    const books = new EditedLedger(own, store, async () => new Set((await own.categories()).income));
    const svc = new FinanceService(store, books, new OwnInvestments(join(dir, "l.db"), { history: async () => null, usd: async () => [] }), {});
    await svc.importFile({ author: "t", fileName: "a.xlsx", bytes: new Uint8Array(readFileSync(new URL("../fixtures/generated/leumi_synthetic.xlsx", import.meta.url))) });
    const key = store.createKey("k", { scopes: ["read"] });
    const server = createApp(svc).listen(0); await new Promise((r) => server.once("listening", r));
    const base = `http://127.0.0.1:${(server.address() as any).port}`;
    const bad = ["2025-13", "2025-00", "9999-99", "0000-01", "2025-1", "abc", "2025-13-01", "1-1", "99999-12"];
    const paths: string[] = [];
    for (const v of bad) for (const p of ["/api/tracking?month=", "/api/budget?month=", "/api/pace?month=", "/api/rows?month=", "/api/breakdown?period=custom&from=", "/api/breakdown?period=custom&to=", "/api/transactions?from=", "/api/alerts?as_of=", "/api/dashboard?as_of=", "/api/afford?amount=10&date=", "/api/months?months="]) paths.push(p + encodeURIComponent(v));
    for (const p of paths) {
      const t0 = Date.now();
      const r = await fetch(base + p, { headers: { authorization: `Bearer ${key}` } });
      await r.text();
      expect(Date.now() - t0, p).toBeLessThan(3000);
    }
    server.close();
  }, 120000);
});
