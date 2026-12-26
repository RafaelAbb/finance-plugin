import { describe, expect, it } from "vitest";
import { compareVersions, serverVersion, UpdateChecker, updateNotice } from "../../src/updates.js";

const answer = (status: number, body: unknown) => async () => ({ ok: status >= 200 && status < 300, status, json: async () => body });

describe("update check", () => {
  it("compares versions", () => {
    expect(compareVersions("0.3.0", "0.3.0")).toBe(0);
    expect(compareVersions("v0.10.0", "0.9.9")).toBe(1);
    expect(compareVersions("1.0.0-rc.1", "1.0.0")).toBe(-1);
    expect(compareVersions("0.3.1", "0.4.0")).toBe(-1);
  });

  it("knows its own version", () => {
    expect(serverVersion()).toMatch(/^\d+\.\d+\.\d+/);
  });

  it("tells about a newer release, with its page and notes", async () => {
    let asked = "";
    const c = new UpdateChecker({ current: "0.3.0", env: {}, fetch: async (url) => { asked = url; return answer(200, { tag_name: "v0.4.0", html_url: "https://github.com/RafaelAbb/finance-plugin/releases/tag/v0.4.0", body: "### Added\n- something <b>new</b>", published_at: "2027-01-01T00:00:00Z" })(); } });
    const s = await c.check();
    expect(asked).toBe("https://api.github.com/repos/RafaelAbb/finance-plugin/releases/latest");
    expect(s).toMatchObject({ newer: true, latest: "0.4.0", notes: "### Added\n- something new" });
    const n = updateNotice(s);
    expect(n.newerVersion).toMatchObject({ version: "0.4.0", releasePage: "https://github.com/RafaelAbb/finance-plugin/releases/tag/v0.4.0" });
  });

  it("stays quiet with no release, the same version, or a page from elsewhere", async () => {
    expect(updateNotice(await new UpdateChecker({ current: "0.3.0", env: {}, fetch: answer(404, {}) }).check()).newerVersion).toBeNull();
    expect(updateNotice(await new UpdateChecker({ current: "0.3.0", env: {}, fetch: answer(200, { tag_name: "v0.3.0" }) }).check()).newerVersion).toBeNull();
    const s = await new UpdateChecker({ current: "0.3.0", env: {}, fetch: answer(200, { tag_name: "v0.4.0", html_url: "https://evil.example/x" }) }).check();
    expect(s.releaseUrl).toBe("https://github.com/RafaelAbb/finance-plugin/releases");
  });

  it("never asks when switched off or when the host updates by itself", async () => {
    let calls = 0;
    const f = async () => { calls++; return answer(200, { tag_name: "v9.0.0" })(); };
    const off = await new UpdateChecker({ current: "0.3.0", env: { FINANCE_UPDATE_CHECK: "0" }, fetch: f }).check();
    const auto = await new UpdateChecker({ current: "0.3.0", env: { FINANCE_AUTO_UPDATE: "1" }, fetch: f }).check();
    expect(calls).toBe(0);
    expect(updateNotice(off)).toMatchObject({ updates: "update check is off", newerVersion: null });
    expect(updateNotice(auto)).toMatchObject({ updates: "updates by itself", newerVersion: null });
  });

  it("keeps an error short and tells nothing new", async () => {
    const s = await new UpdateChecker({ current: "0.3.0", env: {}, fetch: async () => { throw new Error("offline"); } }).check();
    expect(s).toMatchObject({ error: "offline", newer: false });
  });

  it("looks at another copy of the project when told", async () => {
    let asked = "";
    await new UpdateChecker({ current: "0.3.0", env: { FINANCE_UPDATE_REPO: "someone/fork" }, fetch: async (u) => { asked = u; return answer(404, {})(); } }).check();
    expect(asked).toContain("/repos/someone/fork/");
  });
});

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EditedLedger } from "../../src/ledger/edited.js";
import { OwnLedger } from "../../src/ledger/own.js";
import { inSpace } from "../../src/log.js";
import { FinanceService } from "../../src/service.js";
import { Store } from "../../src/store/db.js";

describe("who hears about an update", () => {
  it("the first space does; another space never does", async () => {
    const dir = mkdtempSync(join(tmpdir(), "upd-"));
    const store = new Store(join(dir, "f.db"));
    const own = new OwnLedger({ path: join(dir, "l.db") });
    const svc = new FinanceService(store, new EditedLedger(own, store, async () => new Set()), null, {});
    svc.updates = new UpdateChecker({ current: "0.3.0", env: {}, fetch: answer(200, { tag_name: "v0.4.0", html_url: "https://github.com/RafaelAbb/finance-plugin/releases/tag/v0.4.0" }) });
    await svc.updates.check();
    expect(svc.serverStatus().newerVersion?.version).toBe("0.4.0");
    const other = await inSpace("guest", async () => svc.serverStatus());
    expect(other.newerVersion).toBeNull();
  });
});
