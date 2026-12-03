/** D1 writes and reads for usage records, daily totals and key health. Every write is best effort:
 * tracking must never break or slow down an API request. */
import { capAlert } from './alerts';
import { estimateCost } from './pricing';
import { clientSpendCap, error, json, spendCap, spendState, spendWindowStart, utcDay, utcHour, type Env, type HealthState } from './shared';
import type { Usage } from './usage';

const SPEND_REFRESH_MS = 60_000;

/** What one metered call (Claude /v1/messages, or an OpenAI generation or embedding) cost, for the usage table. */
export interface Outcome {
  slot: number; organizationId: string | null; status: number; errorType: string | null; stream: boolean;
  completed: boolean; failovers: number; requestId: string | null; app: string | null; client: string; usage: Usage;
  /** Cost already worked out by the caller (OpenAI prices); otherwise Claude's prices are used. */
  cost?: number | null;
}
export interface HealthResult {
  slot: number; state: HealthState; httpStatus: number | null; message: string | null; organizationId: string | null;
  /** From the response headers: rate limits for the checked model, and the workspace the key belongs to. */
  rpm?: number | null; itpm?: number | null; otpm?: number | null; workspaceId?: string | null;
}

/** Adds one request to usage_daily, the per day / key slot / gateway key / app / model totals the dashboard reads. */
export function dailyUpsert(db: D1Database, day: string, slot: number, client: string, app: string | null,
  model: string | null, isError: boolean, u: Usage, cost: number, pendingId: string | null = null): D1PreparedStatement {
  return db.prepare(`INSERT INTO usage_daily (day, slot, client, app, model, requests, errors, input_tokens, output_tokens,
        cache_creation_input_tokens, cache_read_input_tokens, est_cost_usd)
      SELECT ?1, ?2, ?3, ?4, ?5, 1, ?6, ?7, ?8, ?9, ?10, ?11 WHERE ${pendingCondition(12)}
      ON CONFLICT (day, slot, client, app, model) DO UPDATE SET requests = requests + 1, errors = errors + ?6,
        input_tokens = input_tokens + ?7, output_tokens = output_tokens + ?8,
        cache_creation_input_tokens = cache_creation_input_tokens + ?9,
        cache_read_input_tokens = cache_read_input_tokens + ?10, est_cost_usd = est_cost_usd + ?11`)
    .bind(day, slot, client, app ?? '', model ?? '', isError ? 1 : 0, u.input_tokens, u.output_tokens,
      u.cache_creation_input_tokens, u.cache_read_input_tokens, cost, pendingId);
}

const pendingCondition = (param: number): string =>
  `(?${param} IS NULL OR EXISTS (SELECT 1 FROM openai_background WHERE id = ?${param} AND state = 'pending'))`;

export async function saveUsage(env: Env, startedAt: number, o: Outcome, pendingId: string | null = null): Promise<void> {
  const db = env.USAGE_DB;
  if (!db) return;
  const u = o.usage;
  const cost = o.status === 200 ? (o.cost !== undefined ? o.cost : estimateCost(u)) : 0;
  try {
    // The pending guard and state change are in the same transaction as all three accounting writes.
    const results = await db.batch([
      db.prepare(`INSERT INTO usage (ts, slot, organization_id, model, status, error_type, stream, completed,
          input_tokens, output_tokens, cache_creation_input_tokens, cache_read_input_tokens, failovers, duration_ms,
          request_id, usage_json, app, client, est_cost_usd)
        SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19
        WHERE ${pendingCondition(20)}`)
        .bind(new Date(startedAt).toISOString(), o.slot, o.organizationId, u.model, o.status, o.errorType,
          o.stream ? 1 : 0, o.completed ? 1 : 0, u.input_tokens, u.output_tokens, u.cache_creation_input_tokens,
          u.cache_read_input_tokens, o.failovers, Date.now() - startedAt, o.requestId, u.raw ? JSON.stringify(u.raw) : null,
          o.app, o.client, cost, pendingId),
      dailyUpsert(db, utcDay(startedAt), o.slot, o.client, o.app, u.model, o.status !== 200, u, cost ?? 0, pendingId),
      db.prepare(`INSERT INTO usage_hourly (hour, requests, errors, est_cost_usd)
          SELECT ?1, 1, ?2, ?3 WHERE ${pendingCondition(4)}
          ON CONFLICT (hour) DO UPDATE SET requests = requests + 1, errors = errors + ?2, est_cost_usd = est_cost_usd + ?3`)
        .bind(utcHour(startedAt), o.status !== 200 ? 1 : 0, cost ?? 0, pendingId),
      ...(pendingId ? [db.prepare("UPDATE openai_background SET state = ?2 WHERE id = ?1 AND state = 'pending'")
        .bind(pendingId, cost === null ? 'unavailable' : 'settled')] : []),
    ]);
    if (results[0].meta.changes && utcHour(startedAt) >= spendWindowStart(Date.now())) spendState.spent += cost ?? 0;
  } catch {
    // Usage tracking must never break a request.
  }
}

