/** Phone notifications through ntfy (https://ntfy.sh): a key that stops working or comes back, and the rolling
 * 24-hour spending cap. Each change is sent once: alert_state records the last state notified, and only the
 * instance whose conditional write succeeds sends. Everything here is best effort and never blocks a request. */
import {
  backends, cycleStart, isGeminiSlot, isOpenAISlot, keyLabel, monthlyCredit, openaiBackends, spendCap, utcDay,
  type Backend, type Env, type HealthState,
} from './shared';

type CapLevel = 'ok' | 'warn' | 'hit';
const CAP_WARN_SHARE = 0.8;

interface Notice { title: string; message: string; priority: 'default' | 'high' | 'urgent'; tags: string[] }

export const alertsEnabled = (env: Env): boolean => !!env.NTFY_TOPIC?.trim();

export async function notify(env: Env, n: Notice): Promise<boolean> {
  const topic = env.NTFY_TOPIC?.trim();
  if (!topic) return false;
  try {
    const r = await fetch((env.NTFY_SERVER || 'https://ntfy.sh').replace(/\/$/, ''), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        topic, title: n.title, message: n.message, priority: n.priority === 'urgent' ? 5 : n.priority === 'high' ? 4 : 3,
        tags: n.tags, click: env.PUBLIC_URL ? `${env.PUBLIC_URL.replace(/\/$/, '')}/` : undefined,
      }),
    });
    await r.body?.cancel();
    return r.ok;
  } catch {
    return false;
  }
}

/** Notifies when key `slot` becomes unusable (down) or works again (up), once per change. */
/** A key that can't serve requests: notify once, unless it simply used up its credit through the gateway. Running
 * out is routine (the gateway moves to the next key and the dashboard shows the meter full); it is news only when the
 * gateway had spent well under the credit, which means the key was also used elsewhere. Gemini's own credit stop
 * never comes here; Google saying its credit is gone while the gateway's balance isn't always does. */
export async function downAlert(env: Env, b: Backend, state: HealthState, reason: string, now: number): Promise<void> {
  const credit = monthlyCredit(env, b);
  if (state === 'out_of_credit' && b.provider !== 'gemini' && b.expiry && credit > 0 && env.USAGE_DB) {
    try {
      const row = await env.USAGE_DB.prepare(`SELECT COALESCE(SUM(est_cost_usd), 0) AS spent FROM usage_daily
          WHERE slot = ?1 AND day >= ?2`).bind(b.slot, cycleStart(utcDay(now), b.expiry.day)).first<{ spent: number }>();
      const spent = row?.spent ?? 0;
      if (spent >= credit * 0.9) return;
      reason += `；但经过网关只用了约 $${spent.toFixed(2)}（额度 $${credit}），其余可能是在网关外用掉的`;
    } catch {
      // Can't tell: notify.
    }
  }
  return keyAlert(env, b.slot, true, reason);
}

