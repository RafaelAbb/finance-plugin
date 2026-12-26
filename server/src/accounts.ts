import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { getMigrations } from "better-auth/db/migration";
import { toNodeHandler } from "better-auth/node";
import express, { type RequestHandler } from "express";
import type { Store } from "./store/db.js";

/**
 * People's accounts: each person signs in to the site with an email and a password. Agents never do;
 * they connect with a connection key or through the OAuth approval page (approved from a signed-in
 * account).
 *
 * Built on Better Auth (MIT), in its own SQLite file in the data folder (accounts.db), one for the whole
 * server. An account belongs to one space and stands for one person there: `space` is "root" or a space
 * id, and `principal` names that person's entry in the space's keys table, which keeps deciding what
 * they may do. Removing the person there stops the account at once.
 *
 * Nobody can sign up on their own. An account is made only by this server, for:
 * - a person who signs in once with their personal key (an existing person, or the owner's first-start
 *   setup code) and picks an email and password;
 * - an invitation to join a space (made by that space's admin);
 * - an invitation to a new space (made by the server's owner).
 *
 * Passwords are reset without email: an admin makes a one-time link for a person in their space, and a
 * locked-out admin resets from the machine (the CLI, or two settings read once at start).
 */

export interface AccountUser {
  id: string;
  email: string;
  name: string;
  space: string;
  principal: string;
}

const allowSignup = new AsyncLocalStorage<{ space: string; principal: string }>();
const capturedReset = new AsyncLocalStorage<{ url: string | null }>();

export const MIN_PASSWORD = 10;
/** The largest request the accounts' own routes read (an email, a password, a name). */
const MAX_ACCOUNT_BODY = "16kb";

/** Why an email and password can't make an account, or null. */
export function accountProblem(email: string, password: string): string | null {
  if (!/^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(email.trim())) return "This email address doesn't look right.";
  if (password.length < MIN_PASSWORD) return `The password needs at least ${MIN_PASSWORD} characters.`;
  return null;
}
const IP_HEADER = "x-finance-client-ip";

/** The secret that signs sessions: from BETTER_AUTH_SECRET, else made once and kept in the root store. */
function authSecret(root: Store): string {
  const env = process.env.BETTER_AUTH_SECRET?.trim();
  if (env && env.length >= 32) return env;
  let s = root.getMeta("accounts_secret");
  if (!s) {
    s = randomBytes(32).toString("base64url");
    root.setMeta("accounts_secret", s);
  }
  return s;
}

export class Accounts {
  readonly db: DatabaseSync;
  // Built from options assembled at run time, so its precise type isn't useful here.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private readonly auth: any;
  private readonly options: Record<string, unknown>;
  readonly handler: RequestHandler;
  private ready: Promise<void>;

