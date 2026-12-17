/** Reconcile OpenAI background usage without persisting request or response content. */
import { estimateOpenAICost } from './openai-pricing';
import { DAY_MS, OPENAI_SLOT, openaiBackends, openaiOrigin, type Env } from './shared';
import { readHealth, saveUsage, type Outcome } from './store';
import { openaiUsage } from './usage';

const POLL_INTERVAL_MS = 30_000;
const RETRY_INTERVAL_MS = 60_000;
let nextPollAt = 0;
const TERMINAL = new Set(['completed', 'failed', 'incomplete', 'cancelled']);

interface PendingResponse {
  id: string;
  ts: string;
  client: string;
  app: string | null;
  model: string | null;
  organization_id: string | null;
  request_id: string | null;
  stream: number;
  completion_window: string | null;
}

interface OpenAIResponse {
  id: string;
  status?: unknown;
  model?: unknown;
  usage?: unknown;
  service_tier?: unknown;
}

export function readOpenAIResponse(text: string): OpenAIResponse | null {
  try {
    const value = JSON.parse(text) as OpenAIResponse | null;
    if (typeof value?.id === 'string' && /^resp_[\w-]+$/.test(value.id)) return value;
  } catch {
    // Leave unexpected upstream responses on the normal metering path.
  }
  return null;
}

export async function trackOpenAIBackground(env: Env, startedAt: number, id: string, model: string | null, window: string,
  outcome: Omit<Outcome, 'completed' | 'usage'>, response?: OpenAIResponse): Promise<void> {
  const db = env.USAGE_DB;
  if (!db) return;
  const pending: PendingResponse = {
    id, ts: new Date(startedAt).toISOString(), client: outcome.client, app: outcome.app, model,
    organization_id: outcome.organizationId, request_id: outcome.requestId, stream: outcome.stream ? 1 : 0,
    completion_window: window,
  };
  try {
    const result = await db.prepare(`INSERT INTO openai_background (id, ts, client, app, model, organization_id, request_id, stream,
        completion_window, next_check_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10) ON CONFLICT (id) DO NOTHING`)
      .bind(id, pending.ts, pending.client, pending.app, model, pending.organization_id, pending.request_id, pending.stream,
        window, Date.now() + POLL_INTERVAL_MS).run();
    if (response && result.meta.changes) await settleOpenAIBackground(env, pending, response);
  } catch {
    // Accounting is best effort.
  }
}

export async function pendingOpenAIResponse(env: Env, id: string): Promise<PendingResponse | null> {
  try {
    return await env.USAGE_DB?.prepare("SELECT * FROM openai_background WHERE id = ?1 AND state = 'pending'")
      .bind(id).first<PendingResponse>() ?? null;
  } catch {
    return null;
  }
}

async function markUnavailable(env: Env, id: string): Promise<void> {
  await env.USAGE_DB?.prepare("UPDATE openai_background SET state = 'unavailable' WHERE id = ?1 AND state = 'pending'")
    .bind(id).run();
}

export async function settleOpenAIBackground(env: Env, pending: PendingResponse, response: OpenAIResponse | null,
  slot = OPENAI_SLOT): Promise<void> {
  if (!response || response.id !== pending.id || typeof response.status !== 'string' || !TERMINAL.has(response.status)) return;
  try {
    if (!response.usage || typeof response.usage !== 'object') {
      await markUnavailable(env, pending.id);
      return;
    }
    const usage = openaiUsage(response.usage, typeof response.model === 'string' ? response.model : pending.model,
      typeof response.service_tier === 'string' ? response.service_tier : null);
    const base = estimateOpenAICost(usage);
    const discount = pending.completion_window === '2h' ? 0.7 : pending.completion_window === '8h' ? 0.6 : 1;
    await saveUsage(env, Date.parse(pending.ts), {
      slot, organizationId: pending.organization_id, status: 200, errorType: null, completed: true,
      stream: !!pending.stream, failovers: 0, requestId: pending.request_id, app: pending.app, client: pending.client,
      usage, cost: base === null ? null : Math.round(base * discount * 1e6) / 1e6,
    }, pending.id);
  } catch {
    // Leave it pending for a later attempt if the database is unavailable.
  }
}

/** Claim a few due jobs in D1 so concurrent Workers don't all retrieve the same response. */
export async function maybeReconcileOpenAI(env: Env, now: number): Promise<void> {
  const db = env.USAGE_DB;
  const keys = openaiBackends(env, now);
  if (!db || !keys.length || now < nextPollAt) return;
  nextPollAt = now + POLL_INTERVAL_MS;
  try {
    const { results } = await db.prepare(`UPDATE openai_background SET next_check_at = ?1
        WHERE id IN (SELECT id FROM openai_background WHERE state = 'pending' AND next_check_at <= ?2
        ORDER BY next_check_at LIMIT 4) RETURNING *`).bind(now + RETRY_INTERVAL_MS, now).all<PendingResponse>();
    // A response belongs to the organization (key) that created it: try that key first, then the others.
    const orgOf = new Map([...(await readHealth(env)).values()].map((h) => [h.slot, h.organization_id]));
    await Promise.all(results.map(async (pending) => {
      const tries = [...keys].sort((a, b) => Number(orgOf.get(b.slot) === pending.organization_id) - Number(orgOf.get(a.slot) === pending.organization_id));
      try {
        let gone = true;
        for (const key of tries) {
          const response = await fetch(`${openaiOrigin(env)}/v1/responses/${encodeURIComponent(pending.id)}`, {
            headers: { authorization: `Bearer ${key.key}` }, redirect: 'manual', signal: AbortSignal.timeout(8_000),
          });
          if (response.ok) {
            await settleOpenAIBackground(env, pending, readOpenAIResponse(await response.text()), key.slot);
            gone = false;
            break;
          }
          await response.body?.cancel();
          if (![404, 410].includes(response.status)) gone = false;
        }
        if (gone && now - Date.parse(pending.ts) >= DAY_MS) await markUnavailable(env, pending.id);
      } catch {
        // A retry becomes eligible after the claim expires.
      }
    }));
  } catch {
    // Reconciliation never stops regular API requests.
  }
}

export async function openaiBackgroundCounts(env: Env): Promise<{ pending: number; unavailable: number }> {
  const counts = { pending: 0, unavailable: 0 };
  try {
    const result = await env.USAGE_DB?.prepare(`SELECT state, COUNT(*) AS count FROM openai_background
      WHERE state IN ('pending', 'unavailable') GROUP BY state`).all<{ state: keyof typeof counts; count: number }>();
    for (const row of result?.results ?? []) counts[row.state] = row.count;
  } catch {
    // Dashboard and offline snapshots can still render before the migration.
  }
  return counts;
}
