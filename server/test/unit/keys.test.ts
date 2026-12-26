import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import { TOOL_SCOPES } from "../../src/mcp/tools.js";
import type { FinanceService } from "../../src/service.js";
import { DEFAULT_SCOPES, parseScopes, SCOPES, Store } from "../../src/store/db.js";

describe("access keys with scopes", () => {
  it("stores scopes, prefix and creator, never the key, and logs events", () => {
    const s = new Store(":memory:");
    const key = s.createKey("agent-b", { scopes: ["read", "reports"], expiresInDays: 365, createdBy: "owner", source: "admin" });
    expect(s.authorize(key)).toMatchObject({ name: "agent-b", scopes: ["read", "reports"], owner: null });
    const k = s.listKeys()[0];
    expect(key.startsWith(`${k.prefix}_`)).toBe(true);
    expect(k).toMatchObject({ source: "admin", createdBy: "owner", scopes: ["read", "reports"] });
    expect(Date.parse(k.expiresAt!) - Date.now()).toBeGreaterThan(364 * 86400000);
    expect(JSON.stringify(s.db.prepare("SELECT * FROM api_keys").all())).not.toContain(key);
    expect(s.keyEvents()[0]).toMatchObject({ actor: "owner", action: "created", keyName: "agent-b" });
    expect(s.revokeKey("agent-b", "owner")).toBe(true);
    expect(s.authorize(key)).toBeNull();
    expect(s.keyEvents()[0].action).toBe("revoked");
  });

  it("refuses expired keys, empty or unknown scopes, and a second active key with the same name", () => {
    const s = new Store(":memory:");
    const key = s.createKey("old", { scopes: ["read"], expiresInDays: 1 });
    s.db.prepare("UPDATE api_keys SET expires_at = ? WHERE name = 'old'").run(new Date(Date.now() - 1000).toISOString());
    expect(s.authorize(key)).toBeNull();
    expect(() => s.createKey("x", { scopes: [] })).toThrow();
    expect(() => parseScopes("read,root")).toThrow(/Unknown scope/);
    expect(parseScopes(" Admin , read ,read")).toEqual(["read", "admin"]);
    s.createKey("dup");
    expect(() => s.createKey("dup")).toThrow(/active key/);
    s.revokeKey("dup");
    expect(() => s.createKey("dup")).not.toThrow(); // a revoked name can be reused
  });

  it("gives variable keys the default scopes, admin only to named ones, and never overrides a server key", () => {
    const s = new Store(":memory:");
    const k1 = "fin_" + "a".repeat(43);
    const k2 = "fin_" + "b".repeat(43);
    s.syncEnvKeys({ FINANCE_KEY_AGENT_A: k1, FINANCE_KEY_PARTNER: k2 }, ["agent_a"]);
    expect(s.authorize(k1)!.scopes).toEqual([...DEFAULT_SCOPES, "admin"]);
    expect(s.authorize(k2)!.scopes).toEqual(DEFAULT_SCOPES);
    const serverKey = s.createKey("agent_b", { scopes: ["read"], source: "admin" });
    s.syncEnvKeys({ FINANCE_KEY_AGENT_A: k1, FINANCE_KEY_AGENT_B: "fin_" + "c".repeat(43) }, ["agent_a"]);
    expect(s.authorize(serverKey)!.name).toBe("agent_b"); // the variable did not take over the name
    expect(s.authorize("fin_" + "c".repeat(43))).toBeNull();
    expect(s.authorize(k2)).toBeNull(); // the partner's variable was removed
  });

  it("keeps a variable key revoked on the server revoked until the variable holds a new key", () => {
    const s = new Store(":memory:");
    const k1 = "fin_" + "d".repeat(43);
    s.syncEnvKeys({ FINANCE_KEY_AGENT_B: k1 });
    s.revokeKey("agent_b", "owner");
    s.syncEnvKeys({ FINANCE_KEY_AGENT_B: k1 });
    expect(s.authorize(k1)).toBeNull();
    const k2 = "fin_" + "e".repeat(43);
    s.syncEnvKeys({ FINANCE_KEY_AGENT_B: k2 });
    expect(s.authorize(k2)!.name).toBe("agent_b");
  });

  it("maps every tool to a scope", () => {
    for (const scope of Object.values(TOOL_SCOPES)) expect(SCOPES).toContain(scope);
  });
});