export async function keyAlert(env: Env, slot: number, down: boolean, reason: string): Promise<void> {
  const db = env.USAGE_DB;
  if (!db || !alertsEnabled(env)) return;
  const now = new Date().toISOString();
  try {
    const changed = down
      ? await db.prepare(`INSERT INTO alert_state (name, value, updated_at) VALUES (?1, 'down', ?2)
            ON CONFLICT (name) DO UPDATE SET value = 'down', updated_at = ?2 WHERE alert_state.value != 'down'`)
          .bind(`key:${slot}`, now).run()
      // Absent means it never went down, so there is nothing to announce.
      : await db.prepare(`UPDATE alert_state SET value = 'ok', updated_at = ?2 WHERE name = ?1 AND value = 'down'`)
          .bind(`key:${slot}`, now).run();
    if (!changed.meta.changes) return;
    const name = keyLabel(slot);
    if (isGeminiSlot(slot)) {
      await notify(env, {
        title: down ? `${name} 不可用` : `${name} 恢复正常`,
        message: `${name}: ${reason || '恢复正常'}`,
        priority: down ? 'high' : 'default', tags: [down ? 'rotating_light' : 'white_check_mark'],
      });
      return;
    }
    if (isOpenAISlot(slot)) {
      const family = 'GPT';
      const total = openaiBackends(env, Date.now()).length;
      const gptDown = await db.prepare(`SELECT COUNT(*) AS n FROM alert_state WHERE name LIKE 'key:1__' AND value = 'down'`).first<{ n: number }>();
      const usable = Math.max(0, total - (gptDown?.n ?? 0));
      await notify(env, down
        ? { title: `${name} key 不可用`, message: `${name}: ${reason}\n${usable ? `${family} 请求已自动转到其他 ${family} key（还有 ${usable}/${total} 个可用）。` : `经过 gateway 的 ${family} 请求现在都会失败（Claude 不受影响）。`}`,
            priority: 'high', tags: ['rotating_light'] }
        : { title: `${name} key 恢复正常`, message: `${name} key 又可以用了。${reason ? `\n${reason}` : ''}`, priority: 'default', tags: ['white_check_mark'] });
      return;
    }
    const total = backends(env, Date.now()).length;
    // Claude keys only: GPT (key:100-199) and Gemini (key:200-201) are counted separately.
    const row = await db.prepare(`SELECT COUNT(*) AS n FROM alert_state WHERE name LIKE 'key:%' AND name NOT LIKE 'key:1__' AND name NOT LIKE 'key:2__' AND value = 'down'`).first<{ n: number }>();
    const usable = Math.max(0, total - (row?.n ?? 0));
    if (down) {
      await notify(env, {
        title: usable === 0 ? '所有 Claude key 都不可用' : `${name} 不可用`,
        message: `${name}: ${reason}\n${usable === 0 ? '经过 gateway 的请求现在都会失败。' : `请求已自动转到其他 key（还有 ${usable}/${total} 个可用）。`}`,
        priority: usable === 0 ? 'urgent' : 'high',
        tags: ['rotating_light'],
      });
    } else {
      await notify(env, {
        title: `${name} 恢复正常`,
        message: `${name} 又可以用了（${usable}/${total} 个 key 可用）。${reason ? `\n${reason}` : ''}`,
        priority: 'default',
        tags: ['white_check_mark'],
      });
    }
  } catch {
    // Best effort.
  }
}

/** Compares spending in the rolling 24 hours with the cap and notifies on 80%, on reaching it, and when it lifts. */
export async function capAlert(env: Env, spent: number): Promise<void> {
  const db = env.USAGE_DB;
  const cap = spendCap(env);
  if (!db || !cap || !alertsEnabled(env)) return;
  const level: CapLevel = spent >= cap ? 'hit' : spent >= cap * CAP_WARN_SHARE ? 'warn' : 'ok';
  try {
    const row = await db.prepare(`SELECT value FROM alert_state WHERE name = 'cap'`).first<{ value: CapLevel }>();
    const previous: CapLevel = row?.value ?? 'ok';
    if (previous === level) return;
    // Compare-and-set, so only one instance announces this change.
    const res = await db.prepare(`INSERT INTO alert_state (name, value, updated_at) VALUES ('cap', ?1, ?2)
        ON CONFLICT (name) DO UPDATE SET value = ?1, updated_at = ?2 WHERE alert_state.value = ?3`)
      .bind(level, new Date().toISOString(), previous).run();
    if (!res.meta.changes) return;
    const money = (v: number) => `$${v.toFixed(2)}`;
    if (level === 'hit') {
      await notify(env, {
        title: 'Claude gateway 已达到每日花费上限',
        message: `过去 24 小时花了 ${money(spent)}（上限 ${money(cap)}）。新请求暂停，等较早的花费移出 24 小时窗口后自动恢复。`,
        priority: 'urgent', tags: ['no_entry'],
      });
    } else if (level === 'warn' && previous === 'ok') {
      await notify(env, {
        title: 'Claude gateway 花费接近每日上限',
        message: `过去 24 小时花了 ${money(spent)}，已到上限 ${money(cap)} 的 ${Math.round((spent / cap) * 100)}%。`,
        priority: 'high', tags: ['warning'],
      });
    } else if (previous === 'hit') {
      await notify(env, {
        title: 'Claude gateway 花费上限已解除',
        message: `过去 24 小时花费回到 ${money(spent)}（上限 ${money(cap)}），请求已恢复。`,
        priority: 'default', tags: ['white_check_mark'],
      });
    }
  } catch {
    // Best effort.
  }
}
