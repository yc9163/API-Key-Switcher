/** The Gemini credit balance. Google adds a grant every month on the grant day; each grant expires one year later, so
 * unused credit carries over until then. Spending uses the grant that expires soonest first. No imports, so the
 * offline tests can load it. */

export interface Grant { amount: number; granted: string; expires: string; left: number }
export interface CreditBalance {
  balance: number; // credit left now (negative once spending has gone past it)
  grants: Grant[]; // unexpired grants (including used-up ones) with what is left of each, soonest expiry first
  expired: number; // credit that expired unused
  nextGrant: string | null; // the next day a grant arrives
}

const DAY_MS = 86_400_000;
const iso = (t: number): string => new Date(t).toISOString().slice(0, 10);
const lastDay = (y: number, m0: number): number => new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate();
/** The given day of the month `months` after `day`'s month (clamped to short months). */
function monthDay(day: string, months: number, dom: number): string {
  const [y, m] = day.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  return iso(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(dom, lastDay(first.getUTCFullYear(), first.getUTCMonth()))));
}
/** Same date a year later (29 February becomes 28 February). */
const yearLater = (day: string): string => monthDay(day, 12, Number(day.slice(8, 10)));

/** Extra grants from a setting like "50@2027-10-17, 100@2027-11-17" (amount @ expiry date). */
export function parseExtraGrants(setting: string | undefined): Array<{ amount: number; expires: string }> {
  return (setting ?? '').split(',').map((part) => /^\s*([\d.]+)\s*@\s*(\d{4}-\d{2}-\d{2})\s*$/.exec(part))
    .filter((m): m is RegExpExecArray => m !== null && Number(m[1]) > 0)
    .map((m) => ({ amount: Number(m[1]), expires: m[2] }));
}

/** Replays grants, expiries and daily spend from the first grant to `today` (UTC days).
 * @param since first monthly grant counted (YYYY-MM-DD; its own day of the month is the grant day)
 * @param spend estimated spend per UTC day, oldest first
 * @param extras credit already there before `since`, available from `since` until its own expiry */
export function geminiBalance(since: string, monthly: number, today: string, spend: Array<[string, number]>,
  extras: Array<{ amount: number; expires: string }> = []): CreditBalance {
  const dom = Number(since.slice(8, 10));
  const arrivals: Grant[] = extras.map((e) => ({ amount: e.amount, granted: since, expires: e.expires, left: e.amount }));
  let n = 0;
  for (let d = since; d <= today; d = monthDay(since, ++n, dom)) {
    arrivals.push({ amount: monthly, granted: d, expires: yearLater(d), left: monthly });
  }
  const byDay = new Map(spend);
  const alive: Grant[] = [];
  let expired = 0;
  let overdraft = 0;
  for (let t = Date.parse(`${since}T00:00:00Z`); iso(t) <= today; t += DAY_MS) {
    const day = iso(t);
    for (const g of arrivals) if (g.granted === day) alive.push(g);
    for (let i = alive.length - 1; i >= 0; i--) {
      if (alive[i].expires <= day) { expired += alive[i].left; alive.splice(i, 1); }
    }
    alive.sort((a, b) => a.expires.localeCompare(b.expires));
    let cost = byDay.get(day) ?? 0;
    for (const g of alive) {
      const take = Math.min(cost, g.left);
      g.left -= take;
      cost -= take;
      if (cost <= 0) break;
    }
    overdraft += cost; // spending past every grant (Google charges the card from here)
  }
  const left = alive.reduce((a, g) => a + g.left, 0);
  return {
    balance: Math.round((left - overdraft) * 1e6) / 1e6,
    grants: alive,
    expired: Math.round(expired * 1e6) / 1e6,
    nextGrant: monthly > 0 ? monthDay(since, n, dom) : null,
  };
}
