/** Gemini passthrough for one Gemini API key (GEMINI_API_KEY) at /gemini/..., in Google's own formats: the native API
 * (/gemini/v1beta/models/{model}:generateContent and friends, used by the google-genai SDKs) and Google's
 * OpenAI-compatible endpoint (/gemini/v1beta/openai/...). It uses the gateway keys and spending caps, records usage
 * like Claude's (slot GEMINI_SLOT), and stops forwarding billed requests once the credit balance (monthly grants that
 * each last a year: src/gemini-credit.ts) reaches $0: Google keeps charging the billing account's card after
 * promotional credit runs out, so the gateway is the brake. Never a fallback for Claude or GPT requests. Never logs
 * prompts, keys or replies. */
import { keyAlert } from './alerts';
import { geminiBalance, parseExtraGrants, type CreditBalance } from './gemini-credit';
import { estimateGeminiCostForStop } from './gemini-pricing';
import { openaiError } from './openai';
import {
  classifyGemini, creditBackAt, errorDetails, GEMINI_SLOT, geminiBackend, geminiOrigin, geminiSince, keyLabel,
  keyState, monthlyCredit, setOutOfCredit, utcDay, type Backend, type Env,
} from './shared';
import { checkSpendLimit, saveHealth, saveUsage, type HealthResult } from './store';
import {
  emptyUsage, geminiSse, geminiUsageFromJson, meteredStream, openaiSse, openaiUsageFromJson, requestModel, withStreamUsage,
  type Usage,
} from './usage';

const MAX_BODY_BYTES = 32_000_000;
const CREDIT_REFRESH_MS = 60_000;
const NATIVE_ACTIONS = /^\/(v1|v1beta)\/models\/([^/:]+):(generateContent|streamGenerateContent|countTokens|embedContent|batchEmbedContents)$/;
// Paths under /gemini, their method, whether they are billed (recorded, capped and stopped at the credit), and
// whether they speak OpenAI's format.
const ROUTES: Array<{ path: RegExp; method: string; metered: boolean; openai: boolean }> = [
  { path: /^\/(v1|v1beta)\/models\/[^/:]+:(generateContent|streamGenerateContent|embedContent|batchEmbedContents)$/, method: 'POST', metered: true, openai: false },
  { path: /^\/(v1|v1beta)\/models\/[^/:]+:countTokens$/, method: 'POST', metered: false, openai: false },
  { path: /^\/(v1|v1beta)\/models(\/[^/:]+)?$/, method: 'GET', metered: false, openai: false },
  { path: /^\/v1beta\/openai\/(chat\/completions|embeddings)$/, method: 'POST', metered: true, openai: true },
  { path: /^\/v1beta\/openai\/models(\/[^/]+)?$/, method: 'GET', metered: false, openai: true },
];
const SUPPORTED = 'POST /gemini/v1beta/models/{model}:generateContent | :streamGenerateContent | :countTokens | :embedContent | :batchEmbedContents, GET /gemini/v1beta/models, POST /gemini/v1beta/openai/chat/completions, POST /gemini/v1beta/openai/embeddings, GET /gemini/v1beta/openai/models';

/** An error in Gemini's own format, which the google-genai SDKs parse. */
export function geminiError(status: number, message: string, googleStatus: string, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify({ error: { code: status, message, status: googleStatus } }),
    { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...extra } });
}

// Per Worker instance: Gemini spend per UTC day since the first grant, loaded from usage_daily before the first billed
// request and refreshed in the background at most once a minute, plus what this instance has priced today. Today counts
// as the larger of the two, so the stop holds even when recording fails (on 2026-12-16 a full database silently
// disabled the other spending limits).
const credit = { since: '', days: [] as Array<[string, number]>, loadedAt: 0, today: '', localToday: 0 };

async function loadCredit(env: Env, since: string): Promise<void> {
  try {
    const { results } = await env.USAGE_DB!.prepare(`SELECT day, SUM(est_cost_usd) AS usd FROM usage_daily
        WHERE slot = ?1 AND day >= ?2 GROUP BY day ORDER BY day`).bind(GEMINI_SLOT, since).all<{ day: string; usd: number }>();
    if (credit.since === since) credit.days = results.map((r) => [r.day, r.usd]);
  } catch {
    // Keep the previous figures.
  }
}

/** The Gemini credit balance now (grants, expiries and spend replayed from the first grant). */
export async function geminiCredit(env: Env, ctx: ExecutionContext | null, now: number): Promise<CreditBalance> {
  const since = geminiSince(env, now);
  const today = utcDay(now);
  if (credit.since !== since) Object.assign(credit, { since, days: [], loadedAt: 0 });
  if (credit.today !== today) Object.assign(credit, { today, localToday: 0 });
  if (credit.loadedAt === 0 || !ctx) {
    credit.loadedAt = now;
    await loadCredit(env, since);
  } else if (now - credit.loadedAt > CREDIT_REFRESH_MS) {
    credit.loadedAt = now;
    ctx.waitUntil(loadCredit(env, since));
  }
  const days = credit.days.filter(([d]) => d !== today);
  days.push([today, Math.max(credit.days.find(([d]) => d === today)?.[1] ?? 0, credit.localToday)]);
  return geminiBalance(since, Math.max(0, Number(env.GEMINI_MONTHLY_CREDIT_USD) || 0), today, days, parseExtraGrants(env.GEMINI_EXTRA_CREDITS));
}

