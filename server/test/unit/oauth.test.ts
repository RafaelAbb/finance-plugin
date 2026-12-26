import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { UnauthorizedError, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type { OAuthClientInformationMixed, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Accounts } from "../../src/accounts.js";
import { createApp } from "../../src/app.js";
import type { FinanceService } from "../../src/service.js";
import { Store } from "../../src/store/db.js";

// Test passwords (invented).
const PW = "a long test password";
const PASS_2 = "not the password";

// The whole sign-in as an AI app does it, with the MCP SDK's own client: discovery from the 401,
// registration, the approval page (filled in here as a person would), the code, tokens, refresh.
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
    return { client_name: "Test AI", redirect_uris: ["https://app.example/callback"], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" };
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

describe("sign-in for AI apps (OAuth)", () => {
  const store = new Store(":memory:");
  store.createKey("some-app", { scopes: ["read"], kind: "connection" });
  let base = "";
  let close: () => void;
  let accounts: Accounts;
  type Who = { email: string; password: string };
  // A person with an account: their entry in the space and the email and password they sign in with.
  const person = async (name: string, scopes: Array<"read" | "categorize" | "import">): Promise<Who> => {
    store.createKey(name, { scopes, kind: "person" });
    const who = { email: `${name}@example.com`, password: PW };
    await accounts.create({ ...who, name, space: "root", principal: name });
    return who;
  };
  let noa: Who;
  beforeAll(async () => {
    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    accounts = new Accounts({ dataDir: mkdtempSync(join(tmpdir(), "oauth-acc-")), root: store, publicUrl: new URL(base) });
    await accounts.init();
    noa = await person("noa", ["read", "categorize", "import"]);
    const svc = { store, books: {}, investments: null } as unknown as FinanceService;
    const server = createApp(svc, { publicUrl: new URL(base), accounts, mountAccounts: true }).listen(port);
    await new Promise((r) => server.once("listening", r));
    close = () => server.close();
  });
  afterAll(() => close());

  // Opens the approval page the app sent the person to, and answers it.
  async function answer(app: AppClient, form: Record<string, string>) {
    const page = await (await fetch(app.authUrl!)).text();
    const pending = /name="pending" value="([^"]+)"/.exec(page)![1];
    const res = await fetch(`${base}/oauth/approve`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ pending, ...form }) });
    return res;
  }
  async function connect(app: AppClient) {
    const client = new Client({ name: "test", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { authProvider: app }));
    return client;
  }
  async function signIn(app: AppClient, level: "view" | "edit", who: Who = noa) {
    const t = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { authProvider: app });
    await expect(new Client({ name: "test", version: "1" }).connect(t)).rejects.toBeInstanceOf(UnauthorizedError);
    const res = await answer(app, { ...who, level, action: "approve" });
    expect(res.status).toBe(302);
    const code = new URL(res.headers.get("location")!).searchParams.get("code")!;
    await t.finishAuth(code);
  }

  it("tells an app without a token where to sign in", async () => {
    const res = await fetch(`${base}/mcp`, { method: "POST", body: "{}" });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain(`resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`);
    const prm = await (await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json();
    expect(prm).toMatchObject({ resource: `${base}/mcp`, authorization_servers: [`${base}/`] });
    const as = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json();
    expect(as.code_challenge_methods_supported).toContain("S256");
    expect(as.registration_endpoint).toBe(`${base}/register`);
  });

  it("refuses a wrong password, an unknown email, and a declined approval", async () => {
    const app = new AppClient();
    const t = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { authProvider: app });
    await expect(new Client({ name: "test", version: "1" }).connect(t)).rejects.toBeInstanceOf(UnauthorizedError);
    expect((await answer(app, { email: noa.email, password: PASS_2, level: "view", action: "approve" })).status).toBe(401);
    expect((await answer(app, { email: "nobody@example.com", password: noa.password, level: "view", action: "approve" })).status).toBe(401);
    const no = await answer(app, { action: "deny" });
    expect(new URL(no.headers.get("location")!).searchParams.get("error")).toBe("access_denied");
  });

  it("takes an approval only from its own page, and slows down password guessing on it", async () => {
    const app = new AppClient();
    const t = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { authProvider: app });
    await expect(new Client({ name: "test", version: "1" }).connect(t)).rejects.toBeInstanceOf(UnauthorizedError);
    const open = async () => /name="pending" value="([^"]+)"/.exec(await (await fetch(app.authUrl!)).text())![1];
    // The address a guesser comes from (this app believes the proxy on this machine).
    const send = (form: Record<string, string>, headers: Record<string, string> = {}) =>
      fetch(`${base}/oauth/approve`, { method: "POST", redirect: "manual", headers: { "x-forwarded-for": "198.51.100.9", ...headers }, body: new URLSearchParams(form) });
    const other = await send({ pending: await open(), ...noa, level: "edit", action: "approve" }, { "sec-fetch-site": "cross-site" });
    expect([other.status, other.headers.get("location")]).toEqual([403, null]);
    for (let round = 0; round < 5; round++) {
      const pending = await open();
      for (let i = 0; i < 4; i++) expect((await send({ pending, email: noa.email, password: `wrong guess ${round}${i}`, level: "view", action: "approve" })).status).toBe(401);
    }
    // From here even the right password is refused for that address, while others still sign in.
    expect((await send({ pending: await open(), ...noa, level: "view", action: "approve" })).status).toBe(401);
    const gal = await person("gal", ["read"]);
    expect((await answer(app, { ...gal, level: "view", action: "approve" })).status).toBe(302);
    store.revokeKey("gal");
    accounts.remove("root", "gal");
  });

  it("signs in view-only from the person's account: read tools only, listed in their settings", async () => {
    const app = new AppClient();
    await signIn(app, "view");
    const client = await connect(app);
    const names = (await client.listTools()).tools.map((x) => x.name);
    expect(names).toContain("get_dashboard");
    expect(names).not.toContain("edit_transaction");
    expect((await client.listTools()).tools.find((x) => x.name === "get_dashboard")!.annotations?.readOnlyHint).toBe(true);
    const own = store.ownKeys("noa");
    expect(own.map((k) => [k.name, k.scopes, k.source])).toEqual([["Test AI", ["read"], "oauth"]]);
    await client.close();
  });

  it("refreshes an expired token, and stops at once when the connection is removed", async () => {
    const app = new AppClient();
    await signIn(app, "edit");
    // A second app is a second connection; each has its own line in the person's settings.
    const mine = store.ownKeys("noa");
    expect(mine.map((k) => k.scopes)).toEqual([["read"], ["read", "import", "categorize"]]);
    const name = mine[1].name;
    store.db.prepare("UPDATE oauth_tokens SET expires_at = 0 WHERE kind = 'access'").run();
    const before = app.saved!.access_token;
    const client = await connect(app);
    expect((await client.listTools()).tools.map((x) => x.name)).toContain("edit_transaction");
    expect(app.saved!.access_token).not.toBe(before); // refreshed
    await client.close();
    store.revokeKey(name, "noa");
    const res = await fetch(`${base}/mcp`, { method: "POST", headers: { authorization: `Bearer ${app.saved!.access_token}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    expect(res.status).toBe(401);
    const refresh = await fetch(`${base}/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: app.saved!.refresh_token!, client_id: (app.info as { client_id: string }).client_id }) });
    expect(refresh.status).toBe(400);
  });

  it("follows the person's own key: lowered, the connection loses it; removed, it stops", async () => {
    const app = new AppClient();
    await signIn(app, "edit");
    const call = async () => {
      const r = await fetch(`${base}/mcp`, { method: "POST", headers: { authorization: `Bearer ${app.saved!.access_token}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
      return r.status === 200 ? ((await r.json()) as { result: { tools: Array<{ name: string }> } }).result.tools.map((x) => x.name) : r.status;
    };
    expect(await call()).toContain("edit_transaction");
    store.db.prepare("UPDATE api_keys SET scopes = 'read' WHERE name = 'noa'").run();
    const lowered = await call();
    expect(lowered).toContain("get_dashboard");
    expect(lowered).not.toContain("edit_transaction");
    store.revokeKey("noa", "admin");
    expect(await call()).toBe(401);
  });

  it("a removed connection stays removed when a later one gets its name", async () => {
    const lee = await person("lee", ["read"]);
    const first = new AppClient();
    await signIn(first, "view", lee);
    const name = store.ownKeys("lee")[0].name;
    store.revokeKey(name, "lee");
    const second = new AppClient();
    await signIn(second, "view", lee);
    expect(store.ownKeys("lee").map((k) => k.name)).toEqual([name]); // the same name, a new key
    const res = await fetch(`${base}/api/whoami`, { headers: { authorization: `Bearer ${first.saved!.access_token}` } });
    expect(res.status).toBe(401);
    const refresh = await fetch(`${base}/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: first.saved!.refresh_token!, client_id: (first.info as { client_id: string }).client_id }) });
    expect(refresh.status).toBe(400);
    expect((await fetch(`${base}/api/whoami`, { headers: { authorization: `Bearer ${second.saved!.access_token}` } })).status).toBe(200);
  });

  it("revoking an app's token ends the whole connection at once, its short token too", async () => {
    const app = new AppClient();
    await signIn(app, "view", await person("ron", ["read"]));
    const access = app.saved!.access_token;
    const who = () => fetch(`${base}/api/whoami`, { headers: { authorization: `Bearer ${access}` } }).then((r) => r.status);
    expect(await who()).toBe(200);
    const r = await fetch(`${base}/revoke`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: app.saved!.refresh_token!, client_id: (app.info as { client_id: string }).client_id }) });
    expect(r.status).toBe(200);
    expect(await who()).toBe(401);
  });

  it("a spent refresh token used again ends the connection, the new tokens included", async () => {
    const app = new AppClient();
    await signIn(app, "view", await person("tal", ["read"]));
    const client_id = (app.info as { client_id: string }).client_id;
    const old = app.saved!.refresh_token!;
    const refresh = (t: string) => fetch(`${base}/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: t, client_id }) });
    const first = await refresh(old);
    expect(first.status).toBe(200);
    const fresh = (await first.json()) as { access_token: string; refresh_token: string };
    expect((await refresh(old)).status).toBe(400); // someone replays the old one
    expect((await fetch(`${base}/api/whoami`, { headers: { authorization: `Bearer ${fresh.access_token}` } })).status).toBe(401);
    expect((await refresh(fresh.refresh_token)).status).toBe(400);
  });

  it("forgets app registrations nothing uses", async () => {
    const reg = await fetch(`${base}/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "left", redirect_uris: ["https://left.example/cb"], token_endpoint_auth_method: "none" }) });
    const { client_id } = (await reg.json()) as { client_id: string };
    store.db.prepare("UPDATE oauth_clients SET created_at = created_at - 2 * 86400 WHERE client_id = ?").run(client_id);
    await fetch(`${base}/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "next", redirect_uris: ["https://next.example/cb"], token_endpoint_auth_method: "none" }) }); // the next registration tidies up
    expect(store.db.prepare("SELECT 1 FROM oauth_clients WHERE client_id = ?").get(client_id)).toBeUndefined();
  });

  it("refuses an app that wants its codes sent over plain http to another machine", async () => {
    const r = await fetch(`${base}/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "x", redirect_uris: ["http://evil.example/cb"], token_endpoint_auth_method: "none" }) });
    expect(r.status).toBe(400);
    const ok = await fetch(`${base}/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "x", redirect_uris: ["http://127.0.0.1:9999/cb"], token_endpoint_auth_method: "none" }) });
    expect(ok.status).toBe(201);
  });

  it("replaces the earlier connection when the same app is approved again", async () => {
    const dana = await person("dana", ["read", "categorize"]);
    const app = new AppClient();
    await signIn(app, "view", dana);
    app.saved = undefined;
    await signIn(app, "edit", dana);
    expect(store.ownKeys("dana").map((k) => k.scopes)).toEqual([["read", "categorize"]]);
  });

  it("leaves key sign-in as it was", async () => {
    const reader = store.createKey("reader2", { scopes: ["read"] });
    const r = await fetch(`${base}/api/whoami`, { headers: { authorization: `Bearer ${reader}` } });
    expect(await r.json()).toMatchObject({ name: "reader2" });
  });
});
