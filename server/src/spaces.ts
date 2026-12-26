import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import type { RequestHandler } from "express";
import { backupNow } from "./ledger/care.js";
import { EditedLedger } from "./ledger/edited.js";
import { OwnLedger } from "./ledger/own.js";
import { OwnInvestments } from "./invest/own.js";
import { inSpace, log } from "./log.js";
import { FinanceService } from "./service.js";
import { Store, type Scope } from "./store/db.js";

/**
 * Spaces: separate households on one server. The server's data as it always was is the first space
 * ("root", in DATA_DIR itself, untouched). Every other space lives in DATA_DIR/spaces/<id>/ with its
 * own two database files (keys, edits, reports, goals and the rest in finance.db; transactions,
 * categories, rules and investments in ledger.db) and its own backups beside them. Nothing is shared:
 * a key is issued by one space's file and works only there.
 *
 * The server owner (an admin of the first space) invites; the person invited opens a one-time link,
 * a new empty space is made for them, and they get its admin key, shown once. The owner sees only
 * that a space exists, its name, its size and whether it is on; never its data through the site, the
 * API or the AI connection. Whoever runs the machine still holds the files, and the texts say so.
 */

export interface SpaceRecord {
  id: string;
  /** How the server owner calls it (e.g. a person's name); shown to the owner and on the invitation. */
  name: string;
  createdAt: string;
  createdBy: string;
  /** Set once the person opened the invitation and the space was made. */
  readyAt: string | null;
  disabled: boolean;
  invite: { hash: string; expiresAt: string } | null;
  removedAt?: string;
}

export interface SpaceView {
  id: string;
  name: string;
  createdAt: string;
  ready: boolean;
  disabled: boolean;
  /** Bytes on disk (its files and backups). */
  bytes: number;
  inviteOpen: boolean;
  inviteExpiresAt: string | null;
}

/** What the server owner may do with spaces (from the first space's settings). */
export interface SpacesAdmin {
  list(): SpaceView[];
  /** A new invitation; the link's secret is returned once. */
  invite(name: string, by: string): { id: string; token: string; expiresAt: string };
  /** A new link for a space whose person has not opened the first one yet (the old link stops). */
  reinvite(id: string, by: string): { token: string; expiresAt: string } | null;
  setDisabled(id: string, disabled: boolean, by: string): boolean;
  /** Moves the space's folder to DATA_DIR/removed-spaces (kept, can be put back by hand). */
  remove(id: string, by: string): boolean;
}

export interface SpaceRuntime {
  id: string;
  svc: FinanceService;
  app: RequestHandler;
  close(): Promise<void>;
}

const INVITE_DAYS = 7;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const ALL_SCOPES: Scope[] = ["read", "import", "reports", "categorize", "investments", "admin"];

function dirBytes(dir: string): number {
  let n = 0;
  if (!existsSync(dir)) return 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    n += e.isDirectory() ? dirBytes(p) : statSync(p).size;
  }
  return n;
}

export class Spaces implements SpacesAdmin {
  private open = new Map<string, SpaceRuntime>();
  private timers: NodeJS.Timeout[] = [];

  /**
   * `makeApp`: the site and API for one space (the same pages, over that space's data only).
   */
  constructor(
    private readonly root: Store,
    private readonly dataDir: string,
    private readonly makeApp: (svc: FinanceService, id: string) => RequestHandler,
  ) {}

  private records(): SpaceRecord[] {
    try {
      return JSON.parse(this.root.getMeta("spaces") ?? "[]") as SpaceRecord[];
    } catch {
      return [];
    }
  }
  private save(list: SpaceRecord[]) {
    this.root.setMeta("spaces", JSON.stringify(list));
  }
  private live() {
    return this.records().filter((r) => !r.removedAt);
  }
  private dir(id: string) {
    if (!/^[a-f0-9]{12}$/.test(id)) throw new Error("bad space id");
    return join(this.dataDir, "spaces", id);
  }

  list(): SpaceView[] {
    return this.live().map((r) => ({
      id: r.id,
      name: r.name,
      createdAt: r.createdAt,
      ready: !!r.readyAt,
      disabled: r.disabled,
      bytes: r.readyAt ? dirBytes(this.dir(r.id)) : 0,
      inviteOpen: !r.readyAt && !!r.invite && Date.parse(r.invite.expiresAt) > Date.now(),
      inviteExpiresAt: r.readyAt ? null : (r.invite?.expiresAt ?? null),
    }));
  }

  invite(name: string, by: string) {
    const clean = String(name ?? "").trim();
    if (!/^[\p{L}\p{N}_.\- ]{1,40}$/u.test(clean)) throw new Error("Name: 1-40 letters (any language), digits, space, dot, dash or underscore");
    if (this.live().length >= 50) throw new Error("This server already has 50 spaces");
    const id = randomBytes(6).toString("hex");
    const token = `inv_${randomBytes(32).toString("base64url")}`;
    const expiresAt = new Date(Date.now() + INVITE_DAYS * 86_400_000).toISOString();
    this.save([...this.records(), { id, name: clean, createdAt: new Date().toISOString(), createdBy: by, readyAt: null, disabled: false, invite: { hash: sha(token), expiresAt } }]);
    log(`spaces: invitation made by ${by} (space ${id})`);
    return { id, token, expiresAt };
  }