describe("HTTP: scopes and key management", () => {
  const store = new Store(":memory:");
  const admin = store.createKey("owner", { scopes: ["read", "admin"] });
  const reader = store.createKey("reader", { scopes: ["read"] });
  let base = "";
  let close: () => void;
  let svcRef: FinanceService;
  const h = (key: string) => ({ "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${key}` });
  const tools = async (key: string) => {
    const res = await fetch(`${base}/mcp`, { method: "POST", headers: h(key), body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    return ((await res.json()) as { result: { tools: Array<{ name: string }> } }).result.tools.map((t) => t.name);
  };
  beforeAll(async () => {
    const svc = { store, books: {}, investments: null } as unknown as FinanceService;
    svcRef = svc;
    const server = createApp(svc).listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => server.close();
  });
  afterAll(() => close());

  it("shows each key only the tools its scopes allow", async () => {
    const r = await tools(reader);
    expect(r).toContain("get_dashboard");
    expect(r).not.toContain("import_statement");
    expect(r).not.toContain("write_report");
    expect(r).not.toContain("create_api_key");
    // Managing keys and people is never offered over MCP, not even to an admin's key.
    const all = await tools(admin);
    for (const t of ["create_api_key", "list_api_keys", "revoke_api_key"]) expect(all).not.toContain(t);
  });

  it("lets only a categorize key change a payee's category or a budget from the page", async () => {
    const editor = store.createKey("editor", { scopes: ["read", "categorize"] });
    const calls: unknown[] = [];
    (svcRef.books as Record<string, unknown>).setPayeeCategory = async (p: string, c: string) => (calls.push(["cat", p, c]), { payee: p, category: c });
    (svcRef.books as Record<string, unknown>).categories = async () => ({ spending: ["מזון"], income: [] });
    (svcRef as unknown as Record<string, unknown>).pickedCategory = async (c: string) => { if (c !== "מזון") throw new Error("gone"); return c; };
    (svcRef.books as Record<string, unknown>).setMonthlyBudgets = async (b: unknown, f: string, t: string) => (calls.push(["budget", b, f, t]), { months: 1 });
    const post = (path: string, key: string, body: unknown) => fetch(`${base}${path}`, { method: "POST", headers: h(key), body: JSON.stringify(body) });
    expect((await post("/api/payee-category", reader, { payee: "x", category: "y" })).status).toBe(403);
    expect((await post("/api/budget", reader, { category: "y", amount: 100 })).status).toBe(403);
    expect((await post("/api/payee-category", editor, { payee: "", category: "y" })).status).not.toBe(200);
    expect((await post("/api/payee-category", editor, { payee: "שופרסל", category: "מזון" })).status).toBe(200);
    expect((await post("/api/payee-category", editor, { payee: "שופרסל", category: "שונות" })).status).not.toBe(200);
    expect((await post("/api/budget", editor, { category: "מזון", amount: 2500.4, from: "2026-12" })).status).toBe(200);
    expect((await post("/api/budget", editor, { category: "מזון", amount: -1 })).status).not.toBe(200);
    expect(calls).toEqual([["cat", "שופרסל", "מזון"], ["budget", [{ category: "מזון", amount: 250040 }], "2026-12", "2099-12"]]);
  });

  it("serves the home page and its script without a key", async () => {
    const page = await fetch(`${base}/`, { headers: { accept: "text/html" } });
    const text = await page.text();
    expect(page.headers.get("content-security-policy")).toContain("script-src 'self'");
    expect(text).toMatch(/src="\/home\.js\?v=[0-9a-f]{12}"/);
    expect(text).not.toContain("__APP_HEAD__");
    const js = await fetch(`${base}/home.js`);
    expect(js.headers.get("content-type")).toContain("javascript");
    expect((await js.text()).length).toBeGreaterThan(1000);
    const full = await (await fetch(`${base}/full`, { headers: { accept: "text/html" } })).text();
    expect(full).toMatch(/src="\/full\.js\?v=[0-9a-f]{12}"/);
    expect((await (await fetch(`${base}/full.js`)).text()).length).toBeGreaterThan(1000);
    const v = await (await fetch(`${base}/version`)).json();
    expect(v.home).toMatch(/^[0-9a-f]{12}$/);
    expect(v.full).toMatch(/^[0-9a-f]{12}$/);
  });

  it("lets a person make, list and revoke only their own connection keys", async () => {
    const noa = store.createKey("noa", { scopes: ["read", "categorize"], kind: "person" });
    const post = (key: string, body: unknown) => fetch(`${base}/api/me/keys`, { method: "POST", headers: h(key), body: JSON.stringify(body) });
    expect(await (await fetch(`${base}/api/whoami`, { headers: h(noa) })).json()).toMatchObject({ canMakeOwnKeys: true });
    const made = await post(noa, { name: "noa-ai", scopes: ["read", "admin"] });
    expect(made.status).toBe(201);
    const secret = (await made.json()).key as string;
    const listed = await (await fetch(`${base}/api/me/keys`, { headers: h(noa) })).json();
    expect(listed.keys.map((k: { name: string; scopes: string[] }) => [k.name, k.scopes])).toEqual([["noa-ai", ["read"]]]);
    expect(JSON.stringify(listed)).not.toContain(secret);
    expect((await post(noa, { name: "too-much", scopes: ["read", "investments"] })).status).toBe(400);
    expect((await post(reader, { name: "r-ai", scopes: ["read"] })).status).toBe(400);
    expect((await fetch(`${base}/api/me/keys`, { headers: h(reader) }).then((r) => r.json())).keys).toEqual([]);
    expect((await fetch(`${base}/api/me/keys/noa-ai`, { method: "DELETE", headers: h(reader) })).status).toBe(404);
    expect((await fetch(`${base}/api/me/keys/noa-ai`, { method: "DELETE", headers: h(noa) })).status).toBe(200);
  });

  it("tells a key who it is", async () => {
    expect(await (await fetch(`${base}/api/whoami`, { headers: h(reader) })).json()).toMatchObject({ name: "reader", scopes: ["read"], canMakeOwnKeys: false });
  });

  it("guards uploads and admin routes by scope", async () => {
    expect((await fetch(`${base}/api/import`, { method: "POST", headers: { authorization: `Bearer ${reader}` }, body: "x" })).status).toBe(403);
    expect((await fetch(`${base}/api/admin/keys`, { headers: h(reader) })).status).toBe(403);
  });

  it("creates a key once, lists it without the secret, and revokes it", async () => {
    const created = await fetch(`${base}/api/admin/keys`, { method: "POST", headers: h(admin), body: JSON.stringify({ name: "agent-b", scopes: ["read", "reports"], expiresInDays: 90 }) });
    expect(created.status).toBe(201);
    const { key } = (await created.json()) as { key: string };
    expect((await tools(key)).sort()).toEqual(Object.entries(TOOL_SCOPES).filter(([n, s]) => (s === "read" || s === "reports") && !["get_holdings", "get_portfolio"].includes(n)).map(([n]) => n).sort());
    const list = await (await fetch(`${base}/api/admin/keys`, { headers: h(admin) })).text();
    expect(list).toContain("agent-b");
    expect(list).not.toContain(key);
    expect((await fetch(`${base}/api/admin/keys`, { method: "POST", headers: h(admin), body: JSON.stringify({ name: "bad", scopes: ["root"] }) })).status).toBe(400);
    expect((await fetch(`${base}/api/admin/keys/owner`, { method: "DELETE", headers: h(admin) })).status).toBe(400); // not itself
    expect(await (await fetch(`${base}/api/admin/keys/agent-b`, { method: "DELETE", headers: h(admin) })).json()).toEqual({ revoked: true });
    expect((await fetch(`${base}/mcp`, { method: "POST", headers: h(key), body: "{}" })).status).toBe(401);
  });

  it("does not accept the key in the URL unless that is turned on", async () => {
    const res = await fetch(`${base}/mcp/${admin}`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    expect(res.status).toBe(404);
  });

  it("slows down repeated wrong keys", async () => {
    let last = 0;
    for (let i = 0; i < 22; i++) last = (await fetch(`${base}/api/dashboard`, { headers: h(`fin_wrong${i}`) })).status;
    expect(last).toBe(429);
    expect((await fetch(`${base}/api/admin/keys`, { headers: h(admin) })).status).toBe(200); // a valid key still works
  });
});

describe("one-time self-check through the MCP tool handlers", () => {
  it("saves one test report per group with each tool's output or error, once per word, and cleans up", async () => {
    const { runSelfCheck, SELF_CHECK_GROUPS } = await import("../../src/selfcheck.js");
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const store = new Store(":memory:");
    const svc = {
      store,
      investments: null,
      recurringView: async () => ({ items: [], monthlyTotal: 0 }),
      forecastView: async (d: number) => ({ days: d }),
      alerts: async () => [],
      weeklyReport: async () => { throw new Error("boom"); },
    } as unknown as FinanceService;
    const dir = mkdtempSync(join(tmpdir(), "sc-"));
    await runSelfCheck(svc, dir, "w1");
    const kinds = SELF_CHECK_GROUPS.map((g) => g.kind);
    for (const k of kinds) expect(store.lastReport(k)).not.toBeNull();
    const rec = store.lastReport("live-recurring")!.data as { results: Array<{ ok: boolean; output: unknown }> };
    expect(rec.results[0]).toMatchObject({ ok: true, output: { items: [], monthlyTotal: 0 } });
    const fc = store.lastReport("live-forecast")!.data as { results: Array<{ output: unknown }> };
    expect(fc.results[0].output).toEqual({ days: 30 });
    expect(store.lastReport("live-weekly")!.body).toContain("failed: build_weekly_report");
    await runSelfCheck(svc, dir, "w1"); // same word: no second run
    expect(store.listReports(50).length).toBe(kinds.length);
    store.writeReport({ author: "x", kind: "weekly", title: "real", body: "b" });
    await runSelfCheck(svc, dir, "clean");
    expect(store.listReports(50).map((r) => r.kind)).toEqual(["weekly"]);
  });
});
