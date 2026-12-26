/**
 * Duplicate matching on import, adapted from Actual Budget
 * (packages/loot-core/src/server/accounts/sync.ts: matchTransactions, compareFuzzyMatchCandidates),
 * MIT, Copyright James Long. See NOTICE.md.
 *
 * A file row first matches a stored row with the same imported id in the same account. A row that
 * found none looks 7 days back and 7 days ahead for a stored row with the same amount (when the file
 * row has an id, only stored rows without one, as Actual's default "strict id checking"): first one
 * with the same payee, then any. Nearest date first; on a tie, a row without an imported id first.
 * Every stored row is matched at most once, and the higher-fidelity passes run over the whole file
 * before the lower ones.
 */

export interface MatchCandidate {
  id: number;
  date: string;
  importedId: string | null;
  payeeId: number | null;
}

const dayMs = 86_400_000;
const toTime = (d: string) => Date.parse(`${d}T00:00:00Z`);

export function addDays(date: string, n: number): string {
  return new Date(toTime(date) + n * dayMs).toISOString().slice(0, 10);
}

export function compareFuzzyMatchCandidates(transactionDate: string, a: Pick<MatchCandidate, "date" | "importedId">, b: Pick<MatchCandidate, "date" | "importedId">): number {
  const t = toTime(transactionDate);
  const aDistance = Math.abs(t - toTime(a.date));
  const bDistance = Math.abs(t - toTime(b.date));
  const aHasImportedId = Number(a.importedId != null);
  const bHasImportedId = Number(b.importedId != null);
  return aDistance - bDistance || aHasImportedId - bHasImportedId;
}

export interface MatchInput {
  date: string;
  amount: number;
  importedId: string | null;
  payeeId: number | null;
}

/**
 * @param exact     the stored row with this imported id in the account, if any
 * @param nearby    stored rows of the account within ±7 days with the same amount
 * @returns for each input row, the matched stored row id or null
 */
export function matchTransactions<T extends MatchInput>(
  rows: T[],
  exact: (row: T) => number | null,
  nearby: (row: T, from: string, to: string) => MatchCandidate[],
  opts: { strictIdChecking?: boolean } = {},
): Array<number | null> {
  const strict = opts.strictIdChecking ?? true;
  const hasMatched = new Set<number>();
  const step1 = rows.map((row) => {
    let match: number | null = null;
    if (row.importedId) {
      match = exact(row);
      if (match != null) hasMatched.add(match);
    }
    let fuzzy: MatchCandidate[] | null = null;
    if (match == null) {
      fuzzy = nearby(row, addDays(row.date, -7), addDays(row.date, 7))
        .filter((c) => !strict || c.importedId == null || row.importedId == null)
        .sort((a, b) => compareFuzzyMatchCandidates(row.date, a, b));
    }
    return { row, match, fuzzy };
  });
  // Same payee first, over the whole file, then any row still free.
  for (const d of step1) {
    if (d.match == null && d.fuzzy) {
      const m = d.fuzzy.find((c) => !hasMatched.has(c.id) && d.row.payeeId === c.payeeId);
      if (m) {
        hasMatched.add(m.id);
        d.match = m.id;
      }
    }
  }
  for (const d of step1) {
    if (d.match == null && d.fuzzy) {
      const m = d.fuzzy.find((c) => !hasMatched.has(c.id));
      if (m) {
        hasMatched.add(m.id);
        d.match = m.id;
      }
    }
  }
  return step1.map((d) => d.match);
}
