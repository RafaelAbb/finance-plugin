import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { log } from "./log.js";
import { buildMcpServer } from "./mcp/tools.js";
import type { FinanceService } from "./service.js";

/**
 * One-time check of the read tools on the live data, through the same MCP tool handlers a
 * connected agent calls. Set FINANCE_SELF_CHECK to any new word to run it once at the next start;
 * results are saved as reports of kinds live-* (read them with get_last_report). Set it to "clean"
 * to delete those reports. Nothing but counts goes to the log.
 */
export const SELF_CHECK_GROUPS: Array<{ kind: string; title: string; calls: Array<[string, Record<string, unknown>]> }> = [
  { kind: "live-recurring", title: "Self-check: get_recurring", calls: [["get_recurring", {}]] },
  { kind: "live-forecast", title: "Self-check: get_forecast (30 days)", calls: [["get_forecast", { days: 30 }]] },
  { kind: "live-alerts", title: "Self-check: get_alerts", calls: [["get_alerts", {}]] },
  { kind: "live-weekly", title: "Self-check: build_weekly_report (not saved)", calls: [["build_weekly_report", { save: false }]] },
  {
    kind: "live-rest",
    title: "Self-check: rental, goals, pension, tax, budget, months, portfolio, news targets",
    calls: [
      ["get_rental", {}],
      ["get_goals", {}],
      ["get_pension", {}],
      ["get_tax_checklist", {}],
      ["get_budget_status", {}],
      ["get_monthly_totals", {}],
      ["get_portfolio", {}],
      ["get_news_targets", {}],
    ],
  },
  { kind: "live-health", title: "Self-check: get_data_health", calls: [["get_data_health", {}]] },
];

export async function runSelfCheck(svc: FinanceService, dataDir: string, word: string | undefined): Promise<void> {
  if (!word) return;
  if (word === "clean") {
    const n = svc.store.deleteReportsOfKinds(SELF_CHECK_GROUPS.map((g) => g.kind));
    if (n) log(`self-check: removed ${n} test reports`);
    return;
  }
  const marker = join(dataDir, "self-check.done");
  if (existsSync(marker) && readFileSync(marker, "utf8").trim() === word) return;
  writeFileSync(marker, word); // once per word, even if the run fails halfway

  const server = buildMcpServer(svc, { name: "self-check", scopes: ["read", "reports"] });
  const client = new Client({ name: "self-check", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const listed = new Set((await client.listTools()).tools.map((t) => t.name));
  let ok = 0;
  let failed = 0;
  try {
    // FINANCE_SELF_CHECK_ONLY: comma-separated kinds to run again; all when empty.
    const only = new Set((process.env.FINANCE_SELF_CHECK_ONLY ?? "").split(",").map((k) => k.trim()).filter(Boolean));
    for (const g of SELF_CHECK_GROUPS.filter((x) => !only.size || only.has(x.kind))) {
      const results = [];
      for (const [name, args] of g.calls) {
        const started = Date.now();
        try {
          if (!listed.has(name)) throw new Error("tool not listed for a read+reports key");
          const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content?: Array<{ type: string; text?: string }> };
          const text = (r.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "").join("\n");
          let output: unknown = text;
          try {
            output = JSON.parse(text);
          } catch {
            /* plain text output */
          }
          if (r.isError) failed++;
          else ok++;
          results.push({ tool: name, args, ok: !r.isError, ms: Date.now() - started, output });
        } catch (e) {
          failed++;
          results.push({ tool: name, args, ok: false, ms: Date.now() - started, error: (e as Error).message });
        }
      }
      const bad = results.filter((r) => !r.ok).map((r) => r.tool);
      svc.store.writeReport({
        author: "self-check",
        kind: g.kind,
        title: g.title,
        body: `Test output, not a real report. ${results.length} tool call(s) through the MCP handlers: ${results.length - bad.length} ok${bad.length ? `, failed: ${bad.join(", ")}` : ""}. Outputs are in data.results.`,
        data: { ranAt: new Date().toISOString(), results },
      });
    }
  } finally {
    await client.close().catch(() => undefined);
    await server.close().catch(() => undefined);
  }
  log(`self-check: ${ok} tool calls ok, ${failed} failed`);
}
