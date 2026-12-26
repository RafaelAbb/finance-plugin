import { createServer, type AddressInfo } from "node:net";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Accounts } from "../../src/accounts.js";
import { createApp } from "../../src/app.js";
import { demoRouter } from "../../src/demo.js";
import { EditedLedger } from "../../src/ledger/edited.js";
import { OwnLedger } from "../../src/ledger/own.js";
import { FinanceService } from "../../src/service.js";
import { Store } from "../../src/store/db.js";

// Test passwords (invented).
const PW = "a long test password";

// The demo on the sign-in page: invented data for anyone, no path to the server's real data, no writes.
const freePort = () =>
  new Promise<number>((r) => {
    const s = createServer().listen(0, () => {
      const p = (s.address() as AddressInfo).port;
      s.close(() => r(p));
    });
  });

describe("the demo", () => {
  const dir = mkdtempSync(join(tmpdir(), "demo-real-"));
  const store = new Store(join(dir, "finance.db"));
  const own = new OwnLedger({ path: join(dir, "ledger.db") });
  const books = new EditedLedger(own, store, async () => new Set((await own.categories()).income));
  const svc = new FinanceService(store, books, null, {});
  const owner = store.createKey("owner", { scopes: ["read", "import", "reports", "categorize", "investments", "admin"], kind: "person" });
  const reader = store.createKey("reader", { scopes: ["read"], kind: "connection" });
  let base = "";
  let close: () => void;
  let on = true;
  let ownerCookie = "";
  beforeAll(async () => {
    await own.addTransactions("מזומן", [{ date: "2026-12-01", amount: -4321, payee: "REALSECRETPAYEE", category: "מזון" }]);
    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    const accounts = new Accounts({ dataDir: dir, root: store, publicUrl: new URL(base), rateLimit: false });
    await accounts.init();
    const made = await accounts.create({ email: "owner@example.com", password: PW, name: "o", space: "root", principal: "owner" });
    ownerCookie = made.setCookie.map((c) => c.split(";")[0]).join("; ");
    const demo = { router: demoRouter({ enabled: () => on, makeApp: (s) => createApp(s, { demoVisitor: true }) }), enabled: () => on, setEnabled: (v: boolean) => void (on = v) };
    const server = createApp(svc, { publicUrl: new URL(base), accounts, mountAccounts: true, demo }).listen(port);
    await new Promise((r) => server.once("listening", r));
    close = () => server.close();
  });
  afterAll(() => close());
  const get = async (path: string, headers: Record<string, string> = {}) => {
    const r = await fetch(`${base}${path}`, { headers, redirect: "manual" });
    return { status: r.status, text: await r.text(), r };
  };

  it("is offered on the sign-in page and opens the same site over invented data", async () => {
    expect(JSON.parse((await get("/api/site")).text)).toEqual({ accounts: true, fresh: expect.any(Boolean), demo: true });
    const page = await get("/demo");
    expect(page.status).toBe(200);
    expect(page.r.headers.get("x-robots-tag")).toBe("noindex");
    const who = JSON.parse((await get("/demo/api/whoami")).text);
    expect(who).toMatchObject({ name: "demo", signedIn: false });
    expect(who.scopes).not.toContain("admin");
    const rows = await get("/demo/api/rows?limit=200");
    expect(rows.status).toBe(200);
    expect(rows.text).toContain("סופר השכונה");
    expect(rows.text).not.toContain("REALSECRETPAYEE");
    for (const p of ["/demo/api/tracking", "/demo/api/months?months=6", "/demo/api/categories", "/demo/api/portfolio?range=1y"]) expect((await get(p)).status, p).toBe(200);
  }, 30_000);

  it("never shows real data, even to a visitor who carries a real key or account", async () => {
    for (const h of [{ authorization: `Bearer ${owner}` }, { cookie: ownerCookie }]) {
      const rows = await get("/demo/api/rows?limit=200", h);
      expect(rows.text).toContain("סופר השכונה");
      expect(rows.text).not.toContain("REALSECRETPAYEE");
      expect(JSON.parse((await get("/demo/api/whoami", h)).text).name).toBe("demo");
    }
  });

  it("saves nothing on the server and answers only the page's reads", async () => {
    for (const p of ["/demo/api/rows/edit", "/demo/api/rows/merchant-category", "/demo/api/rows/revert", "/demo/api/me/keys", "/demo/api/import", "/demo/mcp", "/demo/api/account/claim"]) {
      const r = await fetch(`${base}${p}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      expect(r.status, p).toBe(405);
    }
    for (const p of ["/demo/api/admin/keys", "/demo/api/admin/people", "/demo/api/me/keys", "/demo/api/spaces", "/demo/api/transactions", "/demo/upload", "/demo/full", "/demo/api/storage"]) {
      expect((await get(p)).status, p).toBe(404);
    }
  });

  it("a demo visitor gets 401 on every real route, MCP included", async () => {
    for (const p of ["/api/whoami", "/api/rows", "/api/tracking", "/api/months", "/api/portfolio", "/api/categories", "/api/transactions", "/api/me/keys", "/api/admin/keys", "/api/admin/people", "/api/accounts"]) {
      expect((await get(p)).status, p).toBe(401);
    }
    for (const p of ["/mcp", "/", "/api/rows/edit", "/api/import", "/api/me/keys", "/api/admin/keys", "/api/admin/demo"]) {
      const r = await fetch(`${base}${p}`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: "{}" });
      expect(r.status, p).toBe(401);
    }
  });

  it("the server's owner switches it off from the settings, and on again", async () => {
    expect((await fetch(`${base}/api/admin/demo`, { method: "POST", headers: { authorization: `Bearer ${reader}`, "content-type": "application/json" }, body: JSON.stringify({ on: false }) })).status).toBe(403);
    const off = await fetch(`${base}/api/admin/demo`, { method: "POST", headers: { cookie: ownerCookie, origin: base, "content-type": "application/json" }, body: JSON.stringify({ on: false }) });
    expect(off.status).toBe(200);
    expect(JSON.parse((await get("/api/site")).text).demo).toBe(false);
    expect((await get("/demo/api/rows")).status).toBe(404);
    expect((await get("/demo")).status).toBe(302);
    await fetch(`${base}/api/admin/demo`, { method: "POST", headers: { cookie: ownerCookie, origin: base, "content-type": "application/json" }, body: JSON.stringify({ on: true }) });
    expect((await get("/demo/api/rows")).status).toBe(200);
  });
});
