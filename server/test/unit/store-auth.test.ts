import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OwnInvestments } from "../../src/invest/own.js";
import type { FinanceService } from "../../src/service.js";
import { Store } from "../../src/store/db.js";

describe("Store: keys", () => {
  it("creates, authenticates and revokes keys without storing them", () => {
    const s = new Store(":memory:");
    const key = s.createKey("partner");
    expect(key).toMatch(/^fin_[A-Za-z0-9]{8}_[A-Za-z0-9_-]{43}$/);
    expect(s.authenticate(key)).toBe("partner");
    expect(s.authenticate(key.slice(0, -1) + "x")).toBeNull();
    expect(s.authenticate(undefined)).toBeNull();
    const raw = JSON.stringify(s.db.prepare("SELECT * FROM api_keys").all());
    expect(raw).not.toContain(key);
    expect(s.listKeys()[0].lastUsedAt).not.toBeNull();
    expect(s.revokeKey("partner")).toBe(true);
    expect(s.authenticate(key)).toBeNull();
    expect(s.revokeKey("partner")).toBe(false);
  });

  it("refuses odd key names and duplicates", () => {
    const s = new Store(":memory:");
    expect(() => s.createKey("a/b")).toThrow();
    s.createKey("chat-agent");
    expect(() => s.createKey("chat-agent")).toThrow();
  });
});

describe("Store: keys from hosting variables", () => {
  it("activates FINANCE_KEY_* keys, rotates them, and revokes ones removed from the variables", () => {
    const s = new Store(":memory:");
    const k1 = "fin_" + "a".repeat(43);
    const k2 = "fin_" + "b".repeat(43);
    expect(s.syncEnvKeys({ FINANCE_KEY_AGENT_A: k1, FINANCE_KEY_PARTNER: k2, OTHER: "x" })).toEqual({ active: ["agent_a", "partner"], revoked: [] });
    expect(s.authenticate(k1)).toBe("agent_a");
    const k1b = "fin_" + "c".repeat(43);
    s.syncEnvKeys({ FINANCE_KEY_AGENT_A: k1b });
    expect(s.authenticate(k1)).toBeNull();
    expect(s.authenticate(k1b)).toBe("agent_a");
    expect(s.authenticate(k2)).toBeNull(); // partner was removed from the variables
    s.createKey("manual");
    s.syncEnvKeys({});
    expect(s.listKeys().find((k) => k.name === "manual")!.revokedAt).toBeNull(); // CLI keys are left alone
  });
  it("ignores values that don't look like keys", () => {
    const s = new Store(":memory:");
    expect(s.syncEnvKeys({ FINANCE_KEY_X: "short" }).active).toEqual([]);
  });
});

describe("Store: reports", () => {
  it("returns the newest report, the one before it, and filters by kind", () => {
    const s = new Store(":memory:");
    s.writeReport({ author: "agent-a", kind: "weekly", title: "w1", body: "a", data: { net: 1 } });
    s.writeReport({ author: "chat-agent", kind: "alert", title: "a1", body: "b" });
    s.writeReport({ author: "agent-a", kind: "weekly", title: "w2", body: "c", data: { net: 2 } });
    expect(s.lastReport()!.title).toBe("w2");
    expect(s.lastReport("weekly", 1)).toMatchObject({ title: "w1", data: { net: 1 } });
    expect(s.lastReport("alert")!.author).toBe("chat-agent");
    expect(s.lastReport("monthly")).toBeNull();
    expect(s.listReports(10, "weekly").map((r) => r.title)).toEqual(["w2", "w1"]);
  });
});

