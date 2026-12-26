import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/app.js";
import { listenHost, trustProxy, type TrustProxy } from "../../src/config.js";
import { createFront } from "../../src/front.js";
import { EditedLedger } from "../../src/ledger/edited.js";
import { OwnLedger } from "../../src/ledger/own.js";
import { buildMcpServer } from "../../src/mcp/tools.js";
import { readUpload } from "../../src/parse/read-upload.js";
import { MAX_STATEMENT_ROWS, parseStatementTable } from "../../src/parse/statement.js";
import { keepPrivate } from "../../src/private-files.js";
import { FinanceService } from "../../src/service.js";
import { Spaces } from "../../src/spaces.js";
import { Store } from "../../src/store/db.js";

const closers: Array<() => unknown> = [];
afterEach(async () => {
  for (const c of closers.splice(0).reverse()) await c();
  vi.restoreAllMocks();
});

function server(trust?: TrustProxy) {
  const dir = mkdtempSync(join(tmpdir(), "fin-hard-"));
  const store = new Store(join(dir, "finance.db"));
  const own = new OwnLedger({ path: join(dir, "ledger.db") });
  const books = new EditedLedger(own, store, async () => new Set((await own.categories()).income));
  const svc = new FinanceService(store, books, null, {});
  const spaces = new Spaces(store, dir, (s) => createApp(s, { trustProxy: trust }));
  const http = createFront({ root: createApp(svc, { spaces, trustProxy: trust }), spaces, oauth: null, publicUrl: null, trustProxy: trust }).listen(0, "127.0.0.1");
  closers.push(() => http.close(), () => spaces.closeAll(), () => books.close(), () => store.close());
  return new Promise<{ base: string; store: Store; spaces: Spaces; svc: FinanceService }>((r) =>
    http.once("listening", () => r({ base: `http://127.0.0.1:${(http.address() as AddressInfo).port}`, store, spaces, svc })),
  );
}

/** Everything written to the log while fn runs. */
async function logged(fn: () => Promise<unknown>) {
  const out: string[] = [];
  const keep = (s: unknown) => (out.push(String(s)), true);
  vi.spyOn(process.stdout, "write").mockImplementation(keep as never);
  vi.spyOn(process.stderr, "write").mockImplementation(keep as never);
  for (const m of ["log", "warn", "error", "info", "debug"] as const)
    vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void out.push(a.map((x) => (typeof x === "string" ? x : JSON.stringify(x, Object.getOwnPropertyNames(x ?? {})))).join(" ")));
  await fn();
  vi.restoreAllMocks();
  return out.join("\n");
}

describe("requests that can't be read", () => {
  it("leave no trace of their content, in the first space or another", async () => {
    const { base, store, spaces } = await server();
    const rootKey = store.createKey("owner", { scopes: ["read", "categorize", "admin"] });
    const guestKey = spaces.accept(spaces.invite("guest", "owner").token)!.key;
    for (const key of [rootKey, guestKey]) {
      for (const [path, body] of [["/mcp", '{"payee":"SECRET-SHOP","amount":-1234.5'], ["/api/rows/edit", '{"payee":"SECRET-SHOP"'], ["/api/rows/edit", JSON.stringify({ payee: "SECRET-SHOP".repeat(2000) })]]) {
        let res!: globalThis.Response;
        const log = await logged(async () => {
          res = await fetch(base + path, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body });
        });
        const answer = await res.text();
        expect(res.status).toBeGreaterThanOrEqual(400);
        expect(res.status).toBeLessThan(500);
        expect(log).not.toContain("SECRET");
        expect(answer).not.toMatch(/SECRET|node_modules|at .*\.js/);
      }
    }
  });

  it("answer without file paths before any key is checked", async () => {
    const { base } = await server();
    const res = await fetch(`${base}/api/invite/%E0%A4%A`);
    expect(res.status).toBe(400);
    expect(await res.text()).not.toMatch(/node_modules|<pre>/);
  });
});

