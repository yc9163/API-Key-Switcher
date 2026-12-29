/** Estimated USD cost of one Gemini response, from Google's published prices. Like the Claude and OpenAI tables, it
 * refreshes itself once a day from the pricing page (its Markdown version), keeps the last good table when the page
 * can't be read or looks wrong, and falls back to the built-in copy below. */
import type { Env } from './shared';
import type { Usage } from './usage';

/** USD per million tokens. `p`: input, output (thinking included), cached input (null = no caching price).
 * `long`: the same for prompts over `over` tokens, when the model charges more for long prompts. */
interface Row { p: [number, number | null, number | null]; long?: [number, number | null, number | null]; over?: number }
/** Price rows per processing tier (the response's `serviceTier`), each keyed by model ID. */
interface GeminiTable { tiers: Record<string, Record<string, Row>> }

export const GEMINI_PRICING_URL = 'https://ai.google.dev/gemini-api/docs/pricing.md.txt';
const PRICE_RELOAD_MS = 60 * 60_000;
const PRICE_FETCH_MS = 24 * 3_600_000;
const TIER_NAMES: Record<string, string> = { Standard: 'standard', Flex: 'flex', Priority: 'priority' };

// Standard tier, from the pricing page on 2026-12-17 (text, image and video input; audio input costs more).
const BUILT_IN: GeminiTable = {
  tiers: {
    standard: {
      'gemini-4-carbon': { p: [4, 20, 0.2] },
      'gemini-4-neon': { p: [3, 15, 0.15] },
      'gemini-4-hydrogen': { p: [1.5, 7.5, 0.075] },
      'gemini-3.8-flash': { p: [0.75, 3.75, 0.075] },
      'gemini-3.6-flash': { p: [0.75, 3.75, 0.075] },
      'gemini-3.5-flash-lite': { p: [0.3, 2.5, 0.03] },
      'gemini-3.1-flash-lite': { p: [0.25, 1.5, 0.025] },
      'gemini-3.1-pro-preview': { p: [2, 12, 0.2], long: [4, 18, 0.4], over: 200_000 },
      'gemini-3-flash-preview': { p: [0.5, 3, 0.05] },
      'gemini-2.5-flash-lite': { p: [0.1, 0.4, 0.01] },
      'gemini-embedding-001': { p: [0.15, null, null] },
    },
  },
};

export const geminiPriceState = {
  table: null as GeminiTable | null, // null = built-in
  fetchedAt: null as string | null,
  checkedAt: null as string | null,
  error: null as string | null,
};
let nextPriceCheck = 0;

