import { createServer, type AddressInfo } from "node:net";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { UnauthorizedError, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type { OAuthClientInformationMixed, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import { Accounts } from "../../src/accounts.js";
import { createApp } from "../../src/app.js";
import { createFront } from "../../src/front.js";
import { EditedLedger } from "../../src/ledger/edited.js";
import { OwnLedger } from "../../src/ledger/own.js";
import { inSpace, log } from "../../src/log.js";
import { setupOAuth } from "../../src/oauth.js";
import { FinanceService } from "../../src/service.js";
import { Spaces } from "../../src/spaces.js";
import { Store } from "../../src/store/db.js";

// Test passwords (invented).
const PW = "a long test password";

// Two households on one server: everything one does must stay invisible to the other, by every route
// (site API, uploads, MCP, keys, own keys, sign-in for AI apps), and the server owner sees only that a
// space exists, its name and size.
const Q = encodeURIComponent("סוד");
const freePort = () =>
  new Promise<number>((r) => {
    const s = createServer().listen(0, () => {
      const p = (s.address() as AddressInfo).port;
      s.close(() => r(p));
    });
  });

class AppClient implements OAuthClientProvider {
  info?: OAuthClientInformationMixed;
  saved?: OAuthTokens;
  verifier = "";
  authUrl?: URL;
  get redirectUrl() {
    return "https://app.example/callback";
  }
  get clientMetadata() {
    return { client_name: "Some AI", redirect_uris: ["https://app.example/callback"], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" };
  }
  clientInformation() {
    return this.info;
  }
  saveClientInformation(i: OAuthClientInformationMixed) {
    this.info = i;
  }
  tokens() {
    return this.saved;
  }
  saveTokens(t: OAuthTokens) {
    this.saved = t;
  }
  redirectToAuthorization(u: URL) {
    this.authUrl = u;
  }
  saveCodeVerifier(v: string) {
    this.verifier = v;
  }
  codeVerifier() {
    return this.verifier;
  }
}

describe("spaces: separate households on one server", () => {
  const dir = mkdtempSync(join(tmpdir(), "spaces-"));
  const store = new Store(join(dir, "finance.db"));
  const own = new OwnLedger({ path: join(dir, "ledger.db") });
  const books = new EditedLedger(own, store, async () => new Set((await own.categories()).income));
  const svc = new FinanceService(store, books, null, {});
  const rootOwner = store.createKey("owner", { scopes: ["read", "import", "reports", "categorize", "investments", "admin"], kind: "person" });
  const rootNoa = store.createKey("noa", { scopes: ["read", "categorize"], kind: "person" });
  let base = "";
  let spaces: Spaces;
  let close: () => Promise<void>;
  // A key goes in the Authorization header; a signed-in account ("cookie:...") as the site's pages send it.
  const H = (key: string): Record<string, string> => (key.startsWith("cookie:") ? { cookie: key.slice(7), origin: base } : { authorization: `Bearer ${key}` });
  const get = async (key: string, path: string) => {
    const r = await fetch(`${base}${path}`, { headers: H(key) });
    return { status: r.status, body: (await r.text()) };
  };
  const send = async (key: string | null, method: string, path: string, body?: unknown) => {
    const r = await fetch(`${base}${path}`, { method, headers: { ...(key ? H(key) : {}), "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: (await r.json().catch(() => ({}))) as Record<string, any> };
  };
  let spaceKey = ""; // the space owner's signed-in account
  let spaceAgent = ""; // a connection key that owner made for an agent
  let spaceId = "";
  let accounts: Accounts;
  const login = { email: "space.owner@example.com", password: PW };

  beforeAll(async () => {
    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    const pub = new URL(base);
    accounts = new Accounts({ dataDir: dir, root: store, publicUrl: pub });
    await accounts.init();
    let sp: Spaces | null = null;
    const oauth = setupOAuth(store, {
      byKey: (k) => {
        const s = sp?.spaceOfKey(k);
        if (s) return s.disabled ? null : { space: s.id, store: sp!.runtime(s.id)!.svc.store };
        return store.authorize(k) ? { space: "root", store } : null;
      },
      store: (s) => (s === "root" ? store : sp && !sp.isDisabled(s) ? (sp.runtime(s)?.svc.store ?? null) : null),
    }, pub, () => undefined, accounts);
    const shared = (space: string) => ({ verify: oauth.verify, resourceMetadataUrl: oauth.resourceMetadataUrl, space });
    sp = spaces = new Spaces(store, dir, (s, id) => createApp(s, { publicUrl: pub, sharedOAuth: shared(id), allowKeyInUrl: true, accounts }));
    spaces.onRemoved = (id) => {
      accounts.remove(id);
      store.db.prepare("DELETE FROM oauth_tokens WHERE space = ?").run(id);
    };
    const root = createApp(svc, { publicUrl: pub, sharedOAuth: shared("root"), spaces, allowKeyInUrl: true, accounts });
    const server = createFront({ root, spaces, oauth, publicUrl: pub, accounts }).listen(port);
    await new Promise((r) => server.once("listening", r));
    close = async () => {
      server.close();
      await spaces.closeAll();
    };
    // The first space's data, as it is today.
    await own.addTransactions("מזומן", [{ date: "2026-12-01", amount: -12345, payee: "סודראשי", category: "מזון" }]);
  });
  afterAll(() => close());

  it("the owner invites; the link opens once and makes an empty space and its admin's account", async () => {
    // Only the first space's admin may invite; a person without admin may not.
    expect((await send(rootNoa, "POST", "/api/spaces/invite", { name: "בדיקה" })).status).toBe(403);
    const inv = await send(rootOwner, "POST", "/api/spaces/invite", { name: "בדיקה" });
    expect(inv.status).toBe(201);
    const token = new URL(inv.json.link).pathname.split("/").pop()!;
    expect(token).toMatch(/^inv_/);
    // The page itself, then what it reads.
    const page = await fetch(`${base}/invite/${token}`);
    expect(page.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(page.headers.get("x-robots-tag")).toBe("noindex");
    const js = await (await fetch(`${base}/invite.js`)).text();
    expect(js).toContain("נוצר עבורך משתמש חדש וריק");
    expect(js).toContain("אתם המנהלים של המרחב");
    expect(js).toContain("מי שמחזיק את המחשב");
    expect((await send(null, "GET", `/api/invite/${token}`)).json).toMatchObject({ name: "בדיקה" });
    expect((await send(null, "GET", "/api/invite/inv_wrongwrongwrongwrongwrong")).status).toBe(404);
    // A short password leaves the link usable.
    expect((await send(null, "POST", `/api/invite/${token}`, { ...login, password: "short" })).status).toBe(400);
    // A mistyped email doesn't use the link up either.
    expect((await send(null, "POST", `/api/invite/${token}`, { ...login, email: "not an email" })).status).toBe(400);
    expect((await send(null, "GET", `/api/invite/${token}`)).status).toBe(200);
    const r = await fetch(`${base}/api/invite/${token}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...login, name: "בעלת המרחב" }) });
    expect(r.status).toBe(201);
    const made = (await r.json()) as Record<string, string>;
    expect(made.key).toBeUndefined(); // no key is shown: the person signs in with their account
    expect(made.mcp).toBe(`${base}/mcp`);
    spaceKey = `cookie:${r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ")}`;
    spaceId = inv.json.id;
    // Once only.
    expect((await send(null, "POST", `/api/invite/${token}`, login)).status).toBe(404);
    expect(existsSync(join(dir, "spaces", spaceId, "finance.db"))).toBe(true);
    expect(existsSync(join(dir, "spaces", spaceId, "ledger.db"))).toBe(true);
    // The new space starts empty, and its key is its admin.
    const who = await send(spaceKey, "GET", "/api/whoami");
    expect(who.json).toMatchObject({ name: "owner", kind: "person", canManageSpaces: false, signedIn: true, account: { email: login.email } });
    expect(who.json.scopes).toContain("admin");
    // The account's cookie carries no change made from another site.
    const forged = await fetch(`${base}/api/me/keys`, { method: "POST", headers: { ...H(spaceKey), origin: "https://evil.example", "content-type": "application/json" }, body: JSON.stringify({ name: "x", scopes: ["read"] }) });
    expect(forged.status).toBe(403);
    // An agent gets a connection key of its own, made from the account.
    const agent = await send(spaceKey, "POST", "/api/me/keys", { name: "agent", scopes: ["read", "import"] });
    expect(agent.status).toBe(201);
    spaceAgent = agent.json.key;
    expect(JSON.parse((await get(spaceKey, "/api/rows")).body).rows ?? []).toEqual([]);
  });

  it("each space sees only its own rows, accounts and categories, on the site API", async () => {
    await send(spaceKey, "POST", "/api/rows/edit", {}); // a malformed edit stays in its space (400)
    const rt = spaces.runtime(spaceId)!;
    await (rt.svc.books as EditedLedger).addTransactions("מזומן", [{ date: "2026-12-02", amount: -999, payee: "סודמרחב", category: "חוגים" }]);
    const mine = await get(spaceKey, `/api/rows?q=${Q}`);
    expect(mine.body).toContain("סודמרחב");
    expect(mine.body).not.toContain("סודראשי");
    const theirs = await get(rootOwner, `/api/rows?q=${Q}`);
    expect(theirs.body).toContain("סודראשי");
    expect(theirs.body).not.toContain("סודמרחב");
    for (const path of [`/api/transactions?search=${Q}`, "/api/accounts", "/api/categories", "/api/tracking", "/api/breakdown?period=all", "/api/months", "/api/data-health", "/api/storage"]) {
      const a = await get(spaceKey, path);
      expect(a.status, path).toBe(200);
      expect(a.body, path).not.toContain("סודראשי");
      expect(a.body, path).not.toContain("12345");
      const b = await get(rootOwner, path);
      expect(b.body, path).not.toContain("סודמרחב");
    }
    expect((await get(rootOwner, "/api/categories")).body).not.toContain("חוגים");
  });

  it("keys: the space's admin manages its keys only; the same key name in two spaces is two keys", async () => {
    const list = JSON.parse((await get(spaceKey, "/api/admin/keys")).body);
    expect(list.keys.map((k: { name: string }) => k.name)).toEqual(["owner", "agent"]);
    const made = await send(spaceKey, "POST", "/api/admin/keys", { name: "noa", scopes: ["read"], kind: "connection" });
    expect(made.status).toBe(201);
    // The first space's noa is untouched, and the new one works only in the space.
    expect(store.listKeys().filter((k) => k.name === "noa")).toHaveLength(1);
    expect((await get(made.json.key, `/api/rows?q=${Q}`)).body).toContain("סודמרחב");
    // Revoking "noa" in the space leaves the first space's noa working.
    expect((await send(spaceKey, "DELETE", "/api/admin/keys/noa")).json.revoked).toBe(true);
    expect((await get(made.json.key, "/api/rows")).status).toBe(401);
    expect((await get(rootNoa, "/api/rows")).status).toBe(200);
    // The space's admin cannot manage spaces.
    expect((await get(spaceKey, "/api/spaces")).status).toBe(404);
    expect((await send(spaceKey, "POST", "/api/spaces/invite", { name: "x" })).status).toBe(404);
    // A person's own connection key, made in the space, lives there.
    const mine = await send(spaceKey, "POST", "/api/me/keys", { name: "my-ai", scopes: ["read"] });
    expect(mine.status).toBe(201);
    expect((await get(mine.json.key, `/api/rows?q=${Q}`)).body).not.toContain("סודראשי");
    expect(store.ownKeys("owner")).toEqual([]);
  });

  it("MCP: tools answer from the key's own space only, by header and by key in the URL", async () => {
    const call = async (key: string, viaUrl = false) => {
      const res = await fetch(viaUrl ? `${base}/mcp/${key}` : `${base}/mcp`, {
        method: "POST",
        headers: { ...(viaUrl ? {} : H(key)), "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_accounts", arguments: {} } }),
      });
      return res.text();
    };
    for (const viaUrl of [false, true]) {
      const a = await call(spaceAgent, viaUrl);
      expect(a).toContain("מזומן");
      expect(a).not.toContain("-123.45");
      const b = await call(rootOwner, viaUrl);
      expect(b).not.toContain("-9.99");
    }
  });

  it("uploads and plan jobs stay in the space that sent them", async () => {
    const bytes = readFileSync(new URL("../fixtures/generated/leumi_synthetic.xlsx", import.meta.url));
    const r = await fetch(`${base}/api/import?file_name=leumi.xlsx`, { method: "POST", headers: H(spaceAgent), body: bytes });
    expect(r.status).toBe(200);
    const added = ((await r.json()) as { added?: number }).added ?? 0;
    expect(added).toBeGreaterThan(0);
    const rootRows = JSON.parse((await get(rootOwner, "/api/rows?limit=200")).body);
    expect(rootRows.total ?? rootRows.rows.length).toBe(1);
  });

  it("sign-in for AI apps: a token approved with a space's key reads that space only", async () => {
    const app = new AppClient();
    const t = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { authProvider: app });
    await expect(new Client({ name: "t", version: "1" }).connect(t)).rejects.toBeInstanceOf(UnauthorizedError);
    const page = await (await fetch(app.authUrl!)).text();
    const pending = /name="pending" value="([^"]+)"/.exec(page)![1];
    const res = await fetch(`${base}/oauth/approve`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ pending, ...login, level: "view", action: "approve" }) });
    expect(res.status).toBe(302);
    await t.finishAuth(new URL(res.headers.get("location")!).searchParams.get("code")!);
    const token = app.saved!.access_token;
    expect(token).toMatch(/^fot_/);
    const rows = await get(token, `/api/rows?q=${Q}`);
    expect(rows.body).toContain("סודמרחב");
    expect(rows.body).not.toContain("סודראשי");
    // The connection is listed in the space's own settings, not the first space's.
    expect(spaces.runtime(spaceId)!.svc.store.ownKeys("owner").map((k) => k.name)).toContain("Some AI");
    expect(store.ownKeys("owner")).toEqual([]);
    // Switched off by the owner: the space's key and token stop at once; on again, they work.
    expect((await send(rootOwner, "POST", `/api/spaces/${spaceId}/disabled`, { disabled: true })).status).toBe(200);
    expect((await get(spaceKey, "/api/rows")).status).toBe(403);
    expect((await get(token, "/api/rows")).status).toBe(403);
    await send(rootOwner, "POST", `/api/spaces/${spaceId}/disabled`, { disabled: false });
    expect((await get(token, "/api/rows")).status).toBe(200);
    // An expired token is answered by its own space, so the app knows to refresh it.
    store.db.prepare("UPDATE oauth_tokens SET expires_at = 0 WHERE space = ? AND kind = 'access'").run(spaceId);
    const exp = await fetch(`${base}/api/rows`, { headers: H(token) });
    expect(exp.status).toBe(401);
    expect(exp.headers.get("www-authenticate")).toContain('error="invalid_token"');
  });

  it("the owner sees that a space exists, its name and size, and nothing inside it", async () => {
    const r = await send(rootOwner, "GET", "/api/spaces");
    expect(r.json.spaces).toHaveLength(1);
    const s = r.json.spaces[0];
    expect(Object.keys(s).sort()).toEqual(["bytes", "createdAt", "disabled", "id", "inviteExpiresAt", "inviteOpen", "name", "ready"]);
    expect(s).toMatchObject({ name: "בדיקה", ready: true, disabled: false });
    expect(s.bytes).toBeGreaterThan(0);
    expect((await get(rootNoa, "/api/spaces")).status).toBe(403);
  });

  it("a space's work writes no details to the server's log", () => {
    const out = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    inSpace("abc", () => log("imported 26 rows from SPACEONLY payee ₪99"));
    inSpace("abc", () => log("plan failed: SPACEONLY"));
    log("first space line");
    const lines = out.mock.calls.map((c) => String(c[0]));
    out.mockRestore();
    expect(lines.join("")).not.toContain("SPACEONLY");
    expect(lines).toEqual(["space abc: a step failed (details kept inside the space)\n", "first space line\n"]);
  });

  it("removed: keys and sign-ins stop, and the folder is kept aside", async () => {
    const app2 = await send(rootOwner, "DELETE", `/api/spaces/${spaceId}`);
    expect(app2.status).toBe(200);
    expect((await get(spaceKey, "/api/rows")).status).toBe(401);
    expect(existsSync(join(dir, "spaces", spaceId))).toBe(false);
    expect(readdirSync(join(dir, "removed-spaces")).some((d) => d.startsWith(spaceId))).toBe(true);
    expect((store.db.prepare("SELECT COUNT(*) AS n FROM oauth_tokens WHERE space = ?").get(spaceId) as { n: number }).n).toBe(0);
    expect((await send(rootOwner, "GET", "/api/spaces")).json.spaces).toEqual([]);
    // The first space is as it was.
    expect((await get(rootOwner, `/api/rows?q=${Q}`)).body).toContain("סודראשי");
  });

  it("an invitation expires, and a new link replaces the old one", async () => {
    const inv = await send(rootOwner, "POST", "/api/spaces/invite", { name: "test" });
    const old = new URL(inv.json.link).pathname.split("/").pop()!;
    const again = await send(rootOwner, "POST", `/api/spaces/${inv.json.id}/reinvite`);
    expect((await send(null, "GET", `/api/invite/${old}`)).status).toBe(404);
    const fresh = new URL(again.json.link).pathname.split("/").pop()!;
    expect((await send(null, "GET", `/api/invite/${fresh}`)).status).toBe(200);
    const list = JSON.parse(store.getMeta("spaces")!);
    list.find((s: { id: string }) => s.id === inv.json.id).invite.expiresAt = new Date(Date.now() - 1000).toISOString();
    store.setMeta("spaces", JSON.stringify(list));
    expect((await send(null, "POST", `/api/invite/${fresh}`)).status).toBe(404);
  });
});
