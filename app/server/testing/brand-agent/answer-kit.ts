// What the tests of a stopped task's answers share (stop-per-task.test.ts and its property): a turn that asks a question or
// for a Library delete on the real hook, the person's answer through the questions flow, the asked call run again as the CLI
// runs it, by whichever turn has the session, and the check-backs a turn sets.
import { env } from 'cloudflare:workers'
import { expect } from 'vitest'
import type { RunEventBody } from '../../../shared/protocol/index.ts'
import { openStores } from '../../db/stores.ts'
import { TOOL_HANDLERS } from '../../mcp/tools/index.ts'
import type { InhouseToolName } from '../../mcp/server/tool.ts'
import { ASKER } from '../../outbox/test-support.ts'
import { questionWaits } from '../../questions/agent.ts'
import { QUESTION_TOOL, questionOnDeferred } from '../../questions/ask.ts'
import { answerQuestion } from '../../questions/flow.ts'
import type { AnswerOutcome, QuestionAgent } from '../../questions/flow.ts'
import { LIBRARY_DELETE_TOOL } from '../../questions/library-delete.ts'
import { questionStore } from '../../questions/store.ts'
import { SEC, ev, settle } from './core-harness.ts'
import type { Harness } from './core-harness.ts'
import { SETTINGS, by, cp } from './stop-kit.ts'
import { CHECK_BACK_KIND, CheckBacks } from '../../do/brand-agent/check-back.ts'
import type { CheckBackCore, CheckBackDeps } from '../../do/brand-agent/check-back.ts'
import type { TaskHandler } from '../../do/brand-agent/scheduler.ts'

export const library = openStores(env).library
export const questions = questionStore({ db: env.DB })
export const qid = (turnId: string): string => `q_${turnId.slice(2)}`

/** The call a turn defers: a question of two options, or the delete of `files`. */
export interface Asked { tool: InhouseToolName; toolUseId: string; input: Record<string, unknown>; yes: string }
let n = 0
export const aQuestion = (): Asked =>
  ({ tool: 'question_ask', toolUseId: `tu_ask_${++n}`, input: { question: 'Which store?', options: ['Both', 'One'] }, yes: 'Both' })
export async function aDelete(): Promise<Asked & { file: string }> {
  const bytes = new TextEncoder().encode(`s,${++n}\n`)
  const request = new Request('https://brand.example.test/u', { method: 'POST', headers: { 'Content-Length': String(bytes.length) }, body: bytes })
  const saved = await library.upload({ name: `list ${n}.csv`, request, sha256: undefined, at: { actorId: ASKER, requestId: `req-${crypto.randomUUID()}`, nowMs: 10 + n } })
  if (!('ok' in saved)) throw new Error(saved.refused)
  return { tool: 'library_delete', toolUseId: `tu_del_${n}`, input: { file_ids: [saved.ok.id] }, yes: 'Delete', file: saved.ok.id }
}
export const isLive = async (file: string): Promise<boolean> => (await library.live(file)) !== null

/** The turn asks and its session is saved at the call (`entries`); its card shows. `released`: its runner has let go too. */
export async function asks(h: Harness, turnId: string, what: Asked, entries: number, released = true): Promise<void> {
  h.core.setOnDeferred(questionOnDeferred)
  const toolName = what.tool === 'question_ask' ? QUESTION_TOOL : LIBRARY_DELETE_TOOL
  const deferred: RunEventBody = { type: 'deferred', toolUseId: what.toolUseId, toolName, input: what.input }
  h.push(turnId, ev.started(), deferred, ev.checkpoint(entries, `u${entries}`, entries - 1), ...(released ? [ev.success(), ev.released(cp(entries))] : []))
  await h.tick(SEC)
  expect((await questions.get(qid(turnId)))?.state).toBe('open')
}

/** The agent as the questions flow reaches it, each answer once `onItsWay` is done. */
export const agentOf = (h: Harness, onItsWay?: () => Promise<void>): QuestionAgent =>
  ({ waits: async ids => questionWaits(h.sql, ids), resume: async (c, q, at) => { await onItsWay?.(); return h.core.resumeDeferred(c, 'allow', q, at) } })
