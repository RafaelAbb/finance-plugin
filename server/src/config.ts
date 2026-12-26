import { join } from "node:path";

export function loadConfig() {
  const dataDir = process.env.DATA_DIR ?? "./data";
  return {
    port: Number(process.env.PORT ?? 8080),
    host: listenHost(process.env),
    trustProxy: trustProxy(process.env),
    dataDir,
    dbPath: join(dataDir, "finance.db"),
    ledgerPath: join(dataDir, "ledger.db"),
    monthlyBudgets: parseMonthlyBudgets(process.env.FINANCE_MONTHLY_BUDGETS),
    payeeCategories: parsePayeeCategories(process.env.FINANCE_PAYEE_CATEGORIES),
  };
}

/**
 * Where the server listens. The key travels in every request, and the server itself speaks plain
 * http, so out of the box only this machine can reach it. FINANCE_HOST=all opens it to the network
 * (the container image sets it, since a container is reached from outside itself), or one address.
 * undefined is Node's own "every address".
 */
export function listenHost(env: Record<string, string | undefined>): string | undefined {
  const h = env.FINANCE_HOST?.trim();
  if (!h) return "127.0.0.1";
  return h.toLowerCase() === "all" ? undefined : h;
}

export type TrustProxy = string | number | false;

/**
 * Who may say, in X-Forwarded-For, where a request came from. The limit on wrong keys counts by that
 * address, so a caller who could write it would never be limited. FINANCE_TRUST_PROXY: the number of
 * proxies in front, a list of their addresses, or 0 for none. Without it: one proxy when
 * FINANCE_PUBLIC_URL is set (an https address means something in front of this plain http server),
 * else only a proxy on this same machine.
 */
export function trustProxy(env: Record<string, string | undefined>): TrustProxy {
  const v = env.FINANCE_TRUST_PROXY?.trim();
  if (!v) return env.FINANCE_PUBLIC_URL?.trim() ? 1 : "loopback";
  if (/^\d+$/.test(v)) return Number(v) || false;
  return v;
}

/**
 * FINANCE_MONTHLY_BUDGETS: JSON {"from_month":"YYYY-MM","to_month":"YYYY-MM","budgets":[{"category":"…","amount":1200}]},
 * amounts in shekels. Kept in the host's variables, so a household's numbers never live in the code.
 */
function parseMonthlyBudgets(raw: string | undefined) {
  if (!raw?.trim()) return undefined;
  try {
    const v = JSON.parse(raw) as { from_month?: unknown; to_month?: unknown; budgets?: unknown };
    const month = /^\d{4}-\d{2}$/;
    if (typeof v.from_month !== "string" || !month.test(v.from_month) || typeof v.to_month !== "string" || !month.test(v.to_month)) throw new Error("from_month and to_month must be YYYY-MM");
    if (!Array.isArray(v.budgets)) throw new Error("budgets must be a list");
    const budgets = v.budgets.map((b: { category?: unknown; amount?: unknown }) => {
      if (typeof b.category !== "string" || typeof b.amount !== "number" || b.amount < 0) throw new Error("each budget needs a category and an amount");
      return { category: b.category, amount: b.amount };
    });
    return { from_month: v.from_month, to_month: v.to_month, budgets };
  } catch (e) {
    console.error(`FINANCE_MONTHLY_BUDGETS ignored: ${(e as Error).message}`);
    return undefined;
  }
}

/**
 * FINANCE_PAYEE_CATEGORIES: JSON [{"payee":"…","category":"…","income":false}], applied at start like
 * set_payee_categories. An item with "amount" (shekels, negative for money out) applies only to that
 * payee's rows of exactly that amount, for a payee whose rows mean different things.
 */
function parsePayeeCategories(raw: string | undefined) {
  if (!raw?.trim()) return undefined;
  try {
    const v = JSON.parse(raw) as unknown;
    if (!Array.isArray(v)) throw new Error("must be a list");
    return v.map((x: { payee?: unknown; category?: unknown; income?: unknown; amount?: unknown }) => {
      if (typeof x.payee !== "string" || typeof x.category !== "string") throw new Error("each item needs a payee and a category");
      return {
        payee: x.payee,
        category: x.category,
        income: typeof x.income === "boolean" ? x.income : undefined,
        amount: typeof x.amount === "number" ? x.amount : undefined,
      };
    });
  } catch (e) {
    console.error(`FINANCE_PAYEE_CATEGORIES ignored: ${(e as Error).message}`);
    return undefined;
  }
}
