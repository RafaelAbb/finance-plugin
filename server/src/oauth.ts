import { createHash, randomBytes } from "node:crypto";
import express, { type Request, type Response, type RequestHandler } from "express";
import { mcpAuthRouter } from "@modelcontextprotocol/sdk/server/auth/router.js";
import type { OAuthServerProvider, AuthorizationParams } from "@modelcontextprotocol/sdk/server/auth/provider.js";
import type { OAuthRegisteredClientsStore } from "@modelcontextprotocol/sdk/server/auth/clients.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type { OAuthClientInformationFull, OAuthTokens, OAuthTokenRevocationRequest } from "@modelcontextprotocol/sdk/shared/auth.js";
import { InvalidClientMetadataError, InvalidGrantError, InvalidTokenError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import { FailedAuthLimiter } from "./limiter.js";
import { inSpace } from "./log.js";
import type { Accounts, AccountUser } from "./accounts.js";
import type { Principal, Scope, Store } from "./store/db.js";

/**
 * Sign-in for AI apps that connect with OAuth instead of a key in a header (OAuth 2.1, authorization
 * code with PKCE, dynamic client registration), built on the MCP SDK's authorization server
 * (mcpAuthRouter): the SDK serves the metadata, registration, token and revocation endpoints and checks
 * PKCE; this file stores clients, codes and tokens and shows the approval page.
 *
 * The person approves while signed in to their account (or signs in on the approval page itself) and
 * chooses view only, the default, or view and edit. That makes a connection key owned by them (shown in
 * their settings, removable there),
 * never with more than their own key may do and never admin. Every token points at that connection key,
 * so removing it, removing their own key, moving it to connections or lowering its permission stops the
 * connection on the next request.
 */

const ACCESS_TTL = 3600; // seconds
const REFRESH_TTL = 90 * 24 * 3600;
const CODE_TTL = 300;
const PENDING_TTL = 600;
export const OAUTH_SCOPES: Scope[] = ["read", "import", "reports", "categorize", "investments"];
const EDIT_SCOPES: Scope[] = ["read", "import", "reports", "categorize", "investments"];

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const token = (prefix: string) => `${prefix}${randomBytes(32).toString("base64url")}`;
const nowS = () => Math.floor(Date.now() / 1000);
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export interface OAuthSetup {
  router: RequestHandler;
  /** The connection and its space for an OAuth access token, or null. Throws InvalidTokenError when expired. */
  verify(token: string): { principal: Principal; space: string } | null;
  /** For the WWW-Authenticate header on a 401. */
  resourceMetadataUrl: string;
  /** The space an access token was approved in (whether or not it still works), or null. */
  spaceOf(token: string): string | null;
}

/** Which space a key belongs to, and each space's store (one space: the server's only store). */
export interface KeySpaces {
  byKey(key: string): { space: string; store: Store } | null;
  store(space: string): Store | null;
}
export const singleSpace = (store: Store): KeySpaces => ({
  byKey: (k) => (store.authorize(k) ? { space: "root", store } : null),
  store: (s) => (s === "root" ? store : null),
});

/** `home` keeps the sign-in records (clients, codes, tokens); the keys stay in each space's own store. */
export function setupOAuth(home: Store, spaces: KeySpaces, publicUrl: URL, log: (s: string) => void, accounts: Accounts | null = null): OAuthSetup {
  const db = home.db;
  db.exec(`
    CREATE TABLE IF NOT EXISTS oauth_clients (client_id TEXT PRIMARY KEY, info TEXT NOT NULL, created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS oauth_pending (id TEXT PRIMARY KEY, client_id TEXT NOT NULL, params TEXT NOT NULL, tries INTEGER NOT NULL DEFAULT 0, expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS oauth_codes (code_hash TEXT PRIMARY KEY, client_id TEXT NOT NULL, key_name TEXT NOT NULL, challenge TEXT NOT NULL, redirect_uri TEXT NOT NULL, resource TEXT, scopes TEXT NOT NULL, expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS oauth_tokens (token_hash TEXT PRIMARY KEY, kind TEXT NOT NULL, client_id TEXT NOT NULL, key_name TEXT NOT NULL, scopes TEXT NOT NULL, resource TEXT, expires_at INTEGER NOT NULL, revoked_at INTEGER, created_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS oauth_tokens_key ON oauth_tokens(key_name);
  `);
  // The space a code or token belongs to (records made before spaces belong to the first one).
  // The space a code or token belongs to (records made before spaces belong to the first one), and the
  // id of the connection key it was approved with (so a later key given the same name is not it).
  for (const t of ["oauth_codes", "oauth_tokens"]) {
    const cols = new Set((db.prepare(`PRAGMA table_info(${t})`).all() as Array<{ name: string }>).map((c) => c.name));
    if (!cols.has("space")) db.exec(`ALTER TABLE ${t} ADD COLUMN space TEXT NOT NULL DEFAULT 'root'`);
    if (!cols.has("key_id")) db.exec(`ALTER TABLE ${t} ADD COLUMN key_id INTEGER`);
  }
  // Every token pair from one approval shares a grant: revoking one, or reusing a spent refresh token,
  // ends them all. (Pairs issued before this have none; they are matched by app, space and key.)
  if (!new Set((db.prepare("PRAGMA table_info(oauth_tokens)").all() as Array<{ name: string }>).map((c) => c.name)).has("grant_id")) {
    db.exec("ALTER TABLE oauth_tokens ADD COLUMN grant_id TEXT");
  }
  const endGrant = (r: { grant_id: string | null; client_id: string; space: string; key_name: string }) => {
    if (r.grant_id) db.prepare("UPDATE oauth_tokens SET revoked_at = ? WHERE grant_id = ? AND revoked_at IS NULL").run(nowS(), r.grant_id);
    else db.prepare("UPDATE oauth_tokens SET revoked_at = ? WHERE grant_id IS NULL AND client_id = ? AND space = ? AND key_name = ? AND revoked_at IS NULL").run(nowS(), r.client_id, r.space, r.key_name);
  };
  const keyOf = (space: string, name: string, id: number | null) => spaces.store(space)?.principalByName(name, id) ?? null;
  const sweep = () => {
    const t = nowS();
    db.prepare("DELETE FROM oauth_pending WHERE expires_at < ?").run(t);
    db.prepare("DELETE FROM oauth_codes WHERE expires_at < ?").run(t);
    db.prepare("DELETE FROM oauth_tokens WHERE expires_at < ?").run(t - 7 * 24 * 3600);
    // App registrations nothing uses any more: never approved within a day, or all their tokens gone.
    db.prepare(
      "DELETE FROM oauth_clients WHERE created_at < ? AND client_id NOT IN (SELECT client_id FROM oauth_tokens UNION SELECT client_id FROM oauth_codes UNION SELECT client_id FROM oauth_pending)",
    ).run(t - 24 * 3600);
  };
  const mcpUrl = new URL("/mcp", publicUrl);

  const clientsStore: OAuthRegisteredClientsStore = {
    getClient(id) {
      const r = db.prepare("SELECT info FROM oauth_clients WHERE client_id = ?").get(id) as { info: string } | undefined;
      return r ? (JSON.parse(r.info) as OAuthClientInformationFull) : undefined;
    },
    registerClient(c) {
      sweep();
      // Codes go back over https only, but for an app on the person's own machine (localhost).
      for (const u of c.redirect_uris ?? []) {
        const url = new URL(String(u));
        const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
        if (url.protocol === "http:" && !local) throw new InvalidClientMetadataError("redirect_uris must use https (http only for localhost)");
      }
      const full = { ...c, client_id: `client_${randomBytes(16).toString("hex")}`, client_id_issued_at: nowS() } as OAuthClientInformationFull;
      db.prepare("INSERT INTO oauth_clients (client_id, info, created_at) VALUES (?, ?, ?)").run(full.client_id, JSON.stringify(full), nowS());
      log(`oauth: client registered (${String(c.client_name ?? "unnamed").slice(0, 60)})`);
      return full;
    },
  };

  const issue = (clientId: string, space: string, keyName: string, keyId: number | null, scopes: string[], resource: string | null, grant: string): OAuthTokens => {
    const access = token("fot_"), refresh = token("for_");
    const ins = db.prepare("INSERT INTO oauth_tokens (token_hash, kind, client_id, space, key_name, key_id, scopes, resource, expires_at, created_at, grant_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
    ins.run(sha(access), "access", clientId, space, keyName, keyId, scopes.join(" "), resource, nowS() + ACCESS_TTL, nowS(), grant);
    ins.run(sha(refresh), "refresh", clientId, space, keyName, keyId, scopes.join(" "), resource, nowS() + REFRESH_TTL, nowS(), grant);
    return { access_token: access, token_type: "bearer", expires_in: ACCESS_TTL, refresh_token: refresh, scope: scopes.join(" ") };
  };
  const sameResource = (a: string | null, b: URL | undefined) => !a || !b || a.replace(/\/$/, "") === b.href.replace(/\/$/, "");

  const provider: OAuthServerProvider = {
    clientsStore,
    async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response) {
      sweep();
      const id = randomBytes(24).toString("base64url");
      db.prepare("INSERT INTO oauth_pending (id, client_id, params, expires_at) VALUES (?, ?, ?, ?)").run(
        id,
        client.client_id,
        JSON.stringify({ ...params, resource: params.resource?.href ?? null }),
        nowS() + PENDING_TTL,
      );
      const user = accounts ? await accounts.sessionOf(res.req.headers) : null;
      sendPage(res, client, id, params.redirectUri, "", user);
    },
    async challengeForAuthorizationCode(client, code) {
      const r = db.prepare("SELECT client_id, challenge, expires_at FROM oauth_codes WHERE code_hash = ?").get(sha(code)) as
        | { client_id: string; challenge: string; expires_at: number }
        | undefined;
      if (!r || r.client_id !== client.client_id || r.expires_at < nowS()) throw new InvalidGrantError("Invalid or expired authorization code");
      return r.challenge;
    },
    async exchangeAuthorizationCode(client, code, _verifier, redirectUri, resource) {
      const r = db.prepare("SELECT * FROM oauth_codes WHERE code_hash = ?").get(sha(code)) as
        | { client_id: string; space: string; key_name: string; key_id: number | null; redirect_uri: string; resource: string | null; scopes: string; expires_at: number }
        | undefined;
      // A code works once.
      db.prepare("DELETE FROM oauth_codes WHERE code_hash = ?").run(sha(code));
      if (!r || r.client_id !== client.client_id || r.expires_at < nowS()) throw new InvalidGrantError("Invalid or expired authorization code");
      if (redirectUri && redirectUri !== r.redirect_uri) throw new InvalidGrantError("redirect_uri does not match");
      if (!sameResource(r.resource, resource)) throw new InvalidGrantError("resource does not match");
      if (!keyOf(r.space, r.key_name, r.key_id)) throw new InvalidGrantError("The access was removed");
      return issue(client.client_id, r.space, r.key_name, r.key_id, r.scopes.split(" "), r.resource, randomBytes(16).toString("hex"));
    },
    async exchangeRefreshToken(client, refreshToken, _scopes, resource) {
      const r = db.prepare("SELECT * FROM oauth_tokens WHERE token_hash = ? AND kind = 'refresh'").get(sha(refreshToken)) as
        | { client_id: string; space: string; key_name: string; key_id: number | null; scopes: string; resource: string | null; expires_at: number; revoked_at: number | null; grant_id: string | null }
        | undefined;
      // A refresh token used a second time was copied: the whole connection ends, the real app included.
      if (r && r.revoked_at && r.client_id === client.client_id) {
        endGrant(r);
        log("oauth: a used refresh token came back; that app's connection was ended");
      }
      if (!r || r.revoked_at || r.client_id !== client.client_id || r.expires_at < nowS()) throw new InvalidGrantError("Invalid or expired refresh token");
      if (!sameResource(r.resource, resource)) throw new InvalidGrantError("resource does not match");
      if (!keyOf(r.space, r.key_name, r.key_id)) throw new InvalidGrantError("The access was removed");
      // Each refresh token works once; the new pair replaces it.
      db.prepare("UPDATE oauth_tokens SET revoked_at = ? WHERE token_hash = ?").run(nowS(), sha(refreshToken));
      return issue(client.client_id, r.space, r.key_name, r.key_id, r.scopes.split(" "), r.resource, r.grant_id ?? randomBytes(16).toString("hex"));
    },
    async verifyAccessToken(t: string): Promise<AuthInfo> {
      const p = verify(t);
      if (!p) throw new InvalidTokenError("Invalid token");
      return { token: t, clientId: "", scopes: p.principal.scopes };
    },
    async revokeToken(client: OAuthClientInformationFull, req: OAuthTokenRevocationRequest) {
      // Revoking either token of a connection ends the whole connection, its short token included.
      const r = db.prepare("SELECT grant_id, client_id, space, key_name FROM oauth_tokens WHERE token_hash = ? AND client_id = ?").get(sha(req.token), client.client_id) as
        | { grant_id: string | null; client_id: string; space: string; key_name: string }
        | undefined;
      if (r) endGrant(r);
    },
  };

  function verify(t: string): { principal: Principal; space: string } | null {
    if (!t.startsWith("fot_") || t.length > 200) return null;
    const r = db.prepare("SELECT space, key_name, key_id, scopes, expires_at, revoked_at FROM oauth_tokens WHERE token_hash = ? AND kind = 'access'").get(sha(t)) as
      | { space: string; key_name: string; key_id: number | null; scopes: string; expires_at: number; revoked_at: number | null }
      | undefined;
    if (!r || r.revoked_at) return null;
    if (r.expires_at < nowS()) throw new InvalidTokenError("Token expired");
    // The connection key decides what may be done now: removed or lowered, the token follows at once.
    const key = keyOf(r.space, r.key_name, r.key_id);
    if (!key) return null;
    const granted = new Set(r.scopes.split(" "));
    const scopes = key.scopes.filter((s) => granted.has(s) && s !== "admin");
    return scopes.length ? { principal: { ...key, scopes }, space: r.space } : null;
  }

  // ----- the approval page -----
  function sendPage(res: Response, client: OAuthClientInformationFull, id: string, redirectUri: string, error: string, user: AccountUser | null) {
    const app = esc(String(client.client_name ?? "AI app").slice(0, 60));
    const to = esc(new URL(redirectUri).host);
    const origin = new URL(redirectUri).origin;
    res.set({
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; form-action 'self' ${origin}; frame-ancestors 'none'; base-uri 'none'`,
    });
    res.send(`<!doctype html><html lang="he" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>חיבור לכספים</title>
<style>body{font-family:system-ui,-apple-system,sans-serif;background:#eef2f8;color:#1b2333;margin:0;display:grid;place-items:center;min-height:100vh}main{background:#fff;border-radius:20px;padding:24px;max-width:380px;width:calc(100% - 32px);box-shadow:0 8px 30px #0001}h1{font-size:20px;margin:0 0 8px}p{line-height:1.5;margin:8px 0}.mut{color:#5b6475;font-size:14px}label{display:block;margin:12px 0 4px;font-weight:600}input[type=password],input[type=email]{width:100%;box-sizing:border-box;padding:12px;border:1px solid #c9d1de;border-radius:12px;font-size:16px;direction:ltr}fieldset{border:0;padding:0;margin:12px 0}fieldset label{font-weight:400;display:flex;gap:8px;align-items:center}button{width:100%;padding:13px;border-radius:12px;border:0;font-size:16px;margin-top:10px}.go{background:#2f5bea;color:#fff}.no{background:#eef0f4;color:#1b2333}.err{color:#b42318}</style></head><body><main>
<h1>חיבור ${app} לכספים</h1>
<p>${app} מבקש גישה לנתוני הכספים בשרת הזה. אחרי האישור תחזור אל <b dir="ltr">${to}</b>.</p>
<form method="post" action="/oauth/approve" autocomplete="off">
<input type="hidden" name="pending" value="${esc(id)}">
${user ? `<p>מחובר בתור <b dir="ltr">${esc(user.email)}</b>.</p>` : `<label for="e">המייל שלך</label><input id="e" name="email" type="email" required autocomplete="username"><label for="k">הסיסמה</label><input id="k" name="password" type="password" required autocomplete="current-password">`}
<p class="mut">החיבור לא יקבל יותר ממה שמותר לך, לא יוכל לנהל אנשים או מפתחות, ואפשר להסיר אותו בכל רגע בהגדרות של האתר.</p>
<fieldset><label><input type="radio" name="level" value="view" checked> צפייה בלבד</label><label><input type="radio" name="level" value="edit"> צפייה ועריכה</label></fieldset>
${error ? `<p class="err" role="alert">${esc(error)}</p>` : ""}
<button class="go" name="action" value="approve">אישור</button><button class="no" name="action" value="deny" formnovalidate>ביטול</button>
</form></main></body></html>`);
  }

  const approve = express.Router();
  // The accounts library limits sign-ins on its own route only; this page signs in through the server.
  const guesses = new FailedAuthLimiter();
  approve.post("/oauth/approve", express.urlencoded({ extended: false, limit: "4kb" }), async (req: Request, res: Response) => {
    // Only the approval page itself may send this, never another site through the person's browser.
    if (["cross-site", "same-site"].includes(req.get("sec-fetch-site") ?? "")) {
      res.status(403).type("text/plain; charset=utf-8").send("הבקשה לא הגיעה מהדף הזה.");
      return;
    }
    sweep();
    const b = (req.body ?? {}) as Record<string, string>;
    const p = db.prepare("SELECT * FROM oauth_pending WHERE id = ?").get(String(b.pending ?? "")) as
      | { id: string; client_id: string; params: string; tries: number; expires_at: number }
      | undefined;
    if (!p || p.expires_at < nowS()) {
      res.status(400).type("text/plain; charset=utf-8").send("הבקשה פגה. חזרו לאפליקציה והתחילו את החיבור מחדש.");
      return;
    }
    const client = clientsStore.getClient(p.client_id) as OAuthClientInformationFull | undefined;
    const params = JSON.parse(p.params) as { state?: string; redirectUri: string; codeChallenge: string; resource: string | null };
    const back = (q: Record<string, string>) => {
      const u = new URL(params.redirectUri);
      for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v);
      if (params.state) u.searchParams.set("state", params.state);
      res.redirect(302, u.href);
    };
    if (!client) {
      res.status(400).type("text/plain; charset=utf-8").send("האפליקציה לא מוכרת.");
      return;
    }
    if (b.action === "deny") {
      db.prepare("DELETE FROM oauth_pending WHERE id = ?").run(p.id);
      back({ error: "access_denied", error_description: "The person declined" });
      return;
    }
    const fail = (msg: string) => {
      const tries = p.tries + 1;
      if (tries >= 5) {
        db.prepare("DELETE FROM oauth_pending WHERE id = ?").run(p.id);
        back({ error: "access_denied", error_description: "Too many wrong keys" });
        return;
      }
      db.prepare("UPDATE oauth_pending SET tries = ? WHERE id = ?").run(tries, p.id);
      res.status(401);
      sendPage(res, client, p.id, params.redirectUri, msg, null);
    };
    // The person signed in to their account, or signing in here.
    if (!accounts) return fail("החיבור באישור לא זמין בשרת הזה.");
    let user = await accounts.sessionOf(req.headers);
    if (!user) {
      const ip = req.ip ?? "unknown";
      if (guesses.blocked(ip)) return fail("יותר מדי ניסיונות. אפשר לנסות שוב בעוד כמה דקות.");
      const signed = await accounts.signIn(String(b.email ?? "").slice(0, 254), String(b.password ?? "").slice(0, 200));
      if (!signed) {
        guesses.fail(ip);
        return fail("המייל או הסיסמה לא נכונים.");
      }
      for (const c of signed.setCookie) res.append("set-cookie", c);
      user = signed.user;
    }
    const store = spaces.store(user.space);
    const at = store ? { space: user.space, store } : null;
    const who = store?.principalByName(user.principal);
    if (!at || !store || !who) return fail("החשבון הזה לא פעיל יותר בשרת.");
    if (who.owner || who.kind !== "person") return fail("רק אדם עם חשבון יכול לאשר חיבור.");
    const want = b.level === "edit" ? EDIT_SCOPES : (["read"] as Scope[]);
    const scopes = want.filter((s) => who.scopes.includes(s));
    if (!scopes.length) return fail("למפתח הזה אין הרשאה מתאימה.");
    // The space's own work: its log lines carry no names (see log.ts).
    const name = inSpace(at.space === "root" ? null : at.space, () => {
      // One connection per person and app: approving again replaces the earlier one.
      for (const k of store.listKeys().filter((x) => !x.revokedAt && x.owner === who.name && x.oauthClient === client.client_id)) store.revokeKey(k.name, who.name);
      const n = store.freeKeyName(String(client.client_name ?? "AI app"));
      store.createKey(n, { scopes, kind: "connection", owner: who.name, createdBy: who.name, source: "oauth", oauthClient: client.client_id });
      log(`oauth: ${who.name} approved "${n}" [${scopes.join(",")}]`);
      return n;
    });
    const code = token("foc_");
    db.prepare("INSERT INTO oauth_codes (code_hash, client_id, space, key_name, key_id, challenge, redirect_uri, resource, scopes, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
      sha(code), client.client_id, at.space, name, store.keyIdByName(name), params.codeChallenge, params.redirectUri, params.resource, scopes.join(" "), nowS() + CODE_TTL,
    );
    db.prepare("DELETE FROM oauth_pending WHERE id = ?").run(p.id);
    back({ code });
  });

  const sdk = mcpAuthRouter({
    provider,
    issuerUrl: new URL(publicUrl.origin),
    resourceServerUrl: mcpUrl,
    scopesSupported: OAUTH_SCOPES,
    resourceName: "Household finance",
    // Clients registered by an app stay valid while it is connected.
    clientRegistrationOptions: { clientSecretExpirySeconds: 0 },
  });
  const prm = {
    resource: mcpUrl.href,
    authorization_servers: [new URL(publicUrl.origin).href],
    scopes_supported: OAUTH_SCOPES,
    resource_name: "Household finance",
  };
  const router = express.Router();
  router.use(approve);
  router.use(sdk);
  // The same resource metadata at the root path too, for clients that look there first.
  router.get("/.well-known/oauth-protected-resource", (_req, res) => {
    res.set("cache-control", "max-age=3600").json(prm);
  });
  const spaceOf = (t: string) => {
    if (!t.startsWith("fot_") || t.length > 200) return null;
    const r = db.prepare("SELECT space FROM oauth_tokens WHERE token_hash = ? AND kind = 'access' AND revoked_at IS NULL").get(sha(t)) as { space: string } | undefined;
    return r?.space ?? null;
  };
  return { router, verify, spaceOf, resourceMetadataUrl: new URL("/.well-known/oauth-protected-resource/mcp", publicUrl.origin).href };
}
