/** OpenAI passthrough for the OpenAI keys (OPENAI_API_KEY, OPENAI_API_KEY_2): OpenAI's own request format at
 * /openai/v1/..., with the gateway's keys and spending cap, failover between the OpenAI keys (soonest-expiring credit
 * first), usage recorded like Claude's (slots 100 and 101) and the same dashboard and alerts.
 * It is a separate entry point, not a fallback: Claude requests never go to it. Never logs prompts, keys or replies. */
import { downAlert, keyAlert } from './alerts';
import { pendingOpenAIResponse, readOpenAIResponse, settleOpenAIBackground, trackOpenAIBackground } from './openai-background';
import { estimateOpenAICost } from './openai-pricing';
import {
  classify, cooldownUntil, creditBackAt, errorDetails, keyLabel, keyOrder, keyState, openaiBackends, openaiOrigin, setOutOfCredit,
  type Backend, type Env,
} from './shared';
import { checkSpendLimit, saveHealth, saveUsage, type HealthResult } from './store';
import { emptyUsage, meteredStream, openaiBackgroundWindow, openaiSse, openaiUsageFromJson, requestModel,
  watchOpenAIResponseCreated, withStreamUsage } from './usage';

const MAX_BODY_BYTES = 32_000_000;
// Paths under /openai, their method, and whether they are billed per token (and so recorded and capped).
const ROUTES: Array<{ path: RegExp; method: string; metered: boolean }> = [
  { path: /^\/v1\/chat\/completions$/, method: 'POST', metered: true },
  { path: /^\/v1\/responses$/, method: 'POST', metered: true },
  { path: /^\/v1\/responses\/input_tokens$/, method: 'POST', metered: false },
  { path: /^\/v1\/responses\/[^/]+$/, method: 'GET', metered: false },
  { path: /^\/v1\/embeddings$/, method: 'POST', metered: true },
  { path: /^\/v1\/models(\/[^/]+)?$/, method: 'GET', metered: false },
];
const SUPPORTED = 'POST /openai/v1/chat/completions, POST /openai/v1/responses, POST /openai/v1/responses/input_tokens, GET /openai/v1/responses/{id}, POST /openai/v1/embeddings, GET /openai/v1/models';
const PASS_HEADERS = ['content-type', 'x-request-id', 'retry-after', 'openai-processing-ms',
  'x-ratelimit-limit-requests', 'x-ratelimit-limit-tokens', 'x-ratelimit-remaining-requests',
  'x-ratelimit-remaining-tokens', 'x-ratelimit-reset-requests', 'x-ratelimit-reset-tokens'];

/** An error in OpenAI's format, which OpenAI SDKs parse. */
export function openaiError(status: number, message: string, code = 'gateway_error', extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify({ error: { message, type: status === 429 ? 'rate_limit_error' : 'gateway_error', param: null, code } }),
    { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...extra } });
}

/** A one-token embedding request (about $0.00000002): tells whether the key works and has credit, since OpenAI
 * answers a key without credit with 429 credit_balance_exhausted on every billed endpoint. */