describe("uploads that would hold the server up", () => {
  const head = ["תאריך", "תיאור", "חובה", "זכות", "יתרה"];
  it("a full file of one day's lines is read quickly", () => {
    const rows = [head, ...Array.from({ length: MAX_STATEMENT_ROWS - 1 }, () => ["01/12/26", "abc", "10.00", "", "100"])];
    const t0 = performance.now();
    expect(parseStatementTable(rows).txns).toHaveLength(MAX_STATEMENT_ROWS - 1);
    expect(performance.now() - t0).toBeLessThan(1500);
  });

  it("more rows than any statement has are refused", () => {
    expect(() => parseStatementTable([head, ...Array.from({ length: MAX_STATEMENT_ROWS }, () => ["01/12/26", "abc", "10.00", "", "100"])])).toThrow(/rows/);
  });

  it("the opening balance is still the one before the day's first line", () => {
    const day = (rows: Array<[string, string, string]>) => parseStatementTable([head, ...rows.map(([d, c, b]) => ["01/12/26", "x", d, c, b])]).openingBalance;
    expect(day([["", "50.00", "140.00"], ["10.00", "", "90.00"]])).toEqual({ date: "2026-11-30", amount: 100_00 }); // newest first
    expect(day([["10.00", "", "90.00"], ["", "50.00", "140.00"]])).toEqual({ date: "2026-11-30", amount: 100_00 }); // oldest first
  });

  // The compiled worker: `npm run build` first (CI does).
  const worker = new URL("../../dist/parse/worker.js", import.meta.url);
  it.skipIf(!existsSync(worker))("a file is read in its own thread, and stopped when it takes too long", async () => {
    const file = new TextEncoder().encode(`${head.join(",")}\n01/12/26,abc,10.00,,100\n`);
    const r = await readUpload(file, "auto", { worker });
    expect(r).toMatchObject({ kind: "statement", parsed: { source: "leumi", txns: [{ payee: "abc", amount: -1000 }] } });
    await expect(readUpload(file, "auto", { worker, timeoutMs: 1 })).rejects.toThrow(/too long/);
    await expect(readUpload(new TextEncoder().encode("nothing"), "auto", { worker })).rejects.toThrow(/transactions table/);
    // Stopped files give their place back.
    expect(await Promise.all(Array.from({ length: 5 }, () => readUpload(file, "auto", { worker })))).toHaveLength(5);
  });
});

describe("the dashboard template", () => {
  it("shows names from files as text", () => {
    const tpl = readFileSync(join(__dirname, "../../assets/dashboard-template.html"), "utf8");
    const bad = '<img src=x onerror="x()">';
    const html: string[] = [];
    const node = (): unknown => new Proxy(function () {}, { get: (_t, k) => (k === "querySelectorAll" ? () => [] : k === "content" || k === "firstChild" || k === "style" || k === "dataset" || k === "classList" ? node() : k === Symbol.toPrimitive ? () => "" : node()), set: (_t, k, v) => (k === "innerHTML" && html.push(String(v)), true), apply: () => node() });
    const range = ["2026-11-01", "2026-11-20"];
    const DATA = {
      dataUpTo: "2026-12-20", lastImportAt: null,
      incomeVsExpenses: { month: "2026-12", income: 1, expenses: 1, net: 0, previous: { month: "2026-11", income: 1, expenses: 1, net: 0 } },
      expensesByCategory: { rows: [{ category: bad, current: 5, previous: 4, change: 1, changePct: 2 }], totalCurrent: 5, totalPrevious: 4, previousRange: range, uncategorizedShare: 0, cardDetailCoverage: null },
      netWorth: { points: [{ date: "2026-12-20", cash: 1, investments: 0, total: 1 }], current: { total: 1 }, investmentsIncluded: true },
      investments: { available: false, reason: bad },
      insurance: { available: true, coverages: 1, monthlyTotal: 1, asOf: "2026-12-01", byCompany: [{ company: bad, coverages: 1, monthly: 1 }], endingSoon: [{ subBranch: bad, company: bad, periodEnd: "2027-01-01" }], possibleOverlaps: [{ label: bad, note: "" }] },
    };
    const js = tpl.slice(tpl.lastIndexOf("<script>") + 8, tpl.lastIndexOf("</script>")).replace("__DASHBOARD_JSON__", JSON.stringify(DATA));
    runInNewContext(js, { document: { createElement: node, getElementById: node }, performance, requestAnimationFrame: () => 0, setTimeout: () => 0 });
    const all = html.join("\n");
    expect(all).not.toContain("<img");
    expect(all.split("&lt;img").length - 1).toBeGreaterThanOrEqual(7);
  });

  it("gets its numbers with no way to close the page's script", async () => {
    const { svc } = await server();
    vi.spyOn(svc, "dashboard").mockResolvedValue({ name: "</script><script>x()" } as never);
    const tools = (buildMcpServer(svc, { name: "t", scopes: ["read"] }) as unknown as { _registeredTools: Record<string, { handler: (a: unknown, e: unknown) => Promise<{ content: Array<{ text: string }> }> }> })._registeredTools;
    const text = (await tools.get_dashboard.handler({}, {})).content[0].text;
    expect(text).not.toContain("<");
    expect(JSON.parse(text).name).toBe("</script><script>x()");
  });
});