  reinvite(id: string, by: string) {
    const list = this.records();
    const r = list.find((x) => x.id === id && !x.removedAt);
    if (!r || r.readyAt) return null;
    const token = `inv_${randomBytes(32).toString("base64url")}`;
    const expiresAt = new Date(Date.now() + INVITE_DAYS * 86_400_000).toISOString();
    r.invite = { hash: sha(token), expiresAt };
    this.save(list);
    log(`spaces: new invitation link made by ${by} (space ${id})`);
    return { token, expiresAt };
  }

  setDisabled(id: string, disabled: boolean, by: string) {
    const list = this.records();
    const r = list.find((x) => x.id === id && !x.removedAt);
    if (!r) return false;
    r.disabled = disabled;
    this.save(list);
    log(`spaces: space ${id} switched ${disabled ? "off" : "on"} by ${by}`);
    return true;
  }

  remove(id: string, by: string) {
    const list = this.records();
    const r = list.find((x) => x.id === id && !x.removedAt);
    if (!r) return false;
    const rt = this.open.get(id);
    this.open.delete(id);
    void rt?.close();
    if (r.readyAt && existsSync(this.dir(id))) {
      const to = join(this.dataDir, "removed-spaces");
      mkdirSync(to, { recursive: true });
      renameSync(this.dir(id), join(to, `${id}-${new Date().toISOString().replace(/[:.]/g, "-")}`));
    }
    r.removedAt = new Date().toISOString();
    r.invite = null;
    this.save(list);
    this.onRemoved?.(id);
    log(`spaces: space ${id} removed by ${by} (its folder kept in removed-spaces)`);
    return true;
  }

  /** Called after a space is removed (the sign-in records of its AI connections go with it). */
  onRemoved: ((id: string) => void) | null = null;

  /** The invitation behind a link, while it can still be used. */
  inviteFor(token: string): SpaceRecord | null {
    if (!/^inv_[A-Za-z0-9_-]{20,80}$/.test(token)) return null;
    const h = Buffer.from(sha(token));
    for (const r of this.live()) {
      if (r.readyAt || !r.invite || Date.parse(r.invite.expiresAt) <= Date.now()) continue;
      if (timingSafeEqual(Buffer.from(r.invite.hash), h)) return r;
    }
    return null;
  }

  /** Opens the invitation: makes the empty space and its admin key (returned once). The link stops working. */
  accept(token: string): { id: string; name: string; key: string } | null {
    const inv = this.inviteFor(token);
    if (!inv) return null;
    const list = this.records();
    const r = list.find((x) => x.id === inv.id)!;
    r.readyAt = new Date().toISOString();
    r.invite = null;
    this.save(list); // first, so the link cannot be used twice
    const rt = this.runtime(r.id)!;
    // A new space starts with accounts only: its owner's key is never shown and opens nothing by itself.
    rt.svc.store.personKeyPolicy();
    const key = rt.svc.store.createKey("owner", { scopes: ALL_SCOPES, kind: "person", source: "cli", createdBy: "invitation" });
    log(`spaces: space ${r.id} made from its invitation`);
    return { id: r.id, name: r.name, key };
  }

  /** A ready space's runtime (opened on first use). Not for disabled or removed spaces. */
  runtime(id: string): SpaceRuntime | null {
    const r = this.live().find((x) => x.id === id);
    if (!r || !r.readyAt) return null;
    const have = this.open.get(id);
    if (have) return have;
    const dir = this.dir(id);
    mkdirSync(dir, { recursive: true });
    const store = new Store(join(dir, "finance.db"));
    const own = new OwnLedger({ path: join(dir, "ledger.db") });
    const books = new EditedLedger(own, store, async () => new Set((await own.categories()).income));
    // No settings from the server's variables: those are the first space's. What the server may send
    // out (FINANCE_NEWS) is the whole server's.
    const svc = new FinanceService(store, books, null, { FINANCE_NEWS: process.env.FINANCE_NEWS });
    const inv = new OwnInvestments(join(dir, "ledger.db"), svc.marketFeed());
    svc.investments = inv;
    svc.storage = {
      status: () => ({ ledger: own.counts(), investments: inv.counts(), backup: null }),
    };
    const app = this.makeApp(svc, id);
    const rt: SpaceRuntime = {
      id,
      svc,
      app,
      close: async () => {
        await books.close();
        inv.close();
        store.close();
      },
    };
    this.open.set(id, rt);
    // The daily backup of its ledger, in its own folder; the server's log says only ok or failed.
    const backup = () => {
      const ok = inSpace(id, () => backupNow({ own, dataDir: dir, log: () => undefined, record: false }));
      if (!ok) process.stdout.write(`space ${id}: daily backup failed\n`);
    };
    backup();
    this.timers.push(setInterval(() => this.open.get(id) === rt && backup(), 24 * 3600_000).unref());
    return rt;
  }

  /** The space a key or sign-in belongs to: its id and whether it is switched off, or null (the first space). */
  spaceOfKey(key: string): { id: string; disabled: boolean } | null {
    if (!key.startsWith("fin_")) return null;
    for (const r of this.live()) {
      if (!r.readyAt) continue;
      const rt = this.runtime(r.id);
      if (rt?.svc.store.ownsKey(key)) return { id: r.id, disabled: r.disabled };
    }
    return null;
  }

  isDisabled(id: string): boolean {
    return this.live().find((r) => r.id === id)?.disabled ?? true;
  }

  /** Opens every ready space at start, so the first request of each does not wait. */
  openAll() {
    for (const r of this.live()) if (r.readyAt) this.runtime(r.id);
  }

  async closeAll() {
    for (const t of this.timers) clearInterval(t);
    for (const rt of this.open.values()) await rt.close();
    this.open.clear();
  }
}
