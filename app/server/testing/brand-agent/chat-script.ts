// A task on the real turn engine as a list of small moves, for reload.property.test.ts: what a person, the agent, its
// runner and the server may do to a chat, one at a time. A move that can't happen now (no live turn, no open question)
// does nothing, so any list is a valid script and a failing one shrinks to the moves that matter. `Play.log` is the
// script in words.
import { env } from 'cloudflare:workers'
import { fc } from '@fast-check/vitest'
import type { RunEventBody } from '../../../shared/protocol/index.ts'
import type { FailureReason } from '../../../shared/protocol/index.ts'
import { FILE_REFUSAL } from '../../../shared/contract/error-codes.ts'
import type { FileRefusalReason } from '../../../shared/contract/attachments.ts'
import { JOB_DONE_LINE } from '../../../shared/job-done-line.ts'
import { Asks, DELIVER_KIND, TURN_END_KIND } from '../../do/brand-agent/asks.ts'
import type { AsksCore } from '../../do/brand-agent/asks.ts'
import type { TaskContext, TaskHandler } from '../../do/brand-agent/scheduler.ts'
import { filesPort } from '../../do/brand-agent/compose.ts'
import { fileStore } from '../../files-io/store.ts'
import { concat, pngChunk } from '../../files-io/testing/images.ts'
import { chooseImages } from '../../images/choose.ts'
import { ASKER, fresh } from '../../outbox/test-support.ts'
import { MIN, SEC, T0, d1Chat, ev, settle } from './core-harness.ts'
import type { Harness, inAgent } from './core-harness.ts'
import { cp, jobsOf, wireJobs } from './job-kit.ts'
import { SETTINGS, TOOL, asked, asksOf, by } from './stop-kit.ts'
import { aQuestion, answers, qid, questions, wireCheckBacks, withCheckBacks } from './answer-kit.ts'
import type { Asked } from './answer-kit.ts'
import { QUESTION_TOOL, questionOnDeferred } from '../../questions/ask.ts'

export type End = 'done' | 'max_turns' | 'turn_budget' | 'broken_output' | 'sdk_error' | FailureReason
export type Refused = 'cap_reached' | 'budget_busy' | 'pool_full' | 'files' | 'rejected' | 'model_off'
export type Move =
  | { do: 'send'; prio: 'now' | 'next' | 'later'; quote: boolean; file: boolean }
  | { do: 'take out' }
  | { do: 'say'; parts: number }
  | { do: 'card'; card: 'routine' | 'memory' }
  | { do: 'step'; end: 'ok' | 'error' | 'refused' | 'sent' | 'not sent' | 'open'; helper: boolean }
  | { do: 'helper starts' }
  | { do: 'helper ends'; well: boolean }
  /** `pages`: of a deck's preview, or of any other file as counted when it was saved. */
  | { do: 'file'; deck: boolean; pages: number | null | 'unsaid' }
  /** An image model's call of two pictures: one that comes, and one that comes too or doesn't. `forFile`: made for a file of the answer. */
  | { do: 'images'; missed: boolean; forFile: boolean }
  /** The agent saves a picture of its own and chooses it with the newest one made; `changed`: then it saves it again, changed. */
  | { do: 'choose'; changed: boolean }
  | { do: 'file refused'; reason: FileRefusalReason }
  | { do: 'files left out' }
  | { do: 'job progress' }
  | { do: 'ask'; card: 'in the turn' | 'after it' }
  | { do: 'answer' }
  | { do: 'propose' }
  | { do: 'settle'; as: 'sent' | 'denied' }
  | { do: 'end'; how: End }
  | { do: 'refuse the next start'; why: Refused }
  | { do: 'stop'; late: boolean }
  | { do: 'interrupt' }
  | { do: 'pause' } | { do: 'resume' }
  | { do: 'cancel the job' }
  | { do: 'server turn'; source: 'fix' | 'check_back' }
  | { do: 'storage down'; down: boolean }
  | { do: 'wait'; ms: number }
  | { do: 'reload' }

