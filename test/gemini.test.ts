// Offline tests for the Gemini side: usage from Gemini responses and streams, Google's pricing page and cost, how
// Gemini errors are classified, and where the gateway key is read from on /gemini paths. Run with `npm test`.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { estimateGeminiCost, estimateGeminiCostForStop, geminiPriceFor, geminiPriceState, parseGeminiPricing, plausibleGemini } from '../src/gemini-pricing.ts';
import { geminiBalance, parseExtraGrants } from '../src/gemini-credit.ts';
import { allKeys, geminiBackends, geminiSince, keyLabel, monthlyCredit, classifyGemini, errorDetails, providedGatewayKey } from '../src/shared.ts';
import { geminiSse, geminiUsageFromJson, SseUsageScanner, type Usage } from '../src/usage.ts';

test('Gemini primary stays first, with separate grants and stable slot IDs', () => {
  const env = { GEMINI_API_KEY: 'gem-good', GEMINI_MONTHLY_CREDIT_USD: '100', GEMINI_CREDIT_SINCE: '2026-12-20',
    GEMINI_API_KEY_2: 'gem-two', GEMINI_MONTHLY_CREDIT_USD_2: '10', GEMINI_CREDIT_SINCE_2: '2026-12-17' };
  const now = Date.parse('2026-12-29T00:00Z');
  const keys = allKeys(env, now);
  assert.deepEqual(keys.map(b => [b.slot, keyLabel(b.slot), b.expiry?.day, monthlyCredit(env, b)]),
    [[200, 'Gemini 1', 20, 100], [201, 'Gemini 2', 17, 10]]);
  const since = geminiSince(env, 201, now);
  assert.equal(geminiBalance(since, 10, '2026-12-29', []).balance, 10);
  assert.equal(geminiBalance(since, 10, '2027-01-17', []).balance, 20);
  assert.equal(geminiBalance(since, 10, '2027-01-17', [['2026-12-29', 3]]).balance, 17);
  assert.deepEqual(geminiBackends({ ...env, GEMINI_API_KEY: '' }, now), [keys[1]]);
  assert.deepEqual(geminiBackends({ ...env, GEMINI_API_KEY_2: ' gem-good ' }, now), [keys[0]]);
});

const enc = new TextEncoder();
const USAGE = { promptTokenCount: 1200, cachedContentTokenCount: 200, candidatesTokenCount: 300, thoughtsTokenCount: 100,
  toolUsePromptTokenCount: 50, totalTokenCount: 1650 };
const reply = (usage: object, extra: object = {}) => ({ candidates: [{ content: { parts: [{ text: 'ok' }] } }],
  usageMetadata: usage, modelVersion: 'gemini-3.8-flash-001', ...extra });

test('Gemini usage: cached tokens split out of the prompt, tool-use prompts counted as input, thinking as output', () => {
  const u = geminiUsageFromJson(JSON.stringify(reply(USAGE, { serviceTier: 'flex' })), null);
  assert.equal(u.model, 'gemini-3.8-flash-001');
  assert.deepEqual([u.input_tokens, u.cache_read_input_tokens, u.output_tokens], [1050, 200, 400]);
  assert.equal(u.raw?.serviceTier, 'flex');
  // streamGenerateContent without alt=sse returns one JSON array: the last element's running totals count.
  const arr = geminiUsageFromJson(JSON.stringify([reply({ ...USAGE, candidatesTokenCount: 10 }), reply(USAGE)]), null);
  assert.equal(arr.output_tokens, 400);
  assert.equal(geminiUsageFromJson('not json', 'gemini-x').model, 'gemini-x');
});

function scan(text: string, chunkSize: number): Usage {
  const s = new SseUsageScanner('fallback', geminiSse);
  const bytes = enc.encode(text);
  for (let i = 0; i < bytes.length; i += chunkSize) s.push(bytes.slice(i, i + chunkSize));
  return s.finish();
}