export async function checkOpenAI(env: Env, b: Backend): Promise<HealthResult> {
  let status = 0;
  let text = '';
  let organizationId: string | null = null;
  try {
    const r = await fetch(`${openaiOrigin(env)}/v1/embeddings`, {
      method: 'POST',
      headers: { authorization: `Bearer ${b.key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: env.OPENAI_CHECK_MODEL || 'text-embedding-3-small', input: 'ok' }),
    });
    status = r.status;
    organizationId = r.headers.get('openai-organization');
    text = await r.text();
  } catch {
    // status stays 0: unreachable
  }
  const state = status === 0 ? 'unreachable' : classify(status, text);
  return { slot: b.slot, state, httpStatus: status || null, message: state === 'ok' ? null : errorDetails(text).message, organizationId };
}

/** Why the GPT key can't be used, for a phone notification. */
export function reasonFor(h: HealthResult, b: Backend): string {
  switch (h.state) {
    case 'out_of_credit': return `额度用完了${b.expiry ? `，${b.expiry.date} 续期后恢复` : ''}`;
    case 'invalid_key': return `API key 无效或已被撤销（HTTP ${h.httpStatus}）`;
    case 'billing': return `达到 OpenAI 的花费或用量上限（HTTP ${h.httpStatus}）`;
    default: return h.message ?? h.state;
  }
}

// Statuses where another OpenAI key (another organization) may succeed: bad key, billing, no permission, out of
// credit or rate limited, and server errors.
const ACCOUNT_STATUSES = new Set([401, 402, 403, 429, 500, 502, 503, 504]);

/** Marks a key that failed for account reasons: rate limits and bad keys sit out a while in this instance; running
 * out of credit or a billing problem shows on the dashboard and, when unexpected, on the phone. */
function noteFailure(env: Env, ctx: ExecutionContext, b: Backend, upstream: Response, errorText: string, now: number): void {
  const state = classify(upstream.status, errorText);
  if (state === 'rate_limited') {
    const seconds = Number(upstream.headers.get('retry-after'));
    cooldownUntil.set(b.slot, Date.now() + (Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, 600_000) : 60_000));
  } else if (state === 'invalid_key') {
    cooldownUntil.set(b.slot, Date.now() + 30 * 60_000);
  }
  if (state === 'out_of_credit' || state === 'invalid_key' || state === 'billing') {
    const h = { slot: b.slot, state, httpStatus: upstream.status, message: errorDetails(errorText).message,
      organizationId: upstream.headers.get('openai-organization') };
    if (state === 'out_of_credit') ctx.waitUntil(setOutOfCredit(env, b.slot, creditBackAt(b, now)));
    ctx.waitUntil(saveHealth(env, h));
    ctx.waitUntil(downAlert(env, b, state, reasonFor(h, b), now));
  }
}

/** Serves /openai/v1/... for a caller that already passed the gateway-key check. */
export async function handleOpenAI(request: Request, env: Env, ctx: ExecutionContext, url: URL, client: string, now: number): Promise<Response> {
  const path = url.pathname.slice('/openai'.length);
  const route = ROUTES.find((r) => r.path.test(path) && r.method === request.method)
    ?? ROUTES.find((r) => r.path.test(path));
  if (!route) return openaiError(404, `Unsupported path. Supported: ${SUPPORTED}.`, 'not_found');
  if (request.method !== route.method) return openaiError(405, 'Method not allowed.', 'method_not_allowed');
  const keys = openaiBackends(env, now);
  if (!keys.length) return openaiError(503, 'No OpenAI key is configured on the gateway (OPENAI_API_KEY).', 'not_configured');
  const limit = route.metered ? await checkSpendLimit(env, ctx, now, client) : null;
  if (limit) return openaiError(limit.status, limit.message, limit.code, { 'retry-after': limit.status === 429 ? '900' : '30' });
  let body: ArrayBuffer | null = null;
  if (request.method === 'POST') {
    body = await request.arrayBuffer();
    if (body.byteLength > MAX_BODY_BYTES) return openaiError(413, 'Request exceeds gateway 32 MB limit.', 'request_too_large');
    if (path === '/v1/chat/completions') body = withStreamUsage(body);
  }
  const accept = request.headers.get('accept');
  const fallbackModel = route.metered ? requestModel(body) : null;
  const app = request.headers.get('x-gateway-app')?.trim().slice(0, 64) || null;
  // A stored response belongs to the organization (key) that created it: fetching it, or continuing from it, works
  // only with that key. Other keys answer "not found", which isn't billed, so such requests move on to the next key.
  const pinned = request.method === 'GET' ? /^\/v1\/responses\/[^/]+$/.test(path)
    : path.startsWith('/v1/responses') && !!body && /"(previous_response_id|conversation)"\s*:\s*"/.test(new TextDecoder().decode(body));

  // Soonest-expiring credit first, like the Claude keys; keys out of credit or cooling down go last.
  const order = keyOrder(keys, now);
  let b = order[0];
  let upstream!: Response;
  let errorText: string | null = null;
  let failovers = 0;
  for (let i = 0; i < order.length; i++) {
    b = order[i];
    failovers = i;
    const headers = new Headers({ authorization: `Bearer ${b.key}` });
    if (body) headers.set('content-type', request.headers.get('content-type') || 'application/json');
    if (accept) headers.set('accept', accept);
    try {
      upstream = await fetch(openaiOrigin(env) + path + url.search, { method: request.method, headers, body: body?.slice(0) ?? null, redirect: 'manual' });
    } catch {
      // The request may have reached OpenAI: don't repeat it (it could be charged twice).
      return openaiError(502, 'Upstream connection failed; request was not automatically retried.', 'upstream_unreachable');
    }
    errorText = upstream.ok ? null : await upstream.text();
    if (errorText === null || i + 1 === order.length) break;
    const notHere = pinned && (upstream.status === 404 || /not.?found/i.test(errorDetails(errorText).message ?? ''));
    const accountProblem = ACCOUNT_STATUSES.has(upstream.status);
    if (!notHere && !accountProblem) break; // the request's own fault: another key would fail the same way
    if (accountProblem) noteFailure(env, ctx, b, upstream, errorText, now);
  }
  const organizationId = upstream.headers.get('openai-organization');
  if (errorText !== null) {
    noteFailure(env, ctx, b, upstream, errorText, now);
  } else {
    cooldownUntil.delete(b.slot);
  }
  if (errorText === null && route.metered && keyState.outOfCredit.has(b.slot)) {
    // Only a billed request proves the credit is back: free ones (model lists, token counts) work without it.
    ctx.waitUntil(setOutOfCredit(env, b.slot, null));
    ctx.waitUntil(saveHealth(env, { slot: b.slot, state: 'ok', httpStatus: upstream.status, message: null, organizationId }));
    ctx.waitUntil(keyAlert(env, b.slot, false, ''));
  }

  const outHeaders = new Headers();
  for (const name of PASS_HEADERS) {
    const value = upstream.headers.get(name);
    if (value) outHeaders.set(name, value);
  }
  outHeaders.set('cache-control', 'no-store');
  outHeaders.set('x-gateway-backend', keyLabel(b.slot).toLowerCase().replace(' ', '-')); // gpt-1, gpt-2
  let responseBody: BodyInit | null = errorText ?? upstream.body;
  const contentType = upstream.headers.get('content-type') ?? '';
  const retrieve = request.method === 'GET' ? /^\/v1\/responses\/(resp_[\w-]+)$/.exec(path) : null;
  if (retrieve && errorText === null && contentType.includes('application/json')) {
    const pending = await pendingOpenAIResponse(env, retrieve[1]);
    if (pending) {
      responseBody = await upstream.text();
      ctx.waitUntil(settleOpenAIBackground(env, pending, readOpenAIResponse(responseBody), b.slot));
    }
  }
  if (route.metered) {
    const outcome = {
      slot: b.slot, organizationId, status: upstream.status, errorType: errorText === null ? null : errorDetails(errorText).type,
      failovers, requestId: upstream.headers.get('x-request-id'), app, client,
    };
    const isStream = contentType.includes('text/event-stream');
    const window = path === '/v1/responses' && errorText === null ? openaiBackgroundWindow(body) : null;
    if (errorText === null && isStream && upstream.body) {
      const upstreamBody = upstream.body;
      let tracked: Promise<void> | undefined;
      const watch = window ? watchOpenAIResponseCreated((id) => {
        tracked = trackOpenAIBackground(env, now, id, fallbackModel, window, { ...outcome, stream: true });
        ctx.waitUntil(tracked);
      }) : undefined;
      ctx.waitUntil(new Promise<void>((resolve) => {
        responseBody = meteredStream(upstreamBody, fallbackModel, (usage, completed) =>
          resolve(tracked ?? saveUsage(env, now, { ...outcome, stream: true, completed, usage, cost: estimateOpenAICost(usage) })),
        openaiSse, watch);
      }));
    } else {
      if (errorText === null) responseBody = await upstream.text();
      const background = window ? readOpenAIResponse(responseBody as string) : null;
      if (window && background) {
        const model = typeof background.model === 'string' ? background.model : fallbackModel;
        ctx.waitUntil(trackOpenAIBackground(env, now, background.id, model, window, { ...outcome, stream: false }, background));
      } else {
        const usage = errorText === null ? openaiUsageFromJson(responseBody as string, fallbackModel) : emptyUsage(fallbackModel);
        ctx.waitUntil(saveUsage(env, now, { ...outcome, stream: false, completed: true, usage, cost: estimateOpenAICost(usage) }));
      }
    }
  }
  return new Response(responseBody, { status: upstream.status, headers: outHeaders });
}
