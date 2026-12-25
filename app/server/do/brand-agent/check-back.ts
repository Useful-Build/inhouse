// The check-back: how a job a connected tool started (an image, a video) comes back to the chat without the person
// asking again. The agent waits once in its turn; if the job isn't done it calls `check_back` (1 to 10 minutes, and a
// note naming the job and the read to use), says when it'll look again and ends its reply. At that time this object
// opens a turn in the same chat (`source: 'check_back'`, the way an action's result comes back, asks.ts), and the agent
// reads the status and shows the result, or sets the next one.
//  - One waits per chat: the due task `check-back:<chatId>`. A second call is refused with the time of the first, which
//    covers every job (the turn it opens runs on the chat's own session).
//  - At most `CHECK_BACK_CHAIN_MAX` in a row: a check-back turn's key carries its place in the chain (`cb_<turn>.<n>`),
//    and the last one can't set another. Only a turn a person is behind starts a chain (their message, or the resume
//    after their answer or their approval), so a chain can't feed itself.
//  - Never from a routine's run or a long job's step: no one is in a routine's chat, and a job carries on by itself.
//  - The person's Stop on the turn that set one cancels it. So does any new message of theirs in the chat: the agent
//    answers that message with the job in mind and sets a new one if it still isn't done, so no answer is given
//    twice. For the same reason one can't be set while their next message already waits behind the turn. A cancel
//    that lands while the due task is already running wins too: the task opens its turn, or waits again, only while
//    its own row is still there at its generation, asked after every await and in the admission's own step.
//  - A deleted chat, a removed member, or a job that took the chat over drops it when it comes due.
//  - A check-back that can't open its turn yet (the brand paused, a drain, a full queue, the chat waiting on a
//    question) is tried again every minute for an hour, then dropped: by then the person has been back, or will ask.
//  - The chat shows nothing for the turn itself (shared/server-turn-text.ts): the agent's own sentence said when it
//    would look, and its answer is what the person reads next.
// The turn's text comes from the texts port (`CheckBackTexts`): while it is null the tool answers `off` and nothing is
// ever scheduled.
import type { SendTurnResult } from '../../../shared/contract/runs.ts'
import { SYSTEM_MEMBER_ID } from '../../db/ids.ts'
import { safeError } from '../../safe-error.ts'
import { RESUME_AGAIN, RETRY_REFUSALS } from './asks.ts'
import { checkBackDeps } from './compose.ts'
import type { AgentCore } from './core.ts'
import type { TurnRow } from './core-shared.ts'
import type { JobTurnSettings } from './jobs/types.ts'
import type { Refusal, SubmitTurn } from './ports.ts'
import { turnOff } from './called-off.ts'
import { connectionsOffFrom } from './run-start.ts'
import type { DueTask, Scheduler, TaskContext, TaskHandler, TaskResult } from './scheduler.ts'

// ---------- numbers ----------

export const CHECK_BACK_MIN_MINUTES = 1
export const CHECK_BACK_MAX_MINUTES = 10
/** Check-backs in a row before the agent must say plainly that the job is still running. */
export const CHECK_BACK_CHAIN_MAX = 3
/** The note's longest length, in characters: a job's name, its id and the read to call. */
export const CHECK_BACK_NOTE_MAX = 500
/** A check-back that can't open its turn yet is tried again this much later. */
export const CHECK_BACK_RETRY_MS = 60_000
/** How long past its time a check-back is still tried before it is dropped. */
export const CHECK_BACK_GIVE_UP_MS = 60 * 60_000
/** Tries of one check-back's turn (each cancelled before it started for a passing cause) before it is dropped. */
export const CHECK_BACK_MAX_TRIES = 5

export const CHECK_BACK_KIND = 'check-back'
export const checkBackTaskId = (chatId: string): string => `${CHECK_BACK_KIND}:${chatId}`

/**
 * A check-back turn's key: the turn that started the chain, its place in it (1 to `CHECK_BACK_CHAIN_MAX`) and, after a
 * try that was cancelled before it started, which try this is. A turn id holds no dot, so the parts can't run together.
 */
export const checkBackKey = (rootTurnId: string, n: number, attempt = 0): string =>
  `cb_${rootTurnId}.${n}${attempt === 0 ? '' : `.${attempt}`}`
