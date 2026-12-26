import { createServer, type AddressInfo } from "node:net";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Accounts } from "../../src/accounts.js";
import { createApp } from "../../src/app.js";
import type { FinanceService } from "../../src/service.js";
import { Store } from "../../src/store/db.js";

// Test passwords (invented).
const PASS_1 = "a brand new password";
const PASS_2 = "yet another password";
const PASS_3 = "changed by myself 1";

// People sign in to the site with an email and a password; agents connect with keys of their own.
const freePort = () =>
  new Promise<number>((r) => {
    const s = createServer().listen(0, () => {
      const p = (s.address() as AddressInfo).port;
      s.close(() => r(p));
    });
  });
const ALL = ["read", "import", "reports", "categorize", "investments", "admin"] as const;
const PW = "a long test password";

async function serve(store: Store) {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const accounts = new Accounts({ dataDir: mkdtempSync(join(tmpdir(), "acc-")), root: store, publicUrl: new URL(base), rateLimit: false });
  await accounts.init();
  const svc = { store, books: {}, investments: null } as unknown as FinanceService;
  const server = createApp(svc, { publicUrl: new URL(base), accounts, mountAccounts: true }).listen(port);
  await new Promise((r) => server.once("listening", r));
  const cookieOf = (r: Response) => r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const call = async (method: string, path: string, o: { key?: string; cookie?: string; body?: unknown; origin?: string } = {}) => {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (o.key) headers.authorization = `Bearer ${o.key}`;
    if (o.cookie) headers.cookie = o.cookie;
    headers.origin = o.origin ?? base;
    const r = await fetch(`${base}${path}`, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
    const json = (await r.json().catch(() => ({}))) as Record<string, any>;
    return { status: r.status, json, cookie: cookieOf(r) };
  };
  const mcp = (key: string) =>
    fetch(`${base}/mcp`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
  const signIn = (email: string, password: string) => call("POST", "/api/auth/sign-in/email", { body: { email, password } });
  return { base, accounts, call, mcp, signIn, close: () => server.close() };
}

describe("accounts on a server that had personal keys before (an update)", () => {
  // A store as it was: people with personal keys, an agent with a connection key.
  const store = new Store(":memory:");
  const owner = store.createKey("owner", { scopes: [...ALL], kind: "person" });
  const noa = store.createKey("noa", { scopes: ["read", "categorize"], kind: "person" });
  const agent = store.createKey("agent", { scopes: ["read"], kind: "connection" });
  let s: Awaited<ReturnType<typeof serve>>;
  let ownerCookie = "";
  beforeAll(async () => {
    s = await serve(store);
  });
  afterAll(() => s.close());

  it("keeps every key working after the update, and notes personal keys that agents use", async () => {
    expect(store.personKeyPolicy()).toBe("allowed");
    expect((await s.mcp(noa)).status).toBe(200);
    expect((await s.mcp(agent)).status).toBe(200);
    expect((await s.call("GET", "/api/whoami", { key: noa })).json).toMatchObject({ name: "noa", needsAccount: true, signedIn: false });
    expect(Object.keys(store.personKeysOnMcp())).toEqual(["noa"]);
  });

  it("a person signs in once with their key, picks an email and password, and stays the same person", async () => {
    expect((await s.call("POST", "/api/account/claim", { key: noa, body: { email: "noa@example.com", password: "short" } })).status).toBe(400);
    const made = await s.call("POST", "/api/account/claim", { key: noa, body: { email: "Noa@Example.com", password: PW } });
    expect(made.status).toBe(201);
    const who = await s.call("GET", "/api/whoami", { cookie: made.cookie });
    expect(who.json).toMatchObject({ name: "noa", scopes: ["read", "categorize"], signedIn: true, account: { email: "noa@example.com" }, needsAccount: false });
    // Once only; another person can't take the same email; a connection key opens no account.
    expect((await s.call("POST", "/api/account/claim", { key: noa, body: { email: "other@example.com", password: PW } })).status).toBe(400);
    const o = await s.call("POST", "/api/account/claim", { key: owner, body: { email: "noa@example.com", password: PW } });
    expect(o.status).toBe(400);
    expect((await s.call("POST", "/api/account/claim", { key: agent, body: { email: "a@example.com", password: PW } })).status).toBe(401);
    const mine = await s.call("POST", "/api/account/claim", { key: owner, body: { email: "owner@example.com", password: PW, name: "Owner" } });
    expect(mine.status).toBe(201);
    ownerCookie = mine.cookie;
    // The key still works until the admin switches personal keys off.
    expect((await s.mcp(noa)).status).toBe(200);
  });

  it("signs in with email and password; nobody can sign up on their own", async () => {
    expect((await s.signIn("noa@example.com", "wrong password here")).status).toBe(401);
    const ok = await s.signIn("noa@example.com", PW);
    expect(ok.status).toBe(200);
    expect((await s.call("GET", "/api/whoami", { cookie: ok.cookie })).json.name).toBe("noa");
    const up = await s.call("POST", "/api/auth/sign-up/email", { body: { email: "new@example.com", password: PW, name: "x" } });
    expect(up.status).toBeGreaterThanOrEqual(400);
    expect(s.accounts.byEmail("new@example.com")).toBeNull();
  });

  it("a signed-in account is for the site only: never on /mcp, and no change from another site", async () => {
    const r = await fetch(`${s.base}/mcp`, { method: "POST", headers: { cookie: ownerCookie, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    expect(r.status).toBe(401);
    expect((await s.call("POST", "/api/me/keys", { cookie: ownerCookie, origin: "https://evil.example", body: { name: "x", scopes: ["read"] } })).status).toBe(403);
    expect((await s.call("POST", "/api/me/keys", { cookie: ownerCookie, body: { name: "my-ai", scopes: ["read"] } })).status).toBe(201);
  });

  it("an agent's key never manages people, keys or accounts", async () => {
    expect((await s.call("POST", "/api/admin/keys", { cookie: ownerCookie, body: { name: "boss-ai", scopes: ["read", "admin"], kind: "connection" } })).status).toBe(400);
    expect((await s.call("POST", "/api/me/keys", { cookie: ownerCookie, body: { name: "boss2", scopes: ["admin"] } })).status).toBe(400);
    for (const path of ["/api/admin/people", "/api/admin/keys"]) expect((await s.call("GET", path, { key: agent })).status).toBe(403);
    expect((await s.call("POST", "/api/admin/people/invite", { key: agent, body: { name: "x" } })).status).toBe(403);
    expect((await s.call("POST", "/api/me/keys", { key: agent, body: { name: "y", scopes: ["read"] } })).status).toBe(400);
  });

  it("no agent route holds management: an old agent key stored with admin, or a personal key after its account exists", async () => {
    // As an older version could store it: a connection key with admin.
    const old = store.createKey("old-agent", { scopes: ["read"], kind: "connection" });
    store.db.prepare("UPDATE api_keys SET scopes = 'read,admin' WHERE name = 'old-agent'").run();
    expect((await s.call("POST", "/api/admin/keys", { key: old, body: { name: "full", scopes: ["read", "admin"], kind: "person" } })).status).toBe(403);
    expect((await s.call("GET", "/api/whoami", { key: old })).json.scopes).toEqual(["read"]);
    // The owner made an account, so their key no longer manages; the account does.
    expect((await s.call("GET", "/api/admin/keys", { key: owner })).status).toBe(403);
    expect((await s.call("GET", "/api/admin/keys", { cookie: ownerCookie })).status).toBe(200);
    // Marking a key as an agent's removes its admin for good.
    const legacyAdmin = store.createKey("legacy-admin", { scopes: ["read", "admin"] });
    expect((await s.call("GET", "/api/whoami", { key: legacyAdmin })).json.kind).toBe("person");
    expect((await s.call("GET", "/api/admin/keys", { key: legacyAdmin })).status).toBe(200);
    expect((await s.call("POST", "/api/admin/keys/legacy-admin/kind", { cookie: ownerCookie, body: { kind: "connection" } })).status).toBe(200);
    expect((await s.call("GET", "/api/whoami", { key: legacyAdmin })).json.scopes).toEqual(["read"]);
    expect(store.listKeys().find((k) => k.name === "legacy-admin")!.scopes).toEqual(["read"]);
  });

  it("the admin switches personal keys off: agents on them stop, accounts and connection keys go on", async () => {
    const people = await s.call("GET", "/api/admin/people", { cookie: ownerCookie });
    expect(people.json.personKeys).toBe("allowed");
    expect(people.json.people.find((p: { name: string }) => p.name === "noa")).toMatchObject({ email: "noa@example.com" });
    expect(people.json.people.find((p: { name: string }) => p.name === "noa").keyOnMcpAt).toBeTruthy();
    expect((await s.call("POST", "/api/admin/person-keys", { key: noa, body: { allowed: false } })).status).toBe(403);
    expect((await s.call("POST", "/api/admin/person-keys", { cookie: ownerCookie, body: { allowed: false } })).status).toBe(200);
    expect((await s.mcp(noa)).status).toBe(401);
    expect((await s.call("GET", "/api/whoami", { key: noa })).status).toBe(401);
    expect((await s.mcp(agent)).status).toBe(200);
    const again = await s.signIn("noa@example.com", PW);
    expect((await s.call("GET", "/api/rows", { cookie: again.cookie })).status).not.toBe(401);
    // And on again, for an admin who switched it off too early.
    await s.call("POST", "/api/admin/person-keys", { cookie: ownerCookie, body: { allowed: true } });
    expect((await s.mcp(noa)).status).toBe(200);
  });
});

describe("accounts on a new server", () => {
  const store = new Store(":memory:");
  let s: Awaited<ReturnType<typeof serve>>;
  let setup = "";
  let ownerCookie = "";
  beforeAll(async () => {
    // As the first start does: the policy is set before the first key exists.
    expect(store.personKeyPolicy()).toBe("off");
    setup = store.createKey("owner", { scopes: [...ALL], kind: "person" });
    s = await serve(store);
  });
  afterAll(() => s.close());

  it("the setup code makes the owner's account and works for nothing else", async () => {
    expect((await s.call("GET", "/api/whoami", { key: setup })).status).toBe(401);
    expect((await s.mcp(setup)).status).toBe(401);
    const made = await s.call("POST", "/api/account/claim", { key: setup, body: { email: "owner@example.com", password: PW } });
    expect(made.status).toBe(201);
    ownerCookie = made.cookie;
    expect((await s.call("GET", "/api/whoami", { cookie: ownerCookie })).json.scopes).toContain("admin");
  });

  let link = "";
  it("joining is by an invitation link the admin makes; the person picks email and password", async () => {
    const inv = await s.call("POST", "/api/admin/people/invite", { cookie: ownerCookie, body: { name: "dana" } });
    expect(inv.status).toBe(201);
    link = inv.json.link;
    expect(link).toMatch(new RegExp(`^${s.base}/join/root\\.`));
    const token = link.split("/join/")[1];
    // The person's entry starts view-only and has no key anyone saw.
    expect((await s.call("GET", `/api/join/${token}`)).json).toMatchObject({ name: "dana", scopes: ["read"] });
    expect((await s.call("GET", "/api/join/root.wrongwrongwrong")).status).toBe(404);
    expect((await s.call("GET", `/api/join/other.${token.split(".")[1]}`)).status).toBe(404);
    expect((await s.call("POST", `/api/join/${token}`, { body: { email: "owner@example.com", password: PW } })).status).toBe(400);
    const joined = await s.call("POST", `/api/join/${token}`, { body: { email: "dana@example.com", password: PW } });
    expect(joined.status).toBe(201);
    expect((await s.call("GET", "/api/whoami", { cookie: joined.cookie })).json).toMatchObject({ name: "dana", scopes: ["read"] });
    expect((await s.call("POST", `/api/join/${token}`, { body: { email: "dana2@example.com", password: PW } })).status).toBe(404);
    const people = (await s.call("GET", "/api/admin/people", { cookie: ownerCookie })).json;
    expect(people.personKeys).toBe("off");
    expect(people.people.map((p: { name: string; email: string }) => [p.name, p.email])).toEqual([["owner", "owner@example.com"], ["dana", "dana@example.com"]]);
  });

  it("an admin makes a one-time reset link; the old password stops and sessions end", async () => {
    const dana = await s.signIn("dana@example.com", PW);
    expect((await s.call("POST", "/api/admin/people/dana/reset-link", { cookie: dana.cookie })).status).toBe(403);
    expect((await s.call("POST", "/api/admin/people/nobody/reset-link", { cookie: ownerCookie })).status).toBe(404);
    const r = await s.call("POST", "/api/admin/people/dana/reset-link", { cookie: ownerCookie });
    expect(r.json.link).toMatch(new RegExp(`^${s.base}/reset\\?token=`));
    const token = new URL(r.json.link).searchParams.get("token")!;
    expect((await fetch(`${s.base}/reset`)).status).toBe(200);
    const set = await s.call("POST", "/api/auth/reset-password", { body: { token, newPassword: PASS_1 } });
    expect(set.status).toBe(200);
    expect((await s.call("GET", "/api/whoami", { cookie: dana.cookie })).status).toBe(401);
    expect((await s.signIn("dana@example.com", PW)).status).toBe(401);
    expect((await s.signIn("dana@example.com", PASS_1)).status).toBe(200);
    // Once only.
    expect((await s.call("POST", "/api/auth/reset-password", { body: { token, newPassword: PASS_2 } })).status).toBe(400);
  });

  it("a locked-out admin resets from the machine", async () => {
    expect(await s.accounts.setPassword("owner@example.com", "set on the machine 1")).toBe(true);
    expect((await s.call("GET", "/api/whoami", { cookie: ownerCookie })).status).toBe(401);
    expect((await s.signIn("owner@example.com", "set on the machine 1")).status).toBe(200);
    expect(await s.accounts.setPassword("nobody@example.com", "set on the machine 1")).toBe(false);
    await expect(s.accounts.setPassword("owner@example.com", "short")).rejects.toThrow();
  });

  it("a person changes their own password while signed in", async () => {
    const me = await s.signIn("dana@example.com", PASS_1);
    const r = await s.call("POST", "/api/auth/change-password", { cookie: me.cookie, body: { currentPassword: PASS_1, newPassword: PASS_3 } });
    expect(r.status).toBe(200);
    expect((await s.signIn("dana@example.com", PASS_3)).status).toBe(200);
  });

  it("removing a person ends their account at once", async () => {
    const owner = await s.signIn("owner@example.com", "set on the machine 1");
    const dana = await s.signIn("dana@example.com", PASS_3);
    expect((await s.call("DELETE", "/api/admin/keys/dana", { cookie: owner.cookie })).json.revoked).toBe(true);
    expect((await s.call("GET", "/api/whoami", { cookie: dana.cookie })).status).toBe(401);
    expect((await s.signIn("dana@example.com", PASS_3)).status).toBe(401);
    expect(s.accounts.byEmail("dana@example.com")).toBeNull();
  });
});

describe("the accounts' own routes", () => {
  it("read small JSON requests only, and don't tell which emails have an account", async () => {
    const store = new Store(":memory:");
    store.createKey("owner", { scopes: [...ALL], kind: "person" });
    const s = await serve(store);
    await s.accounts.create({ email: "o@example.com", password: PW, name: "o", space: "root", principal: "owner" });
    const signUp = (email: string) => s.call("POST", "/api/auth/sign-up/email", { body: { email, password: PW, name: "x" } });
    const [known, unknown] = [await signUp("o@example.com"), await signUp("n@example.com")];
    expect([known.status, known.json]).toEqual([403, unknown.json]);
    const raw = (type: string, body: string) => fetch(`${s.base}/api/auth/sign-in/email`, { method: "POST", headers: { "content-type": type, origin: s.base }, body });
    expect((await raw("application/json", JSON.stringify({ email: "o@example.com", password: "x".repeat(20_000) }))).status).toBe(413);
    expect((await raw("text/plain", "x")).status).toBe(415);
    expect((await s.signIn("o@example.com", PW)).status).toBe(200);
    s.close();
  });

  it("a person's own key gets the term they picked", async () => {
    const store = new Store(":memory:");
    store.createKey("owner", { scopes: [...ALL], kind: "person" });
    const s = await serve(store);
    const { setCookie } = await s.accounts.create({ email: "o@example.com", password: PW, name: "o", space: "root", principal: "owner" });
    const cookie = setCookie.map((c) => c.split(";")[0]).join("; ");
    expect((await s.call("POST", "/api/me/keys", { cookie, body: { name: "year", scopes: ["read"], expiresInDays: 365 } })).status).toBe(201);
    expect((await s.call("POST", "/api/me/keys", { cookie, body: { name: "always", scopes: ["read"] } })).status).toBe(201);
    const keys = (await s.call("GET", "/api/me/keys", { cookie })).json.keys as Array<{ name: string; expiresAt: string | null }>;
    const days = (Date.parse(keys.find((k) => k.name === "year")!.expiresAt!) - Date.now()) / 86_400_000;
    expect(Math.round(days)).toBe(365);
    expect(keys.find((k) => k.name === "always")!.expiresAt).toBeNull();
    s.close();
  });
});

describe("guessing passwords", () => {
  it("slows down repeated sign-in tries from one address, even when the client sends its own address header", async () => {
    const store = new Store(":memory:");
    store.createKey("owner", { scopes: [...ALL], kind: "person" });
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    const accounts = new Accounts({ dataDir: mkdtempSync(join(tmpdir(), "acc-")), root: store, publicUrl: new URL(base) });
    await accounts.init();
    await accounts.create({ email: "o@example.com", password: PW, name: "o", space: "root", principal: "owner" });
    const svc = { store, books: {}, investments: null } as unknown as FinanceService;
    const server = createApp(svc, { publicUrl: new URL(base), accounts, mountAccounts: true }).listen(port);
    await new Promise((r) => server.once("listening", r));
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) {
      const r = await fetch(`${base}/api/auth/sign-in/email`, { method: "POST", headers: { "content-type": "application/json", origin: base, "x-forwarded-for": "198.51.100.7", "x-finance-client-ip": `192.0.2.${i}` }, body: JSON.stringify({ email: "o@example.com", password: `wrong guess ${i}x` }) });
      codes.push(r.status);
    }
    server.close();
    expect(codes).toContain(429);
  });
});
