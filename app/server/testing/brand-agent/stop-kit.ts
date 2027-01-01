// What the tests of a Stop share (asks-stop.test.ts, asks-owed.test.ts): a chat whose turns ask for changes, the changes as
// the outbox leaves them, and what a turn's start said of them.
import { env } from 'cloudflare:workers'
import { expect } from 'vitest'
import { auditInputSha256 } from '../../../shared/protocol/index.ts'
import type { AuditEntry } from '../../../shared/protocol/index.ts'
import { ASKER, fresh, outbox, requestCtx, rowOf, tagArgs } from '../../outbox/test-support.ts'
import { d1Chat, ev, settle } from './core-harness.ts'
import type { Harness } from './core-harness.ts'
import { cp, jobsOf, wireJobs } from './job-kit.ts'
import { Asks, d1Reports } from '../../do/brand-agent/asks.ts'
import type { AsksDeps } from '../../do/brand-agent/asks.ts'
import { ACTIONS_TOOL_PREFIX, recordInvocation } from '../../do/brand-agent/invocations.ts'

export { cp }
export const db = env.DB
export const TOOL = `${ACTIONS_TOOL_PREFIX}shopify_order_tag_add`
export const SETTINGS = { model: 'claude-sonnet-5-6', pickerId: 'sonnet', effort: 'medium' as const, sideModel: 'claude-haiku-5-5', maxTurns: 25, webFetchDomains: [], webSearch: false, subagentModel: 'claude-sonnet-5-6' }
export const by = { kind: 'person' as const, memberId: ASKER }
export const maxTurns = (n: number) => [ev.started(), ev.tool('Bash'), ev.checkpoint(n, `u${n}`, n - 1), ev.finished('error_max_turns'), ev.released(cp(n))]

export const asksOf = (h: Harness, d1: D1Database = db, settings: AsksDeps['settings'] = async () => SETTINGS) => new Asks({
  sql: h.sql, scheduler: h.sched, db: d1, core: h.core, now: () => h.clock.now,
  deps: { texts: { result: p => `${p.title} is ${p.state}.`, steps: p => `${p.title} ran.` }, settings, defaultSettings: async () => SETTINGS },
})

export async function send(h: Harness, chat: string): Promise<string> {
  const a = await h.submit(chat, `key-${fresh('k').replace(/[^A-Za-z0-9_-]/g, '')}`.slice(0, 60), { member: ASKER })
  if ('refused' in a) throw new Error(`submit refused: ${JSON.stringify(a)}`)
  await settle()
  return a.turnId
}

export async function liveTurn(h: Harness): Promise<{ turnId: string; chat: string }> {
  const chat = `c_stop_${fresh('c')}`
  await d1Chat(chat, ASKER)
  const turnId = await send(h, chat)
  expect(h.turn(turnId).state).toBe('live')
  return { turnId, chat }
}

/** An action filed for the turn and not noted yet. */
export async function filed(h: Harness, turnId: string, chat: string): Promise<string> {
  const r = await outbox(db, () => h.clock.now).request(
    requestCtx({ nowMs: h.clock.now, chatId: chat, invocation: { runId: h.turn(turnId).run_id, turnId, toolUseId: fresh('toolu') } }),
    { operation: 'shopify.order.tag_add', args: tagArgs(1) }, { mode: 'tool' })
  if (r.outcome === 'refused') throw new Error(r.reason)
  return r.action.id
}

/** An action this live turn asked: its call admitted, its part in the chat. */
export async function asked(h: Harness, turnId: string, chat: string, order = 1): Promise<string> {
  const args = tagArgs(order)
  const inputSha256 = await auditInputSha256(args)
  const toolUseId = fresh('toolu')
  const entry: AuditEntry = { hook: 'PreToolUse', toolName: TOOL, toolUseId, decision: 'allow', input: args, agentId: null, inputSha256 }
  recordInvocation(h.sql, turnId, entry, h.clock.now)
  expect(asksOf(h).admit(turnId, TOOL, inputSha256)).toMatchObject({ replay: false })
  const r = await outbox(db, () => h.clock.now).request(
    requestCtx({ nowMs: h.clock.now, chatId: chat, invocation: { runId: h.turn(turnId).run_id, turnId, toolUseId } }),
    { operation: 'shopify.order.tag_add', args }, { mode: 'tool' })
  if (r.outcome === 'refused') throw new Error(r.reason)
  expect(asksOf(h).noted(turnId, r.action.id)).toBe(true)
  return r.action.id
}

export const settled = (id: string, state: 'sent' | 'denied' = 'sent') =>
  db.prepare("UPDATE outbox_actions SET state = ?, result_json = CASE WHEN ?1 = 'sent' THEN '{\"ref\":\"vip\"}' END WHERE id = ?").bind(state, id).run()

/** The waiter owns the action's report; `delivered`: it returned the final result to the turn. */
export async function waited(h: Harness, turnId: string, id: string, delivered: boolean) {
  expect(asksOf(h).beginWait(turnId, id)).toMatchObject({ wait: true })
  expect(await d1Reports(db).set(id, 'tool', [null])).toBe(true)
  if (delivered) {
    await settled(id)
    asksOf(h).endWait(id, true)
  }
}

export const reportOf = async (id: string) => (await rowOf(db, id))!.report
/** The lines from Inhouse a turn's start carried about earlier actions. */
export const told = (h: Harness, turnId: string): string[] =>
  (JSON.parse(h.turn(turnId).start_json!) as { prompt: string }).prompt.split('\n').filter(l => l.startsWith('[Inhouse:') && l.includes('An action you asked for'))
/** The turn ends done, its session saved. */
export const finish = async (h: Harness, turnId: string, n: number) => {
  h.push(turnId, ev.started(), ev.checkpoint(n, `u${n}`, n - 1), ev.success(), ev.released(cp(n)))
  await settle()
}
/** The person stops the turn; its runner saves the session and lets go. */
export const stopped = async (h: Harness, turnId: string, n: number) => {
  expect(h.core.stop(turnId, by)).toEqual({ ok: true })
  h.push(turnId, ev.released(cp(n)))
  await settle()
}
export const wireOwed = (h: Harness) => { h.core.owedLine = (t, context) => asksOf(h).owedLine(t, context) }
export const results = (h: Harness, chat: string) => h.turns().filter(t => t.chat_id === chat && t.source === 'action')
/** The person's turn hits its step limit at `n` entries and becomes a long job: the job's live step. */
export async function intoJob(h: Harness, turnId: string, chat: string, n: number): Promise<string> {
  h.push(turnId, ...maxTurns(n))
  await settle()
  await h.tick(0)
  return h.turns().find(t => t.chat_id === chat && t.state === 'live')!.turn_id
}
/** A long job whose first turn asked for a change; it settled, and its result's turn (none of the job's own) is live between two steps. */
export async function jobResultTurn(h: Harness): Promise<{ chat: string; result: string; jobId: string }> {
  wireJobs(h)
  const { turnId, chat } = await liveTurn(h)
  const id = await asked(h, turnId, chat)
  h.push(turnId, ...maxTurns(1))
  await settle()
  await settled(id)
  await asksOf(h).deliver(id)
  await settle()
  const jobId = jobsOf(h)[0]!.job_id
  const result = results(h, chat)[0]!
  expect(result).toMatchObject({ state: 'live', job_id: null, asked_job_id: jobId })
  return { chat, result: result.turn_id, jobId }
}