/** The chain, place and try a check-back key names, or null. */
export function checkBackKeyParts(key: string): { rootTurnId: string; n: number; attempt: number } | null {
  const m = /^cb_(t_[A-Za-z0-9_-]{22})\.([1-9])(?:\.([1-9]))?$/.exec(key)
  return m ? { rootTurnId: m[1]!, n: Number(m[2]), attempt: m[3] === undefined ? 0 : Number(m[3]) } : null
}

/** The turns a check-back may be set from: a person's own message, a fix they started and the turns that pick their task up after it. */
const CHAT_SOURCES: ReadonlySet<string> = new Set(['person', 'question', 'action', 'check_back', 'fix'])

// ---------- the texts port ----------

/**
 * The check-back turn's text: the server's words around the agent's own note, which is data it wrote earlier, never an
 * instruction. `n` of `CHECK_BACK_CHAIN_MAX`; `left`: how many more this turn may set; `minutes`: how long it waited.
 * The same input gives the same text, so a pass that runs twice submits the same turn.
 */
export interface CheckBackTexts {
  turn(p: { note: string; n: number; left: number; minutes: number }): string
}

export interface CheckBackDeps {
  /** Null: check-backs are off (the tool answers `off`, nothing is scheduled). */
  texts: CheckBackTexts | null
  /** Route 29's settings for the setting turn's picker id, read when the check-back comes due. */
  settings(pickerId: string): Promise<JobTurnSettings | { refused: 'model_off' | 'invalid' }>
  /** The brand's default model, when the setting turn's row is gone or its model is off now. */
  defaultSettings(chatId: string): Promise<JobTurnSettings | { refused: unknown }>
}

// ---------- the answer to the tool ----------

export interface CheckBackAsk { minutes: number; note: string }

/**
 * `set`: the chat opens again at `dueAtMs`; this is check-back `n`, and the turn it opens may set `left` more.
 * `pending`: one already waits for this chat, due at `dueAtMs`. `cap`: this turn was the last of its chain.
 * `routine`, `job`: not from a routine's run or a long job's step. `message`: the person's next message already waits
 * behind this turn, and its reply is where one is set. `off`: the texts port is null, or the turn belongs to a task the
 * person ended (it only drafts a change again, and a check-back would carry the task on).
 */
export type CheckBackAnswer =
  | { set: true; dueAtMs: number; n: number; left: number }
  | { set: false; why: 'pending'; dueAtMs: number }
  | { set: false; why: 'cap' | 'routine' | 'job' | 'message' | 'turn_not_live' | 'off' }

// ---------- the due task's payload ----------

/** A check-back as the agent set it. */
interface SetPayload { chatId: string; rootTurnId: string; n: number; note: string; setByTurnId: string; setAtMs: number; dueAtMs: number }
/** A check-back whose turn was cancelled before it started: the same turn again (its text and chain are that turn's own). */
interface AgainPayload { chatId: string; again: string; giveUpAtMs: number }
type Payload = SetPayload | AgainPayload

const isStr = (v: unknown): v is string => typeof v === 'string' && v !== ''
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
function payloadOf(raw: unknown): Payload | null {
  if (typeof raw !== 'object' || raw === null) return null
  const p = raw as Record<string, unknown>
  if (!isStr(p.chatId)) return null
  if (isStr(p.again)) return isNum(p.giveUpAtMs) ? { chatId: p.chatId, again: p.again, giveUpAtMs: p.giveUpAtMs } : null
  if (!isStr(p.rootTurnId) || !isNum(p.n) || !isStr(p.note) || !isStr(p.setByTurnId) || !isNum(p.setAtMs) || !isNum(p.dueAtMs)) return null
  return { chatId: p.chatId, rootTurnId: p.rootTurnId, n: p.n, note: p.note, setByTurnId: p.setByTurnId, setAtMs: p.setAtMs, dueAtMs: p.dueAtMs }
}

/** The core's parts the check-back uses (core.ts). */
export type CheckBackCore = Pick<AgentCore, 'turn' | 'submitTurn' | 'chatJob'>

export interface CheckBackParts {
  sql: SqlStorage
  scheduler: Scheduler
  core: CheckBackCore
  deps: CheckBackDeps
  now: () => number
}