const table = (): GeminiTable => geminiPriceState.table ?? BUILT_IN;
/** Longest matching model-ID prefix wins, so versioned names ("gemini-3-flash-preview-09-2026") find their model. */
function lookup(rows: Record<string, Row> | undefined, model: string): Row | null {
  if (!rows) return null;
  const id = model.replace(/^models\//, '');
  const match = Object.keys(rows).filter((k) => id.startsWith(k)).sort((a, b) => b.length - a.length)[0];
  return match ? rows[match] : null;
}

/** Standard prices in the Claude table's order (input, short cache write, long cache write, cache read, output), so the
 * dashboard can split Gemini cost by token type the same way. Gemini bills no separate cache writes. */
export function geminiPriceFor(model: string): number[] | null {
  const r = lookup(table().tiers.standard, model);
  if (!r) return null;
  const [input, output, cached] = r.p;
  return [input, input, input, cached ?? input, output ?? 0];
}

export function geminiPriceCatalog() {
  return Object.entries(table().tiers.standard ?? {}).map(([model, r]) => ({ model, provider: 'Google', input: r.p[0],
    output: r.p[1], cacheRead: r.p[2], cacheWriteShort: null, cacheWriteLong: null }));
}

/** null when the model is not in the price table. Cached input and long prompts use their own prices; Flex and
 * Priority use their tier's table (Standard if the model isn't listed there). Not modelled: audio input rates,
 * grounding and other tool fees, and context-cache storage. */
export function estimateGeminiCost(u: Usage): number | null {
  if (!u.model) return null;
  const t = table();
  const tier = String((u.raw as { serviceTier?: unknown } | null)?.serviceTier ?? '').toLowerCase();
  const row = lookup(t.tiers[tier], u.model) ?? lookup(t.tiers.standard, u.model);
  if (!row) return null;
  const prompt = u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens;
  const [input, output, cached] = row.long && row.over && prompt > row.over ? row.long : row.p;
  const cost = ((u.input_tokens + u.cache_creation_input_tokens) * input + u.cache_read_input_tokens * (cached ?? input)
    + u.output_tokens * (output ?? 0)) / 1e6;
  return Math.round(cost * 1e6) / 1e6;
}

/** For the credit stop: the estimate, or for a model with no published price (older models, aliases, Gemma, research
 * agents) the dearest listed input and output rates, so the stop errs on the early side rather than letting unpriced
 * requests through at $0. Marks the usage so the record shows the price was a stand-in. */
export function estimateGeminiCostForStop(u: Usage): number | null {
  const cost = estimateGeminiCost(u);
  if (cost !== null || !u.model) return cost;
  let input = 0;
  let output = 0;
  for (const rows of Object.values(table().tiers)) {
    for (const r of Object.values(rows)) {
      for (const [i, o] of [r.p, ...(r.long ? [r.long] : [])]) { input = Math.max(input, i); output = Math.max(output, o ?? 0); }
    }
  }
  u.raw = { ...(u.raw ?? {}), priced: 'dearest listed rate' };
  const total = ((u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens) * input + u.output_tokens * output) / 1e6;
  return Math.round(total * 1e6) / 1e6;
}

/** The paid-tier cell of a price row: "$2.00, prompts <= 200k tokens $4.00, prompts > 200k tokens" gives 2 and, for
 * prompts over 200,000 tokens, 4. "$0.30 (text / image / video) $1.00 (audio)" gives the text price, 0.30. */
function readCell(cell: string): { base: number | null; long: number | null; over: number | null } {
  const amounts = [...cell.matchAll(/\$\s*([\d.]+)/g)];
  if (!amounts.length || /not available|free of charge/i.test(cell.slice(0, 40))) return { base: null, long: null, over: null };
  const longMatch = /\$\s*([\d.]+)[^$]*?prompts\s*>\s*([\d,]+)\s*k/i.exec(cell);
  return {
    base: Number(amounts[0][1]),
    long: longMatch ? Number(longMatch[1]) : null,
    over: longMatch ? Number(longMatch[2].replace(/,/g, '')) * 1000 : null,
  };
}

// Only real tags: the price text itself contains "prompts <= 200k ... prompts > 200k".
const textOf = (html: string): string => html.replace(/<\/?[a-z][^>]*>/gi, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

/** Rows of one HTML table: label, free-tier cell, paid-tier cell. */
function tableRows(html: string): string[][] {
  return html.split(/<tr>/i).slice(1).map((tr) => tr.split(/<t[hd]>/i).slice(1).map(textOf));
}

/** Reads the per-model price tables of the pricing page: for each model section, the Standard, Flex and Priority
 * tables' input, output and context-caching rows (paid tier). */
export function parseGeminiPricing(markdown: string): GeminiTable | null {
  const tiers: Record<string, Record<string, Row>> = {};
  const sections = markdown.split(/\n(?=## )/);
  for (const section of sections) {
    const head = section.split('\n').slice(0, 6).join('\n');
    if (!/^## /.test(section)) continue;
    // Model IDs are the backticked links right under the heading: *[`gemini-3.1-pro-preview`](/docs/models/...)*
    const ids = [...head.matchAll(/`([a-z0-9][a-z0-9.-]*)`\]\(\/docs\/models/g)].map((m) => m[1]);
    if (!ids.length) continue;
    let tier: string | null = null;
    const lines = section.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const word = lines[i].trim();
      // A tier's name sits on its own line just above its table; other tables (Batch, Contributor, ...) are skipped.
      if (word in TIER_NAMES) tier = TIER_NAMES[word];
      if (!lines[i].includes('<table>') || !tier) continue;
      const end = lines.findIndex((l, j) => j > i && l.includes('</table>'));
      if (end < 0) break;
      const rows = tableRows(lines.slice(i, end + 1).join('\n'));
      const current = tier;
      tier = null;
      i = end;
      const paid = (label: RegExp) => {
        const r = rows.find((cells) => label.test(cells[0] ?? '') && !/audio/i.test(cells[0]));
        return r ? readCell(r[r.length >= 3 ? 2 : 1] ?? '') : null;
      };
      const input = paid(/^Input price/i);
      if (!input?.base) continue;
      const output = paid(/^Output price/i);
      const cache = paid(/^Context caching price/i);
      // Image models price output per image (e.g. $0.039), not per token: leave them out.
      if (output?.base != null && output.base < input.base) continue;
      const row: Row = { p: [input.base, output?.base ?? null, cache?.base ?? null] };
      if (input.long && input.over) {
        row.long = [input.long, output?.long ?? output?.base ?? null, cache?.long ?? cache?.base ?? null];
        row.over = input.over;
      }
      for (const id of ids) (tiers[current] ??= {})[id] = row;
    }
  }
  return tiers.standard ? { tiers } : null;
}

/** Sanity checks before a parsed table replaces the one in use. */
export function plausibleGemini(t: GeminiTable | null): t is GeminiTable {
  const standard = t?.tiers.standard;
  if (!t || !standard || Object.keys(standard).length < 5 || !Object.keys(standard).some((id) => id.startsWith('gemini-'))) return false;
  for (const rows of Object.values(t.tiers)) {
    for (const r of Object.values(rows)) {
      for (const [input, output, cached] of [r.p, ...(r.long ? [r.long] : [])]) {
        if (!(input > 0 && input < 1000) || (output !== null && !(output >= input && output < 2000))
          || (cached !== null && cached > input)) return false;
      }
      if (r.long && !(r.over && r.over >= 32_000)) return false;
    }
  }
  return true;
}

/** Keeps this instance's Gemini price table current. Only runs when a Gemini key is configured. */
export async function maybeUpdateGeminiPrices(env: Env, now: number): Promise<void> {
  const db = env.USAGE_DB;
  if (!db || !(env.GEMINI_API_KEY?.trim() || env.GEMINI_API_KEY_2?.trim()) || now < nextPriceCheck) return;
  nextPriceCheck = now + PRICE_RELOAD_MS;
  try {
    const row = await db.prepare(`SELECT value FROM settings WHERE name = 'gemini_prices'`).first<{ value: string }>();
    if (row) Object.assign(geminiPriceState, JSON.parse(row.value));
    if (geminiPriceState.checkedAt && now - Date.parse(geminiPriceState.checkedAt) < PRICE_FETCH_MS) return;
    let status = 0;
    let parsed: GeminiTable | null = null;
    try {
      const r = await fetch(GEMINI_PRICING_URL, { headers: { accept: 'text/markdown' } });
      status = r.status;
      parsed = r.ok ? parseGeminiPricing(await r.text()) : null;
    } catch {
      // status stays 0
    }
    const checkedAt = new Date(now).toISOString();
    if (plausibleGemini(parsed)) {
      Object.assign(geminiPriceState, { table: parsed, fetchedAt: checkedAt, checkedAt, error: null });
    } else {
      Object.assign(geminiPriceState, { checkedAt, error: status === 200 ? 'the price tables on the page looked different than expected' : `the pricing page could not be loaded (${status || 'network error'})` });
    }
    await db.prepare(`INSERT INTO settings (name, value, updated_at) VALUES ('gemini_prices', ?1, ?2)
        ON CONFLICT (name) DO UPDATE SET value = ?1, updated_at = ?2`)
      .bind(JSON.stringify(geminiPriceState), checkedAt).run();
  } catch {
    // Best effort: the current table stays in use.
  }
}