/** When stopped Gemini requests can resume: the next monthly grant (not "an hour from now" on a grant day, which is
 * what creditBackAt gives keys whose credit is replaced rather than added). */
const resumeAt = (balance: CreditBalance | null, b: Backend, now: number): number =>
  balance?.nextGrant ? Date.parse(`${balance.nextGrant}T00:00:00Z`) : creditBackAt(b, now);

/** Prices one Gemini response, counts it toward the credit stop, and records it. */
function record(env: Env, now: number, outcome: Parameters<typeof saveUsage>[2], usage: Usage): Promise<void> {
  const cost = outcome.status === 200 ? estimateGeminiCostForStop(usage) : 0;
  if (cost && credit.today === utcDay(now)) credit.localToday += cost;
  return saveUsage(env, now, { ...outcome, usage, cost });
}

/** A free model list: tells whether the key is valid. (Credit can't be read; the gateway keeps its own balance.) */
export async function checkGemini(env: Env, b: Backend): Promise<HealthResult> {
  let status = 0;
  let text = '';
  try {
    const r = await fetch(`${geminiOrigin(env)}/v1beta/models?pageSize=1`, { headers: { 'x-goog-api-key': b.key } });
    status = r.status;
    text = await r.text();
  } catch {
    // status stays 0: unreachable
  }
  const state = status === 0 ? 'unreachable' : classifyGemini(status, text);
  return { slot: b.slot, state, httpStatus: status || null, message: state === 'ok' ? null : errorDetails(text).message, organizationId: null };
}

/** Why the Gemini key can't be used, for a phone notification. */
export function geminiReason(h: HealthResult, b: Backend): string {
  switch (h.state) {
    case 'out_of_credit': return `额度用完了${b.expiry ? `，${b.expiry.date} 发放新额度后恢复` : ''}`;
    case 'invalid_key': return `API key 无效或已被撤销（HTTP ${h.httpStatus}）`;
    case 'billing': return `达到 Google 的花费或用量上限（HTTP ${h.httpStatus}）`;
    case 'no_permission': return `没有权限，可能是项目没开 Gemini API 或没绑定结算账号（HTTP ${h.httpStatus}）`;
    default: return h.message ?? h.state;
  }
}