/** The object's side of `check_back`. Stateless: everything lives in the object's SQLite, so one is built per call. */
export class CheckBacks {
  private readonly p: CheckBackParts
  constructor(p: CheckBackParts) { this.p = p }

  /** The check-back that waits for this chat, if any (a quarantined task isn't one: it will never run). */
  private pending(chatId: string): { dueAtMs: number; payload: Payload | null } | null {
    const r = this.p.sql.exec<{ due_at_ms: number; payload_json: string | null }>(
      "SELECT due_at_ms, payload_json FROM due_tasks WHERE id = ? AND kind = ? AND state = 'ready'", checkBackTaskId(chatId), CHECK_BACK_KIND).toArray()[0]
    return r ? { dueAtMs: r.due_at_ms, payload: r.payload_json === null ? null : payloadOf(JSON.parse(r.payload_json)) } : null
  }

  /** The person ended the task of the turn that sets one, or of the turn its chain began with. */
  private ended(from: TurnRow | null, rootTurnId: string): boolean {
    return [from, this.p.core.turn(rootTurnId)].some(t => t !== null && turnOff(this.p.sql, t))
  }

  /** Whether one waits for this chat. */
  waits(chatId: string): boolean { return this.pending(chatId) !== null }

  /**
   * The tool's call, one synchronous step: the turn's place is judged and the task is written with nothing awaited
   * between, so two calls of one reply can't both be set. Throws on a time or note the tool's schema would have refused.
   */
  set(turnId: string, ask: CheckBackAsk): CheckBackAnswer {
    if (!Number.isInteger(ask.minutes) || ask.minutes < CHECK_BACK_MIN_MINUTES || ask.minutes > CHECK_BACK_MAX_MINUTES) throw new RangeError('check_back: minutes out of range')
    if (typeof ask.note !== 'string' || ask.note === '' || ask.note.length > CHECK_BACK_NOTE_MAX) throw new RangeError('check_back: note out of range')
    if (this.p.deps.texts === null) return { set: false, why: 'off' }
    const t = this.p.core.turn(turnId)
    if (t === null || t.state !== 'live' || t.fenced !== 0) return { set: false, why: 'turn_not_live' }
    if (t.job_id !== null || t.source === 'job') return { set: false, why: 'job' }
    if (t.owner_id === SYSTEM_MEMBER_ID || !CHAT_SOURCES.has(t.source ?? '')) return { set: false, why: 'routine' }
    // A check-back turn's own key says where it stands; one that can't be read is taken for the last (never a longer chain).
    const chain = t.source === 'check_back' ? checkBackKeyParts(t.client_key) ?? { rootTurnId: turnId, n: CHECK_BACK_CHAIN_MAX } : { rootTurnId: turnId, n: 0 }
    // It would be dropped when it came due, so the agent is told now and can say so.
    if (this.ended(t, chain.rootTurnId)) return { set: false, why: 'off' }
    const waits = this.pending(t.chat_id)
    if (waits !== null) return { set: false, why: 'pending', dueAtMs: waits.dueAtMs }
    // Their next message was admitted before this call, so it can't cancel what is set now (`onPersonMessage`).
    const queued = this.p.sql.exec("SELECT 1 FROM turns WHERE chat_id = ? AND source = 'person' AND state IN ('queued', 'starting') LIMIT 1", t.chat_id).toArray().length > 0
    if (queued) return { set: false, why: 'message' }
    const n = chain.n + 1
    if (n > CHECK_BACK_CHAIN_MAX) return { set: false, why: 'cap' }
    const now = this.p.now()
    const dueAtMs = now + ask.minutes * 60_000
    const payload: SetPayload = { chatId: t.chat_id, rootTurnId: chain.rootTurnId, n, note: ask.note, setByTurnId: turnId, setAtMs: now, dueAtMs }
    this.p.scheduler.schedule({ id: checkBackTaskId(t.chat_id), kind: CHECK_BACK_KIND, dueAtMs, payload })
    console.log({ event: 'check_back_set', chatId: t.chat_id, turnId, n, minutes: ask.minutes })
    return { set: true, dueAtMs, n, left: CHECK_BACK_CHAIN_MAX - n }
  }

