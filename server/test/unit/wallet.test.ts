import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EditedLedger } from "../../src/ledger/edited.js";
import { OwnLedger } from "../../src/ledger/own.js";
import { isWalletName, isWalletPayment } from "../../src/model/wallet.js";
import { FinanceService } from "../../src/service.js";
import { Store } from "../../src/store/db.js";

describe("wallet names", () => {
  it("knows Bit and PayBox in English and Hebrew", () => {
    for (const n of ["Bit", "העברה ב Bit בנה\"פ", "בנק לדוגמה-ביט", "Paybox", "Paybox Haifa", "PAYBOX", "Pay Box", "העברה בביט", "העברה בBIT", "ביט", "פייבוקס", "פיי בוקס"]) expect(isWalletName(n), n).toBe(true);
  });
  it("never inside other words", () => {
    for (const n of ["לאומי דביט", "דמי כרטיס דביט", "חברת ביטוח לדוגמה", "ביטוח רכב-י", "חניון - מוביט", "Bitcoin ATM", "Orbit", "Supermarket"]) expect(isWalletName(n), n).toBe(false);
  });
  it("a row in the wallet's own account is a wallet payment", () => {
    expect(isWalletPayment({ payee: "נועה כהן", account: "ביט" })).toBe(true);
    expect(isWalletPayment({ payee: "נועה כהן", account: "לאומי עו\"ש" })).toBe(false);
    expect(isWalletPayment({ payee: "שם חדש", account: "בנק", original: { payee: "Paybox" } })).toBe(true);
  });
});

async function setup() {
  const d = mkdtempSync(join(tmpdir(), "wallet-"));
  const own = new OwnLedger({ path: join(d, "ledger.db") });
  const store = new Store(":memory:");
  const svc = new FinanceService(store, new EditedLedger(own, store, async () => new Set((await own.categories()).income)), null);
  await own.addTransactions("עו\"ש", [{ date: "2026-11-01", amount: -100, payee: "seed a", category: "משיכת מזומן" }, { date: "2026-11-02", amount: -100, payee: "seed b", category: "מזון וצריכה" }]);
  // Five Paybox payments, each to someone else, and five from one shop.
  await own.addTransactions("עו\"ש", [1, 2, 3, 4, 5].map((i) => ({ date: `2026-12-0${i}`, amount: -10_000 * i, payee: "Paybox", category: "לבירור" })));
  await own.addTransactions("עו\"ש", [1, 2, 3, 4, 5].map((i) => ({ date: `2026-12-0${i}`, amount: -5_000, payee: "Supermarket", category: "לבירור" })));
  const rows = async (payee: string) => (await svc.books.ledger("2026-01-01", "2026-12-31")).filter((t) => t.payee === payee);
  return { own, svc, rows };
}

describe("editing a wallet payment", () => {
  it("changes only that row and learns no payee rule, even after several edits", async () => {
    const { own, svc, rows } = await setup();
    const before = (await own.payeeRules()).length;
    const pay = await rows("Paybox");
    for (const t of pay.slice(0, 4)) {
      const r = await svc.editRow(t.key!, { category: "משיכת מזומן" }, "t");
      expect(r.wallet).toBe(true);
      expect(r.learned).toBeNull();
      expect(r.merchant).toBeNull();
    }
    expect((await own.payeeRules()).length).toBe(before);
    expect((await rows("Paybox")).filter((t) => t.category === "משיכת מזומן")).toHaveLength(4);
    expect((await rows("Paybox")).filter((t) => t.category === "לבירור")).toHaveLength(1);
  });

  it("refuses one category for every wallet payment, from the site or an agent", async () => {
    const { svc } = await setup();
    await expect(svc.applyMerchantCategory("Paybox", "משיכת מזומן", "t")).rejects.toThrow(/wallet/);
    await expect(svc.setPayeeCategory("העברה ב Bit בנה\"פ", "מתנות ואירועים")).rejects.toThrow(/wallet/);
    const r = await svc.setPayeeCategories([{ payee: "Paybox", category: "מתנות ואירועים" }, { payee: "Supermarket", category: "מזון וצריכה" }]);
    expect(r.find((x) => x.payee === "Paybox")).toMatchObject({ error: expect.stringMatching(/wallet/) });
    expect(r.find((x) => x.payee === "Supermarket")).not.toHaveProperty("error");
  });

  it("marks wallet rows for the page, so it offers no change for all of them", async () => {
    const { svc } = await setup();
    const page = await svc.rows({ month: "2026-12", limit: 50 } as never);
    expect(page.rows.filter((r) => r.payee === "Paybox").every((r) => r.wallet)).toBe(true);
    expect(page.rows.filter((r) => r.payee === "Supermarket").some((r) => r.wallet)).toBe(false);
  });
});

describe("editing an ordinary shop", () => {
  it("changes that row, says how many others stayed, and learns a rule only for later imports", async () => {
    const { own, svc, rows } = await setup();
    const shop = await rows("Supermarket");
    let r;
    for (const t of shop.slice(0, 3)) r = await svc.editRow(t.key!, { category: "מזון וצריכה" }, "t");
    expect(r!.wallet).toBe(false);
    expect(r!.merchant).toMatchObject({ payee: "Supermarket", otherRows: 2 });
    expect(r!.learned).toMatchObject({ payee: "Supermarket", category: "מזון וצריכה" });
    // The other two stored rows keep their category.
    expect((await rows("Supermarket")).filter((t) => t.category === "לבירור")).toHaveLength(2);
    expect((await own.payeeRules()).find((x) => x.payee === "Supermarket")).toMatchObject({ category: "מזון וצריכה", amount: null });
  });
});

describe("payee rules", () => {
  it("are listed with wallet names marked, and removed with what they were, for the way back", async () => {
    const { own, svc } = await setup();
    await own.setPayeeCategory("Paybox", "משיכת מזומן", false, { ruleOnly: true });
    await own.setPayeeCategory("Supermarket", "מזון וצריכה", false, { ruleOnly: true });
    const list = await svc.payeeRules();
    expect(list.find((r) => r.payee === "Paybox")).toMatchObject({ wallet: true, category: "משיכת מזומן" });
    expect(list.find((r) => r.payee === "Supermarket")).toMatchObject({ wallet: false });
    const removed = await svc.removePayeeRules(["Paybox", "nobody"]);
    expect(removed.removed).toEqual([{ payee: "Paybox", amount: null, category: "משיכת מזומן" }]);
    expect(removed.notFound).toEqual(["nobody"]);
    expect((await svc.payeeRules()).map((r) => r.payee)).toEqual(["Supermarket"]);
    // The way back puts the removed rule back exactly, wallet name included.
    expect(await svc.restorePayeeRules(removed.removed)).toEqual({ restored: 1, notFound: [] });
    expect((await svc.payeeRules()).find((r) => r.payee === "Paybox")).toMatchObject({ category: "משיכת מזומן", amount: null });
    expect((await svc.restorePayeeRules(removed.removed)).restored).toBe(0);
    // Stored rows keep their category.
    expect((await svc.books.ledger("2026-01-01", "2026-12-31")).filter((t) => t.payee === "Paybox").every((t) => t.category === "לבירור")).toBe(true);
  });
});
