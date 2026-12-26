/** Slows down guessing (keys, passwords): after 20 failed attempts from one address in 10 minutes, wrong ones get 429. */
export class FailedAuthLimiter {
  private hits = new Map<string, { n: number; since: number }>();
  constructor(private readonly max = 20, private readonly windowMs = 10 * 60_000) {}
  blocked(ip: string): boolean {
    const e = this.hits.get(ip);
    if (!e) return false;
    if (Date.now() - e.since > this.windowMs) {
      this.hits.delete(ip);
      return false;
    }
    return e.n >= this.max;
  }
  fail(ip: string) {
    const e = this.hits.get(ip);
    if (!e || Date.now() - e.since > this.windowMs) this.hits.set(ip, { n: 1, since: Date.now() });
    else e.n += 1;
    if (this.hits.size > 10_000) this.hits.clear();
  }
}