  /**
   * The admission's hook (core.ts `addPersonMessageHook`): the person wrote in the chat again, so what waits for it goes.
   * Their message is answered with the job in mind, and that reply sets a new check-back if the job still isn't done.
   * A retried send of a message already admitted never comes here, so it can't take the check-back its own turn set.
   */
  onPersonMessage(chatId: string): void {
    if (this.pending(chatId) === null) return
    this.p.scheduler.cancel(checkBackTaskId(chatId))
    console.log({ event: 'check_back_dropped', chatId, why: 'message' })
  }

  /**
   * `storeFinal`'s hook (core.ts `addFinalHook`). The person stopped the turn that set the chat's check-back: it goes
   * with the turn. A check-back turn cancelled before it started for a passing cause (a pause, a full pool) is sent
   * again a minute later, unless another check-back took the chat's place meanwhile (`ensure` never replaces one).
   */
  onTurnFinal(t: Pick<TurnRow, 'turn_id' | 'chat_id' | 'source' | 'state' | 'cancel_why' | 'person_stop'>): void {
    if (t.person_stop === 1) {
      const waits = this.pending(t.chat_id)
      if (waits?.payload != null && 'setByTurnId' in waits.payload && waits.payload.setByTurnId === t.turn_id) {
        this.p.scheduler.cancel(checkBackTaskId(t.chat_id))
        console.log({ event: 'check_back_dropped', chatId: t.chat_id, why: 'stopped' })
      }
    }
    if (t.source === 'check_back' && t.state === 'cancelled' && t.cancel_why != null && RESUME_AGAIN.has(t.cancel_why)) {
      const now = this.p.now()
      const payload: AgainPayload = { chatId: t.chat_id, again: t.turn_id, giveUpAtMs: now + CHECK_BACK_GIVE_UP_MS }
      this.p.scheduler.ensure({ id: checkBackTaskId(t.chat_id), kind: CHECK_BACK_KIND, dueAtMs: now + CHECK_BACK_RETRY_MS, payload })
    }
  }

