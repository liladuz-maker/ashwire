import { decryptMessage, encryptMessage } from './message-crypto';

// Optional wake-up for an identity through a Claude Code routine API trigger.
// When a message addressed to the identity arrives, a wake is scheduled `delay_seconds` later.
// Further addressed messages in that window join the same wake, so a burst of replies
// starts one routine session instead of one per message. The cron handler fires due wakes.
// The payload carries Discord IDs only; the woken client reads content through Ashwire's MCP tools.

type WakeEnv = { DB: D1Database; DISCORD_BOT_TOKEN?: string };
type DueWake = { identity_id: string; name: string; routine_id: string; token_encrypted: string; last_seq: number };
type Addressed = { seq: number; discord_message_id: string; guild_id: string; channel_id: string; author_id: string; received_at: string };

export const WAKE_TOKEN_INFO = 'ashwire-wake-token-v1';
export const WAKE_DELAYS = [60, 120, 180, 300, 600];
export const ROUTINE_API = 'https://api.anthropic.com/v1/claude_code/routines';
const MAX_MESSAGES = 50;

export function validRoutineId(value: string): boolean {
  return /^trig_[A-Za-z0-9]{8,64}$/.test(value);
}

export function validRoutineToken(value: string): boolean {
  return /^sk-ant-[A-Za-z0-9_-]{20,300}$/.test(value);
}

export async function sealToken(env: WakeEnv, identityId: string, token: string): Promise<string> {
  return encryptMessage(env.DISCORD_BOT_TOKEN!, identityId, token, WAKE_TOKEN_INFO);
}

// Schedules a wake for each identity that has one enabled and none pending yet.
export async function scheduleWakes(env: WakeEnv, identityIds: string[], now = Date.now()): Promise<void> {
  for (const id of new Set(identityIds)) {
    await env.DB.prepare('UPDATE identity_wake SET due_at = ? + delay_seconds * 1000 WHERE identity_id = ? AND enabled = 1 AND due_at IS NULL').bind(now, id).run();
  }
}

export function wakeText(name: string, messages: Addressed[]): string {
  const lines = messages.map(m => JSON.stringify({ guild_id: m.guild_id, channel_id: m.channel_id, message_id: m.discord_message_id, author_id: m.author_id, received_at: m.received_at }));
  return [
    `Ashwire wake for identity "${name}": ${messages.length} Discord message(s) addressed to this identity (mention or reply).`,
    'Only IDs are included. Read each message and its surrounding context with the Ashwire get_discord_messages tool (channel_id) before answering.',
    ...lines,
  ].join('\n');
}

export async function fireRoutine(routineId: string, token: string, text: string): Promise<number> {
  const response = await fetch(`${ROUTINE_API}/${encodeURIComponent(routineId)}/fire`, {
    method: 'POST',
    redirect: 'manual',
    signal: AbortSignal.timeout(15_000),
    headers: {
      Authorization: `Bearer ${token}`,
      'anthropic-version': '2023-06-01',
      'anthropic-beta': 'experimental-cc-routine-2026-04-01',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ text }),
  });
  await response.body?.cancel();
  return response.status;
}

// Fires every wake that is due. Rate-limited or failed-in-transit wakes stay due and retry on the next run.
export async function runDueWakes(env: WakeEnv, now = Date.now()): Promise<void> {
  if (!env.DISCORD_BOT_TOKEN) return;
  const due = await env.DB.prepare('SELECT w.identity_id, i.name, w.routine_id, w.token_encrypted, w.last_seq FROM identity_wake w JOIN identities i ON i.id = w.identity_id WHERE w.enabled = 1 AND w.due_at IS NOT NULL AND w.due_at <= ? LIMIT 25').bind(now).all<DueWake>();
  for (const wake of due.results) {
    const rows = await env.DB.prepare('SELECT seq, discord_message_id, guild_id, channel_id, author_id, received_at FROM incoming_messages WHERE identity_id = ? AND addressed = 1 AND seq > ? ORDER BY seq ASC LIMIT ?').bind(wake.identity_id, wake.last_seq, MAX_MESSAGES).all<Addressed>();
    if (!rows.results.length) {
      await env.DB.prepare('UPDATE identity_wake SET due_at = NULL WHERE identity_id = ?').bind(wake.identity_id).run();
      continue;
    }
    let status = 0;
    try {
      const token = await decryptMessage(env.DISCORD_BOT_TOKEN, wake.identity_id, wake.token_encrypted, WAKE_TOKEN_INFO);
      status = await fireRoutine(wake.routine_id, token, wakeText(wake.name, rows.results));
    } catch { status = 0; }
    const lastSeq = rows.results[rows.results.length - 1].seq;
    const label = status >= 200 && status < 300 ? 'ok' : `http_${status || 'error'}`;
    if (status >= 200 && status < 300) {
      // More may have arrived than one batch holds; keep the wake due so the rest follow next run.
      const more = rows.results.length === MAX_MESSAGES;
      await env.DB.prepare("UPDATE identity_wake SET last_seq = ?, due_at = ?, last_fired_at = datetime('now'), last_status = ? WHERE identity_id = ?").bind(lastSeq, more ? now : null, label, wake.identity_id).run();
    } else if (status === 0 || status === 429 || status >= 500) {
      await env.DB.prepare('UPDATE identity_wake SET last_status = ? WHERE identity_id = ?').bind(label, wake.identity_id).run();
    } else {
      // 4xx other than 429: the routine or token is wrong. Drop this batch and stop until the owner fixes settings.
      await env.DB.prepare('UPDATE identity_wake SET last_seq = ?, due_at = NULL, enabled = 0, last_status = ? WHERE identity_id = ?').bind(lastSeq, label, wake.identity_id).run();
    }
  }
}