test('Gemini streams: the last running usageMetadata of a long stream, with or without alt=sse', () => {
  const chunks = Array.from({ length: 60 }, (_, i) => reply({ ...USAGE, candidatesTokenCount: i * 5 },
    { candidates: [{ content: { parts: [{ text: `"usageMetadata": {"x":1} ${'word '.repeat(80)}` }] } }] }));
  chunks.push(reply(USAGE));
  const sse = chunks.map((c) => `data: ${JSON.stringify(c)}\r\n\r\n`).join('');
  const array = `[${chunks.map((c) => JSON.stringify(c)).join(',\r\n')}]`;
  for (const text of [sse, array]) {
    for (const size of [1, 997, 65536]) {
      const u = scan(text, size);
      assert.equal(u.model, 'gemini-3.8-flash-001');
      assert.deepEqual([u.input_tokens, u.cache_read_input_tokens, u.output_tokens], [1050, 200, 400], `chunk ${size}`);
    }
  }
});

// A cut-down copy of the pricing page's Markdown, in its real layout (HTML tables, tier names on their own line).
const table = (rows: string[][]) => `<table>\n<thead>\n<tr>\n<th>\nFeature\n</th>\n<th>\nFree Tier\n</th>\n<th>\nPaid Tier, per 1M tokens in USD\n</th>\n</tr>\n</thead>\n<tbody>\n${
  rows.map(([label, free, paid]) => `<tr>\n<td>\n${label}\n</td>\n<td>\n${free}\n</td>\n<td>\n${paid}\n</td>\n</tr>`).join('\n')}\n</tbody>\n</table>`;
