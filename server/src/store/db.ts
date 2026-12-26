import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Coverage } from "../parse/insurance.js";
import { log } from "../log.js";

/** What a key may do. Each MCP tool and HTTP route needs one of these. */
export const SCOPES = ["read", "import", "reports", "categorize", "investments", "admin"] as const;
export type Scope = (typeof SCOPES)[number];
export const SCOPE_INFO: Record<Scope, string> = {
  read: "Read the dashboard, transactions, accounts, insurance, holdings and reports",
  import: "Upload bank, card and insurance files",
  reports: "Write reports",
  categorize: "Change payee categories",
  investments: "Record investment activity and manual prices",
  admin: "Manage access keys, people and spaces",
};
/** Scopes of keys that predate scopes (FINANCE_KEY_<NAME> variables and CLI keys without --scopes). */
export const DEFAULT_SCOPES: Scope[] = ["read", "import", "reports", "categorize", "investments"];

export function parseScopes(input: string | string[] | null | undefined): Scope[] {
  const list = Array.isArray(input) ? input : String(input ?? "").split(",");
  const out = new Set<Scope>();
  for (const raw of list) {
    const v = raw.trim().toLowerCase();
    if (!v) continue;
    if (!(SCOPES as readonly string[]).includes(v)) throw new Error(`Unknown scope "${v}". Scopes: ${SCOPES.join(", ")}`);
    out.add(v as Scope);
  }
  return SCOPES.filter((sc) => out.has(sc));
}

export interface ApiKey {
  id: number;
  name: string;
  /** The key's public prefix (fin_xxxxxxxx), safe to show; null for keys made before prefixes. */
  prefix: string | null;
  scopes: Scope[];
  source: "variable" | "admin" | "cli" | "self" | "oauth";
  createdBy: string | null;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
  /** "person" signs in to the site; "connection" is used by a tool or app. Unset on older keys. */
  kind: "person" | "connection" | null;
  /** The person whose own connection key this is (made by them on the site), or null. */
  owner: string | null;
  /** The app's OAuth client, for a connection approved through sign-in. */
  oauthClient: string | null;
}

export interface Principal {
  name: string;
  scopes: Scope[];
  /** "person" signs in to the site; "connection" is a tool's. Unset on older keys. */
  kind?: "person" | "connection" | null;
  /** For a key a person made for their own tools: that person's key name. */
  owner?: string | null;
}

export interface TxnEdit { payee: string | null; category: string | null; amount: number | null; date: string | null; notes: string | null; editedBy: string; editedAt: string }