  /**
   * `publicUrl`: the server's https address, when it has one. Without it (a server on a home network
   * or a laptop) a sign-in is trusted from the address the page itself was opened at.
   */
  constructor(o: { dataDir: string; root: Store; publicUrl: URL | null; port?: number; rateLimit?: boolean }) {
    mkdirSync(o.dataDir, { recursive: true });
    this.db = new DatabaseSync(join(o.dataDir, "accounts.db"));
    this.db.exec("PRAGMA journal_mode = WAL;");
    const baseURL = o.publicUrl ? o.publicUrl.origin : `http://localhost:${o.port ?? 8080}`;
    const secure = baseURL.startsWith("https://");
    const pub = o.publicUrl?.origin ?? null;
    this.options = {
      appName: "Household finance",
      database: this.db,
      secret: authSecret(o.root),
      baseURL,
      basePath: "/api/auth",
      // The page's own address (as the browser sent it) is the one trusted, plus the public address.
      trustedOrigins: async (request?: Request) => {
        const host = request?.headers.get("host");
        const proto = (request?.headers.get("x-forwarded-proto") ?? (secure ? "https" : "http")).split(",")[0].trim();
        return [pub, host ? `${proto}://${host}` : null];
      },
      emailAndPassword: {
        enabled: true,
        minPasswordLength: MIN_PASSWORD,
        maxPasswordLength: 200,
        autoSignIn: true,
        revokeSessionsOnPasswordReset: true,
        resetPasswordTokenExpiresIn: 24 * 3600,
        // No email is sent: the link goes to the admin who asked for it (resetLink below).
        sendResetPassword: async ({ url }: { url: string }) => {
          const c = capturedReset.getStore();
          if (c) c.url = url;
        },
      },
      user: {
        additionalFields: {
          space: { type: "string", required: false, input: false },
          principal: { type: "string", required: false, input: false },
        },
      },
      session: { expiresIn: 30 * 24 * 3600, updateAge: 24 * 3600 },
      advanced: { cookiePrefix: "finance", useSecureCookies: secure, ipAddress: { ipAddressHeaders: [IP_HEADER] } },
      // Its own stricter limits apply to sign-in and reset (a few tries per IP each few seconds).
      rateLimit: { enabled: o.rateLimit ?? true, window: 60, max: 30 },
      telemetry: { enabled: false },
      // Its own lines can carry an email address; only errors are logged, without request details.
      logger: { level: "error" },
      databaseHooks: {
        user: {
          create: {
            before: async (u: Record<string, unknown>) => {
              const a = allowSignup.getStore();
              if (!a) throw new APIError("FORBIDDEN", { message: "Accounts are made by invitation only." });
              return { data: { ...u, space: a.space, principal: a.principal } };
            },
          },
        },
      },
    };
    this.auth = betterAuth(this.options as never);
    // The client's address, as Express worked it out from the one proxy it trusts, in a header of our
    // own (any copy sent by the client is replaced), so the library's limits count per real client.
    const node = toNodeHandler(this.auth);
    const json = express.json({ limit: MAX_ACCOUNT_BODY });
    this.handler = ((req, res, next) => {
      // Nobody signs up here, so the route isn't there either: its answer would tell which emails exist.
      if (/^\/api\/auth\/+sign-up(\/|$)/i.test(req.path)) return void res.status(403).json({ message: "Accounts are made by invitation only." });
      // The library would read a body of any size or kind into memory; it gets a small JSON one, read here.
      if (req.is("json") === false) return void res.status(415).set("connection", "close").json({ message: "Send JSON." });
      json(req, res, (err?: unknown) => {
        if (err) return next(err);
        req.headers[IP_HEADER] = req.ip ?? "";
        void node(req, res);
      });
    }) as RequestHandler;
    const options = this.options;
    this.ready = (async () => {
      const m = await getMigrations(options as never);
      await m.runMigrations();
    })();
  }

  /** Waits until the account tables exist (made or brought up to date at start). */
  async init() {
    await this.ready;
  }

  private row(sql: string, ...args: Array<string | number | null>) {
    return this.db.prepare(sql).get(...args) as Record<string, unknown> | undefined;
  }
  private toUser(r: Record<string, unknown> | undefined): AccountUser | null {
    if (!r || typeof r.space !== "string" || typeof r.principal !== "string") return null;
    return { id: String(r.id), email: String(r.email), name: String(r.name ?? ""), space: r.space, principal: r.principal };
  }