const section = (name: string, ids: string[], tiers: Array<[string, string[][]]>) => `## ${name} {#${ids[0]}}\n\n*${
  ids.map((id) => `[\`${id}\`](/docs/models/${id})`).join(' and\n')}*\n\nSome description.\n\n${tiers.map(([tier, rows]) => `${tier}\n\n${table(rows)}\n`).join('\n')}`;
const PAGE = ['# Gemini Developer API pricing\n',
  section('Gemini 3.1 Pro Preview', ['gemini-3.1-pro-preview', 'gemini-3.1-pro-preview-customtools'], [
    ['Standard', [['Input price', 'Not available', '$2.00, prompts <= 200k tokens    \n$4.00, prompts > 200k tokens'],
      ['Output price (including thinking tokens)', 'Not available', '$12.00, prompts <= 200k tokens    \n$18.00, prompts > 200k'],
      ['Context caching price', 'Not available', '$0.20, prompts <= 200k tokens    \n$0.40, prompts > 200k    \n$4.50 / 1,000,000 tokens per hour (storage price)']]],
    ['Batch', [['Input price', 'Not available', '$1.00'], ['Output price (including thinking tokens)', 'Not available', '$6.00']]],
    ['Flex', [['Input price', 'Not available', '$1.00, prompts <= 200k tokens    \n$2.00, prompts > 200k tokens'],
      ['Output price (including thinking tokens)', 'Not available', '$6.00, prompts <= 200k tokens    \n$9.00, prompts > 200k']]],
    ['Priority', [['Input price', 'Not available', '$3.60'], ['Output price (including thinking tokens)', 'Not available', '$21.60']]],
    ['Contributor', [['Input price', 'Not available', '$1.00'], ['Output price (including thinking tokens)', 'Not available', '$6.00']]],
  ]),
  section('Gemini 3.8 Flash', ['gemini-3.8-flash'], [['Standard', [
    ['Input price', 'Free of charge', '$0.75 (text / image / video)    \n$2.50 (audio)'],
    ['Output price (including thinking tokens)', 'Free of charge', '$3.75'], ['Context caching price', 'Not available', '$0.075']]]]),
  section('Gemini 3.1 Flash Image', ['gemini-3.1-flash-image'], [['Standard', [
    ['Input price', 'Not available', '$0.30'], ['Output price', 'Not available', '$0.039 per image']]]]),
  ...['gemini-4-carbon', 'gemini-4-neon', 'gemini-4-hydrogen', 'gemini-3.5-flash-lite'].map((id, i) =>
    section(id, [id], [['Standard', [['Input price', 'Not available', `$${i + 1}.00`], ['Output price', 'Not available', `$${(i + 1) * 5}.00`]]]])),
  section('Gemini Embedding', ['gemini-embedding-001'], [['Standard', [['Input price', 'Free of charge', '$0.15'], ['Output price', 'Not available', 'Not available']]]]),
].join('\n');

test('parses the pricing page: tiers, long-prompt rates, text rates, skipped per-image and other tiers', () => {
  const t = parseGeminiPricing(PAGE);
  assert.ok(t && plausibleGemini(t));
  assert.deepEqual(t.tiers.standard['gemini-3.1-pro-preview'], { p: [2, 12, 0.2], long: [4, 18, 0.4], over: 200_000 });
  assert.deepEqual(t.tiers.standard['gemini-3.1-pro-preview-customtools'], t.tiers.standard['gemini-3.1-pro-preview']);
  assert.deepEqual(t.tiers.flex['gemini-3.1-pro-preview'], { p: [1, 6, null], long: [2, 9, null], over: 200_000 });
  assert.deepEqual(t.tiers.priority['gemini-3.1-pro-preview'], { p: [3.6, 21.6, null] }); // not the Contributor table after it
  assert.deepEqual(t.tiers.standard['gemini-3.8-flash'], { p: [0.75, 3.75, 0.075] }); // text rate, not audio
  assert.equal(t.tiers.standard['gemini-3.1-flash-image'], undefined); // output priced per image
  assert.deepEqual(t.tiers.standard['gemini-embedding-001'], { p: [0.15, null, null] });
  assert.equal(t.tiers.batch, undefined);
  assert.equal(plausibleGemini(parseGeminiPricing('# Pricing\n\nnothing')), false);
});

const usage = (model: string, input: number, cached: number, output: number, serviceTier = 'standard'): Usage => ({
  model, input_tokens: input, cache_read_input_tokens: cached, cache_creation_input_tokens: 0, output_tokens: output,
  raw: { serviceTier },
});

test('cost: cached input, long prompts, Flex and Priority, versioned model names', () => {
  geminiPriceState.table = parseGeminiPricing(PAGE);
  try {
    assert.equal(estimateGeminiCost(usage('gemini-3.8-flash-001', 1000, 200, 400)), (1000 * 0.75 + 200 * 0.075 + 400 * 3.75) / 1e6);
    assert.equal(estimateGeminiCost(usage('gemini-3.1-pro-preview', 250_000, 0, 1000)), (250_000 * 4 + 1000 * 18) / 1e6);
    assert.equal(estimateGeminiCost(usage('gemini-3.1-pro-preview', 1000, 0, 1000, 'flex')), (1000 * 1 + 1000 * 6) / 1e6);
    assert.equal(estimateGeminiCost(usage('gemini-3.1-pro-preview', 1000, 0, 1000, 'priority')), (1000 * 3.6 + 1000 * 21.6) / 1e6);
    assert.equal(estimateGeminiCost(usage('models/gemini-3.8-flash', 1_000_000, 0, 0)), 0.75);
    assert.equal(estimateGeminiCost(usage('imagen-9', 1000, 0, 0)), null);
    assert.deepEqual(geminiPriceFor('gemini-3.8-flash'), [0.75, 0.75, 0.75, 0.075, 3.75]);
    // The credit stop counts an unpriced model at the dearest listed rates in any tier (here $4 in, $21.60 out), not $0.
    const unpriced = usage('gemini-2.5-pro', 1000, 0, 1000);
    assert.equal(estimateGeminiCostForStop(unpriced), (1000 * 4 + 1000 * 21.6) / 1e6);
    assert.equal(unpriced.raw?.priced, 'dearest listed rate');
    assert.equal(estimateGeminiCostForStop(usage('gemini-3.8-flash', 1000, 0, 0)), 0.00075);
  } finally {
    geminiPriceState.table = null;
  }
  assert.equal(estimateGeminiCost(usage('gemini-3.8-flash', 1_000_000, 0, 0)), 0.75); // built-in table
});

test('Gemini errors: bad key, Prepay balance at $0, limits; error type from the status field', () => {
  const body = (code: number, status: string, message: string) => JSON.stringify({ error: { code, message, status } });
  assert.equal(classifyGemini(400, body(400, 'INVALID_ARGUMENT', 'API key not valid. Please pass a valid API key.')), 'invalid_key');
  assert.equal(classifyGemini(400, body(400, 'INVALID_ARGUMENT', 'Invalid JSON payload')), 'probe_error');
  assert.equal(classifyGemini(402, body(402, 'FAILED_PRECONDITION', 'Your prepayment credits are depleted.')), 'out_of_credit');
  assert.equal(classifyGemini(429, body(429, 'RESOURCE_EXHAUSTED', 'Quota exceeded')), 'rate_limited');
  assert.equal(classifyGemini(403, body(403, 'PERMISSION_DENIED', 'Generative Language API has not been used')), 'no_permission');
  assert.equal(errorDetails(body(429, 'RESOURCE_EXHAUSTED', 'x')).type, 'RESOURCE_EXHAUSTED');
});

test('gateway key on /gemini paths: x-goog-api-key or ?key=, besides the usual headers; not elsewhere', () => {
  const key = (path: string, headers: Record<string, string>) => {
    const url = new URL(`https://gw.example${path}`);
    return providedGatewayKey(new Request(url, { headers }), url);
  };
  assert.equal(key('/gemini/v1beta/models/m:generateContent', { 'x-goog-api-key': 'gw-a' }), 'gw-a');
  assert.equal(key('/gemini/v1beta/models/m:generateContent?key=gw-b&alt=sse', {}), 'gw-b');
  assert.equal(key('/gemini/v1beta/openai/chat/completions', { authorization: 'Bearer gw-c' }), 'gw-c');
  assert.equal(key('/v1/messages', { 'x-goog-api-key': 'gw-a' }), '');
  assert.equal(key('/v1/messages?key=gw-b', { 'x-api-key': 'gw-d' }), 'gw-d');
});