/** The person picks the card's first option. `onItsWay`: the answer is saved, and reaches the agent once this is done. */
export function answers(h: Harness, asking: string, what: Asked, onItsWay?: () => Promise<void>): Promise<AnswerOutcome> {
  return answerQuestion(questions, agentOf(h, onItsWay),
    { id: qid(asking), answer: { choice: what.yes }, viewer: { memberId: ASKER, role: 'member' }, at: { actorId: ASKER, requestId: `req-${crypto.randomUUID()}`, nowMs: h.clock.now } })
}
/** The person picks it and the answer has a turn of its own: that turn. */
export async function answered(h: Harness, asking: string, what: Asked): Promise<string> {
  expect(await answers(h, asking, what)).toMatchObject({ ok: { state: 'answered', answer: what.yes } })
  await settle()
  return h.turns().find(t => t.client_key === `resume_${qid(asking)}`)!.turn_id
}

/** What the asked call answers when `turnId` runs it again: the option picked, or why there is none. */
export async function rerun(h: Harness, turnId: string, what: Asked): Promise<{ answer?: unknown; error?: unknown }> {
  const tool = TOOL_HANDLERS.get(what.tool)!
  const t = h.turn(turnId)
  const r = await tool.call(tool.input.parse(what.input),
    { memberId: ASKER, chatId: t.chat_id, runId: t.run_id, turnId, nowMs: h.clock.now, requestId: `req-${crypto.randomUUID()}`, toolUseId: what.toolUseId },
    { db: env.DB, bucket: env.FILES, answerStands: async (scope, questionId) => h.core.answerStands(scope.turnId, questionId) })
  return r.structuredContent as { answer?: unknown; error?: unknown }
}
export const STOPPED = { error: 'stopped' }

/** Where the turn's session began: the entries it resumed from, or null for a fresh one. */
export const beganAt = (h: Harness, turnId: string): number | null =>
  (JSON.parse(h.turn(turnId).start_json!) as { expect: { mainEntries: number } | null }).expect?.mainEntries ?? null
export const liveIn = (h: Harness, chat: string): string => h.turns().find(t => t.chat_id === chat && t.state === 'live')!.turn_id

/** The CLI's first message, before anything of the session changed. */
export const init: RunEventBody = { type: 'sdk', truncated: false, message: { type: 'system', subtype: 'init' } }
/** The turn crashes with the session where it was; `worked`: after it did something past the call. */
export async function crashes(h: Harness, turnId: string, worked = false): Promise<void> {
  h.push(turnId, ev.started(), init, ...(worked ? [ev.tool('Bash'), ev.text('half way')] : []), ev.failed('session_crashed'), ev.released(null))
  await settle()
}

const cbDeps: CheckBackDeps = { texts: { turn: p => `check-back ${p.n}` }, settings: async () => SETTINGS, defaultSettings: async () => SETTINGS }
export const checkBacks = (h: Harness) => new CheckBacks({ sql: h.sql, scheduler: h.sched, core: h.core, deps: cbDeps, now: () => h.clock.now })
/** `inAgent`'s options for a chat with check-backs; `wireCheckBacks` after it, and after each restart. */
export const withCheckBacks: { handlers: Record<string, TaskHandler> } = { handlers: { [CHECK_BACK_KIND]: (task, ctx) =>
  new CheckBacks({ sql: ctx.sql, scheduler: ctx.scheduler, core: ctx.agent as unknown as CheckBackCore, deps: cbDeps, now: () => ctx.nowMs }).due(task) } }
export function wireCheckBacks(h: Harness): void {
  h.core.addFinalHook(t => checkBacks(h).onTurnFinal(t))
  h.core.addPersonMessageHook(chat => checkBacks(h).onPersonMessage(chat))
}

/** The Stop button, and its runner carrying it out: the session saved at `n` entries, or left where it was. */
export async function pressesStop(h: Harness, turnId: string, n: number | null): Promise<void> {
  expect(h.core.interrupt(turnId, by)).toEqual({ ok: true })
  h.push(turnId, ev.failed('interrupted'), ev.released(n === null ? null : cp(n), n !== null))
  await settle()
}