const ENDS: readonly End[] = ['broken_output', 'sdk_error', 'session_crashed', 'protocol', 'store', 'files', 'timeout', 'structured_output']
const moveArb: fc.Arbitrary<Move> = fc.oneof(
  { weight: 7, arbitrary: fc.record({ do: fc.constant('send' as const), prio: fc.constantFrom('next' as const, 'next' as const, 'now' as const, 'later' as const), quote: fc.boolean(), file: fc.boolean() }) },
  { weight: 1, arbitrary: fc.constant({ do: 'take out' as const }) },
  { weight: 4, arbitrary: fc.record({ do: fc.constant('say' as const), parts: fc.oneof({ weight: 4, arbitrary: fc.integer({ min: 1, max: 3 }) }, { weight: 1, arbitrary: fc.integer({ min: 4, max: 40 }) }) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant('card' as const), card: fc.constantFrom('routine' as const, 'memory' as const) }) },
  { weight: 5, arbitrary: fc.record({ do: fc.constant('step' as const), end: fc.constantFrom('ok' as const, 'error' as const, 'refused' as const, 'sent' as const, 'not sent' as const, 'open' as const), helper: fc.boolean() }) },
  { weight: 3, arbitrary: fc.constant({ do: 'helper starts' as const }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant('helper ends' as const), well: fc.boolean() }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant('file' as const), deck: fc.boolean(), pages: fc.constantFrom(3, null, 'unsaid' as const) }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant('images' as const), missed: fc.boolean(), forFile: fc.boolean() }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant('choose' as const), changed: fc.boolean() }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant('file refused' as const), reason: fc.constantFrom(...Object.values(FILE_REFUSAL)) }) },
  { weight: 1, arbitrary: fc.constant({ do: 'files left out' as const }) },
  { weight: 1, arbitrary: fc.constant({ do: 'job progress' as const }) },
  { weight: 4, arbitrary: fc.record({ do: fc.constant('ask' as const), card: fc.constantFrom('in the turn' as const, 'after it' as const) }) },
  { weight: 4, arbitrary: fc.constant({ do: 'answer' as const }) },
  { weight: 2, arbitrary: fc.constant({ do: 'propose' as const }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant('settle' as const), as: fc.constantFrom('sent' as const, 'denied' as const) }) },
  { weight: 7, arbitrary: fc.record({ do: fc.constant('end' as const), how: fc.oneof({ weight: 4, arbitrary: fc.constant('done' as const) }, { weight: 4, arbitrary: fc.constantFrom('max_turns' as const, 'turn_budget' as const) }, { weight: 4, arbitrary: fc.constantFrom(...ENDS) }) }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant('refuse the next start' as const), why: fc.constantFrom<Refused>('cap_reached', 'budget_busy', 'pool_full', 'files', 'rejected', 'model_off') }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant('stop' as const), late: fc.boolean() }) },
  { weight: 1, arbitrary: fc.constant({ do: 'interrupt' as const }) },
  { weight: 1, arbitrary: fc.constant({ do: 'pause' as const }) },
  { weight: 1, arbitrary: fc.constant({ do: 'resume' as const }) },
  { weight: 1, arbitrary: fc.constant({ do: 'cancel the job' as const }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant('server turn' as const), source: fc.constantFrom('fix' as const, 'check_back' as const) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant('storage down' as const), down: fc.boolean() }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant('wait' as const), ms: fc.constantFrom(0, 5 * SEC, 40 * SEC, 2 * MIN) }) },
  { weight: 2, arbitrary: fc.constant({ do: 'reload' as const }) },
)

/** A plain message. */
export const SEND: Extract<Move, { do: 'send' }> = { do: 'send', prio: 'next', quote: false, file: false }
/** A task: a person's question, then whatever happens. */
export const scriptArb: fc.Arbitrary<Move[]> = fc.array(moveArb, { minLength: 1, maxLength: 22 }).map(moves => [SEND, ...moves])

const words = (m: Move): string => Object.entries(m).map(([k, v]) => (k === 'do' ? String(v) : `${k}: ${String(v)}`)).join(', ')

// ---------- what the runner sends ----------