test('Gemini credit: monthly grants carry over, spending takes the soonest-expiring first', () => {
  const b = geminiBalance('2026-12-17', 100, '2027-02-20', [['2026-12-20', 30], ['2027-01-20', 150]]);
  // Dec grant 100 - 30 = 70; Jan 20 spends 150: Dec's 70, then 80 of Jan's; Feb 17 adds 100 -> 20 + 100.
  assert.equal(b.balance, 120);
  assert.deepEqual(b.grants.map((g) => [g.granted, g.left]), [['2026-12-17', 0], ['2027-01-17', 20], ['2027-02-17', 100]]);
  assert.equal(b.grants[0].expires, '2027-12-17');
  assert.equal(b.nextGrant, '2027-03-17');
  // On a grant day the new grant already counts, and the next one is a month away.
  const today = geminiBalance('2026-12-17', 100, '2026-12-17', []);
  assert.equal(today.balance, 100);
  assert.equal(today.nextGrant, '2027-01-17');
});

test('Gemini credit: grants expire a year later, overspending goes negative, carried-in credit and short months', () => {
  const year = geminiBalance('2026-01-17', 100, '2027-01-20', []);
  assert.equal(year.expired, 100); // the first grant expired on 2027-01-17
  assert.equal(year.balance, 1200); // 13 grants, one of them gone
  assert.equal(geminiBalance('2026-12-17', 100, '2026-12-18', [['2026-12-18', 250]]).balance, -150);
  // Credit from before the first counted grant is spent first when it expires sooner.
  const extras = parseExtraGrants('50@2027-01-10, junk, 0@2027-02-01, 20 @ 2027-06-30');
  assert.deepEqual(extras, [{ amount: 50, expires: '2027-01-10' }, { amount: 20, expires: '2027-06-30' }]);
  const withExtras = geminiBalance('2026-12-17', 100, '2026-12-20', [['2026-12-19', 60]], extras);
  assert.deepEqual(withExtras.grants.map((g) => g.left), [0, 10, 100]); // 50 (exp Jan 10) then 10 of the 20 (exp Jun 30)
  assert.equal(withExtras.balance, 110);
  // A grant day past the end of a month lands on the month's last day.
  assert.equal(geminiBalance('2027-01-31', 100, '2027-02-27', []).nextGrant, '2027-02-28');
  assert.equal(geminiBalance('2027-01-31', 100, '2027-03-01', []).nextGrant, '2027-03-31');
});