/** Estimated spend in the rolling 24-hour window (current UTC hour and the 23 before it). */
export async function spendInWindow(env: Env, now: number): Promise<number> {
  if (!env.USAGE_DB) return 0;
  const row = await env.USAGE_DB.prepare('SELECT COALESCE(SUM(est_cost_usd), 0) AS spent FROM usage_hourly WHERE hour >= ?1')
    .bind(spendWindowStart(now)).first<{ spent: number }>();
  return row?.spent ?? 0;
}

/** Refreshes this instance's view of the 24-hour spend (used by the spending cap). */
export async function loadSpend(env: Env, now: number): Promise<number> {
  try {
    spendState.spent = await spendInWindow(env, now);
  } catch {
    // Keep the previous figure.
  }
  return spendState.spent;
}

/** The spending cap over the rolling 24 hours, shared by Claude and GPT requests: true when it is reached. A new
 * instance loads the figure before its first request; after that it is refreshed in the background at most once a
 * minute. A runaway guard: in-flight requests and other instances can overshoot it a little. */
export async function overSpendCap(env: Env, ctx: ExecutionContext, now: number): Promise<boolean> {
  const cap = spendCap(env);
  if (!cap) return false;
  if (spendState.loadedAt === 0) {
    spendState.loadedAt = now;
    ctx.waitUntil(capAlert(env, await loadSpend(env, now)));
  } else if (now - spendState.loadedAt > SPEND_REFRESH_MS) {
    spendState.loadedAt = now;
    ctx.waitUntil(loadSpend(env, now).then((spent) => capAlert(env, spent)));
  }
  return spendState.spent >= cap;
}

export const capMessage = (env: Env): string => `Gateway spending cap reached: about $${spendState.spent.toFixed(2)} spent in the last 24 hours (cap $${spendCap(env).toFixed(2)}). Requests resume as older spending leaves the 24-hour window.`;

export async function checkSpendLimit(env: Env, ctx: ExecutionContext, now: number, client: string) {
  if (await overSpendCap(env, ctx, now)) return { status: 429, code: 'gateway_spending_cap', message: capMessage(env) };
  const cap = clientSpendCap(env, client);
  if (!cap) return null;
  try {
    if (!env.USAGE_DB) throw new Error('Usage database unavailable');
    const row = await env.USAGE_DB.prepare(`SELECT COALESCE(SUM(est_cost_usd), 0) AS spent
        FROM usage WHERE client = ?1 AND ts >= ?2`).bind(client, spendWindowStart(now)).first<{ spent: number }>();
    if ((row?.spent ?? 0) < cap) return null;
    return { status: 429, code: 'app_spending_cap',
      message: `Spending cap reached for gateway key "${client}" ($${cap} per 24 hours). Requests resume as older spending leaves the window.` };
  } catch {
    return { status: 503, code: 'app_budget_unavailable', message: 'Could not check this gateway key’s spending cap. Try again shortly.' };
  }
}

export function healthUpsert(db: D1Database, h: HealthResult, checkedAt: number): D1PreparedStatement {
  // Limits and workspace keep their last known values when a result doesn't carry them (e.g. an error response).
  return db.prepare(`INSERT INTO key_health (slot, state, http_status, message, organization_id, checked_at, rpm, itpm, otpm, workspace_id)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
      ON CONFLICT (slot) DO UPDATE SET state = ?2, http_status = ?3, message = ?4,
        organization_id = COALESCE(?5, organization_id), checked_at = ?6, rpm = COALESCE(?7, rpm),
        itpm = COALESCE(?8, itpm), otpm = COALESCE(?9, otpm), workspace_id = COALESCE(?10, workspace_id)`)
    .bind(h.slot, h.state, h.httpStatus, h.message, h.organizationId, new Date(checkedAt).toISOString(),
      h.rpm ?? null, h.itpm ?? null, h.otpm ?? null, h.workspaceId ?? null);
}

export async function saveHealth(env: Env, h: HealthResult): Promise<void> {
  if (!env.USAGE_DB) return;
  try {
    await healthUpsert(env.USAGE_DB, h, Date.now()).run();
  } catch {
    // Best effort; the next scheduled check rewrites it.
  }
}

export interface HealthRow {
  slot: number; state: HealthState; http_status: number | null; message: string | null;
  organization_id: string | null; checked_at: string;
  rpm: number | null; itpm: number | null; otpm: number | null; workspace_id: string | null;
}
export async function readHealth(env: Env): Promise<Map<number, HealthRow>> {
  if (!env.USAGE_DB) return new Map();
  try {
    const { results } = await env.USAGE_DB.prepare('SELECT * FROM key_health').all<HealthRow>();
    return new Map(results.map((r) => [r.slot, r]));
  } catch {
    return new Map();
  }
}

/** Rows with id > after_id, oldest first, for the local sync script. */
export async function usageRows(env: Env, url: URL): Promise<Response> {
  if (!env.USAGE_DB) return error(503, 'Usage database is not configured.');
  const afterId = Math.max(0, Math.floor(Number(url.searchParams.get('after_id')) || 0));
  const limit = Math.min(5000, Math.max(1, Math.floor(Number(url.searchParams.get('limit')) || 1000)));
  const { results } = await env.USAGE_DB.prepare('SELECT * FROM usage WHERE id > ?1 ORDER BY id LIMIT ?2')
    .bind(afterId, limit).all();
  return json({ rows: results });
}