/** Serves /gemini/... for a caller that already passed the gateway-key check. */
export async function handleGemini(request: Request, env: Env, ctx: ExecutionContext, url: URL, client: string, now: number): Promise<Response> {
  const path = url.pathname.slice('/gemini'.length);
  const route = ROUTES.find((r) => r.path.test(path) && r.method === request.method) ?? ROUTES.find((r) => r.path.test(path));
  const fail = (status: number, message: string, googleStatus: string, code: string, extra: Record<string, string> = {}) =>
    route?.openai ? openaiError(status, message, code, extra) : geminiError(status, message, googleStatus, extra);
  if (!route) return fail(404, `Unsupported path. Supported: ${SUPPORTED}.`, 'NOT_FOUND', 'not_found');
  if (request.method !== route.method) return fail(405, 'Method not allowed.', 'INVALID_ARGUMENT', 'method_not_allowed');
  const b = geminiBackend(env, now);
  if (!b) return fail(503, 'No Gemini key is configured on the gateway (GEMINI_API_KEY).', 'UNAVAILABLE', 'not_configured');
  let balance: CreditBalance | null = null;
  if (route.metered) {
    const limit = await checkSpendLimit(env, ctx, now, client);
    if (limit) return fail(limit.status, limit.message, 'RESOURCE_EXHAUSTED', limit.code, { 'retry-after': limit.status === 429 ? '900' : '30' });
    balance = monthlyCredit(env, b) || env.GEMINI_EXTRA_CREDITS ? await geminiCredit(env, ctx, now) : null;
    if (balance && balance.balance <= 0) {
      const next = balance.nextGrant ? `when the next $${monthlyCredit(env, b)} arrives on ${balance.nextGrant}` : 'when credit is added';
      // Shows on the dashboard and notifies the phone once (one database write, not one per blocked request); the
      // mark clears when a billed request succeeds again.
      if (!keyState.outOfCredit.has(b.slot)) {
        ctx.waitUntil(setOutOfCredit(env, b.slot, resumeAt(balance, b, now)));
        ctx.waitUntil(keyAlert(env, b.slot, true, `Gemini 额度余额用完了，网关已暂停 Gemini 请求，防止扣信用卡${balance.nextGrant ? `（${balance.nextGrant} 发放新额度后恢复）` : ''}`));
      }
      const over = -balance.balance;
      return fail(429, `Gateway stopped Gemini requests: the Gemini credit balance is used up (${over < 0.01 ? 'less than $0.01' : `about $${over.toFixed(2)}`} over). They resume ${next}.`,
        'RESOURCE_EXHAUSTED', 'gemini_credit_used', { 'retry-after': '3600' });
    }
  }
  let body: ArrayBuffer | null = null;
  if (request.method === 'POST') {
    body = await request.arrayBuffer();
    if (body.byteLength > MAX_BODY_BYTES) return fail(413, 'Request exceeds gateway 32 MB limit.', 'INVALID_ARGUMENT', 'request_too_large');
  }
  // The caller's gateway key never goes upstream: drop ?key= and send the real key in the header Google expects.
  const params = new URLSearchParams(url.search);
  params.delete('key');
  const query = params.toString();
  const target = `${geminiOrigin(env)}${path}${query ? `?${query}` : ''}`;
  const headers = new Headers(route.openai ? { authorization: `Bearer ${b.key}` } : { 'x-goog-api-key': b.key });
  if (body) headers.set('content-type', request.headers.get('content-type') || 'application/json');
  const accept = request.headers.get('accept');
  if (accept) headers.set('accept', accept);
  const nativeModel = NATIVE_ACTIONS.exec(path)?.[2] ?? null;
  const fallbackModel = route.metered ? nativeModel ?? requestModel(body) : null;
  const app = request.headers.get('x-gateway-app')?.trim().slice(0, 64) || null;

  // Streamed OpenAI-format chats report usage only when asked. If Google ever rejects the added stream_options
  // (a 400, which isn't billed), the request is sent again exactly as the caller wrote it.
  const withUsage = route.openai && path.endsWith('/chat/completions') && body ? withStreamUsage(body) : body;
  let upstream: Response;
  try {
    upstream = await fetch(target, { method: request.method, headers, body: withUsage, redirect: 'manual' });
    if (withUsage !== body && upstream.status === 400) {
      const text = await upstream.text();
      upstream = /stream_options|include_usage/i.test(text)
        ? await fetch(target, { method: request.method, headers, body, redirect: 'manual' })
        : new Response(text, { status: 400, headers: upstream.headers });
    }
  } catch {
    // The request may have reached Google: don't repeat it (it could be charged twice).
    return fail(502, 'Upstream connection failed; request was not automatically retried.', 'UNAVAILABLE', 'upstream_unreachable');
  }
  let errorText: string | null = null;
  if (!upstream.ok) errorText = await upstream.text();
  if (errorText !== null) {
    const state = classifyGemini(upstream.status, errorText);
    if (state === 'out_of_credit' || state === 'invalid_key' || state === 'billing') {
      const h = { slot: b.slot, state, httpStatus: upstream.status, message: errorDetails(errorText).message, organizationId: null };
      if (state === 'out_of_credit') ctx.waitUntil(setOutOfCredit(env, b.slot, resumeAt(balance, b, now)));
      ctx.waitUntil(saveHealth(env, h));
      ctx.waitUntil(keyAlert(env, b.slot, true, geminiReason(h, b)));
    }
  } else if (route.metered && keyState.outOfCredit.has(b.slot)) {
    // Only a billed request proves the credit is back: free ones (model lists, token counts) work without it.
    ctx.waitUntil(setOutOfCredit(env, b.slot, null));
    ctx.waitUntil(saveHealth(env, { slot: b.slot, state: 'ok', httpStatus: upstream.status, message: null, organizationId: null }));
    ctx.waitUntil(keyAlert(env, b.slot, false, ''));
  }

  const outHeaders = new Headers();
  for (const name of ['content-type', 'retry-after']) {
    const value = upstream.headers.get(name);
    if (value) outHeaders.set(name, value);
  }
  outHeaders.set('cache-control', 'no-store');
  outHeaders.set('x-gateway-backend', keyLabel(b.slot).toLowerCase());
  let responseBody: BodyInit | null = errorText ?? upstream.body;
  if (route.metered) {
    const outcome = {
      slot: b.slot, organizationId: null, status: upstream.status, errorType: errorText === null ? null : errorDetails(errorText).type,
      failovers: 0, requestId: upstream.headers.get('x-request-id'), app, client, stream: false, completed: true,
      usage: emptyUsage(fallbackModel),
    };
    // Native streamGenerateContent streams with or without alt=sse (a JSON array then): read only its edges.
    const isStream = path.endsWith(':streamGenerateContent') || (upstream.headers.get('content-type') ?? '').includes('text/event-stream');
    if (errorText === null && isStream && upstream.body) {
      const upstreamBody = upstream.body;
      ctx.waitUntil(new Promise<void>((resolve) => {
        responseBody = meteredStream(upstreamBody, fallbackModel, (usage, completed) =>
          resolve(record(env, now, { ...outcome, stream: true, completed }, usage)), route.openai ? openaiSse : geminiSse);
      }));
    } else {
      if (errorText === null) responseBody = await upstream.text();
      const usage = errorText !== null ? emptyUsage(fallbackModel)
        : route.openai ? openaiUsageFromJson(responseBody as string, fallbackModel) : geminiUsageFromJson(responseBody as string, fallbackModel);
      ctx.waitUntil(record(env, now, outcome, usage));
    }
  }
  return new Response(responseBody, { status: upstream.status, headers: outHeaders });
}
