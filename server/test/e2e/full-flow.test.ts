/**
 * End to end through the MCP endpoint over HTTP, on a fresh server with its own storage, with
 * synthetic files only (npm run fixtures makes them). Run: npm run test:e2e
 */
import { mkdtempSync, readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import { OwnInvestments } from "../../src/invest/own.js";
import { EditedLedger } from "../../src/ledger/edited.js";
import { OwnLedger } from "../../src/ledger/own.js";
import { parseStatement } from "../../src/parse/statement.js";
import { FinanceService } from "../../src/service.js";
import { Store } from "../../src/store/db.js";

const run = describe;
// No market data in tests: manual funds are priced by hand, and the dollar rate is not needed.
const noFeed = { history: async () => null, usd: async () => [] };
const fresh = (dir: string) => {
  const store = new Store(join(dir, "finance.db"));
  const own = new OwnLedger({ path: join(dir, "ledger.db") });
  const books = new EditedLedger(own, store, async () => new Set((await own.categories()).income));
  const inv = new OwnInvestments(join(dir, "ledger.db"), noFeed);
  return { store, own, books, inv, svc: new FinanceService(store, books, inv) };
};
const fixture = (name: string) => readFileSync(join(__dirname, "../fixtures/generated", name));
const AS_OF = "2026-12-20";

run("full flow through MCP", () => {
  let base = "";
  let store: Store;
  let books: EditedLedger;
  let close: () => void;
  let agentAKey = "";
  let agentKey = "";
  let agentA: Client;

  const connect = async (key: string) => {
    const c = new Client({ name: "e2e", version: "1" });
    await c.connect(
      new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${key}` } } }),
    );
    return c;
  };
  const call = async (c: Client, name: string, args: Record<string, unknown> = {}) => {
    const res = (await c.callTool({ name, arguments: args })) as { isError?: boolean; content: Array<{ text: string }> };
    if (res.isError) throw new Error(`${name}: ${res.content[0].text}`);
    return JSON.parse(res.content[0].text);
  };
  const upload = (c: Client, file: string, extra: Record<string, unknown> = {}) =>
    call(c, "import_statement", { file_name: file, content_base64: fixture(file).toString("base64"), ...extra });

  beforeAll(async () => {
    const dir = mkdtempSync(join(tmpdir(), "fin-e2e-"));
    const f = fresh(dir);
    store = f.store;
    books = f.books;
    const server = createApp(f.svc).listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => server.close();
    agentAKey = store.createKey("agent-a");
    agentKey = store.createKey("chat-agent");
    agentA = await connect(agentAKey);
  });

  afterAll(async () => {
    await agentA?.close();
    close?.();
    await books?.close();
    store?.close();
  });

  it("previews without writing, then imports the bank file", async () => {
    const preview = await upload(agentA, "leumi_synthetic.xlsx", { dry_run: true });
    expect(preview).toMatchObject({ dryRun: true, source: "leumi", rowsInFile: 25 });
    expect((await call(agentA, "list_accounts")).lastImports).toHaveLength(0);

    const res = await upload(agentA, "leumi_synthetic.xlsx");
    expect(res).toMatchObject({ source: "leumi", rowsInFile: 25, added: 26, alreadyImported: 0, openingBalanceSet: true, cardBills: 3 });
  });

  it("skips rows already imported when an overlapping export is uploaded", async () => {
    const res = await upload(agentA, "leumi_december_synthetic.xls");
    expect(res).toMatchObject({ rowsInFile: 9, added: 0, alreadyImported: 9, openingBalanceSet: false });
  });

  it("imports both card files into the card detail account with categories", async () => {
    const a = await upload(agentA, "isracard_synthetic.xlsx");
    expect(a.added).toBe(a.rowsInFile);
    expect(a.categoriesCreated).toEqual(expect.arrayContaining(["מזון וצריכה", "פנאי"]));
    const b = await upload(agentA, "isracard_card2_synthetic.csv");
    expect(b.added).toBe(6);
  });

  it("balances match the files: bank closing balance, card detail = the card files' charges", async () => {
    const { accounts } = await call(agentA, "list_accounts");
    const bank = accounts.find((x: { name: string }) => x.name === 'לאומי עו"ש');
    expect(bank).toMatchObject({ balance: 5_538_230, cardDetail: false });
    const cards = [await parseStatement(fixture("isracard_synthetic.xlsx")), await parseStatement(fixture("isracard_card2_synthetic.csv"))];
    const charges = cards.flatMap((c) => c.txns).reduce((s, t) => s + t.amount, 0);
    const card = accounts.find((x: { name: string }) => x.name === "פירוט ישראכרט");
    expect(card).toMatchObject({ balance: charges, cardDetail: true });
  });

  it("builds the four cards from what was imported", async () => {
    const d = await call(agentA, "get_dashboard", { as_of: AS_OF });
    expect(d.dataUpTo).toBe("2026-12-20");
    // Card 1: December income is rent + salary + bonus; spending is on the same basis as card 2
    // (card purchases by date, only the unexplained part of the card bills), so the two agree.
    expect(d.incomeVsExpenses.income).toBe(2_200_000);
    expect(d.incomeVsExpenses.expenses).toBe(d.expensesByCategory.totalCurrent);
    // Card 2: card spending arrives with the issuer's categories; the total still matches card 1's window.
    const names = d.expensesByCategory.rows.map((r: { category: string }) => r.category);
    expect(names).toContain("מזון וצריכה");
    expect(d.expensesByCategory.cardDetailCoverage).not.toBeNull();
    // Card 3: net worth today = the bank account (card detail is not money of its own).
    expect(d.netWorth.current.cash).toBe(5_538_230);
    expect(d.netWorth.points[0].date).toBe("2026-09-30");
    // Card 4: no investments recorded yet, and the card says so.
    expect(d.investments.available).toBe(false);
  });

  it("categorizes a payee and keeps future imports in that category", async () => {
    const before = await call(agentA, "list_uncategorized_payees", { days: 730 });
    expect(before.map((p: { payee: string }) => p.payee)).toContain("חברת חשמל לישראל");
    const res = await call(agentA, "set_payee_category", { payee: "חברת חשמל לישראל", category: "חשבונות בית" });
    expect(res).toEqual({ payee: "חברת חשמל לישראל", category: "חשבונות בית", income: false, updated: 3, rule: "created" });
    const d = await call(agentA, "get_dashboard", { as_of: AS_OF });
    expect(d.expensesByCategory.rows.map((r: { category: string }) => r.category)).toContain("חשבונות בית");
  });

  it("puts money coming in under an income category without changing income totals", async () => {
    const before = await call(agentA, "get_dashboard", { as_of: AS_OF });
    const res = await call(agentA, "set_payee_categories", {
      items: [{ payee: 'משכורת חברה בע"מ', category: "משכורת" }, { payee: "no such payee", category: "x" }],
    });
    expect(res[0]).toMatchObject({ category: "משכורת", income: true, rule: "created" });
    expect(res[1].error).toMatch(/No payee/);
    const after = await call(agentA, "get_dashboard", { as_of: AS_OF });
    expect(after.incomeVsExpenses).toEqual(before.incomeVsExpenses);
  });

  it("records a manual fund and shows the weekly change on card 4", async () => {
    await call(agentA, "add_investment_activities", {
      activities: [{ symbol: "GF_TEST_FUND", dataSource: "MANUAL", type: "BUY", date: "2026-11-01", quantity: 10, unitPrice: 100, currency: "ILS" }],
    });
    const today = new Date().toISOString().slice(0, 10);
    const weekAgo = new Date(Date.now() - 8 * 86_400_000).toISOString().slice(0, 10);
    await call(agentA, "set_manual_prices", {
      prices: [
        { symbol: "GF_TEST_FUND", date: weekAgo, price: 110 },
        { symbol: "GF_TEST_FUND", date: today, price: 121 },
      ],
    });
    const holdings = await call(agentA, "get_holdings");
    expect(holdings[0]).toMatchObject({ name: "GF_TEST_FUND", quantity: 10 });
    const d = await call(agentA, "get_dashboard");
    expect(d.investments).toMatchObject({ available: true, valueNow: 1210, valueWeekAgo: 1100, gainWeek: 110, gainWeekPct: 10 });
    expect(d.netWorth.investmentsIncluded).toBe(true);
  });

  it("shares reports between agents, each signed by its own key", async () => {
    await call(agentA, "write_report", { kind: "weekly", title: "שבוע 1", body_markdown: "הכל בסדר", data: { net: 1 } });
    const agent = await connect(agentKey);
    const last = await call(agent, "get_last_report", { kind: "weekly" });
    expect(last).toMatchObject({ author: "agent-a", title: "שבוע 1", data: { net: 1 } });
    await call(agent, "write_report", { kind: "weekly", title: "שבוע 2", body_markdown: "עלייה בהוצאות" });
    expect((await call(agentA, "get_last_report", { kind: "weekly" })).author).toBe("chat-agent");
    expect((await call(agentA, "get_last_report", { kind: "weekly", offset: 1 })).title).toBe("שבוע 1");
    await agent.close();
  });

  it("stops a revoked key", async () => {
    store.revokeKey("chat-agent");
    await expect(connect(agentKey)).rejects.toThrow();
  });
});

run("uploads that arrive out of order", () => {
  it("moves the starting balance back when an older file comes after a newer one", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fin-e2e-order-"));
    const { store, books, svc } = fresh(dir);
    try {
      const preview = await svc.importFile({ author: "t", fileName: "dec.xls", bytes: fixture("leumi_december_synthetic.xls"), dryRun: true });
      expect(preview.added).toBe(9);
      expect(await books.accounts()).toHaveLength(0); // a preview creates nothing
      await svc.importFile({ author: "t", fileName: "dec.xls", bytes: fixture("leumi_december_synthetic.xls") });
      const full = await svc.importFile({ author: "t", fileName: "all.xlsx", bytes: fixture("leumi_synthetic.xlsx") });
      expect(full).toMatchObject({ added: 16, alreadyImported: 9, openingBalanceSet: true });
      const bank = (await books.accounts()).find((a) => a.name === 'לאומי עו"ש')!;
      expect(bank.balance).toBe(5_538_230);
    } finally {
      await books.close();
      store.close();
    }
  });
});