const assistant = (parent: string | null, ...content: Record<string, unknown>[]): RunEventBody =>
  ({ type: 'sdk', truncated: false, message: { type: 'assistant', parent_tool_use_id: parent, message: { content } } })
const result = (parent: string | null, id: string, content: string, isError = false): RunEventBody =>
  ({ type: 'sdk', truncated: false, message: { type: 'user', parent_tool_use_id: parent, message: { content: [{ type: 'tool_result', tool_use_id: id, content, ...(isError ? { is_error: true } : {}) }] } } })
const writeAnswer = (status: 'sent' | 'failed') => JSON.stringify({ approval_id: 'ac_1', status, message: status === 'sent' ? 'Tagged.' : 'Not sent.' })

/** A PNG's header, 40 by 50: all that is read of a picture the agent chose. */
const HEADER = concat([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], pngChunk('IHDR', [0, 0, 0, 40, 0, 0, 0, 50, 8, 0, 0, 0, 0]))

let made = 0
/** Ids of the length the schemas ask for, never used twice in the shared D1. */
const id22 = (prefix: string): string => `${prefix}${String(++made).padStart(22, '0')}`

/** The storage a chat's ended turns are written to, down or up; everything else of it always works. */
const storage = { down: false }
const db = new Proxy(env.DB, {
  get(target, key) {
    if (key === 'batch') return (stmts: D1PreparedStatement[]) => (storage.down ? Promise.reject(new Error('storage is down for the test')) : target.batch(stmts))
    const v = Reflect.get(target, key, target) as unknown
    return typeof v === 'function' ? v.bind(target) : v
  },
})
/** The model a start may not use, for one start. */
const model = { off: false }

const asksIn = (ctx: TaskContext) => new Asks({
  sql: ctx.sql, scheduler: ctx.scheduler, db: env.DB, core: ctx.agent as unknown as AsksCore, now: () => ctx.nowMs,
  deps: { texts: { result: p => `${p.title} is ${p.state}.`, steps: p => `${p.title} ran.` }, settings: async () => SETTINGS, defaultSettings: async () => SETTINGS },
})
const handlers: Record<string, TaskHandler> = {
  ...withCheckBacks.handlers,
  [DELIVER_KIND]: async (task, ctx) => { await asksIn(ctx).deliver(task.id.slice(DELIVER_KIND.length + 1)); return { done: true } },
  [TURN_END_KIND]: async (task, ctx) => { await asksIn(ctx).turnEnded(task.id.slice(TURN_END_KIND.length + 1)); return { done: true } },
}
/** `inAgent`'s options for a play. A small replay burst, so a tab that reloads has to ask for the rest. */
export const playOptions: Parameters<typeof inAgent>[1] = {
  burst: 20, db, handlers,
  modelUsable: async ids => { const off = model.off; model.off = false; return ids.map(() => !off) },
}

export class Play {
  readonly log: string[] = []
  readonly chat = `c_${fresh('reload')}`
  /** Entries in the session's saved transcript: grows with each turn that ends. */
  private entries = 0
  /** The live turn's open helpers, oldest first, and the turn they belong to. */
  private helpers: string[] = []
  private helpersOf = ''
  private restored = ''
  private question: { turnId: string; what: Asked } | null = null
  private readonly actions: string[] = []
  private files = 0
  private readonly h: Harness
  constructor(h: Harness) { this.h = h }

  /** A person's empty chat, with the engine wired as index.ts wires it. */
  async open(): Promise<this> {
    const { h, chat } = this
    storage.down = false
    model.off = false
    await d1Chat(chat, ASKER)
    wireJobs(h)
    wireCheckBacks(h)
    h.core.setOnDeferred(questionOnDeferred)
    h.core.addFinalHook(t => asksOf(h).onTurnFinal(t))
    // Files confirmed in D1, where the stored thread reads them, by the port the product runs on; the upload before it is a row here.
    const files = filesPort(env)
    h.files.confirm = files.confirm
    h.files.previewed = files.previewed
    h.files.choose = files.choose
    h.files.chosenOf = files.chosenOf
    h.files.inputs.set(chat, [])
    return this
  }

