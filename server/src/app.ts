import { createHash } from "node:crypto";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import express, { type NextFunction, type Request, type Response } from "express";
import { quietErrors } from "./http-errors.js";
import { HE_JS } from "./he.js";
import { FailedAuthLimiter } from "./limiter.js";
import { log } from "./log.js";
import type { TrustProxy } from "./config.js";
import { isIsoDate } from "./parse/dates.js";
import { getPlanJob, looksLikePlan, startPlanJob } from "./plan.js";
import { buildMcpServer } from "./mcp/tools.js";
import { MAX_UPLOAD_BYTES, type FinanceService } from "./service.js";
import { readFileSync } from "node:fs";
import { APP_HEAD, dashboardPage, MANIFEST } from "./dashboard-page.js";
import { KEYS_HTML, KEYS_JS } from "./keys-page.js";
import { SCOPE_INFO, SCOPES, parseScopes, type Principal, type Scope } from "./store/db.js";
import { setupOAuth, singleSpace, type OAuthSetup } from "./oauth.js";
import type { SpacesAdmin } from "./spaces.js";
import { UPLOAD_HTML, UPLOAD_JS } from "./upload-page.js";
import type { Accounts } from "./accounts.js";
import { JOIN_HTML, JOIN_JS, RESET_HTML, RESET_JS } from "./account-pages.js";

declare module "express-serve-static-core" {
  interface Request {
    who?: string;
    principal?: Principal;
    /** Signed in with an account (a cookie), not with a key. */
    viaSession?: boolean;
  }
}

/** The JSON-RPC method of a request, for the log: a method's own characters only, never free text. */
const methodName = (body: unknown) => {
  const m = (body as { method?: unknown } | undefined)?.method;
  return Array.isArray(body) ? "batch" : typeof m === "string" && /^[a-z/_]{1,40}$/i.test(m) ? m : "?";
};

function bearer(req: Request): string | undefined {
  const h = req.header("authorization");
  return h?.startsWith("Bearer ") ? h.slice(7).trim() : undefined;
}

export interface AppOptions {
  /** Accept the key as the last part of the MCP URL (/mcp/<key>) for clients without a header field. Off by default: URLs end up in logs. */
  allowKeyInUrl?: boolean;
  /** Which proxies may say who the caller is (X-Forwarded-For); see trustProxy in config.ts. */
  trustProxy?: TrustProxy;
  /** This server's public https address; with it, AI apps can also connect by signing in (OAuth). */
  publicUrl?: URL | null;
  /** On a server with spaces, sign-in is set up once for all of them; this app accepts tokens of `space` only. */
  sharedOAuth?: { verify: OAuthSetup["verify"]; resourceMetadataUrl: string; space: string } | null;
  /** The server's spaces, managed by the first space's admins (the server owner). */
  spaces?: SpacesAdmin | null;
  /** People's accounts (one set for the whole server). */
  accounts?: Accounts | null;
  /** Serve the accounts' own routes (/api/auth/...) here: when no front door does it. */
  mountAccounts?: boolean;
  /** The site's demo (invented data, no account): its page at /demo and its reads at /demo/api/... */
  demo?: { router: express.Router; enabled: () => boolean; setEnabled: (on: boolean) => void } | null;
  /** This app is the demo's own: every read is the demo visitor's, and no key, token or account is taken. */
  demoVisitor?: boolean;
}

/** Who a demo visitor is: may look and open the edit form; the demo itself refuses every write. */
const DEMO_VISITOR: Principal = { name: "demo", scopes: ["read", "categorize"], kind: null, owner: null };