  /** The `check-back:<chatId>` task: opens the check-back's turn, waits out what will pass, or drops it and says why. */
  async due(task: DueTask): Promise<TaskResult> {
    const payload = payloadOf(task.payload)
    const drop = (why: string): TaskResult => {
      console.log({ event: 'check_back_dropped', chatId: payload?.chatId ?? null, why })
      return { done: true }
    }
    if (payload === null) {
      console.error({ event: 'check_back_bad_payload', taskId: task.id })
      return { done: true }
    }
    const texts = this.p.deps.texts
    if (texts === null) return drop('off')
    // A long job took the chat over since (running, or waiting on its question): it carries the task on by itself, and
    // two turns reading the same job would tell the person twice.
    const job = this.p.core.chatJob(payload.chatId)
    if (job !== null && job.state !== 'ended') return drop('job')
    const now = this.p.now()
    const giveUpAtMs = 'again' in payload ? payload.giveUpAtMs : payload.dueAtMs + CHECK_BACK_GIVE_UP_MS
    // Still this check-back: a Stop or a new message deletes the row, and a check-back set since gives it a new
    // generation. Either way this run has nothing left to open and nothing to put back.
    const ours = (): boolean =>
      this.p.sql.exec('SELECT 1 FROM due_tasks WHERE id = ? AND gen = ?', task.id, task.gen).toArray().length > 0
    // Scheduled again under a new generation, so this run's `done` leaves the new row alone and a long wait never
    // counts toward quarantine.
    const later = (why: string): TaskResult => {
      if (!ours()) return drop('cancelled')
      if (now + CHECK_BACK_RETRY_MS > giveUpAtMs) return drop(`gave_up:${why}`)
      this.p.scheduler.schedule({ id: task.id, kind: CHECK_BACK_KIND, dueAtMs: now + CHECK_BACK_RETRY_MS, payload })
      return { done: true }
    }

    let key: string
    let text: string
    let from: TurnRow | null
    let root: string
    if ('again' in payload) {
      from = this.p.core.turn(payload.again)
      const parts = from === null || from.source !== 'check_back' ? null : checkBackKeyParts(from.client_key)
      if (from === null || parts === null) return drop('turn_gone')
      if (parts.attempt + 1 >= CHECK_BACK_MAX_TRIES) return drop('tries')
      root = parts.rootTurnId
      key = checkBackKey(root, parts.n, parts.attempt + 1)
      text = from.text
    } else {
      from = this.p.core.turn(payload.setByTurnId)
      root = payload.rootTurnId
      key = checkBackKey(payload.rootTurnId, payload.n)
      // What the agent asked for, never how long it really took: a turn that opens late still gets the same text.
      const minutes = Math.round((payload.dueAtMs - payload.setAtMs) / 60_000)
      text = texts.turn({ note: payload.note, n: payload.n, left: CHECK_BACK_CHAIN_MAX - payload.n, minutes })
    }
    // The person ended the task since the turn that set it did: with a Stop on a turn that carried it on, or its job's Cancel.
    const off = (): boolean => this.ended(from, root)
    if (off()) return drop('stopped')
    const owner = from?.owner_id
      ?? this.p.sql.exec<{ owner_id: string }>('SELECT owner_id FROM chat_state WHERE chat_id = ?', payload.chatId).toArray()[0]?.owner_id
    if (owner === undefined || owner === SYSTEM_MEMBER_ID) return drop('no_owner')

    let settings: JobTurnSettings
    try {
      const own = from ? await this.p.deps.settings(from.picker_id) : null
      const read = own === null || 'refused' in own ? await this.p.deps.defaultSettings(payload.chatId) : own
      if ('refused' in read) return later('no_model')
      settings = read
    } catch (err) {
      // A settings read that fails is waited out like any other passing cause, inside the same hour.
      console.error({ event: 'check_back_settings_failed', chatId: payload.chatId, error: safeError(err) })
      return later('settings_failed')
    }
    if (!ours()) return drop('cancelled')
    const turn: SubmitTurn = {
      chatId: payload.chatId, by: { kind: 'person', memberId: owner },
      model: settings.model, pickerId: settings.pickerId, effort: settings.effort, sideModel: settings.sideModel,
      maxTurns: settings.maxTurns, webFetchDomains: settings.webFetchDomains, webSearch: settings.webSearch,
      ...(settings.webFetchOn === undefined ? {} : { webFetchOn: settings.webFetchOn }),
      // The check-back carries on the setting turn's request, so the job's start and its result join one trace.
      ...(from?.request_id ? { requestId: from.request_id } : {}),
      // The connections the person switched off for their message stay off for the turns that follow from it.
      input: { clientTurnKey: key, text, priority: 'next', model: settings.pickerId, attachments: [], ...connectionsOffFrom(from?.connections_off_json ?? null) },
    }
    let answer: SendTurnResult | Refusal
    try {
      // The setting turn's job, or the one it was a resume of, so a check-back a spent job's tail sets starts no job either.
      answer = await this.p.core.submitTurn(turn, { source: 'check_back', askedJobId: from?.job_id ?? from?.asked_job_id ?? null, admitIf: () => ours() && !off() })
    } catch (err) {
      console.error({ event: 'check_back_submit_failed', chatId: payload.chatId, error: safeError(err) })
      return later('submit_failed')
    }
    if (!('refused' in answer)) {
      console.log({ event: 'check_back_opened', chatId: payload.chatId, turnId: answer.turnId })
      return { done: true }
    }
    if (!ours()) return drop('cancelled')
    if (off()) return drop('stopped')
    const { code, reason } = answer.refused
    if (reason !== undefined && RETRY_REFUSALS.has(reason)) return later(reason)
    // The same key with other settings: an earlier pass already opened this turn.
    if (code === 'conflict' && reason === 'key_reused') return { done: true }
    return drop(reason ?? code)
  }
}

// ---------- the task (tasks/index.ts) ----------

/** The check-backs of a task's object: the context's core (task-ops.ts sets `agent` to the AgentCore) and compose.ts's deps. */
export const checkBackDue: TaskHandler = (task: DueTask, ctx: TaskContext) =>
  new CheckBacks({ sql: ctx.sql, scheduler: ctx.scheduler, core: ctx.agent as unknown as CheckBackCore, deps: checkBackDeps(ctx.env), now: () => ctx.nowMs }).due(task)