  async play(m: Move): Promise<void> {
    const before = this.log.length
    await this.move(m)
    await settle()
    if (this.log.length === before) return
    await this.h.tick(0)
  }

  private said(m: Move): void { this.log.push(words(m)) }
  private get live() { return this.h.turns().find(t => t.chat_id === this.chat && t.state === 'live' && t.fenced === 0 && t.outcome === null) }
  private waiting() { return this.h.turns().filter(t => t.chat_id === this.chat && t.state === 'queued') }
  private push(...bodies: RunEventBody[]): boolean {
    const t = this.live
    if (t === undefined) return false
    this.h.push(t.turn_id, ...(t.runner_last_seq < 0 ? [ev.started()] : []), ...bodies)
    return true
  }
  private save(): RunEventBody { const n = ++this.entries; return ev.checkpoint(n, `u${n}`, n - 1) }
  private let(go = true): RunEventBody { return ev.released(go ? cp(this.entries) : null) }

  private async move(m: Move): Promise<void> {
    const { h, chat } = this
    const t = this.live
    switch (m.do) {
      case 'send': {
        const n = ++made
        const file = { fileId: id22('f_'), name: `list ${n}.csv` }
        if (m.file) h.files.inputs.get(chat)!.push({ id: file.fileId, chatId: chat, kind: 'input', path: `inputs/${file.fileId}-${file.name}`, name: file.name, contentType: 'text/csv', bytes: 9, sha256: 'a'.repeat(64), turnId: null })
        const a = await h.submit(chat, `key-${String(n).padStart(8, '0')}`, { member: ASKER, text: `question ${n}`, priority: m.prio, ...(m.quote ? { quote: `a quote ${n}` } : {}), attachments: m.file ? [file] : [] })
        this.log.push('refused' in a ? `${words(m)} (refused: ${a.refused.code})` : words(m))
        return
      }
      case 'take out': {
        const last = this.waiting().findLast(x => x.source === 'person')
        if (last === undefined) return
        h.core.stop(last.turn_id, by)
        return this.said(m)
      }
      case 'say':
        if (!this.push(...Array.from({ length: m.parts }, () => ev.text(`words ${++made}`)))) return
        return this.said(m)
      case 'card':
        if (t === undefined) return
        if (m.card === 'memory') h.core.rulePart(t.turn_id, { key: `rule ${++made}`, rev: 1, text: 'Tag late orders.' })
        else h.core.addPart(t.turn_id, { type: 'routine', routine: { id: `rt_${++made}`, name: 'Morning check', freq: 'daily', day: '', time: { hour: 9, minute: 0 }, next: { iso: new Date(T0).toISOString(), ms: T0 }, note: '' } })
        return this.said(m)
      case 'step': {
        const id = `toolu_${++made}`
        const write = m.end === 'sent' || m.end === 'not sent'
        const parent = m.helper && t?.turn_id === this.helpersOf ? this.helpers.at(-1) ?? null : null
        const call = assistant(parent, { type: 'tool_use', id, name: write ? TOOL : 'Read', input: {} })
        const denied: RunEventBody[] = m.end === 'refused' ? [{ type: 'audit', entry: { hook: 'PreToolUse', toolName: 'Read', toolUseId: id, decision: 'deny', input: {} } }] : []
        const back = m.end === 'open' ? [] : [result(parent, id, write ? writeAnswer(m.end === 'sent' ? 'sent' : 'failed') : 'the result', m.end === 'error' || m.end === 'refused')]
        if (this.push(call, ...denied, ...back)) this.said(m)
        return
      }
      case 'helper starts': {
        const id = `toolu_${++made}`
        if (!this.push(assistant(null, { type: 'tool_use', id, name: 'Agent', input: { description: `Read part ${made}`, subagent_type: made % 2 ? 'researcher' : 'analyst', prompt: 'Do the work.' } }))) return
        if (this.helpersOf !== t!.turn_id) { this.helpers = []; this.helpersOf = t!.turn_id }
        this.helpers.push(id)
        return this.said(m)
      }
      case 'helper ends': {
        if (t === undefined || this.helpersOf !== t.turn_id || this.helpers.length === 0) return
        this.push(result(null, this.helpers.shift()!, m.well ? 'Refunds are mostly sizing. More below.' : 'Ran out of steps.', !m.well))
        return this.said(m)
      }
      case 'file': {
        if (t === undefined) return
        const id = id22('f_')
        const name = m.deck ? `deck ${made}.pptx` : `report ${made}.txt`
        const sha = String(made).padStart(64, '0')
        const type = m.deck ? 'application/vnd.openxmlformats-officedocument.presentationml.presentation' : 'text/plain'
        // The runner uploads one file at a time and says so in that order, so each row is newer than the one before.
        await env.DB.prepare(`INSERT INTO chat_files (id, chat_id, kind, path, name, content_type, bytes, sha256, r2_key, state, turn_id, created_by, created_at_ms, preview_key, preview_bytes)
          VALUES (?, ?, 'output', ?, ?, ?, 10, ?, ?, 'pending', ?, NULL, ?, ?, ?)`).bind(id, chat, `outputs/${name}`, name, type, sha, `chats/${id}`, t.turn_id, h.clock.now + ++this.files, m.deck && m.pages !== null ? `chats/${id}.pdf` : null, m.deck && m.pages !== null ? 5 : null).run()
        this.push({ type: 'file_saved', path: `outputs/${name}`, bytes: 10, contentType: type, sha256: sha, ...(!m.deck && typeof m.pages === 'number' && m.pages > 0 ? { parts: m.pages } : {}) }, ...(m.deck && m.pages !== 'unsaid' ? [ev.filePreview(`outputs/${name}`, sha, m.pages)] : []))
        return this.said(m)
      }
      case 'images': {
        if (t === undefined) return
        const call = { call: id22('i_'), count: 2, width: 4, height: 5, ...(m.forFile ? { forFile: true as const } : {}) }
        h.core.imagesNoted(t.turn_id, { ...call, notMade: [] })
        // The server saves each picture itself (images/make.ts), no runner in between.
        for (const n of m.missed ? [2] : [2, 1]) {
          const id = id22('f_')
          const sha = String(made).padStart(64, '0')
          await env.DB.prepare(`INSERT INTO chat_files (id, chat_id, kind, path, name, content_type, bytes, sha256, r2_key, state, turn_id, created_by, created_at_ms, ai_model, ai_call, ai_n, width, height)
            VALUES (?, ?, 'output', ?, ?, 'image/jpeg', 10, ?, ?, 'pending', ?, NULL, ?, 'meta/muse-image-2.0', ?, ?, 400, 500)`).bind(id, chat, `outputs/${id}.jpg`, `${id}.jpg`, sha, `chats/${id}`, t.turn_id, h.clock.now + ++this.files, call.call, n).run()
          h.core.emitTurnFile(t.turn_id, `outputs/${id}.jpg`, sha)
        }
        if (m.missed) h.core.imagesNoted(t.turn_id, { ...call, notMade: [{ n: 1, name: `${call.call}-1`, why: 'late' }] })
        return this.said(m)
      }
      case 'choose': {
        if (t === undefined) return
        const path = `outputs/final ${++made}.png`
        const sent = async () => {
          const [id, sha] = [id22('f_'), String(made).padStart(64, '0')]
          await env.DB.prepare(`INSERT INTO chat_files (id, chat_id, kind, path, name, content_type, bytes, sha256, r2_key, state, turn_id, created_by, created_at_ms)
            VALUES (?, ?, 'output', ?, ?, 'image/png', ?, ?, ?, 'pending', ?, NULL, ?)`).bind(id, chat, path, path.slice('outputs/'.length), HEADER.length, sha, `chats/${id}`, t.turn_id, h.clock.now + ++this.files).run()
          return sha
        }
        // The runner sends the picture just before the call, and says it's saved only for one the call didn't take.
        await sent()
        const made1 = await env.DB.prepare("SELECT id FROM chat_files WHERE chat_id = ? AND turn_id = ? AND state = 'saved' AND ai_model IS NOT NULL ORDER BY created_at_ms DESC LIMIT 1").bind(chat, t.turn_id).first<string>('id')
        const answer = await chooseImages({ chatId: chat, turnId: t.turn_id }, [path, ...(made1 === null ? [] : [made1])], {
          // Its bytes are all the same header, so no bucket is asked.
          files: { ...fileStore({ db: env.DB, bucket: {} as never }), readBytes: async () => new Response(HEADER).body }, rpc: h.core, log: e => { throw new Error(JSON.stringify(e)) },
        })
        // A turn that a newer message is cutting short takes no choice any more.
        if ('refused' in answer && answer.refused === 'stopped') return this.said(m)
        if ('refused' in answer) throw new Error(`the choice was refused: ${JSON.stringify(answer)}`)
        if (m.changed) this.push({ type: 'file_saved', path, bytes: HEADER.length, contentType: 'image/png', sha256: await sent() })
        return this.said(m)
      }
      case 'file refused':
        if (this.push({ type: 'file_refused', path: `outputs/big ${++made}.zip`, reason: m.reason })) this.said(m)
        return
      case 'files left out':
        // The runner brings the task's files back once, as the run starts.
        if (t === undefined || t.turn_id === this.restored) return
        this.restored = t.turn_id
        if (this.push({ type: 'files_restored', restored: 1, bytes: 10, leftOut: [`outputs/old ${++made}.csv`] })) this.said(m)
        return
      case 'job progress':
        // Only a long job's turn tells its progress this way.
        if (t?.job_id == null) return
        this.push({ type: 'sdk', truncated: false, message: { type: 'system', subtype: 'task_progress', task_id: 'k1', description: `Reading part ${++made}` } })
        return this.said(m)
      case 'ask': {
        if (t === undefined || this.question !== null) return
        const what = aQuestion()
        const call = assistant(null, { type: 'tool_use', id: what.toolUseId, name: QUESTION_TOOL, input: what.input })
        this.push(call, { type: 'deferred', toolUseId: what.toolUseId, toolName: QUESTION_TOOL, input: what.input }, this.save())
        if (m.card === 'in the turn') await h.tick(0)
        this.h.push(t.turn_id, ev.success(), this.let())
        this.question = { turnId: t.turn_id, what }
        return this.said(m)
      }
      case 'answer': return this.answer(m)
      case 'propose':
        if (t === undefined) return
        this.push()
        this.actions.push(await asked(h, t.turn_id, chat, ++made))
        return this.said(m)
      case 'settle': {
        const id = this.actions.shift()
        if (id === undefined) return
        await env.DB.prepare("UPDATE outbox_actions SET state = ?, rev = rev + 1, result_json = CASE WHEN ?1 = 'sent' THEN '{\"ref\":\"vip\"}' END WHERE id = ?").bind(m.as, id).run()
        asksOf(h).changed(id)
        return this.said(m)
      }
      case 'end':
        if (this.end(m.how)) this.said(m)
        return
      case 'refuse the next start':
        this.refuse(m.why)
        return this.said(m)
      case 'stop': {
        const any = t ?? this.h.turns().find(x => x.chat_id === chat && (x.state === 'starting' || x.state === 'queued'))
        if (any === undefined) return
        h.core.stop(any.turn_id, by)
        // The runner lets go a moment later: what it couldn't save meanwhile is still told.
        if (t !== undefined) h.push(t.turn_id, ...(m.late ? [{ type: 'file_refused' as const, path: `outputs/late ${++made}.csv`, reason: 'save_failed' as const }] : []), this.save(), this.let())
        return this.said(m)
      }
      case 'interrupt':
        if (t === undefined) return
        h.core.interrupt(t.turn_id, by)
        h.push(t.turn_id, ev.failed('interrupted'), this.save(), this.let())
        return this.said(m)
      case 'pause':
        if (h.core.isPaused()) return
        void h.core.pause(by)
        if (t !== undefined) h.push(t.turn_id, this.save(), this.let())
        return this.said(m)
      case 'resume':
        if (!h.core.isPaused()) return
        void h.core.resume(by)
        return this.said(m)
      case 'cancel the job': {
        const job = jobsOf(h).find(j => j.chat_id === chat && j.state !== 'ended')
        if (job === undefined) return
        h.core.cancelJob(job.job_id, by)
        const cut = h.turns().find(x => x.chat_id === chat && x.job_id === job.job_id && x.state === 'ending')
        if (cut !== undefined) h.push(cut.turn_id, this.save(), this.let())
        return this.said(m)
      }
      case 'server turn':
        await h.core.submitTurn({ chatId: chat, by, ...SETTINGS, input: { clientTurnKey: `srv-${String(++made).padStart(8, '0')}`, text: 'Look at it again.', priority: 'next', model: 'sonnet', attachments: [] } }, { source: m.source })
        return this.said(m)
      case 'storage down':
        if (storage.down === m.down) return
        storage.down = m.down
        return this.said(m)
      case 'wait':
        await h.tick(m.ms)
        return this.said(m)
      case 'reload':
        return this.said(m)
    }
  }

