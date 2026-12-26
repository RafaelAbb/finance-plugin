import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Accounts } from "../../src/accounts.js";
import { createApp } from "../../src/app.js";
import { HE_JS } from "../../src/he.js";
import type { FinanceService } from "../../src/service.js";
import { Store } from "../../src/store/db.js";

const PASS_1 = "a long test password"; // invented
const he = new Function(`${HE_JS}; return he;`)() as (m: unknown) => string;

describe("a person's first minutes on the site", () => {
  it("shows the server's answers in Hebrew, numbers and names kept, and an unknown one as it came", () => {
    expect(he("This email address doesn't look right.")).toBe("כתובת המייל לא נראית תקינה.");
    expect(he("3 card bill payments count as spending in the totals. Card statements add the detail of where that money went.")).toContain("(3)");
    expect(he('An active key named "my app" exists; revoke it first or pick another name')).toContain('"my app"');
    expect(he("something new")).toBe("something new");
    expect(he(undefined)).toBe("");
  });

  it("says that a server is fresh only until its first account exists", async () => {
    const store = new Store(":memory:");
    store.createKey("owner", { scopes: ["read", "admin"], kind: "person" });
    const accounts = new Accounts({ dataDir: mkdtempSync(join(tmpdir(), "acc-")), root: store, publicUrl: null });
    await accounts.init();
    const server = createApp({ store, books: {}, investments: null } as unknown as FinanceService, { accounts, mountAccounts: true }).listen(0);
    await new Promise((r) => server.once("listening", r));
    const site = async () => (await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/site`)).json();
    expect(await site()).toMatchObject({ accounts: true, fresh: true });
    await accounts.create({ email: "o@example.com", password: PASS_1, name: "o", space: "root", principal: "owner" });
    expect(await site()).toMatchObject({ fresh: false });
    server.close();
  });
});
