// Tests for the logic taken from Actual Budget (MIT). The first three follow Actual's own tests
// (accounts/sync.test.ts, transactions/transaction-rules.test.ts); the rest check how it sits in
// the server's own ledger.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { OwnLedger } from "../../src/ledger/own.js";
import type { ParsedStatement } from "../../src/parse/statement.js";
import { compareFuzzyMatchCandidates, matchTransactions } from "../../src/vendor/actual/match.js";
import { getProbableCategory } from "../../src/vendor/actual/learn.js";

const fresh = () => new OwnLedger({ path: join(mkdtempSync(join(tmpdir(), "act-")), "ledger.db") });
const file = (rows: Array<{ date: string; amount: number; payee: string; importedId: string | null }>) =>
  ({ source: "max", kind: "card", txns: rows }) as unknown as ParsedStatement;

describe("compareFuzzyMatchCandidates (from Actual)", () => {
  const alreadyImported = { date: "2024-04-05", importedId: "existing-import-id" };
  const notYetImported = { date: "2024-04-05", importedId: null };
  it("breaks a same-distance tie by preferring the unlinked candidate, whichever comes first", () => {
    expect([alreadyImported, notYetImported].sort((a, b) => compareFuzzyMatchCandidates("2024-04-05", a, b))).toEqual([notYetImported, alreadyImported]);
    expect([notYetImported, alreadyImported].sort((a, b) => compareFuzzyMatchCandidates("2024-04-05", a, b))).toEqual([notYetImported, alreadyImported]);
  });
  it("prefers the closer date over imported id status", () => {
    const fartherButUnlinked = { date: "2024-04-08", importedId: null };
    expect([fartherButUnlinked, alreadyImported].sort((a, b) => compareFuzzyMatchCandidates("2024-04-05", a, b))).toEqual([alreadyImported, fartherButUnlinked]);
  });
});

describe("getProbableCategory (from Actual)", () => {
  it("needs at least 3 rows in one category, and takes the first to get there", () => {
    expect(getProbableCategory([{ category: "foo" }])).toBe(null);
    expect(getProbableCategory([{ category: "foo" }, { category: "foo" }, { category: "foo" }])).toBe("foo");
    expect(getProbableCategory([{ category: "bar" }, { category: "foo" }, { category: "foo" }, { category: "foo" }])).toBe("foo");
    expect(getProbableCategory([{ category: "bar" }, { category: "bar" }, { category: "bar" }, { category: "foo" }, { category: "foo" }, { category: "foo" }])).toBe("bar");
  });
});

describe("matchTransactions", () => {
  const stored = [
    { id: 1, date: "2026-11-03", importedId: null, payeeId: 7 },
    { id: 2, date: "2026-11-02", importedId: null, payeeId: 8 },
  ];
  it("matches the same payee first, over the whole file, and each stored row once", () => {
    const rows = [
      { date: "2026-11-02", amount: -100, importedId: "x", payeeId: 8 },
      { date: "2026-11-02", amount: -100, importedId: "y", payeeId: 7 },
      { date: "2026-11-02", amount: -100, importedId: "z", payeeId: 9 },
    ];
    expect(matchTransactions(rows, () => null, () => stored)).toEqual([2, 1, null]);
  });
  it("with an imported id, skips stored rows that have another id (strict id checking)", () => {
    const withIds = [{ id: 3, date: "2026-11-02", importedId: "other", payeeId: 7 }];
    expect(matchTransactions([{ date: "2026-11-02", amount: -1, importedId: "new", payeeId: 7 }], () => null, () => withIds)).toEqual([null]);
    expect(matchTransactions([{ date: "2026-11-02", amount: -1, importedId: null, payeeId: 7 }], () => null, () => withIds)).toEqual([3]);
  });
});

describe("duplicate matching in the own ledger", () => {
  it("does not merge rows with different imported ids (from Actual)", async () => {
    const l = fresh();
    await l.importStatement(file([{ date: "2024-04-05", amount: -1239, payee: "Acme Inc.", importedId: "b85c" }]));
    await l.importStatement(file([{ date: "2024-04-06", amount: -1239, payee: "Acme Inc.", importedId: "ca15" }]));
    expect((await l.ledger("2024-01-01", "2024-12-31")).map((t) => t.importedId).sort()).toEqual(["b85c", "ca15"]);
  });
  it("a row without an id keeps the matched purchase's identity (from Actual)", async () => {
    const l = fresh();
    const purchase = { date: "2024-04-05", amount: -1234, payee: "Grocer" };
    await l.importStatement(file([{ ...purchase, importedId: "bank-A" }]));
    await l.importStatement(file([{ ...purchase, importedId: null }]));
    await l.importStatement(file([{ ...purchase, importedId: "bank-B" }]));
    expect((await l.ledger("2024-01-01", "2024-12-31")).map((t) => t.importedId).sort()).toEqual(["bank-A", "bank-B"]);
  });
  it("a row stored without an id is found again within 7 days and takes the file's id", async () => {
    const l = fresh();
    await l.importStatement(file([{ date: "2024-04-01", amount: -500, payee: "Cafe", importedId: null }]));
    const r = await l.importStatement(file([{ date: "2024-04-06", amount: -500, payee: "Cafe", importedId: "c-1" }, { date: "2024-04-20", amount: -500, payee: "Cafe", importedId: "c-2" }]));
    expect(r).toMatchObject({ added: 1, updated: 1 });
    const rows = await l.ledger("2024-01-01", "2024-12-31");
    expect(rows.map((t) => [t.date, t.importedId]).sort()).toEqual([["2024-04-01", "c-1"], ["2024-04-20", "c-2"]]);
  });
});

describe("rule only", () => {
  it("sets the payee's rule for later imports and leaves stored rows as they are", async () => {
    const l = fresh();
    await l.importStatement(file([{ date: "2026-11-02", amount: -100, payee: "Shop", importedId: "a" }]));
    const r = await l.setPayeeCategory("Shop", "מזון", false, { ruleOnly: true });
    expect(r).toMatchObject({ updated: 0, rule: "created" });
    await l.importStatement(file([{ date: "2026-11-09", amount: -100, payee: "Shop", importedId: "b" }]));
    const rows = await l.ledger("2026-01-01", "2026-12-31");
    expect(rows.map((t) => [t.importedId, t.category ?? null]).sort()).toEqual([["a", null], ["b", "מזון"]]);
  });
});