  private async answer(m: Move): Promise<void> {
    const q = this.question
    if (q === null || (await questions.get(qid(q.turnId)))?.state !== 'open') { this.question = null; return }
    await answers(this.h, q.turnId, q.what)
    this.question = null
    // Route 141's own notice (server/routes.ts `changes`), once the answer is saved.
    this.h.core.changed(['approvals', 'notifications'], null)
    this.said(m)
    await settle()
    // The answer comes back to the asked call first thing in the turn that takes it in.
    if (this.live?.resume_json) this.push(result(null, q.what.toolUseId, JSON.stringify({ answer: q.what.yes })))
  }

  private end(how: End): boolean {
    switch (how) {
      case 'done': return this.push(ev.text(`all done ${++made}\n${JOB_DONE_LINE}`), this.save(), ev.success(), this.let())
      case 'max_turns': return this.push(this.save(), ev.finished('error_max_turns'), this.let())
      case 'turn_budget': return this.push(this.save(), ev.finished('error_max_budget_usd'), this.let())
      case 'broken_output': return this.push(this.save(), ev.finished('error_max_structured_output_retries'), this.let())
      case 'sdk_error': return this.push(this.save(), ev.finished('error_during_execution'), this.let())
      default: return this.push(this.save(), ev.failed(how), this.let())
    }
  }