  /** The signed-in account behind a request's cookie, or null. */
  async sessionOf(headers: Record<string, string | string[] | undefined> | Headers): Promise<AccountUser | null> {
    await this.ready;
    const h = headers instanceof Headers ? headers : new Headers(Object.entries(headers).flatMap(([k, v]) => (v == null ? [] : Array.isArray(v) ? v.map((x) => [k, x] as [string, string]) : [[k, v] as [string, string]])));
    if (!/finance[.-]session_token|__Secure-finance/.test(h.get("cookie") ?? "")) return null;
    try {
      const s = await this.auth.api.getSession({ headers: h });
      return s ? this.toUser(s.user as unknown as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }

  /** The account of a person in a space, if they made one. */
  forPrincipal(space: string, principal: string): AccountUser | null {
    return this.toUser(this.row('SELECT * FROM "user" WHERE space = ? AND principal = ?', space, principal));
  }
  /** The email of every account in a space, by person. */
  emailsIn(space: string): Map<string, string> {
    const rows = this.db.prepare('SELECT principal, email FROM "user" WHERE space = ?').all(space) as Array<{ principal: string; email: string }>;
    return new Map(rows.map((r) => [r.principal, r.email]));
  }
  byEmail(email: string): AccountUser | null {
    return this.toUser(this.row('SELECT * FROM "user" WHERE email = ?', email.trim().toLowerCase()));
  }

  /**
   * Makes the account of a person in a space and signs them in: the answer's Set-Cookie headers are
   * the new session. Refused when that person already has one, or the email is taken.
   */
  async create(o: { email: string; password: string; name: string; space: string; principal: string }): Promise<{ user: AccountUser; setCookie: string[] }> {
    await this.ready;
    const email = o.email.trim().toLowerCase();
    const problem = accountProblem(email, o.password);
    if (problem) throw new Error(problem);
    if (this.forPrincipal(o.space, o.principal)) throw new Error("This person already has an account. Sign in with its email and password.");
    if (this.byEmail(email)) throw new Error("An account with this email exists on this server already.");
    const res = await allowSignup.run({ space: o.space, principal: o.principal }, () =>
      this.auth.api.signUpEmail({ body: { email, password: o.password, name: o.name.trim().slice(0, 60) || o.principal }, asResponse: true }),
    );
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { message?: string };
      throw new Error(body.message || "The account could not be made.");
    }
    const user = this.forPrincipal(o.space, o.principal);
    if (!user) throw new Error("The account could not be made.");
    return { user, setCookie: res.headers.getSetCookie() };
  }

  /** Signs in with email and password (for the OAuth approval page, which has no script). */
  async signIn(email: string, password: string): Promise<{ user: AccountUser; setCookie: string[] } | null> {
    await this.ready;
    try {
      const res = await this.auth.api.signInEmail({ body: { email: email.trim().toLowerCase(), password }, asResponse: true });
      if (!res.ok) return null;
      const user = this.byEmail(email);
      return user ? { user, setCookie: res.headers.getSetCookie() } : null;
    } catch {
      return null;
    }
  }

  /** A one-time link (valid a day) to pick a new password, for an admin to give the person. */
  async resetLink(space: string, principal: string, origin: string): Promise<string | null> {
    await this.ready;
    const u = this.forPrincipal(space, principal);
    if (!u) return null;
    const box = { url: null as string | null };
    await capturedReset.run(box, () => this.auth.api.requestPasswordReset({ body: { email: u.email, redirectTo: `${origin}/reset` } }));
    // The library's link goes through its own address first; the page takes the token directly.
    const m = box.url ? /\/reset-password\/([^/?#]+)/.exec(box.url) : null;
    return m ? `${origin}/reset?token=${encodeURIComponent(decodeURIComponent(m[1]))}` : null;
  }

  /** Sets a new password from the machine (CLI or start settings) and ends that account's sessions. */
  async setPassword(email: string, password: string): Promise<boolean> {
    await this.ready;
    if (password.length < MIN_PASSWORD) throw new Error(`The password needs at least ${MIN_PASSWORD} characters.`);
    const u = this.byEmail(email);
    if (!u) return false;
    const ctx = await this.auth.$context;
    const hashed = await ctx.password.hash(password);
    await ctx.internalAdapter.updatePassword(u.id, hashed);
    await ctx.internalAdapter.deleteUserSessions(u.id);
    return true;
  }

  /** Removes the account of a person who was removed from their space (or every account of a removed space). */
  remove(space: string, principal?: string) {
    const ids = (principal
      ? this.db.prepare('SELECT id FROM "user" WHERE space = ? AND principal = ?').all(space, principal)
      : this.db.prepare('SELECT id FROM "user" WHERE space = ?').all(space)) as Array<{ id: string }>;
    for (const { id } of ids) {
      this.db.prepare('DELETE FROM "session" WHERE userId = ?').run(id);
      this.db.prepare('DELETE FROM "account" WHERE userId = ?').run(id);
      this.db.prepare('DELETE FROM "user" WHERE id = ?').run(id);
    }
    return ids.length;
  }

  count(): number {
    return Number((this.row('SELECT count(*) AS n FROM "user"')?.n as number) ?? 0);
  }

  close() {
    this.db.close();
  }
}