export function createApp(svc: FinanceService, opts: AppOptions = {}) {
  const app = express();
  app.disable("x-powered-by");
  // Whose word is taken for the caller's address (see trustProxy in config.ts).
  app.set("trust proxy", opts.trustProxy ?? "loopback");
  const limiter = new FailedAuthLimiter();
  const accounts = opts.accounts ?? null;
  // Before any body parser: the accounts library reads the request itself.
  if (accounts && opts.mountAccounts) app.all("/api/auth/{*rest}", accounts.handler);
  // Sign-in for apps that use OAuth (a person approves with their own key); off without a public address.
  const own = !opts.sharedOAuth && opts.publicUrl ? setupOAuth(svc.store, singleSpace(svc.store), opts.publicUrl, log, opts.accounts ?? null) : null;
  if (own) app.use(own.router);
  const space = opts.sharedOAuth?.space ?? "root";
  const siteOrigin = (req: Request) => (opts.publicUrl ? opts.publicUrl.origin : `${req.protocol}://${req.get("host")}`);
  // A change made with the account's cookie must come from this site's own pages (no other site can
  // make a signed-in browser send it).
  const fromThisSite = (req: Request) => {
    if (req.get("sec-fetch-site") === "cross-site") return false;
    const o = req.get("origin");
    return !o || o === siteOrigin(req);
  };
  const oauth = own ?? opts.sharedOAuth ?? null;
  const challenge = (res: Response, error?: string) => {
    if (oauth) res.set("WWW-Authenticate", ["Bearer", `resource_metadata="${oauth.resourceMetadataUrl}"${error ? `, error="${error}"` : ""}`].join(" "));
  };

  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  const checkKey = (key: string | undefined, req: Request, res: Response, next: NextFunction) => {
    const ip = req.ip ?? "unknown";
    // A valid key always gets in; the limit only slows guessing, so a shared address (such as an
    // AI provider's) that sees wrong keys from others does not lock out a real key.
    let principal: Principal | null = null;
    if (oauth && key?.startsWith("fot_")) {
      try {
        const v = oauth.verify(key);
        principal = v && v.space === space ? v.principal : null;
      } catch {
        // An expired token: the app refreshes it and tries again.
        challenge(res, "invalid_token");
        res.status(401).json({ error: "invalid_token", error_description: "The access token expired" });
        return;
      }
    } else principal = svc.store.authorize(key);
    if (!principal) {
      challenge(res, key ? "invalid_token" : undefined);
      if (limiter.blocked(ip)) {
        res.status(429).json({ error: "Too many failed attempts. Try again in a few minutes." });
        return;
      }
      limiter.fail(ip);
      res.status(401).json({ error: "Missing, unknown, expired or revoked key" });
      return;
    }
    // A person's own key, used as a key: allowed while this space still lets it (see personKeyPolicy).
    if (principal.kind === "person" && !principal.owner && svc.store.personKeyPolicy() === "off") {
      res.status(401).json({ error: "Personal keys don't work as keys on this server any more. People sign in to the site with their account; agents use a connection key of their own." });
      return;
    }
    req.principal = principal;
    req.who = principal.name;
    next();
  };
  // A key in the Authorization header, or a signed-in account's cookie (the site's pages).
  const auth = async (req: Request, res: Response, next: NextFunction) => {
    if (opts.demoVisitor) {
      req.principal = DEMO_VISITOR;
      req.who = DEMO_VISITOR.name;
      return next();
    }
    const key = bearer(req);
    if (!key && accounts) {
      const u = await accounts.sessionOf(req.headers);
      const p = u && u.space === space ? svc.store.principalByName(u.principal) : null;
      if (p && p.kind === "person" && !p.owner) {
        if (!["GET", "HEAD", "OPTIONS"].includes(req.method) && !fromThisSite(req)) {
          res.status(403).json({ error: "This request didn't come from this site's pages." });
          return;
        }
        req.principal = p;
        req.who = p.name;
        req.viaSession = true;
        next();
        return;
      }
    }
    checkKey(key, req, res, next);
  };
  // Agents only: a connection key, an OAuth token, or (while allowed) a person's own key. Never a cookie.
  const keyOnly = (req: Request, res: Response, next: NextFunction) =>
    opts.demoVisitor ? void res.status(401).json({ error: "Not in the demo." }) : checkKey(bearer(req), req, res, next);
  const noteMcp = (req: Request, _res: Response, next: NextFunction) => {
    if (req.principal?.kind === "person" && !req.principal.owner) svc.store.notePersonKeyOnMcp(req.principal.name);
    next();
  };
  // Managing (admin) is a person's, from the site: never an agent's key or an app's sign-in, and a
  // personal key manages only while personal keys still work here and its person has no account yet.
  const manageRefusal = (req: Request): string | null => {
    const p = req.principal!;
    if (!p.scopes.includes("admin") || p.kind !== "person" || p.owner) return "Only a person who manages this space may do this, signed in to the site.";
    if (req.viaSession || !accounts) return null;
    if (svc.store.personKeyPolicy() === "off" || accounts.forPrincipal(space, p.name)) return "Manage people and keys from the site, signed in with your account.";
    return null;
  };
  const need = (scope: Scope) => (req: Request, res: Response, next: NextFunction) => {
    if (!req.principal?.scopes.includes(scope)) {
      res.status(403).json({ error: `This key does not have the "${scope}" scope.` });
      return;
    }
    const no = scope === "admin" ? manageRefusal(req) : null;
    if (no) return void res.status(403).json({ error: no });
    next();
  };

  // Stateless Streamable HTTP: a fresh server and transport per request.
  const mcpBody = express.json({ limit: `${Math.ceil((MAX_UPLOAD_BYTES * 4) / 3 / 1024 / 1024) + 1}mb` });
  const mcpHandler = async (req: Request, res: Response) => {
    const server = buildMcpServer(svc, req.principal!);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    // Protocol-level refusals (bad JSON-RPC, unsupported protocol version) as one line each,
    // without request bodies, so a client that cannot connect can be diagnosed from the logs.
    transport.onerror = (e) =>
      log(`mcp request refused for ${req.who}: ${e.message.slice(0, 300)} (protocol header: ${/^[\w.-]{1,20}$/.exec(req.header("mcp-protocol-version") ?? "none")?.[0] ?? "odd"}, method: ${methodName(req.body)})`);
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (e) {
      if (!res.headersSent) res.status(500).json({ error: (e as Error).message });
    }
  };
  app.post("/mcp", keyOnly, noteMcp, mcpBody, mcpHandler);
  // The server address alone works too, for clients that are given the base URL.
  app.post("/", keyOnly, noteMcp, mcpBody, mcpHandler);
  // For clients that cannot send an Authorization header (some connector settings take only a URL):
  // the key as the last part of the path. Off unless FINANCE_ALLOW_KEY_IN_URL=1, because URLs are
  // written to request logs; the header is the safe way.
  if (opts.allowKeyInUrl) {
    app.post("/mcp/:key", (req, res, next) => checkKey(String(req.params.key ?? ""), req, res, next), noteMcp, mcpBody, mcpHandler);
  }
  // The dashboard page (sign-in with a key in the browser; data from /api/dashboard).
  // A missing or broken template must not take the API down with it.
  let dash: { html: string; js: string };
  try {
    dash = dashboardPage();
  } catch (e) {
    console.error(`dashboard page unavailable: ${(e as Error).message}`);
    dash = { html: '<!doctype html><meta charset="utf-8"><p>The dashboard page is unavailable. <a href="/upload">Upload files</a></p>', js: "" };
  }
  // The home page: where the money went this month (tracking), over the server's data. The fuller
  // dashboard of before (investments, forecasts and the rest) stays at /full until it is replaced.
  const page = (name: string) => {
    const html = readFileSync(new URL(`../assets/${name}.html`, import.meta.url), "utf8");
    // The category icons (a Lucide subset, see NOTICE.md) go first, so the page can use them.
    const js = HE_JS + readFileSync(new URL("../assets/cat-icons.js", import.meta.url), "utf8") + "\n" + readFileSync(new URL(`../assets/${name}.js`, import.meta.url), "utf8");
    // A short fingerprint of the page, so an open page can tell that the server has a newer one.
    const version = createHash("sha256").update(html).update(js).digest("hex").slice(0, 12);
    return { html: html.replace("__APP_HEAD__", APP_HEAD).replaceAll("__APP_VERSION__", version), js, version };
  };
  let home: { html: string; js: string; version: string } | null = null;
  let full: { html: string; js: string; version: string } | null = null;
  try {
    home = page("home");
  } catch (e) {
    console.error(`home page unavailable, serving the classic dashboard: ${(e as Error).message}`);
  }
  try {
    full = page("full");
  } catch (e) {
    console.error(`full dashboard page unavailable: ${(e as Error).message}`);
  }
  const htmlOnly = (send: () => string) => (req: Request, res: Response) => {
    if (req.accepts(["text/html", "text/event-stream"]) === "text/html") {
      res.set({ ...pageHeaders, "content-type": "text/html; charset=utf-8" }).send(send());
    } else res.status(405).set("Allow", "POST").end();
  };
  // The home page also draws the menu's glass from a picture of the page (data: images on a canvas).
  const homeHeaders = () => ({ ...pageHeaders, "content-security-policy": pageHeaders["content-security-policy"].replace("img-src 'self'", "img-src 'self' data:") });
  app.get("/", (req, res) => {
    if (req.accepts(["text/html", "text/event-stream"]) !== "text/html") { res.status(405).set("Allow", "POST").end(); return; }
    if (home) res.set({ ...homeHeaders(), "content-type": "text/html; charset=utf-8" }).send(home.html);
    else res.set({ ...pageHeaders, "content-type": "text/html; charset=utf-8" }).send(full?.html ?? dash.html);
  });
  // The demo: the same page over invented data, for anyone, unless the server's owner switched it off.
  if (opts.demo) {
    const demo = opts.demo;
    app.get("/demo", (req, res) => {
      if (!demo.enabled() || !home) return void res.redirect(302, "/");
      res.set({ ...homeHeaders(), "content-type": "text/html; charset=utf-8", "x-robots-tag": "noindex" }).send(home.html);
    });
    app.use("/demo", demo.router);
  }
  // The glass menu's component (simple-liquid-glass 6.0.0, MIT), served from here, with its licences.
  let glass = "", glassNotices = "";
  try {
    glass = readFileSync(new URL("../assets/glass.js", import.meta.url), "utf8");
    glassNotices = readFileSync(new URL("../assets/glass-THIRD_PARTY_NOTICES.txt", import.meta.url), "utf8");
  } catch (e) {
    console.error(`glass menu unavailable, the page uses a plain blurred menu: ${(e as Error).message}`);
  }
  app.get("/glass.js", (_req, res) => {
    if (!glass) { res.status(404).end(); return; }
    res.set({ "content-type": "text/javascript; charset=utf-8", "cache-control": "public, max-age=86400", "x-content-type-options": "nosniff" }).send(glass);
  });
  app.get("/glass-licenses.txt", (_req, res) => {
    res.set({ "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff" }).send(glassNotices || "not available");
  });
  app.get("/full", htmlOnly(() => full?.html ?? dash.html));
  app.get("/home.js", (_req, res) => {
    res.set({ ...pageHeaders, "content-type": "text/javascript; charset=utf-8" }).send(home?.js ?? "");
  });
  app.get("/full.js", (_req, res) => {
    res.set({ ...pageHeaders, "content-type": "text/javascript; charset=utf-8" }).send(full?.js ?? "");
  });
  app.get("/version", (_req, res) => {
    res.set({ "cache-control": "no-store" }).json({ home: home?.version ?? "", full: full?.version ?? "" });
  });
  // The first dashboard signed in with a key only; the home page replaces it.
  app.get("/classic", (_req, res) => res.redirect(302, "/"));
  app.get("/app.js", (_req, res) => {
    res.set({ ...pageHeaders, "content-type": "text/javascript; charset=utf-8" }).send(dash.js);
  });
  app.get(["/mcp", "/mcp/:key"], (_req, res) => {
    res.status(405).set("Allow", "POST").end();
  });
  app.delete(["/mcp", "/mcp/:key"], (_req, res) => {
    res.status(405).set("Allow", "POST").end();
  });

  // Upload page for people: pick files in any browser; each file goes to /api/import with the key.
  const pageHeaders = {
    "content-security-policy": "default-src 'none'; script-src 'self'; img-src 'self'; manifest-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "cache-control": "no-store",
  };
  app.get("/upload", (_req, res) => {
    res.set({ ...pageHeaders, "content-type": "text/html; charset=utf-8" }).send(UPLOAD_HTML);
  });
  app.get("/upload.js", (_req, res) => {
    res.set({ ...pageHeaders, "content-type": "text/javascript; charset=utf-8" }).send(UPLOAD_JS);
  });
  // Home-screen app: one manifest and icon for all the server's pages.
  app.get("/manifest.webmanifest", (_req, res) => {
    res.set({ "content-type": "application/manifest+json; charset=utf-8", "cache-control": "public, max-age=3600" }).send(MANIFEST);
  });
  const icons = new Map<string, Buffer>();
  for (const n of [180, 192, 512]) {
    try {
      icons.set(`/icon-${n}.png`, readFileSync(new URL(`../assets/icon-${n}.png`, import.meta.url)));
    } catch {
      // an image missing from the build leaves the page without an icon, nothing more
    }
  }
  app.get(["/icon-180.png", "/icon-192.png", "/icon-512.png", "/apple-touch-icon.png", "/apple-touch-icon-precomposed.png"], (req, res) => {
    const img = icons.get(req.path.startsWith("/apple") ? "/icon-180.png" : req.path);
    if (!img) return void res.status(404).end();
    res.set({ "content-type": "image/png", "cache-control": "public, max-age=86400" }).send(img);
  });
  // Keys and people are managed in the home page's settings now.
  app.get("/keys", (_req, res) => res.redirect(302, "/"));

  // Joining with an invitation, and picking a new password with a reset link (no account needed).
  app.get("/join/:token", (_req, res) => {
    res.set({ ...pageHeaders, "content-type": "text/html; charset=utf-8" }).send(JOIN_HTML);
  });
  app.get("/join.js", (_req, res) => {
    res.set({ ...pageHeaders, "content-type": "text/javascript; charset=utf-8" }).send(JOIN_JS);
  });
  app.get("/reset", (_req, res) => {
    res.set({ ...pageHeaders, "content-type": "text/html; charset=utf-8" }).send(RESET_HTML);
  });
  app.get("/reset.js", (_req, res) => {
    res.set({ ...pageHeaders, "content-type": "text/javascript; charset=utf-8" }).send(RESET_JS);
  });

  // Plain upload for scripts: curl --data-binary @file.xlsx "…/api/import?file_name=file.xlsx"
  app.post(
    "/api/import",
    auth,
    need("import"),
    express.raw({ type: () => true, limit: MAX_UPLOAD_BYTES }),
    async (req, res) => {
      try {
        const bytes = new Uint8Array(req.body as Buffer);
        if (looksLikePlan(bytes)) {
          if (!req.principal!.scopes.includes("categorize")) {
            res.status(403).json({ error: "This key may import but not change categories, which a plan does." });
            return;
          }
          const { job, alreadyRunning } = startPlanJob(svc, req.who!, bytes);
          res.status(202).json({ kind: "plan-job", id: job.id, alreadyRunning });
          return;
        }
        const source = String(req.query.source ?? "auto");
        if (!["auto", "leumi", "isracard", "max"].includes(source)) throw new Error("source must be auto, leumi, isracard or max");
        const result = await svc.importFile({
          author: req.who!,
          fileName: String(req.query.file_name ?? "upload"),
          bytes,
          source: source as "auto",
          dryRun: req.query.dry_run === "true",
        });
        res.json(result);
      } catch (e) {
        res.status(400).json({ error: (e as Error).message });
      }
    },
  );

  // Progress and result of a plan started on /api/import.
  app.get("/api/import/jobs/:id", auth, need("import"), (req, res) => {
    res.set("cache-control", "no-store");
    const job = getPlanJob(svc, String(req.params.id));
    if (!job) {
      res.status(404).json({ error: "No such job on this server. It may have restarted; uploading the plan again is safe." });
      return;
    }
    res.json(job);
  });

  // Which key is in use and what it may do (no secret in the answer). The pages show it, since a
  // browser can remember one key while the person means to use another.
  app.get("/api/whoami", auth, (req, res) => {
    const p = req.principal!;
    const person = p.kind === "person" && !p.owner;
    const account = person && accounts ? accounts.forPrincipal(space, p.name) : null;
    res.set("cache-control", "no-store").json({
      name: p.name, scopes: p.scopes, kind: p.kind ?? null,
      canMakeOwnKeys: person, canManageSpaces: !!opts.spaces && p.scopes.includes("admin") && !p.owner && p.kind !== "connection",
      signedIn: !!req.viaSession, account: account ? { email: account.email, name: account.name } : null,
      // A person who came in with their key and has no account yet is asked to make one.
      needsAccount: !!accounts && person && !account,
    });
  });

  // ----- accounts: a person's key opens their account once; invitations; password reset links -----
  const accJson = express.json({ limit: "4kb" });
  const setCookies = (res: Response, cookies: string[]) => {
    for (const c of cookies) res.append("set-cookie", c);
  };
  const accountBody = (b: Record<string, unknown>) => ({
    email: String(b.email ?? "").slice(0, 254), password: String(b.password ?? "").slice(0, 200), name: String(b.name ?? "").slice(0, 60),
  });
  // A person's own key (an existing person's, or the owner's first-start setup code) makes their account.
  app.post("/api/account/claim", accJson, async (req, res) => {
    res.set("cache-control", "no-store");
    if (!accounts) return void res.status(404).json({ error: "Accounts are not set up on this server." });
    const ip = req.ip ?? "unknown";
    if (limiter.blocked(ip)) return void res.status(429).json({ error: "Too many failed attempts. Try again in a few minutes." });
    const p = svc.store.authorize(bearer(req));
    if (!p || p.kind !== "person" || p.owner) {
      limiter.fail(ip);
      return void res.status(401).json({ error: "This isn't a person's key on this server." });
    }
    try {
      const b = accountBody((req.body ?? {}) as Record<string, unknown>);
      const made = await accounts.create({ ...b, name: b.name || p.name, space, principal: p.name });
      setCookies(res, made.setCookie);
      log(`account made for ${space === "root" ? p.name : "a person"} with their key`);
      res.status(201).json({ email: made.user.email, name: p.name });
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });
  // Invitations to join this space: the link is "<space>.<secret>", so the front door knows where it goes.
  const joinLink = (req: Request, token: string) => `${siteOrigin(req)}/join/${space}.${token}`;
  const inviteOf = (raw: string) => {
    const [s, t] = String(raw).split(".", 2);
    return s === space && t ? { token: t, invite: svc.store.personInvite(t) } : null;
  };
  app.get("/api/join/:token", (req, res) => {
    res.set("cache-control", "no-store");
    const ip = req.ip ?? "unknown";
    if (limiter.blocked(ip)) return void res.status(429).json({ error: "Too many tries. Try again in a few minutes." });
    const i = inviteOf(String(req.params.token));
    if (!i?.invite || !accounts) {
      limiter.fail(ip);
      return void res.status(404).json({ error: "This invitation link is not valid any more (used, expired or cancelled)." });
    }
    const p = svc.store.principalByName(i.invite.principal)!;
    res.json({ name: i.invite.principal, scopes: p.scopes, expiresAt: i.invite.expiresAt });
  });
  app.post("/api/join/:token", accJson, async (req, res) => {
    res.set("cache-control", "no-store");
    const ip = req.ip ?? "unknown";
    if (limiter.blocked(ip)) return void res.status(429).json({ error: "Too many tries. Try again in a few minutes." });
    const i = inviteOf(String(req.params.token));
    if (!i?.invite || !accounts) {
      limiter.fail(ip);
      return void res.status(404).json({ error: "This invitation link is not valid any more (used, expired or cancelled)." });
    }
    try {
      const b = accountBody((req.body ?? {}) as Record<string, unknown>);
      const made = await accounts.create({ ...b, name: b.name || i.invite.principal, space, principal: i.invite.principal });
      svc.store.usePersonInvite(i.token);
      setCookies(res, made.setCookie);
      log(`invitation used: ${space === "root" ? i.invite.principal : "a person"} made their account`);
      res.status(201).json({ email: made.user.email, name: i.invite.principal });
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  // A person's own connection keys (for their own AI or app): made and revoked by that person only,
  // never with more than they may do, and stopped with their own key.
  const meJson = express.json({ limit: "10kb" });
  const ownView = (k: ReturnType<typeof svc.store.ownKeys>[number]) => ({ name: k.name, prefix: k.prefix, scopes: k.scopes, createdAt: k.createdAt, lastUsedAt: k.lastUsedAt, expiresAt: k.expiresAt });
  app.get("/api/me/keys", auth, (req, res) => {
    res.set("cache-control", "no-store").json({ keys: svc.store.ownKeys(req.principal!.name).map(ownView) });
  });
  app.post("/api/me/keys", auth, meJson, (req, res) => {
    try {
      const b = (req.body ?? {}) as { name?: string; scopes?: string[]; expiresInDays?: number | null };
      const key = svc.store.createOwnKey(req.principal!, String(b.name ?? ""), parseScopes(b.scopes ?? []), b.expiresInDays ?? null);
      res.set("cache-control", "no-store").status(201).json({ name: b.name, key });
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });
  app.delete("/api/me/keys/:name", auth, (req, res) => {
    const ok = svc.store.revokeOwnKey(req.principal!, String(req.params.name));
    res.status(ok ? 200 : 404).json({ revoked: ok });
  });

  // Key management, for keys with the admin scope. Keys are shown once, at creation.
  const adminJson = express.json({ limit: "10kb" });
  app.get("/api/admin/keys", auth, need("admin"), (_req, res) => {
    res.set("cache-control", "no-store").json({
      scopes: SCOPES.map((s) => ({ scope: s, description: SCOPE_INFO[s] })),
      keys: svc.store.listKeys(),
      recentEvents: svc.store.keyEvents(30),
    });
  });
  app.post("/api/admin/keys", auth, need("admin"), adminJson, (req, res) => {
    try {
      const b = (req.body ?? {}) as { name?: string; scopes?: string[]; expiresInDays?: number | null; kind?: string };
      const key = svc.store.createKey(String(b.name ?? ""), {
        kind: b.kind === "person" || b.kind === "connection" ? b.kind : undefined,
        scopes: parseScopes(b.scopes ?? []),
        expiresInDays: b.expiresInDays ?? null,
        createdBy: req.who!,
        source: "admin",
      });
      res.set("cache-control", "no-store").status(201).json({ name: b.name, key });
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });
  app.post("/api/admin/keys/:name/kind", auth, need("admin"), adminJson, (req, res) => {
    const kind = (req.body ?? {}).kind;
    if (kind !== "person" && kind !== "connection") {
      res.status(400).json({ error: "kind must be person or connection" });
      return;
    }
    res.json({ updated: svc.store.setKeyKind(String(req.params.name), kind, req.who!) });
  });
  app.delete("/api/admin/keys/:name", auth, need("admin"), (req, res) => {
    const name = String(req.params.name);
    if (name.toLowerCase() === req.who!.toLowerCase()) {
      res.status(400).json({ error: "A key cannot revoke itself here." });
      return;
    }
    const revoked = svc.store.revokeKey(name, req.who!);
    // A person removed here can't sign in any more: their account goes too.
    if (revoked && accounts) accounts.remove(space, name);
    res.json({ revoked });
  });

  // People in this space, for its admins: who has an account, who was invited and hasn't joined yet,
  // and which personal keys agents still use on /mcp.
  app.get("/api/admin/people", auth, need("admin"), (_req, res) => {
    const emails = accounts ? accounts.emailsIn(space) : new Map<string, string>();
    const invites = svc.store.openInvites();
    const onMcp = svc.store.personKeysOnMcp();
    const people = svc.store.listKeys().filter((k) => k.kind === "person" && !k.owner && !k.revokedAt).map((k) => ({
      name: k.name, scopes: k.scopes, createdAt: k.createdAt, lastUsedAt: k.lastUsedAt,
      email: emails.get(k.name) ?? null, inviteExpiresAt: invites.get(k.name) ?? null, keyOnMcpAt: onMcp[k.name] ?? null,
    }));
    res.set("cache-control", "no-store").json({ people, personKeys: svc.store.personKeyPolicy() });
  });
  app.post("/api/admin/people/invite", auth, need("admin"), adminJson, (req, res) => {
    try {
      const b = (req.body ?? {}) as { name?: string; scopes?: string[] };
      const scopes = parseScopes(b.scopes ?? ["read"]);
      const r = svc.store.invitePerson(String(b.name ?? "").trim(), scopes, req.who!);
      res.set("cache-control", "no-store").status(201).json({ link: joinLink(req, r.token), expiresAt: r.expiresAt });
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });
  app.post("/api/admin/people/:name/reinvite", auth, need("admin"), (req, res) => {
    const name = String(req.params.name);
    if (accounts?.forPrincipal(space, name)) return void res.status(400).json({ error: "This person already made their account." });
    const r = svc.store.reinvitePerson(name, req.who!);
    if (!r) return void res.status(404).json({ error: "No such person" });
    res.set("cache-control", "no-store").json({ link: joinLink(req, r.token), expiresAt: r.expiresAt });
  });
  app.post("/api/admin/people/:name/reset-link", auth, need("admin"), async (req, res) => {
    if (!accounts) return void res.status(404).json({ error: "Accounts are not set up on this server." });
    const url = await accounts.resetLink(space, String(req.params.name), siteOrigin(req));
    if (!url) return void res.status(404).json({ error: "This person has no account yet. Send them an invitation link instead." });
    log(`password reset link made by ${req.who}`);
    res.set("cache-control", "no-store").json({ link: url });
  });
  // Whether personal keys still work as keys here (switched off once every agent has its own key).
  app.post("/api/admin/person-keys", auth, need("admin"), adminJson, (req, res) => {
    const allowed = (req.body ?? {}).allowed;
    if (typeof allowed !== "boolean") return void res.status(400).json({ error: "allowed must be true or false" });
    svc.store.setPersonKeyPolicy(allowed ? "allowed" : "off");
    log(`personal keys as keys switched ${allowed ? "on" : "off"} by ${req.who}`);
    res.json({ personKeys: allowed ? "allowed" : "off" });
  });

  // What the sign-in page offers on this server (no sign-in needed to ask). `fresh`: nobody has an
  // account yet, so the page opens on making the first one instead of on signing in.
  app.get("/api/site", (_req, res) => {
    res.set("cache-control", "no-store").json({ accounts: !!accounts, fresh: !!accounts && accounts.count() === 0, demo: !!opts.demo && opts.demo.enabled() });
  });
  // The demo button on the sign-in page, switched by the server's owner.
  if (opts.demo && space === "root") {
    const demo = opts.demo;
    app.get("/api/admin/demo", auth, need("admin"), (_req, res) => void res.set("cache-control", "no-store").json({ demo: demo.enabled() }));
    app.post("/api/admin/demo", auth, need("admin"), adminJson, (req, res) => {
      const on = (req.body ?? {}).on;
      if (typeof on !== "boolean") return void res.status(400).json({ error: "on must be true or false" });
      demo.setEnabled(on);
      log(`demo switched ${on ? "on" : "off"} by ${req.who}`);
      res.json({ demo: on });
    });
  }

  // Spaces (other households on this server), for the server owner: an admin of the first space.
  // Only that a space exists, its name, size and state; never anything inside it.
  if (opts.spaces) {
    const spaces = opts.spaces;
    const owner = (req: Request, res: Response, next: NextFunction) => {
      if (manageRefusal(req)) return void res.status(403).json({ error: "Only the server's owner manages spaces, signed in to the site." });
      next();
    };
    const base = (req: Request) => (opts.publicUrl ? opts.publicUrl.origin : `${req.protocol}://${req.get("host")}`);
    app.get("/api/spaces", auth, owner, (_req, res) => {
      res.set("cache-control", "no-store").json({ spaces: spaces.list() });
    });
    app.post("/api/spaces/invite", auth, owner, adminJson, (req, res) => {
      try {
        const r = spaces.invite(String((req.body ?? {}).name ?? ""), req.who!);
        res.set("cache-control", "no-store").status(201).json({ id: r.id, link: `${base(req)}/invite/${r.token}`, expiresAt: r.expiresAt });
      } catch (e) {
        res.status(400).json({ error: (e as Error).message });
      }
    });
    app.post("/api/spaces/:id/reinvite", auth, owner, (req, res) => {
      const r = spaces.reinvite(String(req.params.id), req.who!);
      if (!r) return void res.status(404).json({ error: "No such space waiting for its person" });
      res.set("cache-control", "no-store").json({ link: `${base(req)}/invite/${r.token}`, expiresAt: r.expiresAt });
    });
    app.post("/api/spaces/:id/disabled", auth, owner, adminJson, (req, res) => {
      const d = (req.body ?? {}).disabled;
      if (typeof d !== "boolean") return void res.status(400).json({ error: "disabled must be true or false" });
      res.status(spaces.setDisabled(String(req.params.id), d, req.who!) ? 200 : 404).json({ disabled: d });
    });
    app.delete("/api/spaces/:id", auth, owner, (req, res) => {
      res.status(spaces.remove(String(req.params.id), req.who!) ? 200 : 404).json({ removed: true });
    });
  }

  const isDate = isIsoDate;
  const RANGES = ["1d", "wtd", "mtd", "ytd", "1y", "5y", "max"] as const;
  const range = (v: unknown) => (RANGES as readonly string[]).includes(String(v)) ? (v as (typeof RANGES)[number]) : "1y";
  const json = (fn: (req: express.Request) => Promise<unknown>) => async (req: Request, res: Response) => {
    try {
      res.json(await fn(req));
    } catch (e) {
      res.status(500).json({ error: (e as Error).message });
    }
  };
  app.get("/api/overview", auth, need("read"), json((req) => { if (req.query.fresh === "1") svc.invalidateInvestments(); return svc.overview(range(req.query.range)); }));
  app.get("/api/portfolio", auth, need("read"), json((req) => svc.portfolio(range(req.query.range))));
  app.get("/api/accounts", auth, need("read"), json(() => svc.accountsView()));
  app.get("/api/budget", auth, need("read"), json((req) => svc.budgetView(typeof req.query.month === "string" && /^\d{4}-\d{2}$/.test(req.query.month) ? req.query.month : undefined)));
  app.get("/api/months", auth, need("read"), json((req) => svc.monthsView(Math.min(60, Math.max(2, Number(req.query.months) || 24)))));
  app.get("/api/pace", auth, need("read"), json((req) => svc.paceView(typeof req.query.month === "string" ? req.query.month : undefined)));
  app.get("/api/planned", auth, need("read"), json(() => svc.plannedView()));
  app.get("/api/storage", auth, need("read"), json(async () => svc.storage?.status() ?? { error: "not set up" }));
  app.get("/api/rows", auth, need("read"), json((req) => {
    const q = req.query as Record<string, string | undefined>;
    return svc.rows({ account: q.account, group: q.group, category: q.category, month: q.month, q: q.q, kind: q.kind, sort: q.sort === "amount" ? "amount" : "date", dir: q.dir === "asc" ? "asc" : "desc", offset: Number(q.offset) || 0, limit: Number(q.limit) || 50, editedOnly: q.edited === "1" });
  }));
  app.get("/api/tracking", auth, need("read"), json((req) => svc.trackingMonth(typeof req.query.month === "string" ? req.query.month : undefined)));
  app.get("/api/category-styles", auth, need("read"), json(() => svc.categoryStyles()));
  app.get("/api/afford", auth, need("read"), json((req) => {
    const q = req.query as Record<string, string | undefined>;
    const amount = Number(q.amount);
    if (!(amount > 0) || amount > 10_000_000) throw new Error("amount (shekels) is required");
    return svc.canAfford({ amount: Math.round(amount * 100), category: q.category || null, date: q.date });
  }));
  app.get("/api/categories", auth, need("read"), (req, res, next) => (res.set("cache-control", "no-store"), next()), json(() => svc.books.categories()));
  app.get("/api/recurring", auth, need("read"), json(() => svc.recurringView()));
  app.get("/api/forecast", auth, need("read"), json((req) => svc.forecastView(Math.min(90, Math.max(7, Number(req.query.days) || 30)))));
  app.get("/api/rental", auth, need("read"), json(() => svc.rentalView()));
  app.get("/api/goals", auth, need("read"), json(() => svc.goalsView()));
  app.get("/api/pension", auth, need("read"), json(async () => svc.pensionView()));
  app.get("/api/insurance", auth, need("read"), json(() => svc.insurance()));
  app.get("/api/data-health", auth, need("read"), json(() => svc.health()));
  app.get("/api/server-status", auth, need("admin"), json(async () => svc.serverStatus()));
  app.get("/api/transactions", auth, need("read"), json((req) => {
    const q = req.query;
    const num = (v: unknown) => (v == null || v === "" ? undefined : Math.round(Number(v) * 100));
    return svc.transactionsView({
      from: isDate(q.from) ? String(q.from) : undefined,
      to: isDate(q.to) ? String(q.to) : undefined,
      account: typeof q.account === "string" ? q.account : undefined,
      category: typeof q.category === "string" ? q.category : undefined,
      kind: typeof q.kind === "string" ? (q.kind as never) : undefined,
      search: typeof q.search === "string" ? q.search.slice(0, 100) : undefined,
      minAmount: num(q.min),
      maxAmount: num(q.max),
      sort: q.sort === "amount" ? "amount" : "date",
      limit: Math.min(1000, Number(q.limit) || 100),
      offset: Math.max(0, Number(q.offset) || 0),
    });
  }));
  const smallJson = express.json({ limit: "10kb" });
  // A category for a payee from the page: its rows now and on later imports.
  app.post("/api/payee-category", auth, need("categorize"), smallJson, json(async (req) => {
    const { payee, category } = (req.body ?? {}) as { payee?: unknown; category?: unknown };
    if (typeof payee !== "string" || typeof category !== "string" || !payee.trim() || !category.trim() || payee.length > 200 || category.length > 100) {
      throw new Error("payee and category are required");
    }
    return svc.books.setPayeeCategory(payee, await svc.pickedCategory(category));
  }));
  // The table: edit one row (amount and date as the page shows them, shekels and YYYY-MM-DD), take an
  // edit back, or move every row of a merchant to a category.
  app.post("/api/rows/edit", auth, need("categorize"), smallJson, json(async (req) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    if (typeof b.key !== "string" || !b.key) throw new Error("key is required");
    const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : undefined);
    const amount = typeof b.amount === "number" && Number.isFinite(b.amount) && Math.abs(b.amount) < 10_000_000 ? Math.round(b.amount * 100) : undefined;
    return svc.editRow(b.key, { payee: str(b.payee, 120), category: str(b.category, 100), amount, date: str(b.date, 10), notes: str(b.notes, 300) }, req.who ?? "page");
  }));
  app.post("/api/rows/revert", auth, need("categorize"), smallJson, json(async (req) => {
    const b = (req.body ?? {}) as { key?: unknown; fields?: unknown };
    if (typeof b.key !== "string" || !b.key) throw new Error("key is required");
    const ok = ["payee", "category", "amount", "date", "notes"];
    const fields = Array.isArray(b.fields) ? (b.fields.filter((f) => ok.includes(String(f))) as Array<"payee" | "category" | "amount" | "date" | "notes">) : undefined;
    return svc.revertRow(b.key, fields, req.who ?? "page");
  }));
  app.post("/api/rows/merchant-category", auth, need("categorize"), smallJson, json(async (req) => {
    const { payee, category } = (req.body ?? {}) as { payee?: unknown; category?: unknown };
    if (typeof payee !== "string" || typeof category !== "string" || !payee.trim() || !category.trim() || payee.length > 200 || category.length > 100) throw new Error("payee and category are required");
    return svc.applyMerchantCategory(payee, category, req.who ?? "page");
  }));
  // A category's monthly budget (shekels) from a month on, from the page.
  app.post("/api/planned/:id", auth, need("categorize"), smallJson, json(async (req) => {
    const b = (req.body ?? {}) as { status?: unknown; amount?: unknown };
    const status = b.status === "confirmed" || b.status === "dismissed" || b.status === "suggested" ? b.status : undefined;
    const amount = typeof b.amount === "number" && b.amount > 0 && b.amount < 10_000_000 ? Math.round(b.amount * 100) : undefined;
    return svc.updatePlanned(Number(req.params.id), { status, amount });
  }));
  app.post("/api/budget", auth, need("categorize"), smallJson, json(async (req) => {
    const { category, amount, from } = (req.body ?? {}) as { category?: unknown; amount?: unknown; from?: unknown };
    if (typeof category !== "string" || !category.trim() || typeof amount !== "number" || !(amount >= 0) || amount > 10_000_000) throw new Error("category and amount are required");
    const fromMonth = typeof from === "string" && /^\d{4}-\d{2}$/.test(from) ? from : new Date().toISOString().slice(0, 7);
    return svc.books.setMonthlyBudgets([{ category, amount: Math.round(amount * 100) }], fromMonth, "2099-12");
  }));
  // Spending or income by category for a period (the donut and its list).
  app.get("/api/breakdown", auth, need("read"), async (req, res) => {
    try {
      const q = req.query as Record<string, string | undefined>;
      const periods = ["this-month", "last-month", "3m", "6m", "12m", "all", "custom"] as const;
      const period = periods.includes(q.period as never) ? (q.period as (typeof periods)[number]) : "this-month";
      res.json(await svc.categoryBreakdownView({ kind: q.kind === "income" ? "income" : "spending", period, from: q.from, to: q.to, withTransactions: q.tx === "1" }));
    } catch (e) {
      res.status(500).json({ error: (e as Error).message });
    }
  });
  app.get("/api/alerts", auth, need("read"), async (req, res) => {
    try {
      const asOf = typeof req.query.as_of === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.as_of) ? req.query.as_of : undefined;
      res.json(await svc.alerts(asOf));
    } catch (e) {
      res.status(500).json({ error: (e as Error).message });
    }
  });
  app.get("/api/weekly", auth, need("read"), async (req, res) => {
    try {
      const last = svc.store.lastReport("weekly");
      if (last && req.query.fresh !== "1") return res.json({ stored: true, ...last });
      const r = await svc.weeklyReport({ withNews: false });
      res.json({ stored: false, title: r.title, body: r.body, data: r.data });
    } catch (e) {
      res.status(500).json({ error: (e as Error).message });
    }
  });
  app.get("/api/dashboard", auth, need("read"), async (req, res) => {
    try {
      res.json(await svc.dashboard(typeof req.query.as_of === "string" ? req.query.as_of : undefined));
    } catch (e) {
      res.status(500).json({ error: (e as Error).message });
    }
  });

  app.use(quietErrors);
  return app;
}