  /** The next start is refused once, by the part of the start that says so. */
  private refuse(why: Refused): void {
    const { usage, pool } = this.h
    if (why === 'model_off') { model.off = true; return }
    if (why === 'cap_reached' || why === 'budget_busy') {
      const reserve = Object.getPrototypeOf(usage).reserve as typeof usage.reserve
      usage.reserve = async () => { usage.reserve = reserve; return { refused: why } }
      return
    }
    const answer = pool.placeAnswer
    pool.placeAnswer = async () => { pool.placeAnswer = answer; return why === 'rejected' ? { refused: 'rejected', status: 400 } : { refused: why } }
  }

  /** Plays on until nothing of the chat runs, waits to run or waits to be stored; a question nothing waits behind may stay open. */
  async rest(): Promise<void> {
    const { h } = this
    storage.down = false
    model.off = false
    if (h.core.isPaused()) await h.core.resume(by)
    for (let i = 0; i < 40; i++) {
      await settle()
      await h.tick(i < 5 ? 0 : MIN)
      const turns = h.turns()
      const job = jobsOf(h).some(j => j.state !== 'ended')
      const open = turns.some(t => t.state !== 'ended' && t.state !== 'cancelled')
      if (!open && !job && turns.every(t => t.d1_flushed === 1) && !h.dueTasks().some(t => t.due_at_ms <= h.clock.now)) return
      if (this.live !== undefined) this.end('done')
      else if (this.question !== null) await this.answer({ do: 'answer' })
    }
    throw new Error(`the chat never came to rest:\n${JSON.stringify(h.turns().map(t => [t.turn_id, t.state, t.source, t.outcome]))} ${JSON.stringify(jobsOf(h))} ${JSON.stringify(h.dueTasks())}`)
  }
}