export type PlannedStatus = "suggested" | "confirmed" | "dismissed" | "cancelled" | "done";
/** A cost expected on a date (from the calendar or added by hand). Amounts are agorot. */
export interface PlannedExpense {
  id: number;
  title: string;
  date: string;
  /** The confirmed amount; null until someone confirms one. */
  amount: number | null;
  /** What past spending on similar things suggests (never counted until confirmed). */
  suggestedAmount: number | null;
  category: string | null;
  source: string;
  /** An opaque reference to the source item (a calendar event's id), so a second read finds it again. */
  sourceRef: string | null;
  status: PlannedStatus;
  /** When the real charge arrived: "date|payee|amount" of the transaction that paid it. */
  matched: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Report {
  id: number;
  createdAt: string;
  author: string;
  kind: string;
  title: string;
  body: string;
  data: unknown;
}

export interface ImportLogEntry {
  id: number;
  createdAt: string;
  author: string;
  fileName: string;
  source: string;
  added: number;
  duplicates: number;
  dateFrom: string | null;
  dateTo: string | null;
}

const hash = (key: string) => createHash("sha256").update(key).digest("hex");
const now = () => new Date().toISOString();

/**
 * The server's own small database: access keys, reports and an import log.
 * Lives on the server's volume only (reports are private by design).
 */
export class Store {
  readonly db: DatabaseSync;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS person_invites (
        token_hash TEXT PRIMARY KEY,
        principal TEXT NOT NULL,
        created_by TEXT,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        used_at TEXT
      );
      CREATE TABLE IF NOT EXISTS api_keys (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        key_hash TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        revoked_at TEXT,
        last_used_at TEXT
      );
      CREATE TABLE IF NOT EXISTS reports (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        created_at TEXT NOT NULL,
        author TEXT NOT NULL,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        data_json TEXT
      );
      CREATE INDEX IF NOT EXISTS reports_kind ON reports(kind, id);
      CREATE TABLE IF NOT EXISTS import_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        created_at TEXT NOT NULL,
        author TEXT NOT NULL,
        file_name TEXT NOT NULL,
        source TEXT NOT NULL,
        added INTEGER NOT NULL,
        duplicates INTEGER NOT NULL,
        date_from TEXT,
        date_to TEXT
      );
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS insurance_imports (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        created_at TEXT NOT NULL,
        author TEXT NOT NULL,
        file_name TEXT NOT NULL,
        as_of TEXT,
        coverages INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS alert_seen (key TEXT PRIMARY KEY, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS goals (
        id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, target REAL NOT NULL, source TEXT NOT NULL,
        current REAL, deadline TEXT, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS pension_products (id INTEGER PRIMARY KEY AUTOINCREMENT, data_json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS pension_market (kind TEXT PRIMARY KEY, data_json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS holding_names (symbol TEXT PRIMARY KEY, name TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS news_terms (symbol TEXT PRIMARY KEY, query TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS card_charges (imported_id TEXT PRIMARY KEY, charge_date TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS txn_edits (key TEXT PRIMARY KEY, payee TEXT, category TEXT, amount INTEGER, date TEXT, notes TEXT, edited_by TEXT NOT NULL, edited_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS planned_expenses (
        id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, date TEXT NOT NULL, amount INTEGER,
        suggested_amount INTEGER, category TEXT, source TEXT NOT NULL, source_ref TEXT UNIQUE,
        status TEXT NOT NULL, matched TEXT, created_by TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS insurance_coverages (
        import_id INTEGER NOT NULL REFERENCES insurance_imports(id),
        data_json TEXT NOT NULL
      );
    `);
    this.migrateKeys();
  }

  plannedExpenses(): PlannedExpense[] {
    return this.db
      .prepare(
        `SELECT id, title, date, amount, suggested_amount AS suggestedAmount, category, source, source_ref AS sourceRef, status, matched, created_by AS createdBy, created_at AS createdAt, updated_at AS updatedAt
         FROM planned_expenses ORDER BY date, id`,
      )
      .all() as never[];
  }

  /**
   * Adds planned expenses, or updates ones already known by their sourceRef. A dismissed one stays
   * dismissed, and a confirmed one keeps its confirmed amount: only its date and title follow the
   * source (an event moved in the calendar). Returns what happened to each.
   */
  upsertPlanned(items: Array<{ title: string; date: string; category?: string | null; suggestedAmount?: number | null; amount?: number | null; source: string; sourceRef?: string | null; status?: PlannedStatus }>, by: string) {
    const now = new Date().toISOString();
    const out: Array<{ id: number; result: "added" | "updated" | "unchanged" | "kept dismissed" }> = [];
    for (const it of items) {
      const old = it.sourceRef ? (this.db.prepare("SELECT * FROM planned_expenses WHERE source_ref = ?").get(it.sourceRef) as Record<string, unknown> | undefined) : undefined;
      if (old) {
        if (old.status === "dismissed") { out.push({ id: Number(old.id), result: "kept dismissed" }); continue; }
        const status = old.status === "cancelled" ? "suggested" : String(old.status);
        const changed = old.title !== it.title || old.date !== it.date || status !== old.status || (old.status === "suggested" && (it.suggestedAmount ?? null) !== old.suggested_amount);
        if (changed)
          this.db
            .prepare("UPDATE planned_expenses SET title = ?, date = ?, status = ?, suggested_amount = CASE WHEN status = 'suggested' THEN ? ELSE suggested_amount END, category = COALESCE(category, ?), updated_at = ? WHERE id = ?")
            .run(it.title, it.date, status, it.suggestedAmount ?? null, it.category ?? null, now, Number(old.id));
        out.push({ id: Number(old.id), result: changed ? "updated" : "unchanged" });
        continue;
      }
      const r = this.db
        .prepare("INSERT INTO planned_expenses (title, date, amount, suggested_amount, category, source, source_ref, status, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(it.title, it.date, it.amount ?? null, it.suggestedAmount ?? null, it.category ?? null, it.source, it.sourceRef ?? null, it.status ?? (it.amount != null ? "confirmed" : "suggested"), by, now, now);
      out.push({ id: Number(r.lastInsertRowid), result: "added" });
    }
    return out;
  }

  /** Changes one planned expense: confirm with an amount, change it, dismiss it. */
  updatePlanned(id: number, patch: { title?: string; date?: string; amount?: number | null; category?: string | null; status?: PlannedStatus; matched?: string | null }): PlannedExpense | null {
    const cur = this.plannedExpenses().find((p) => p.id === id);
    if (!cur) return null;
    const next = { ...cur, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) } as PlannedExpense;
    this.db
      .prepare("UPDATE planned_expenses SET title = ?, date = ?, amount = ?, category = ?, status = ?, matched = ?, updated_at = ? WHERE id = ?")
      .run(next.title, next.date, next.amount ?? null, next.category ?? null, next.status, next.matched ?? null, new Date().toISOString(), id);
    return this.plannedExpenses().find((p) => p.id === id) ?? null;
  }

  /** Calendar items in [from, to] that the latest calendar read didn't return any more: cancelled. */
  cancelMissing(source: string, from: string, to: string, seenRefs: string[]): number {
    const seen = new Set(seenRefs);
    let n = 0;
    for (const p of this.plannedExpenses()) {
      if (p.source !== source || !p.sourceRef || seen.has(p.sourceRef) || p.date < from || p.date > to) continue;
      if (p.status !== "suggested" && p.status !== "confirmed") continue;
      this.updatePlanned(p.id, { status: "cancelled" });
      n++;
    }
    return n;
  }

  // ---- people: accounts, invitations, personal keys -----------------------

  /**
   * Whether a person's own key still works as a key (on /mcp, the API and scripts). "allowed" on a
   * store that had people's keys before accounts existed, so nothing connected stops on update; the
   * admin switches it off once every agent has a connection key of its own. "off" on a new store:
   * people sign in with their account, and their key only opens the account once.
   */
  personKeyPolicy(): "allowed" | "off" {
    const v = this.getMeta("person_keys");
    if (v === "allowed" || v === "off") return v;
    const legacy = (this.db.prepare("SELECT count(*) AS n FROM api_keys WHERE revoked_at IS NULL AND owner IS NULL AND (kind = 'person' OR (kind IS NULL AND ',' || scopes || ',' LIKE '%,admin,%'))").get() as { n: number }).n > 0;
    const set = legacy ? "allowed" : "off";
    this.setMeta("person_keys", set);
    return set;
  }
  setPersonKeyPolicy(v: "allowed" | "off") {
    this.setMeta("person_keys", v);
  }

  /** Records that a person's own key was used on /mcp (at most once a minute), so the settings can point at it. */
  notePersonKeyOnMcp(name: string) {
    const m = this.personKeysOnMcp();
    const last = m[name];
    if (last && Date.now() - Date.parse(last) < 60_000) return;
    m[name] = now();
    this.setMeta("person_keys_on_mcp", JSON.stringify(m));
  }
  personKeysOnMcp(): Record<string, string> {
    try {
      return JSON.parse(this.getMeta("person_keys_on_mcp") ?? "{}") as Record<string, string>;
    } catch {
      return {};
    }
  }

  /**
   * An invitation for a person to join this space: their entry (a person key whose secret is never
   * shown) is made now, and the link lets them make the account for it. Returns the link's secret once.
   */
  invitePerson(name: string, scopes: Scope[], by: string, days = 7): { token: string; expiresAt: string } {
    if (scopes.includes("admin") && !scopes.includes("read")) throw new Error("Pick what the person may do");
    this.createKey(name, { scopes, kind: "person", createdBy: by, source: "admin" });
    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + days * 86_400_000).toISOString();
    this.db.prepare("INSERT INTO person_invites (token_hash, principal, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?)").run(hash(token), name, by, now(), expiresAt);
    return { token, expiresAt };
  }
  /** A new link for a person who hasn't used theirs (the old one stops working). */
  reinvitePerson(name: string, by: string, days = 7): { token: string; expiresAt: string } | null {
    if (!this.principalByName(name)) return null;
    this.db.prepare("DELETE FROM person_invites WHERE principal = ? AND used_at IS NULL").run(name);
    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + days * 86_400_000).toISOString();
    this.db.prepare("INSERT INTO person_invites (token_hash, principal, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?)").run(hash(token), name, by, now(), expiresAt);
    return { token, expiresAt };
  }
  /** The person an unused, unexpired invitation is for, or null. */
  personInvite(token: string): { principal: string; expiresAt: string } | null {
    if (!/^[A-Za-z0-9_-]{30,80}$/.test(token)) return null;
    const r = this.db.prepare("SELECT principal, expires_at, used_at FROM person_invites WHERE token_hash = ?").get(hash(token)) as
      | { principal: string; expires_at: string; used_at: string | null }
      | undefined;
    if (!r || r.used_at || Date.parse(r.expires_at) <= Date.now() || !this.principalByName(r.principal)) return null;
    return { principal: r.principal, expiresAt: r.expires_at };
  }
  usePersonInvite(token: string) {
    this.db.prepare("UPDATE person_invites SET used_at = ? WHERE token_hash = ?").run(now(), hash(token));
  }
  /** People invited who haven't made their account yet, by name, with when their link stops. */
  openInvites(): Map<string, string> {
    const rows = this.db.prepare("SELECT principal, expires_at FROM person_invites WHERE used_at IS NULL").all() as Array<{ principal: string; expires_at: string }>;
    return new Map(rows.map((r) => [r.principal, r.expires_at]));
  }

  getMeta(key: string): string | null {
    return (this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined)?.value ?? null;
  }

  setMeta(key: string, value: string) {
    this.db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }

  /** Bill date of each card line, by its import id (see NormalizedTxn.chargeDate). */
  /** Alert keys not seen before; marks them seen. */
  newAlertKeys(keys: string[]): Set<string> {
    const fresh = new Set<string>();
    const has = this.db.prepare("SELECT 1 FROM alert_seen WHERE key = ?");
    const add = this.db.prepare("INSERT OR IGNORE INTO alert_seen (key, created_at) VALUES (?, ?)");
    const now = new Date().toISOString();
    for (const k of keys) {
      if (has.get(k)) continue;
      add.run(k, now);
      fresh.add(k);
    }
    return fresh;
  }

  goals(): Array<{ id: number; name: string; target: number; source: string; current: number | null; deadline: string | null; createdAt: string }> {
    return (this.db.prepare("SELECT id, name, target, source, current, deadline, created_at AS createdAt FROM goals ORDER BY id").all() as never[]);
  }

  /** Adds a goal, or changes the one with the same name. */
  setGoal(g: { name: string; target: number; source: string; current?: number | null; deadline?: string | null }) {
    this.db
      .prepare(
        `INSERT INTO goals (name, target, source, current, deadline, created_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(name) DO UPDATE SET target = excluded.target, source = excluded.source, current = excluded.current, deadline = excluded.deadline`,
      )
      .run(g.name, g.target, g.source, g.current ?? null, g.deadline ?? null, new Date().toISOString());
  }

  deleteGoal(name: string): boolean {
    return Number(this.db.prepare("DELETE FROM goals WHERE name = ?").run(name).changes) > 0;
  }

  pensionProducts<T>(): T[] {
    return (this.db.prepare("SELECT data_json FROM pension_products ORDER BY id").all() as Array<{ data_json: string }>).map((r) => JSON.parse(r.data_json) as T);
  }

  /** Replaces the list of pension and savings products. */
  setPensionProducts(items: unknown[]) {
    this.db.exec("BEGIN");
    try {
      this.db.exec("DELETE FROM pension_products");
      const ins = this.db.prepare("INSERT INTO pension_products (data_json) VALUES (?)");
      for (const it of items) ins.run(JSON.stringify(it));
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  pensionMarket<T>(): T[] {
    return (this.db.prepare("SELECT data_json FROM pension_market").all() as Array<{ data_json: string }>).map((r) => JSON.parse(r.data_json) as T);
  }

  setPensionMarket(items: Array<{ kind: string }>) {
    const up = this.db.prepare("INSERT INTO pension_market (kind, data_json) VALUES (?, ?) ON CONFLICT(kind) DO UPDATE SET data_json = excluded.data_json");
    for (const it of items) up.run(it.kind, JSON.stringify(it));
  }

  /** Readable names for holdings whose name is a code (a GF_ symbol for a fund with no price feed), by symbol or name. */
  holdingNames(): Map<string, string> {
    const rows = this.db.prepare("SELECT symbol, name FROM holding_names").all() as Array<{ symbol: string; name: string }>;
    return new Map(rows.map((r) => [r.symbol, r.name]));
  }

  setHoldingNames(items: Array<{ symbol: string; name: string }>) {
    const up = this.db.prepare("INSERT INTO holding_names (symbol, name) VALUES (?, ?) ON CONFLICT(symbol) DO UPDATE SET name = excluded.name");
    const del = this.db.prepare("DELETE FROM holding_names WHERE symbol = ?");
    for (const it of items) (it.name.trim() ? up.run(it.symbol, it.name.trim()) : del.run(it.symbol));
  }

  /** Search words for investment news, by holding symbol or name. */
  newsTerms(): Map<string, string> {
    const rows = this.db.prepare("SELECT symbol, query FROM news_terms").all() as Array<{ symbol: string; query: string }>;
    return new Map(rows.map((r) => [r.symbol, r.query]));
  }

  setNewsTerms(items: Array<{ symbol: string; query: string }>) {
    const up = this.db.prepare("INSERT INTO news_terms (symbol, query) VALUES (?, ?) ON CONFLICT(symbol) DO UPDATE SET query = excluded.query");
    const del = this.db.prepare("DELETE FROM news_terms WHERE symbol = ?");
    for (const it of items) (it.query.trim() ? up.run(it.symbol, it.query.trim()) : del.run(it.symbol));
  }

  /** Edits made in the table, by row key. A null field was not edited. */
  txnEdits(): Map<string, TxnEdit> {
    const out = new Map<string, TxnEdit>();
    for (const r of this.db.prepare("SELECT * FROM txn_edits").all() as Array<Record<string, string | number | null>>) {
      out.set(String(r.key), { payee: r.payee as string | null, category: r.category as string | null, amount: r.amount as number | null, date: r.date as string | null, notes: r.notes as string | null, editedBy: String(r.edited_by), editedAt: String(r.edited_at) });
    }
    return out;
  }
  /** Saves an edit; fields set to undefined keep what was there, null takes that field's edit off. */
  setTxnEdit(key: string, patch: Partial<Pick<TxnEdit, "payee" | "category" | "amount" | "date" | "notes">>, by: string): TxnEdit | null {
    const cur = this.txnEdits().get(key);
    const next = { payee: cur?.payee ?? null, category: cur?.category ?? null, amount: cur?.amount ?? null, date: cur?.date ?? null, notes: cur?.notes ?? null };
    for (const k of ["payee", "category", "amount", "date", "notes"] as const) if (patch[k] !== undefined) (next as Record<string, unknown>)[k] = patch[k];
    if (Object.values(next).every((v) => v == null)) {
      this.db.prepare("DELETE FROM txn_edits WHERE key = ?").run(key);
      return null;
    }
    const at = new Date().toISOString();
    this.db.prepare("INSERT INTO txn_edits(key, payee, category, amount, date, notes, edited_by, edited_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET payee = excluded.payee, category = excluded.category, amount = excluded.amount, date = excluded.date, notes = excluded.notes, edited_by = excluded.edited_by, edited_at = excluded.edited_at")
      .run(key, next.payee, next.category, next.amount, next.date, next.notes, by, at);
    return { ...next, editedBy: by, editedAt: at };
  }

  chargeDates(): Map<string, string> {
    const rows = this.db.prepare("SELECT imported_id, charge_date FROM card_charges").all() as Array<{ imported_id: string; charge_date: string }>;
    return new Map(rows.map((r) => [r.imported_id, r.charge_date]));
  }

  /** Records bill dates; a line already recorded keeps its date. */
  recordChargeDates(pairs: Array<[string, string]>) {
    const ins = this.db.prepare("INSERT OR IGNORE INTO card_charges (imported_id, charge_date) VALUES (?, ?)");
    this.db.exec("BEGIN");
    try {
      for (const [id, date] of pairs) ins.run(id, date);
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  private migrateKeys() {
    const cols = new Set((this.db.prepare("PRAGMA table_info(api_keys)").all() as Array<{ name: string }>).map((c) => c.name));
    const add = (name: string, type: string) => {
      if (!cols.has(name)) this.db.exec(`ALTER TABLE api_keys ADD COLUMN ${name} ${type}`);
    };
    add("prefix", "TEXT");
    add("scopes", "TEXT");
    add("expires_at", "TEXT");
    add("created_by", "TEXT");
    // A connection key a person made for their own tools: it works only while that person's key
    // does, and never with more than that person may do now.
    add("owner", "TEXT");
    // The OAuth client a connection key was approved for, when it came from a sign-in.
    add("oauth_client", "TEXT");
    add("kind", "TEXT");
    add("source", "TEXT");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS env_keys (name TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS key_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        actor TEXT NOT NULL,
        action TEXT NOT NULL,
        key_name TEXT NOT NULL,
        detail TEXT
      );
    `);
  }

  private keyEvent(actor: string, action: string, keyName: string, detail?: string) {
    log(`key ${action}: ${keyName} by ${actor}${detail ? ` (${detail})` : ""}`);
    this.db.prepare("INSERT INTO key_events (at, actor, action, key_name, detail) VALUES (?, ?, ?, ?, ?)").run(now(), actor, action, keyName, detail ?? null);
  }

  keyEvents(limit = 50): Array<{ at: string; actor: string; action: string; keyName: string; detail: string | null }> {
    return (this.db.prepare("SELECT at, actor, action, key_name, detail FROM key_events ORDER BY id DESC LIMIT ?").all(limit) as Array<Record<string, unknown>>).map((r) => ({
      at: String(r.at),
      actor: String(r.actor),
      action: String(r.action),
      keyName: String(r.key_name),
      detail: (r.detail as string) ?? null,
    }));
  }

  // ---- tags -------------------------------------------------------------

  /**
   * A short, stable tag for an identifier that must not be stored (an ID or policy number):
   * keyed with a random secret kept only in this database, so it cannot be reversed by guessing.
   */
  tag(kind: string, value: string): string {
    let row = this.db.prepare("SELECT value FROM meta WHERE key = 'tag_secret'").get() as { value: string } | undefined;
    if (!row) {
      this.db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('tag_secret', ?)").run(randomBytes(32).toString("hex"));
      row = this.db.prepare("SELECT value FROM meta WHERE key = 'tag_secret'").get() as { value: string };
    }
    return createHmac("sha256", row.value).update(`${kind}:${value.trim()}`).digest("base64url").slice(0, 12);
  }

  // ---- insurance ----------------------------------------------------------

  /** Saves one insurance-portfolio export; the newest one is the current picture. */
  saveInsurance(e: { author: string; fileName: string; asOf: string | null; coverages: Coverage[] }): number {
    const r = this.db
      .prepare("INSERT INTO insurance_imports (created_at, author, file_name, as_of, coverages) VALUES (?, ?, ?, ?, ?)")
      .run(now(), e.author, e.fileName, e.asOf, e.coverages.length);
    const id = Number(r.lastInsertRowid);
    const ins = this.db.prepare("INSERT INTO insurance_coverages (import_id, data_json) VALUES (?, ?)");
    for (const c of e.coverages) ins.run(id, JSON.stringify(c));
    return id;
  }

  latestInsurance(): { asOf: string | null; importedAt: string; coverages: Coverage[] } | null {
    const row = this.db.prepare("SELECT id, as_of, created_at FROM insurance_imports ORDER BY id DESC LIMIT 1").get() as
      | { id: number; as_of: string | null; created_at: string }
      | undefined;
    if (!row) return null;
    const rows = this.db.prepare("SELECT data_json FROM insurance_coverages WHERE import_id = ?").all(row.id) as Array<{ data_json: string }>;
    return { asOf: row.as_of, importedAt: row.created_at, coverages: rows.map((r) => JSON.parse(r.data_json) as Coverage) };
  }

  // ---- keys -------------------------------------------------------------

  /**
   * Creates a key for one person or agent: `fin_<8-character prefix>_<43 random characters>`
   * (256 bits from the OS's secure random source). Only its SHA-256 is stored, and the plain key is
   * returned once. The prefix is stored too, so a key can be recognised in a list without the secret.
   */
  createKey(
    name: string,
    opts: { scopes?: Scope[]; expiresInDays?: number | null; createdBy?: string; source?: "admin" | "cli" | "self" | "oauth"; kind?: "person" | "connection"; owner?: string; oauthClient?: string } = {},
  ): string {
    if (!/^[\p{L}\p{N}_.\- ]{1,40}$/u.test(name) || !name.trim()) throw new Error("Key name: 1-40 letters (any language), digits, space, dot, dash or underscore");
    const scopes = opts.scopes ?? DEFAULT_SCOPES;
    if (scopes.length === 0) throw new Error("A key needs at least one scope");
    if (opts.kind === "connection" && scopes.includes("admin")) throw new Error("An agent's connection key can't manage people, keys or spaces (admin).");
    if (opts.expiresInDays != null && !(opts.expiresInDays >= 1 && opts.expiresInDays <= 3650)) throw new Error("Expiry: 1 to 3650 days");
    const existing = this.db.prepare("SELECT revoked_at FROM api_keys WHERE name = ?").get(name) as { revoked_at: string | null } | undefined;
    if (existing && !existing.revoked_at) throw new Error(`An active key named "${name}" exists; revoke it first or pick another name`);
    if (existing) this.db.prepare("DELETE FROM api_keys WHERE name = ?").run(name);
    const prefix = `fin_${randomBytes(6).toString("base64url").replace(/[-_]/g, "x").slice(0, 8)}`;
    const key = `${prefix}_${randomBytes(32).toString("base64url")}`;
    const expiresAt = opts.expiresInDays ? new Date(Date.now() + opts.expiresInDays * 86400000).toISOString() : null;
    this.db
      .prepare("INSERT INTO api_keys (name, key_hash, created_at, prefix, scopes, expires_at, created_by, source, kind, owner, oauth_client) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(name, hash(key), now(), prefix, scopes.join(","), expiresAt, opts.createdBy ?? null, opts.source ?? "cli", opts.kind ?? null, opts.owner ?? null, opts.oauthClient ?? null);
    this.keyEvent(opts.createdBy ?? "cli", "created", name, `scopes ${scopes.join(",")}${expiresAt ? `, expires ${expiresAt.slice(0, 10)}` : ""}`);
    return key;
  }

  /**
   * Keys kept in the hosting provider's variables (FINANCE_KEY_<NAME>=fin_…): each is made active
   * under its name with the default scopes (plus admin for names in `adminNames`), and a key that
   * was set this way but is no longer in the variables is revoked. The plain keys live only in the
   * provider's variables; this database keeps their hashes. Keys made on the server are untouched.
   */
  syncEnvKeys(env: Record<string, string | undefined>, adminNames: string[] = []): { active: string[]; revoked: string[] } {
    const admins = new Set(adminNames.map((n) => n.trim().toLowerCase()).filter(Boolean));
    const wanted = new Map<string, string>();
    for (const [k, v] of Object.entries(env)) {
      const m = /^FINANCE_KEY_([A-Za-z0-9_]{1,40})$/.exec(k);
      if (m && v && /^fin_[A-Za-z0-9_-]{32,}$/.test(v)) wanted.set(m[1].toLowerCase(), v);
    }
    const active: string[] = [];
    for (const [name, key] of wanted) {
      const h = hash(key);
      const scopes = [...DEFAULT_SCOPES, ...(admins.has(name) ? (["admin"] as Scope[]) : [])].join(",");
      const row = this.db.prepare("SELECT id, source, key_hash, revoked_at FROM api_keys WHERE name = ?").get(name) as
        | { id: number; source: string | null; key_hash: string; revoked_at: string | null }
        | undefined;
      if (row && row.source && row.source !== "variable") continue; // a key made on the server owns this name
      // Revoked on the server: stays revoked while the variable holds the same key; a new value
      // in the variable (a rotated key) makes it active again.
      if (row?.revoked_at && row.key_hash === h) continue;
      if (!row) {
        this.db
          .prepare("INSERT INTO api_keys (name, key_hash, created_at, scopes, source) VALUES (?, ?, ?, ?, 'variable')")
          .run(name, h, now(), scopes);
      } else {
        this.db.prepare("UPDATE api_keys SET key_hash = ?, revoked_at = NULL, scopes = ?, source = 'variable' WHERE id = ?").run(h, scopes, row.id);
      }
      this.db.prepare("INSERT OR IGNORE INTO env_keys (name) VALUES (?)").run(name);
      active.push(name);
    }
    const revoked: string[] = [];
    for (const r of this.db.prepare("SELECT name FROM env_keys").all() as Array<{ name: string }>) {
      if (wanted.has(r.name)) continue;
      const row = this.db.prepare("SELECT source FROM api_keys WHERE name = ?").get(r.name) as { source: string | null } | undefined;
      if ((!row?.source || row.source === "variable") && this.revokeKey(r.name, "variables")) revoked.push(r.name);
      this.db.prepare("DELETE FROM env_keys WHERE name = ?").run(r.name);
    }
    return { active, revoked };
  }

  /** Who holds this key and what it may do, or null for an unknown, revoked or expired key. */
  authorize(key: string | undefined): Principal | null {
    if (!key || !key.startsWith("fin_") || key.length > 200) return null;
    const h = hash(key);
    const row = this.db
      .prepare("SELECT id, name, key_hash, revoked_at, expires_at, scopes, last_used_at, kind, owner FROM api_keys WHERE key_hash = ?")
      .get(h) as
      | { id: number; name: string; key_hash: string; revoked_at: string | null; expires_at: string | null; scopes: string | null; last_used_at: string | null; kind: string | null; owner: string | null }
      | undefined;
    if (!row || row.revoked_at) return null;
    if (!timingSafeEqual(Buffer.from(row.key_hash), Buffer.from(h))) return null;
    if (row.expires_at && Date.parse(row.expires_at) <= Date.now()) return null;
    // Recorded at most once a minute, so busy clients don't write on every request.
    if (!row.last_used_at || Date.now() - Date.parse(row.last_used_at) > 60_000) {
      this.db.prepare("UPDATE api_keys SET last_used_at = ? WHERE id = ?").run(now(), row.id);
    }
    return this.principalOf(row);
  }

  /** The id of the active key with this name, or null. */
  keyIdByName(name: string): number | null {
    const r = this.db.prepare("SELECT id FROM api_keys WHERE name = ? AND revoked_at IS NULL").get(name) as { id: number } | undefined;
    return r?.id ?? null;
  }

  /** Whether this store issued the key (active or not), without recording a use: which space a key belongs to. */
  ownsKey(key: string): boolean {
    if (!key.startsWith("fin_") || key.length > 200) return false;
    return !!this.db.prepare("SELECT 1 FROM api_keys WHERE key_hash = ?").get(hash(key));
  }

  /** What a key may do now, by its name (for a sign-in made with that key), or null if it no longer works. */
  principalByName(name: string, id?: number | null): Principal | null {
    const row = this.db.prepare("SELECT id, revoked_at, expires_at, scopes, kind, owner, name FROM api_keys WHERE name = ?").get(name) as
      | { id: number; name: string; revoked_at: string | null; expires_at: string | null; scopes: string | null; kind: string | null; owner: string | null }
      | undefined;
    if (!row || row.revoked_at || (row.expires_at && Date.parse(row.expires_at) <= Date.now())) return null;
    // A sign-in is tied to the key it was approved with: a new key later given the same name is not it.
    if (id != null && row.id !== id) return null;
    return this.principalOf(row);
  }

  private principalOf(row: { name: string; scopes: string | null; kind: string | null; owner: string | null }): Principal | null {
    let scopes = row.scopes == null ? DEFAULT_SCOPES : parseScopes(row.scopes);
    if (row.owner) {
      // The owner's key must still work, and this key may do no more than the owner may now.
      const o = this.db.prepare("SELECT revoked_at, expires_at, scopes, kind FROM api_keys WHERE name = ?").get(row.owner) as
        | { revoked_at: string | null; expires_at: string | null; scopes: string | null; kind: string | null }
        | undefined;
      if (!o || o.revoked_at || o.kind === "connection" || (o.expires_at && Date.parse(o.expires_at) <= Date.now())) return null;
      const ownerScopes = new Set(o.scopes == null ? DEFAULT_SCOPES : parseScopes(o.scopes));
      scopes = scopes.filter((s) => ownerScopes.has(s) && s !== "admin");
      if (!scopes.length) return null;
    }
    let kind: "person" | "connection" | null = row.kind === "person" || row.kind === "connection" ? row.kind : null;
    // An agent's key never manages people, keys or spaces, whatever an older version stored on it.
    if (kind === "connection") scopes = scopes.filter((s) => s !== "admin");
    // A key of no stated kind that manages (an admin's key from before kinds existed) is a person's.
    else if (kind === null && !row.owner && scopes.includes("admin")) kind = "person";
    if (!scopes.length) return null;
    return { name: row.name, scopes, kind, owner: row.owner };
  }

  /** A free key name made from `base` (letters, digits, spaces, dot, dash and underscore only). */
  freeKeyName(base: string): string {
    const clean = base.replace(/[^\p{L}\p{N}_.\- ]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 34) || "connection";
    const taken = (n: string) => !!this.db.prepare("SELECT 1 FROM api_keys WHERE name = ? AND revoked_at IS NULL").get(n);
    if (!taken(clean)) return clean;
    for (let i = 2; i < 1000; i++) if (!taken(`${clean} ${i}`)) return `${clean} ${i}`;
    throw new Error("No free name");
  }

  /** A person's own connection keys (made by them on the site). */
  ownKeys(owner: string): ApiKey[] {
    return this.listKeys().filter((k) => k.owner === owner && !k.revokedAt);
  }
  /**
   * A connection key a person makes for their own tools: only a person's key may, the scopes are
   * a subset of that person's (never admin), and it stops working when the person's key does.
   */
  createOwnKey(by: Principal, name: string, scopes: Scope[], expiresInDays: number | null = null): string {
    if (by.kind !== "person" || by.owner) throw new Error("Only a person's key can make keys of its own");
    const mine = new Set(by.scopes);
    const want = scopes.filter((s) => s !== "admin");
    if (!want.length) throw new Error(scopes.length ? "A key for your own tools can't manage keys or people (admin); pick what else it may do" : "Pick what the key may do");
    const over = want.filter((s) => !mine.has(s));
    if (over.length) throw new Error(`Your key cannot give: ${over.join(", ")}`);
    return this.createKey(name, { scopes: want, kind: "connection", owner: by.name, createdBy: by.name, source: "self", expiresInDays });
  }
  revokeOwnKey(by: Principal, name: string): boolean {
    const k = this.listKeys().find((x) => x.name === name && !x.revokedAt);
    if (!k || k.owner !== by.name) return false;
    return this.revokeKey(name, by.name);
  }

  /** The key's owner name, or null for an unknown, revoked or expired key. */
  authenticate(key: string | undefined): string | null {
    return this.authorize(key)?.name ?? null;
  }

  revokeKey(name: string, actor = "cli"): boolean {
    const res = this.db
      .prepare("UPDATE api_keys SET revoked_at = ? WHERE name = ? AND revoked_at IS NULL")
      .run(now(), name);
    const changed = Number(res.changes) > 0;
    if (changed) this.keyEvent(actor, "revoked", name);
    // A person's own connection keys go with them.
    for (const r of this.db.prepare("SELECT name FROM api_keys WHERE owner = ? AND revoked_at IS NULL").all(name) as Array<{ name: string }>) {
      this.revokeKey(r.name, `${actor} (with ${name})`);
    }
    return changed;
  }

  listKeys(): ApiKey[] {
    return (
      this.db
        .prepare("SELECT id, name, prefix, scopes, source, created_by, created_at, expires_at, revoked_at, last_used_at, kind, owner, oauth_client FROM api_keys ORDER BY id")
        .all() as Array<Record<string, unknown>>
    ).map((r) => ({
      id: Number(r.id),
      name: String(r.name),
      prefix: (r.prefix as string) ?? null,
      scopes: r.scopes == null ? DEFAULT_SCOPES : parseScopes(String(r.scopes)),
      source: ((r.source as string) ?? "cli") as ApiKey["source"],
      createdBy: (r.created_by as string) ?? null,
      createdAt: String(r.created_at),
      expiresAt: (r.expires_at as string) ?? null,
      revokedAt: (r.revoked_at as string) ?? null,
      lastUsedAt: (r.last_used_at as string) ?? null,
      kind: r.kind === "person" || r.kind === "connection" ? r.kind : null,
      owner: (r.owner as string) ?? null,
      oauthClient: (r.oauth_client as string) ?? null,
    }));
  }

  /** A copy of this database (VACUUM INTO), for a backup before a large change. */
  backupTo(path: string) {
    mkdirSync(dirname(path), { recursive: true });
    if (existsSync(path)) rmSync(path);
    this.db.exec(`VACUUM INTO '${path.replace(/'/g, "''")}'`);
  }

  /** Category names used elsewhere in the store follow a rename or merge (edits, planned expenses). */
  renameCategoryRefs(from: string, to: string): { edits: number; planned: number } {
    const e = this.db.prepare("UPDATE txn_edits SET category = ? WHERE category = ?").run(to, from) as { changes: number | bigint };
    const p = this.db.prepare("UPDATE planned_expenses SET category = ? WHERE category = ?").run(to, from) as { changes: number | bigint };
    return { edits: Number(e.changes), planned: Number(p.changes) };
  }

  /** Marks a key as a person's (signs in to the site) or a connection's. */
  setKeyKind(name: string, kind: "person" | "connection", by: string): boolean {
    const r = this.db.prepare("UPDATE api_keys SET kind = ? WHERE name = ? AND revoked_at IS NULL").run(kind, name);
    // Marked as an agent's: it loses managing (admin) for good, not only while marked.
    if (r.changes && kind === "connection") {
      const row = this.db.prepare("SELECT scopes FROM api_keys WHERE name = ? AND revoked_at IS NULL").get(name) as { scopes: string | null };
      const left = (row.scopes == null ? DEFAULT_SCOPES : parseScopes(row.scopes)).filter((s) => s !== "admin");
      this.db.prepare("UPDATE api_keys SET scopes = ? WHERE name = ? AND revoked_at IS NULL").run((left.length ? left : ["read"]).join(","), name);
    }
    if (r.changes) this.keyEvent(by, "kind", name, kind);
    return r.changes > 0;
  }

  // ---- reports ----------------------------------------------------------

  writeReport(r: { author: string; kind: string; title: string; body: string; data?: unknown }): Report {
    const createdAt = now();
    const res = this.db
      .prepare("INSERT INTO reports (created_at, author, kind, title, body, data_json) VALUES (?, ?, ?, ?, ?, ?)")
      .run(createdAt, r.author, r.kind, r.title, r.body, r.data === undefined ? null : JSON.stringify(r.data));
    return { id: Number(res.lastInsertRowid), createdAt, author: r.author, kind: r.kind, title: r.title, body: r.body, data: r.data ?? null };
  }

  private rowToReport(r: Record<string, unknown>): Report {
    return {
      id: Number(r.id),
      createdAt: String(r.created_at),
      author: String(r.author),
      kind: String(r.kind),
      title: String(r.title),
      body: String(r.body),
      data: r.data_json ? JSON.parse(String(r.data_json)) : null,
    };
  }

  /** Deletes every report of the given kinds (used for test output only). Returns how many. */
  deleteReportsOfKinds(kinds: string[]): number {
    if (!kinds.length) return 0;
    const res = this.db.prepare(`DELETE FROM reports WHERE kind IN (${kinds.map(() => "?").join(",")})`).run(...kinds);
    return Number(res.changes);
  }

  /** Newest report, optionally of one kind; `offset` 1 gives the one before it (for comparisons). */
  lastReport(kind?: string, offset = 0): Report | null {
    const row = (
      kind
        ? this.db.prepare("SELECT * FROM reports WHERE kind = ? ORDER BY id DESC LIMIT 1 OFFSET ?").get(kind, offset)
        : this.db.prepare("SELECT * FROM reports ORDER BY id DESC LIMIT 1 OFFSET ?").get(offset)
    ) as Record<string, unknown> | undefined;
    return row ? this.rowToReport(row) : null;
  }

  listReports(limit = 20, kind?: string): Array<Omit<Report, "body" | "data">> {
    const rows = (
      kind
        ? this.db.prepare("SELECT id, created_at, author, kind, title FROM reports WHERE kind = ? ORDER BY id DESC LIMIT ?").all(kind, limit)
        : this.db.prepare("SELECT id, created_at, author, kind, title FROM reports ORDER BY id DESC LIMIT ?").all(limit)
    ) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: Number(r.id),
      createdAt: String(r.created_at),
      author: String(r.author),
      kind: String(r.kind),
      title: String(r.title),
    }));
  }

  // ---- import log -------------------------------------------------------

  logImport(e: Omit<ImportLogEntry, "id" | "createdAt">): void {
    this.db
      .prepare(
        "INSERT INTO import_log (created_at, author, file_name, source, added, duplicates, date_from, date_to) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(now(), e.author, e.fileName, e.source, e.added, e.duplicates, e.dateFrom, e.dateTo);
  }

  lastImports(limit = 10): ImportLogEntry[] {
    return (this.db.prepare("SELECT * FROM import_log ORDER BY id DESC LIMIT ?").all(limit) as Array<Record<string, unknown>>).map(
      (r) => ({
        id: Number(r.id),
        createdAt: String(r.created_at),
        author: String(r.author),
        fileName: String(r.file_name),
        source: String(r.source),
        added: Number(r.added),
        duplicates: Number(r.duplicates),
        dateFrom: (r.date_from as string) ?? null,
        dateTo: (r.date_to as string) ?? null,
      }),
    );
  }

  close(): void {
    this.db.close();
  }
}
