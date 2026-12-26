/**
 * Learning a payee's category from how its rows are categorized, adapted from Actual Budget
 * (packages/loot-core/src/server/transactions/transaction-rules.ts: getProbableCategory,
 * updateCategoryRules), MIT, Copyright James Long. See NOTICE.md.
 *
 * When a row's category is changed, look at the payee's latest 5 rows (from 180 days before the
 * oldest changed row up to 180 days ahead, newest first). If one of them is a changed row and 3 or
 * more share a category, that category becomes the payee's rule for rows imported later. Rows
 * already stored are not changed.
 */

export function getProbableCategory<T extends { category: string | null | undefined }>(transactions: T[]): string | null {
  const scores = new Map<string, number>();
  for (const t of transactions) if (t.category) scores.set(t.category, (scores.get(t.category) ?? 0) + 1);
  let winner: { score: number; category: string | null | undefined } | null = null;
  for (const t of transactions) {
    const score = (t.category && scores.get(t.category)) || 0;
    if (!winner || score > winner.score) winner = { score, category: t.category };
  }
  return winner && winner.score >= 3 ? (winner.category ?? null) : null;
}

export const LEARN_WINDOW_DAYS = 180;
export const LEARN_LATEST = 5;