describe("HTTP auth", () => {
  const store = new Store(":memory:");
  const key = store.createKey("agent-a");
  let base = "";
  let close: () => void;
  beforeAll(async () => {
    const svc = { store, books: {}, investments: null } as unknown as FinanceService;
    const server = createApp(svc).listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => server.close();
  });
  afterAll(() => close());

  it("serves /health without a key", async () => {
    expect((await fetch(`${base}/health`)).status).toBe(200);
  });

  it("refuses /mcp and uploads without a valid key", async () => {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const h = { "content-type": "application/json", accept: "application/json, text/event-stream" };
    expect((await fetch(`${base}/mcp`, { method: "POST", headers: h, body })).status).toBe(401);
    expect((await fetch(`${base}/mcp`, { method: "POST", headers: { ...h, authorization: "Bearer fin_nope" }, body })).status).toBe(401);
    expect((await fetch(`${base}/api/import`, { method: "POST", body: "x" })).status).toBe(401);
  });

  it("lists tools with a valid key and hides investment tools when there is no investments store", async () => {
    const res = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${key}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(res.status).toBe(200);
    const names = ((await res.json()) as { result: { tools: Array<{ name: string }> } }).result.tools.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining(["import_statement", "get_dashboard", "write_report", "get_last_report", "set_payee_category"]),
    );
    expect(names).not.toContain("get_holdings");
  });
});

describe("own investments", () => {
  it("refuses a manual symbol without the GF_ prefix", async () => {
    const feed = { history: async () => null, usd: async () => [] };
    const inv = new OwnInvestments(join(mkdtempSync(join(tmpdir(), "inv-")), "l.db"), feed);
    await expect(
      inv.addActivities([{ symbol: "5100000", dataSource: "MANUAL", type: "BUY", date: "2026-12-01", quantity: 1, unitPrice: 1, currency: "ILS" }]),
    ).rejects.toThrow(/GF_/);
    inv.close();
  });
});

describe("Store: a person's own connection keys", () => {
  function person(s: Store, name: string, scopes: Parameters<Store["createKey"]>[1]["scopes"]) {
    const key = s.createKey(name, { scopes, kind: "person", source: "admin" });
    return s.authorize(key)!;
  }
  it("are made only by a person, never with more than that person may do, and never admin", () => {
    const s = new Store(":memory:");
    const noa = person(s, "נועה", ["read", "categorize", "import"]);
    const k = s.createOwnKey(noa, "ה-AI של נועה", ["read", "categorize"]);
    expect(s.authorize(k)).toMatchObject({ name: "ה-AI של נועה", scopes: ["read", "categorize"], kind: "connection", owner: "נועה" });
    expect(() => s.createOwnKey(noa, "x", ["read", "investments"])).toThrow(/cannot give/);
    expect(() => s.createOwnKey(noa, "y", ["admin"])).toThrow(/admin/);
    // A connection key, and a key a person made, cannot make keys.
    const conn = s.authorize(s.createKey("app", { scopes: ["read"], kind: "connection" }))!;
    expect(() => s.createOwnKey(conn, "z", ["read"])).toThrow(/person/);
    expect(() => s.createOwnKey(s.authorize(k)!, "w", ["read"])).toThrow(/person/);
  });
  it("are seen and revoked only by their owner, and stop with the owner's key", () => {
    const s = new Store(":memory:");
    const noa = person(s, "נועה", ["read", "categorize"]);
    const yossi = person(s, "יוסי", ["read", "categorize", "admin"]);
    const k = s.createOwnKey(noa, "AI", ["read", "categorize"]);
    expect(s.ownKeys("יוסי")).toEqual([]);
    expect(s.ownKeys("נועה").map((x) => x.name)).toEqual(["AI"]);
    expect(s.revokeOwnKey(yossi, "AI")).toBe(false);
    expect(s.authorize(k)).not.toBeNull();
    // Moving the owner to connections, or removing them, stops the key.
    s.setKeyKind("נועה", "connection", "test");
    expect(s.authorize(k)).toBeNull();
    s.setKeyKind("נועה", "person", "test");
    expect(s.authorize(k)).not.toBeNull();
    s.revokeKey("נועה", "test");
    expect(s.authorize(k)).toBeNull();
    expect(s.listKeys().find((x) => x.name === "AI")!.revokedAt).not.toBeNull();
  });
  it("lose what the owner loses", () => {
    const s = new Store(":memory:");
    const noa = person(s, "נועה", ["read", "categorize"]);
    const k = s.createOwnKey(noa, "AI", ["read", "categorize"]);
    s.db.prepare("UPDATE api_keys SET scopes = 'read' WHERE name = 'נועה'").run();
    expect(s.authorize(k)!.scopes).toEqual(["read"]);
    s.db.prepare("UPDATE api_keys SET scopes = 'import' WHERE name = 'נועה'").run();
    expect(s.authorize(k)).toBeNull();
  });
});