describe("who can reach the server, and whose word it takes", () => {
  it("listens on this machine only unless told otherwise", () => {
    expect(listenHost({})).toBe("127.0.0.1");
    expect(listenHost({ FINANCE_HOST: "all" })).toBeUndefined();
    expect(listenHost({ FINANCE_HOST: "10.0.0.5" })).toBe("10.0.0.5");
    expect(readFileSync(join(__dirname, "../../Dockerfile"), "utf8")).toContain("FINANCE_HOST=all");
    expect(readFileSync(join(__dirname, "../../../docker-compose.yml"), "utf8")).toContain('"127.0.0.1:8080:8080"');
  });

  it("believes a proxy only where one is set up", () => {
    expect(trustProxy({})).toBe("loopback");
    expect(trustProxy({ FINANCE_PUBLIC_URL: "https://x.example" })).toBe(1);
    expect(trustProxy({ FINANCE_TRUST_PROXY: "0", FINANCE_PUBLIC_URL: "https://x.example" })).toBe(false);
    expect(trustProxy({ FINANCE_TRUST_PROXY: "10.0.0.1" })).toBe("10.0.0.1");
  });

  it("a caller can't step around the limit on wrong keys by naming another address", async () => {
    const { base } = await server(false);
    const codes: number[] = [];
    for (let i = 0; i < 22; i++) codes.push((await fetch(`${base}/api/whoami`, { headers: { authorization: "Bearer fin_wrong", "x-forwarded-for": `9.9.9.${i}` } })).status);
    expect(codes.slice(0, 20).every((c) => c === 401)).toBe(true);
    expect(codes.slice(20)).toEqual([429, 429]);
  });
});

describe("the data folder", () => {
  it.skipIf(process.platform === "win32")("is readable only by the server's user, and other people's files in it are left alone", () => {
    const dir = mkdtempSync(join(tmpdir(), "fin-priv-"));
    mkdirSync(join(dir, "spaces", "ab"), { recursive: true });
    for (const f of ["finance.db", "ledger.db-wal", "spaces/ab/ledger.db", "holiday.jpg"]) { writeFileSync(join(dir, f), "x"); chmodSync(join(dir, f), 0o644); }
    const mode = (f: string) => (statSync(join(dir, f)).mode & 0o777).toString(8);
    const before = process.umask();
    try {
      keepPrivate(dir);
      writeFileSync(join(dir, "new.db"), "x");
    } catch (e) {
      // Worker threads can't set the umask; the modes of existing files are what this checks then.
      if ((e as NodeJS.ErrnoException).code !== "ERR_WORKER_UNSUPPORTED_OPERATION") throw e;
      return;
    } finally {
      try { process.umask(before); } catch { /* as above */ }
    }
    expect(["finance.db", "ledger.db-wal", "spaces/ab/ledger.db", "new.db"].map(mode)).toEqual(["600", "600", "600", "600"]);
    expect(mode("spaces")).toBe("700");
    expect(mode("holiday.jpg")).toBe("644");
  });
});

describe("news requests", () => {
  it("stop with FINANCE_NEWS=0", async () => {
    const { svc } = await server();
    const out = vi.spyOn(globalThis, "fetch");
    svc.env.FINANCE_NEWS = "0";
    vi.spyOn(svc, "newsTargets").mockResolvedValue({ targets: [{ symbol: "X", dataSource: "YAHOO", value: 1, label: "X", ticker: "X", query: "X" }] });
    expect((await svc.news()).errors[0]).toMatch(/switched off/);
    expect(out).not.toHaveBeenCalled();
  });
});
