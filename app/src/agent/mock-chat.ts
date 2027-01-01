// The demo agent's chat engine: runs, turns, frames, the queue and the chat list and history reads (the server's side of chat reads and
// runs in memory). It loads with the first send, not with the page (Today's JS budget, scripts/check-bundle.mjs): `MockAgent`
// holds what the snapshot, saved state and chat list need, and hands this class the rest through `Host`.
import { stepsSummaryOf } from '../../shared/steps-summary'
import { models } from './data'
import type { ChatEvent, LiveFrame } from './types'
import type {
  ActiveRun, ChatList, ChatPage, ChatSendInput, Instant, RunFrame, SendTurnResult, StoredMessage, TurnFailure, AgentErrorCode,
} from './types'
import type { MessagePart } from '../../shared/contract/chat'
import type { TurnFile } from '../../shared/contract/runs'
import type { TraceKey } from './data'
import type { Job, JobOutcome } from '../../shared/contract/jobs'
import { CONFLICT, FORBIDDEN, INVALID, NOT_FOUND, RATE_LIMITED, REASON } from '../../shared/contract/error-codes'
import { CANCEL, FAIL, NOTICE } from '../../shared/contract/chat-codes'
import { CHECK_BACK_SOURCE, JOB_CARRIED_ON_TEXT, serverTurnTitle } from '../../shared/server-turn-text'
import type { ServerTurnSource } from '../../shared/server-turn-text'
import { demoNow } from './demo-clock'
import { instantOf, moneyOf } from '../lib/format'
import { dollarsIn } from '../state/derive'
import { buildScript } from './mock-script'
import { longThreadMessages } from './mock-long-thread'
import type { ScriptHost } from './mock-script'
import type { MockRun, MockTurn, RunInfo, Script, ScriptedTurn } from './mock-saved'
import { stepEvents } from './mock-saved'
import { imagesSaid, playHelpers, playImages } from './mock-helpers'
import type { Host } from './mock-chat-host'
import { CheckBacks } from './mock-check-back'
import { WORDS_EVERY_MS, wordPieces } from './mock-words'

export type { ScriptedTurn }
export type { Host }

import { isPendingQuestion } from './mock-pending-question'
const LIVE_JOB_COST_MINOR = 145
/** Demo ms between a turn's `turn.queued` and its `turn.started` (the runner's placement, U-18). */
const START_MS = 400
/** U-02: how long after its last part a turn with progress notes ends. */
const ANSWER_END_MS = 600
/** How long the demo's deck takes to get its preview ready (the runner's conversion of a short deck takes about a second). */
const PREVIEW_MS = 1200
const DEFAULT_PROGRESS_STEPS: { label: string; helpers: number }[] = [
  { label: 'Joining 60-day ShipBob return postage', helpers: 1 },
  { label: 'Writing final margin comparison', helpers: 0 },
]

export class ChatEngine {
  private readonly h: Host
  constructor(h: Host) { this.h = h }
  private turnsById = new Map<string, MockTurn>()
  /** `chatId/clientTurnKey` to what the send answered, so a retry answers the same turn. */
  private sendKeys = new Map<string, { hash: string; result: SendTurnResult }>()
  private damaged = new Set<string>()
  /** The files each chat's turns saved, oldest first (the server's saved outputs): a history page names its turns' files. */
  private savedFiles = new Map<string, TurnFile[]>()
  private idSeq = 0
  private epoch = 0
  private activeJobRuns = new Map<string, { run: MockRun; controller: AbortController; contTurn?: MockTurn; wakeNow?: AbortController; fenced?: 'paused' | 'deleted' | 'reset' }>()
  private checkBacks = new CheckBacks()

  /** Reset demo: forget every turn, key and damaged session. */
  clear() {
    this.epoch++
    this.turnsById.clear()
    this.sendKeys.clear()
    this.damaged.clear()
    this.savedFiles.clear()
    this.activeJobRuns.forEach(j => { j.fenced = 'reset'; j.controller.abort() })
    this.activeJobRuns.clear()
    this.checkBacks.clear()
  }

  listChats(opts: { cursor?: string; limit?: number; deleted?: boolean } = {}): Promise<ChatList> {
    const limit = opts.limit ?? 50
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) return this.h.rejected(INVALID, 'The page size must be 1 to 100.', true)
    let all = this.h.chatUniverse().map(c => this.h.summary(c)).filter(c => c.deleted === !!opts.deleted)
      .sort((a, b) => b.at.ms - a.at.ms || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
    if (opts.cursor !== undefined) {
      const key = this.h.keyOf(opts.cursor)
      const m = key === null ? null : /^(-?\d+):(.*)$/.exec(key)
      if (!m) return this.h.rejected(INVALID, 'That page cursor is not valid.', true)
      const [ms, id] = [Number(m[1]), m[2]]
      all = all.filter(c => c.at.ms < ms || (c.at.ms === ms && c.id < id))
    }
    const items = all.slice(0, limit)
    const last = items.at(-1)
    for (const c of items) this.h.seen[`chat:${c.id}`] = c.rev
    return Promise.resolve({ items, nextCursor: all.length > limit && last ? this.h.cursorOf(`${last.at.ms}:${last.id}`) : null })
  }

  /** The sample chat's turns as stored messages: ids from the chat's place in the list, so they never change. A chat the agent keeps has none (but the demo's long-chat hook). */
  seedMessages(id: string): StoredMessage[] {
    const ci = this.h.k.chats.findIndex(c => c.id === id)
    if (ci < 0 || this.h.k.chats[ci].turns.length === 0) return longThreadMessages(id, this.h.k)
    const c = this.h.k.chats[ci]
    const id22 = (kind: string, a: number, b: number) => `${kind}_${`s${a.toString(36).padStart(3, '0')}${b.toString(36).padStart(3, '0')}`.padEnd(22, '0')}`
    const runId = id22('r', ci, 0)
    const out: StoredMessage[] = []
    let turnId = '', n = 0
    c.turns.forEach((t, j) => {
      if (t.role === 'user') {
        turnId = id22('t', ci, j); n = 0
        out.push({ id: `${turnId}.u`, role: 'user', text: t.text, turnId, runId, pos: out.length, at: c.at })
        return
      }
      for (const part of t.parts) out.push({ id: `${turnId}.${n++}`, role: 'agent', part, trace: t.trace, model: t.model, at: c.at, turnId, runId, pos: out.length })
    })
    return out
  }
  allMessages(id: string): StoredMessage[] {
    // What the agent added after a card settled or a question was answered goes in where it happened: after the last message
    // written by then, so a person's message sent since comes after it, and a later follow-up after an earlier message. One
    // shared sequence per chat: every message's position is its place in this list, so no two repeat and none goes back.
    const kept = this.h.loadedActions()
    const first = [...this.seedMessages(id), ...(this.h.loadedJobs()?.messages(id) ?? []), ...(kept?.messages(id) ?? [])]
    const sent = [...(this.h.history.get(id) ?? [])]
    for (const late of kept?.followUps(id) ?? []) {
      let at = sent.length
      while (at > 0 && sent[at - 1]!.at.ms > late.at.ms) at--
      sent.splice(at, 0, late)
    }
    return [...first, ...sent].map((m, pos) => ({ ...m, pos }))
  }
  /** A chat with no sample turns is one the agent keeps: its history lives in the jobs and actions stores, loaded on first use. */
  private async keepLoaded(id: string): Promise<void> {
    if (this.h.k.chats.find(c => c.id === id)?.turns.length !== 0) return
    if (!this.h.loadedJobs()) await this.h.loadJobs()
    if (!this.h.loadedActions()) await this.h.loadActions()
  }

  async getChat(id: string, cursor?: string): Promise<ChatPage> {
    const base = this.h.chatBase(id) ?? this.h.read().chat.chats.find(c => c.id === id)
    if (!base) return this.h.rejected(NOT_FOUND, "That task isn't available. It may have been deleted.", true)
    await this.keepLoaded(id)
    const all = this.allMessages(id)
    let below = all.length
    if (cursor !== undefined) {
      const key = this.h.keyOf(cursor)
      const m = key === null ? null : /^p(\d+)$/.exec(key)
      if (!m) return this.h.rejected(INVALID, 'That page cursor is not valid.', true)
      below = Number(m[1])
    }
    const size = 50
    const page = all.filter(m => m.pos < below).slice(-size).reverse()
    const first = page.at(-1)
    const runs: ActiveRun[] = [...this.h.mockRuns.values()].filter(r => r.live && r.chatId === id).map(r => ({ runId: r.runId, chatId: r.chatId, lastSeq: r.frames.length, live: true }))
    const chat = this.h.summary(base)
    this.h.seen[`chat:${id}`] = chat.rev
    const turns = new Set(page.map(m => m.turnId))
    const files = (this.savedFiles.get(id) ?? []).filter(f => turns.has(f.turnId)).map(this.h.asKept)
    // As route 24: each stored answer carries its turn's steps summary, from the trace its steps row opens to (the
    // engine loads with the traces, mock-core.ts `loadEngine`).
    const messages = page.map(m => {
      const trace = m.role === 'agent' ? this.h.traceOf(m.trace) : null
      return trace === null ? m : { ...m, steps: { ...stepsSummaryOf(trace), ...imagesSaid(this.h.mockRuns.get(m.runId)?.frames, m.turnId) } }
    })
    return { chat, messages, files, nextCursor: first && first.pos > 0 ? this.h.cursorOf(`p${first.pos}`) : null, runs }
  }

  resetSession(chatId: string): Promise<void> {
    if (!this.h.knownChat(chatId)) return this.h.rejected(NOT_FOUND, "That task isn't available. It may have been deleted.", true)
    this.damaged.delete(chatId)
    return Promise.resolve()
  }

  // ----- chat runs -----

  id22(kind: 'r' | 't'): string { return `${kind}_${(this.h.k.SESSION + (++this.idSeq).toString(36).padStart(6, '0')).padEnd(22, '0').slice(0, 22)}` }
  nowInstant = (): Instant => instantOf(demoNow(this.h.startedAt).getTime())

  emit(run: MockRun, event: ChatEvent) {
    const frame: RunFrame = { runId: run.runId, seq: run.frames.length + 1, at: this.nowInstant(), event }
    run.frames.push(frame)
    for (const sub of [...run.subs]) sub(frame)
  }

  /** The run's live frames, to whoever follows it now (the product's live lane: never kept, never replayed). */
  live(run: MockRun, frames: LiveFrame[]) {
    for (const sub of [...(run.liveSubs ?? [])]) sub(frames)
  }

  /** The send's refusals and checks, in the design's order (4.3). Null when the send may go on. */
  sendRefusal(input: ChatSendInput): Promise<never> | null {
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(input.clientTurnKey)) return this.h.rejected(INVALID, 'The send needs a key of 8 to 64 letters, numbers, _ or -.', true)
    if (!input.text.trim()) return this.h.rejected(INVALID, 'There is nothing to send.', true)
    if ((input.attachments?.length ?? 0) > 10) return this.h.rejected(INVALID, 'A message takes at most 10 files.', true, { reason: REASON.tooMany })
    if (!models.some(m => m.id === input.model)) return this.h.rejected(INVALID, `"${input.model}" isn't a model.`, true)
    // The run whose answer this one replaces is a run id (`r_` and 22 characters): a turn id, an empty string or anything else is refused, as the server's schema does.
    if (input.replacesRun !== undefined && !/^r_[A-Za-z0-9_-]{22}$/.test(input.replacesRun)) return this.h.rejected(INVALID, 'replacesRun is not a run id.', true)
    if (input.replacesTurn !== undefined && !/^t_[A-Za-z0-9_-]{22}$/.test(input.replacesTurn)) return this.h.rejected(INVALID, 'replacesTurn is not a turn id.', true)
    return null
  }

  send(chatId: string, input: ChatSendInput): Promise<SendTurnResult> {
    if (!this.h.knownChat(chatId) || this.h.state.chatDeleted[chatId]) return this.h.rejected(NOT_FOUND, "That task isn't available. It may have been deleted.", true)
    const bad = this.sendRefusal(input)
    if (bad) return bad
    // The same key and payload answers the same turn; the same key with another payload is refused. Checked before any other rule.
    const hash = JSON.stringify([input.text, input.quote ?? null, input.priority ?? 'next', input.model, input.replacesRun ?? null, input.replacesTurn ?? null, input.attachments ?? []])
    const keyed = this.sendKeys.get(`${chatId}/${input.clientTurnKey}`)
    if (keyed) return keyed.hash === hash ? Promise.resolve(keyed.result) : this.h.rejected(CONFLICT, 'That key was already used for another message.', true, { reason: REASON.keyReused })
    if (this.h.state.paused !== null) return this.h.rejected(FORBIDDEN, 'Your Inhouse agent is paused.', true, { reason: REASON.paused })
    if (this.damaged.has(chatId)) return this.h.rejected(CONFLICT, "This task's memory couldn't be saved. Start it fresh to go on.", true, { reason: REASON.sessionDamaged })
    const live = [...this.h.mockRuns.values()].find(r => r.live && r.chatId === chatId)
    const waiting = [...this.h.mockRuns.values()].flatMap(r => r.turns).filter(t => t.chatId === chatId && t.state === 'queued').length
    if (waiting >= 10) return this.h.rejected(RATE_LIMITED, 'Too many messages are waiting in this task.', true, { reason: REASON.queueFull })
    // Their new message cancels a waiting check-back, and one still opening as the server's admit check does (a retry doesn't).
    this.checkBacks.drop(chatId)
    if (live) for (const t of live.turns) if (t.checkBack !== undefined && (t.state === 'queued' || t.state === 'starting')) this.cancel(live, t, 'removed')
    if (input.replacesTurn !== undefined) this.h.takeBackCards(this.allMessages(chatId), input.replacesTurn)
    const priority = input.priority ?? 'next'
    const run: MockRun = live ?? { runId: this.id22('r'), chatId, frames: [], live: true, turns: [], subs: new Set() }
    const turn: MockTurn = {
      turnId: this.id22('t'), runId: run.runId, chatId, input: { ...input, priority }, ord: ++this.idSeq, queuedAt: this.nowInstant(), state: 'queued',
      interrupt: new AbortController(), hard: new AbortController(),
    }
    const hasActiveJob = [...this.activeJobRuns.values()].some(e => e.run === run)
    const result: SendTurnResult = { runId: run.runId, turnId: turn.turnId, messageId: `${turn.turnId}.u`, position: live && (run.turns.some(t => t.state !== 'ended') || hasActiveJob) ? 'queued' : 'starting' }
    this.sendKeys.set(`${chatId}/${input.clientTurnKey}`, { hash, result })
    this.turnsById.set(turn.turnId, turn)
    run.turns.push(turn)
    if (!live) {
      this.h.mockRuns.set(run.runId, run)
      this.emit(run, { type: 'run.started', runId: run.runId, chatId })
    }
    this.emit(run, {
      type: 'turn.queued', turnId: turn.turnId, messageId: result.messageId, text: input.text, ...(input.quote !== undefined ? { quote: input.quote } : {}),
      attachments: input.attachments ?? [], priority, by: this.h.k.ME_ID,
    })
    if (!live) void this.drive(run)
    // `now` ends the live turn (or wakes a job between continuation steps) and goes next; it never cancels a running job.
    else if (priority === 'now') {
      const liveTurn = run.turns.find(t => t.state === 'live' || t.state === 'starting')
      if (liveTurn) {
        liveTurn.cutByMessage = true
        liveTurn.interrupt.abort()
      } else {
        for (const entry of this.activeJobRuns.values()) {
          if (entry.run === run) entry.wakeNow?.abort()
        }
      }
    }
    return Promise.resolve(result)
  }

  /**
   * A turn the server opens in a chat by itself, at the next place in the chat's run: the turn a question's answer resumes
   * (questions/flow.ts: no text, its answer the line `reply`), a check-back (its `text` the server's own, never shown), or a
   * fix's (its `text` the line the chat shows).
   */
  serverTurn(chatId: string, text: string, source: Exclude<ServerTurnSource, 'job'>, made: Pick<MockTurn, 'reply' | 'checkBack' | 'wrote'>, picked?: string): void {
    if (!this.h.knownChat(chatId) || this.h.state.chatDeleted[chatId]) return
    const live = [...this.h.mockRuns.values()].find(r => r.live && r.chatId === chatId)
    const run: MockRun = live ?? { runId: this.id22('r'), chatId, frames: [], live: true, turns: [], subs: new Set() }
    const turnId = this.id22('t')
    // The model of the turn that asked or set it, as the server opens it on that one.
    const model = picked ?? [...this.turnsById.values()].filter(t => t.chatId === chatId).at(-1)?.input.model ?? this.h.read().models[0]!.id
    const turn: MockTurn = {
      turnId, runId: run.runId, chatId, input: { clientTurnKey: `${source === 'question' ? 'answer' : source === CHECK_BACK_SOURCE ? 'back' : source}-${turnId.slice(2, 16)}`, text, model, priority: 'next' },
      ord: ++this.idSeq, queuedAt: this.nowInstant(), state: 'queued', interrupt: new AbortController(), hard: new AbortController(), ...made,
    }
    this.turnsById.set(turnId, turn)
    run.turns.push(turn)
    if (!live) {
      this.h.mockRuns.set(run.runId, run)
      this.emit(run, { type: 'run.started', runId: run.runId, chatId })
    }
    this.emit(run, { type: 'turn.queued', turnId, messageId: `${turnId}.u`, text, attachments: [], priority: 'next', by: this.h.k.ME_ID, source })
    if (!live) void this.drive(run)
    // Nothing on the page asked for this run (a question's answer reads the active runs itself): it is announced.
    if (!live && source !== 'question') this.h.announceRun({ runId: run.runId, chatId })
  }

  rank = (t: MockTurn) => ({ now: 0, next: 1, later: 2 }[t.input.priority ?? 'next'])
  pickNext(run: MockRun): MockTurn | undefined {
    return run.turns.filter(t => t.state === 'queued').sort((a, b) => this.rank(a) - this.rank(b) || a.ord - b.ord)[0]
  }

  /** A turn that never ran: out of the queue, with the reason. */
  cancel(run: MockRun, turn: MockTurn, why: Extract<ChatEvent, { type: 'turn.cancelled' }>['why']) {
    if (turn.state === 'ended') return
    turn.state = 'ended'
    turn.hard.abort()
    this.emit(run, { type: 'turn.cancelled', turnId: turn.turnId, why })
    // The question is kept in the chat's history, as the server keeps it.
    this.project(run, turn, [], turn.input.model)
  }

  async drive(run: MockRun) {
    const myEpoch = this.epoch
    const began = Date.now()
    let count = 0
    try {
      while (this.epoch === myEpoch) {
        const turn = this.pickNext(run)
        if (!turn) break
        if (await this.runTurn(run, turn)) count++
      }
    } finally {
      if (this.epoch === myEpoch) {
        // Over the moment nothing waits: a message sent after this starts a run of its own.
        run.live = false
        const last = [...run.turns].reverse().find(t => this.h.traceOf(t.turnId))
        const t = last ? this.h.traceOf(last.turnId) : null
        this.emit(run, { type: 'run.finished', runId: run.runId, turns: count, durationMs: t?.durationMs ?? Date.now() - began, cost: t?.cost ?? { minor: 0, currency: 'USD' } })
        this.h.runEnded()
      }
    }
  }

  /** Waits `ms` of demo time, or until the turn (or an extra abort signal) ends early. */
  pause_(ms: number, turn: MockTurn, extra?: AbortSignal | AbortSignal[]): Promise<void> {
    return new Promise<void>(resolve => {
      const extras = extra ? (Array.isArray(extra) ? extra : [extra]) : []
      const signals = [turn.interrupt.signal, turn.hard.signal, ...extras]
      if (signals.some(x => x.aborted)) { resolve(); return }
      let t: ReturnType<typeof setTimeout> | undefined = undefined
      const done = () => { clearTimeout(t); signals.forEach(x => x.removeEventListener('abort', done)); resolve() }
      t = setTimeout(done, ms)
      signals.forEach(x => x.addEventListener('abort', done, { once: true }))
    })
  }

  finish(run: MockRun, turn: MockTurn, outcome: 'done' | 'interrupted' | 'stopped' | 'failed', reason?: TurnFailure) {
    turn.state = 'ended'; const info = this.h.runInfo.get(turn.turnId); if (info !== undefined) this.h.saveRunInfo(turn.turnId, { ...info, outcome })
    this.emit(run, { type: 'turn.finished', turnId: turn.turnId, outcome, ...(reason ? { reason } : {}) })
  }

  /** Ends a running live job run immediately when the user clicks Cancel job. */
  cancelJobRun(ended: Job) {
    const entry = this.activeJobRuns.get(ended.jobId)
    if (!entry) return
    this.activeJobRuns.delete(ended.jobId)
    entry.controller.abort()
    if (entry.contTurn && entry.contTurn.state === 'live') {
      this.finish(entry.run, entry.contTurn, 'stopped')
    }
    const durationMs = ended.endedAt ? Math.max(0, ended.endedAt.ms - ended.startedAt.ms) : 0
    this.emit(entry.run, { type: 'job.ended', jobId: ended.jobId, outcome: ended.outcome ?? ('cancelled' as JobOutcome), durationMs, cost: ended.cost ?? { minor: 0, currency: 'USD' } })
  }

  /** What the server stores once the turn ends: the question (or server carry-on note) and the parts that were written. */
  project(run: MockRun, turn: MockTurn, parts: { messageId: string; part: MessagePart; at: Instant }[], model: string, asEvent = false) {
    const list = this.h.history.get(turn.chatId) ?? []
    let pos = this.allMessages(turn.chatId).length
    const atts = turn.input.attachments?.map(a => ({ name: a.name, meta: '', icon: 'description', fileId: a.fileId }))
    // A resumed turn or a check-back asks nothing: only its answer is stored.
    const user: StoredMessage | null = turn.reply !== undefined || turn.checkBack !== undefined ? null : asEvent || turn.wrote !== undefined
      ? { id: `${turn.turnId}.u`, role: 'event', text: turn.input.text, turnId: turn.turnId, runId: run.runId, pos: pos++, at: turn.queuedAt }
      : {
          id: `${turn.turnId}.u`, role: 'user', text: turn.input.text, ...(turn.input.quote !== undefined ? { quote: turn.input.quote } : {}), ...(atts?.length ? { atts } : {}),
          turnId: turn.turnId, runId: run.runId, pos: pos++, at: turn.queuedAt,
        }
    const answers = parts.map((p): StoredMessage => ({ id: p.messageId, role: 'agent', part: p.part, trace: turn.turnId, model, at: p.at, turnId: turn.turnId, runId: run.runId, pos: pos++ }))
    this.h.history.set(turn.chatId, [...list, ...(user ? [user] : []), ...answers])
  }

  /** Runs one turn to its end. True when it started (a cancelled one didn't). */
  async runTurn(run: MockRun, turn: MockTurn): Promise<boolean> {
    const myEpoch = this.epoch
    const { input } = turn
    // At the cap a chat turn is refused the way a scripted capReached turn is. Same test as Usage's capStatus:
    // the Monthly cap typed in Settings, else the scenario's; the data's own answer when it judged that cap, else spend against it.
    const { usage } = this.h.read()
    const typed = dollarsIn(this.h.state.settings['s:cap'])
    const cap = typed === null ? usage.cap : moneyOf(typed, usage.cap.currency)
    const atCap = usage.capReached !== undefined && usage.cap.minor === cap.minor ? usage.capReached : usage.total.minor >= cap.minor
    const forced = atCap ? 'capReached' : this.h.scripted
    this.h.scripted = null
    if (this.h.k.chats.find(c => c.id === turn.chatId)?.turns.length === 0) {
      await this.keepLoaded(turn.chatId)
      if (this.epoch !== myEpoch) return false
    }
    if (forced === 'capReached') {
      // As the server's start hold refuses it (core.ts): the notice, then the turn cancelled before it ran. A turn that
      // runs and then can't fit its next step fails for the cap instead, with its own words (turn-text.ts).
      this.emit(run, { type: 'notice', code: NOTICE.capReached })
      this.cancel(run, turn, CANCEL.capReached)
      return false
    }
    if (forced === 'budgetBusyThenStart' || forced === 'budgetBusyThenFail') {
      // Back to waiting, not failed: it tries again every 15 s, and gives up after 2 minutes.
      this.emit(run, { type: 'notice', code: NOTICE.budgetBusy })
      await this.pause_(forced === 'budgetBusyThenStart' ? 15_000 : 120_000, turn)
      if (this.epoch !== myEpoch || turn.state === 'ended') return false
      if (forced === 'budgetBusyThenFail') { this.finish(run, turn, 'failed', FAIL.budgetBusy); this.project(run, turn, [], input.model); return false }
    }
    // The runner's placement (U-18): `turn.started` comes a moment after `turn.queued`, as the server sends it, so the
    // demo and its e2e specs see the start-up window. A Stop in it ends the turn as stopped (core.ts `stop`).
    turn.state = 'starting'
    await this.pause_(START_MS, turn)
    if (this.epoch !== myEpoch || (turn.state as MockTurn['state']) === 'ended') return false // a check-back `send` cancelled
    if (turn.hard.signal.aborted || turn.interrupt.signal.aborted) {
      this.finish(run, turn, turn.hard.signal.aborted ? 'stopped' : 'interrupted')
      this.project(run, turn, [], input.model)
      return true
    }
    turn.state = 'live'
    this.emit(run, { type: 'turn.started', turnId: turn.turnId, model: input.model })
    // The model call opens: the status line says Thinking until a step or the answer's words.
    this.live(run, [{ kind: 'state', turnId: turn.turnId, state: 'thinking' }])
    const jobs = this.h.loadedJobs()
    const existingJob = jobs?.job(turn.chatId) ?? null
    const liveJob = existingJob && existingJob.state !== 'ended' ? existingJob : null
    const seededFollowUp = jobs?.seededReply(turn.chatId, input.text.trim(), Boolean(liveJob)) ?? null
    const s: Script = turn.wrote?.script ?? turn.checkBack ?? (turn.reply !== undefined
      ? { thinking: [], delayMs: 0, trace: this.h.k.traceKey('generic'), parts: [{ type: 'text', text: turn.reply }] }
      : seededFollowUp
      ? {
          thinking: seededFollowUp.isFollowUp ? ['TodoWrite'] : ['ToolSearch'],
          delayMs: this.h.k.THINKING_STEP_MS,
          trace: this.h.k.traceKey(seededFollowUp.trace), parts: seededFollowUp.parts,
          ...(seededFollowUp.longJob ? { longJob: { ...seededFollowUp.longJob, trace: this.h.k.traceKey(seededFollowUp.longJob.trace) } } : {}),
        }
      : buildScript(this.h as unknown as ScriptHost, input.text.trim(), turn.chatId, input.quote, this.h.inLibrary(this.savedFiles.get(turn.chatId))))
    const byProduct = turn.wrote ? turn.wrote.source : turn.checkBack ? CHECK_BACK_SOURCE : turn.reply !== undefined ? 'question' : null
    let info: RunInfo = { trace: s.trace, ...(byProduct === null ? {} : { title: serverTurnTitle(byProduct) }) }
    this.h.saveRunInfo(turn.turnId, info)
    let stepN = 0
    // A script names the tools its steps call; their words come from the server's own function (U-18), so the demo
    // shows only a status the product can send. Before the first step the chat shows Thinking (screens/chat/status.ts).
    const step = (tool: string, helper?: string) => stepEvents(turn.turnId, `${turn.turnId}.s${stepN++}`, tool, helper, s.images?.forFile === true ? { for_file: true } : undefined).forEach(ev => this.emit(run, ev))
    const ended = () => this.epoch !== myEpoch || turn.interrupt.signal.aborted || turn.hard.signal.aborted
    const written: { messageId: string; part: MessagePart; at: Instant }[] = []
    let n = 0
    /** A part of the answer, as the server sends it: the next message id of the turn. */
    const emitPart = (made: MessagePart) => {
      // The server marks every answer text it checked for leaking addresses before storing it; the demo's texts
      // stand for such texts, so a blocked link shows its address as text as it does live.
      const part: MessagePart = made.type === 'text' ? { ...made, linksChecked: true } : made
      const at = this.nowInstant()
      written.push({ messageId: `${turn.turnId}.${n++}`, part, at })
      this.emit(run, { type: 'part', turnId: turn.turnId, messageId: `${turn.turnId}.${n - 1}`, part, model: input.model, at })
    }
    let block = 0
    /** A text's words as the model writes them, before its part: the part then takes their place. */
    const writeLive = async (text: string) => {
      const b = block++
      this.live(run, [{ kind: 'state', turnId: turn.turnId, state: 'writing' }])
      // Nobody shows them (no tab follows the run live): the part comes when it did before.
      if ((run.liveSubs?.size ?? 0) === 0) return
      let offset = 0
      for (const piece of wordPieces(text)) {
        await this.pause_(WORDS_EVERY_MS, turn)
        if (ended() || this.epoch !== myEpoch) return
        this.live(run, [{ kind: 'text', turnId: turn.turnId, block: b, offset, text: piece }])
        offset += piece.length
      }
    }
    let elapsed = 0, i = 0
    while (elapsed < s.delayMs && !ended()) {
      const slice = Math.min(this.h.k.THINKING_STEP_MS, s.delayMs - elapsed)
      await this.pause_(slice, turn)
      if (this.epoch !== myEpoch) return false
      if (ended()) break
      elapsed += slice
      if (elapsed < s.delayMs && i < s.thinking.length) {
        // U-02: a script's progress note goes just before the step it leads to, as the agent says what it does next.
        const note = s.notes?.[i]
        if (note !== undefined) emitPart(note)
        step(s.thinking[i++])
      }
    }
    await playImages(turn.turnId, s.images, { pause: ms => this.pause_(ms, turn), over: () => ended() || this.epoch !== myEpoch, emit: e => this.emit(run, e), saved: change => { this.savedFiles.set(turn.chatId, change(this.savedFiles.get(turn.chatId) ?? [])) }, step, think: () => this.live(run, [{ kind: 'state', turnId: turn.turnId, state: 'thinking' }]) })
    await playHelpers(turn.turnId, s.helpers, { pause: () => this.pause_(this.h.k.THINKING_STEP_MS, turn), over: () => ended() || this.epoch !== myEpoch, step, emit: e => this.emit(run, e), now: () => this.nowInstant().ms - turn.queuedAt.ms, keep: helpers => { if (this.epoch === myEpoch) this.h.saveRunInfo(turn.turnId, info = { ...info, helpers }) } })
    if (this.epoch !== myEpoch) return false
    let carryOn: { progressLabel: string; progressSteps?: { label: string; helpers: number }[]; carryOnText: string; trace: TraceKey } | null = null
    if (!ended()) {
      if (forced === 'crash') { this.finish(run, turn, 'failed', FAIL.sessionCrashed); this.project(run, turn, written, input.model); return true }
      // A question the agent asks is made as it is asked (its id and its place on the Approvals list), so the actions load first.
      const asks = s.parts.some(isPendingQuestion) ? await this.h.loadActions() : null
      await s.before?.()
      if (this.epoch !== myEpoch) return false
      const replaces = input.replacesRun
      const personQueued = run.turns.some(t => t.state === 'queued' && t.turnId !== turn.turnId)
      const canPromote = !liveJob && !personQueued && this.h.state.paused === null && !this.h.state.chatDeleted[turn.chatId]
      const scriptedLimit = forced === 'turnBudget' || forced === 'maxTurns'
      const isLongTask = !forced && Boolean(s.longJob)
      const promoted = scriptedLimit && canPromote
      const autoLong = isLongTask && canPromote
      // A routine or skill the answer makes is saved as its card appears, so its id comes from what is saved at that moment.
      // `refuse` and `after` must stay in one tick (no await between them): another chat's save then counts, so the cap holds.
      const refused = s.refuse?.(replaces) ?? null
      const chosen = refused ? [refused] : (promoted || isLongTask) ? s.parts.slice(0, 1) : s.parts
      const files = !refused && !promoted && !isLongTask ? (s.files ?? []) : []
      const filesSaved: TurnFile[] = []
      const saveFiles = () => {
        if (filesSaved.length > 0) return
        for (const f of files) {
          const saved: TurnFile = { turnId: turn.turnId, fileId: f.fileId, name: f.name, bytes: f.bytes, contentType: f.contentType, ...(f.parts === undefined ? {} : { parts: f.parts }) }
          this.savedFiles.set(turn.chatId, [...(this.savedFiles.get(turn.chatId) ?? []), saved])
          this.emit(run, { type: 'file', ...saved })
          filesSaved.push(saved)
        }
      }
      const lastText = chosen.findLastIndex(p => p.type === 'text')
      for (const [i, part] of chosen.entries()) {
        // A script that may refuse saves in the same tick as its check (above): its words come whole.
        if (part.type === 'text' && s.refuse === undefined) {
          // Written live: its files are saved as its last words start (a Write comes before the words naming it).
          if (i === lastText && (run.liveSubs?.size ?? 0) > 0) saveFiles()
          await writeLive(part.text)
          if (ended()) { if (this.epoch !== myEpoch) return false; this.finish(run, turn, turn.hard.signal.aborted ? 'stopped' : 'interrupted'); this.project(run, turn, written, input.model); return true } // A Stop while the words come ends the answer here, as the end below does: nothing after it is saved or shown.
        }
        if (isPendingQuestion(part)) { emitPart(asks!.askInChat(turn.chatId, part.questionId, () => this.h.deletable(this.savedFiles.get(turn.chatId)))); this.h.questionAsked() }
        else emitPart(part.type === 'routine' && part.routine.id === '' ? this.h.saveRoutine(part, replaces, info) : part)
      }
      saveFiles()
      for (const [i, f] of files.entries()) {
        // A deck's preview follows a moment later, as the runner's conversion does.
        if (f.preview === undefined) continue
        await this.pause_(PREVIEW_MS, turn)
        if (this.epoch !== myEpoch) return false
        filesSaved[i]!.previewPages = f.preview.pages
        this.emit(run, { type: 'file.preview', turnId: turn.turnId, fileId: f.fileId, pages: f.preview.pages })
      }
      // U-02: a turn that said progress notes ends a moment after its answer, as the server's does (the SDK's result comes
      // after the last text), so the answer shows as the newest bubble before the notes fold.
      if (s.notes?.length && !promoted && !isLongTask) {
        await this.pause_(ANSWER_END_MS, turn)
        if (this.epoch !== myEpoch) return false
      }
      if (!promoted && !isLongTask && !refused) s.after?.(info, replaces)
      const failed = s.parts.some(x => x.type === 'error')
      // An answer that failed replaces nothing: what the earlier run made stays, and this run carries it on, so the next
      // answer in the chain (Try again, or Regenerate of the error) updates it instead of making a second.
      if (replaces && !failed) this.h.takeBack(replaces, info)
      const was = replaces && failed ? this.h.runInfo.get(replaces) : undefined
      if (was) { info.kept = was.routine ?? was.kept; info.skill = was.skill }
      this.h.saveRunInfo(turn.turnId, info)
      if (!run.info || info.routine || info.skill) { run.info = info; this.h.saveRunInfo(run.runId, info) }
      if (forced === 'turnBudget') this.finish(run, turn, 'failed', FAIL.turnBudget)
      else if (forced === 'maxTurns' || isLongTask) this.finish(run, turn, 'failed', FAIL.maxTurns)
      else this.finish(run, turn, 'done')
      // A check-back is set once its turn ends done (a Stop sets none), and never while the person's next message waits;
      // one due while the agent is paused is dropped (the product tries again each minute for an hour).
      const back = !forced && !refused ? s.checkBack : undefined
      if (back && !run.turns.some(t => t.state === 'queued')) this.checkBacks.set(turn.chatId, back.afterMs, () => { if (this.h.state.paused === null) this.serverTurn(turn.chatId, back.note, CHECK_BACK_SOURCE, { checkBack: back.then }) })
      if (forced === 'sessionDamaged') { this.damaged.add(turn.chatId); this.emit(run, { type: 'notice', code: NOTICE.sessionDamaged }) }
      if (promoted) {
        carryOn = {
          progressLabel: 'Analyzing orders and SKU fulfillment across Shopify and ShipBob',
          progressSteps: [
            { label: 'Cross-checking SKU stock across warehouses', helpers: 1 },
            { label: 'Verifying open order fulfillment status', helpers: 0 },
          ],
          carryOnText: 'Finished checking every SKU and fulfillment log across the remaining orders. Nothing else exceeded the 3-day threshold.',
          trace: this.h.k.traceKey('long-job-run'),
        }
      } else if (autoLong && s.longJob) {
        carryOn = s.longJob
      }
    } else {
      this.finish(run, turn, turn.hard.signal.aborted ? 'stopped' : 'interrupted')
    }
    this.project(run, turn, written, input.model)
    // Re-read the live job after streaming/pause so a cancel during a follow-up never emits a stale job.progress.
    const currentJob = liveJob ? jobs?.job(turn.chatId) ?? null : null
    if (currentJob && currentJob.jobId === liveJob!.jobId && currentJob.state !== 'ended' && !ended()) {
      this.emit(run, {
        type: 'job.progress', jobId: currentJob.jobId,
        label: currentJob.progress?.label ?? 'Working on a long job', helpers: currentJob.progress?.helpers ?? 0,
      })
    }
    if (carryOn && !ended() && this.h.state.paused === null && !this.h.state.chatDeleted[turn.chatId]) {
      await this.driveLongJob(run, turn, carryOn, input.model)
      if (this.epoch !== myEpoch) return false
    }
    return true
  }

  private async driveLongJob(
    run: MockRun,
    rootTurn: MockTurn,
    plan: { progressLabel: string; progressSteps?: { label: string; helpers: number }[]; carryOnText: string; trace: TraceKey },
    model: string,
  ) {
    const myEpoch = this.epoch
    const jobs = await this.h.loadJobs()
    if (this.epoch !== myEpoch || rootTurn.hard.signal.aborted || rootTurn.interrupt.signal.aborted || this.h.state.paused !== null || this.h.state.chatDeleted[run.chatId] || !jobs.shown) return
    const { job, controller } = jobs.startJob(run.chatId, rootTurn.turnId, plan.progressLabel, 2)
    const active: { run: MockRun; controller: AbortController; contTurn?: MockTurn; wakeNow?: AbortController; fenced?: 'paused' | 'deleted' | 'reset' } = { run, controller }
    this.activeJobRuns.set(job.jobId, active)
    this.emit(run, { type: 'job.started', jobId: job.jobId, rootTurnId: rootTurn.turnId })
    this.emit(run, { type: 'job.progress', jobId: job.jobId, label: plan.progressLabel, helpers: 2 })

    const steps = plan.progressSteps ?? DEFAULT_PROGRESS_STEPS
    let stepIdx = 0
    let gapRemaining = 4_000
    let needsGap = true
    const fencedAs = (): 'paused' | 'deleted' | 'reset' | undefined => active.fenced
    const isReset = () => this.epoch !== myEpoch || fencedAs() === 'reset'
    const drainNow = async () => {
      while (true) {
        if (isReset() || fencedAs() || controller.signal.aborted || this.h.state.paused !== null || this.h.state.chatDeleted[run.chatId]) break
        const urgent = run.turns.find(t => t.state === 'queued' && t.input.priority === 'now')
        if (!urgent) break
        await this.runTurn(run, urgent)
      }
    }

    try {
      while (true) {
        if (needsGap) {
          const wake = new AbortController()
          active.wakeNow = wake
          const t0 = Date.now()
          await this.pause_(gapRemaining, rootTurn, [controller.signal, wake.signal])
          active.wakeNow = undefined
          gapRemaining = Math.max(0, gapRemaining - (Date.now() - t0))
          if (isReset()) return
          if (fencedAs() === 'deleted' || this.h.state.chatDeleted[run.chatId]) {
            const ended = jobs.endJob(run.chatId, job.jobId, 'cancelled', 20)
            if (ended) this.emit(run, { type: 'job.ended', jobId: job.jobId, outcome: 'cancelled', durationMs: 0, cost: ended.cost ?? { minor: 0, currency: 'USD' } })
            return
          }
          if (rootTurn.hard.signal.aborted || this.h.state.paused !== null || fencedAs() === 'paused') {
            const ended = jobs.endJob(run.chatId, job.jobId, 'cancelled', 20)
            if (ended) this.emit(run, { type: 'job.ended', jobId: job.jobId, outcome: 'cancelled', durationMs: 0, cost: ended.cost ?? { minor: 0, currency: 'USD' } })
            return
          }
          if (controller.signal.aborted) return
          if (wake.signal.aborted) {
            await drainNow()
            if (isReset()) return
            if (fencedAs() === 'deleted' || this.h.state.chatDeleted[run.chatId]) {
              const ended = jobs.endJob(run.chatId, job.jobId, 'cancelled', 20)
              if (ended) this.emit(run, { type: 'job.ended', jobId: job.jobId, outcome: 'cancelled', durationMs: Math.max(0, ended.endedAt!.ms - ended.startedAt.ms), cost: ended.cost ?? { minor: 0, currency: 'USD' } })
              return
            }
            if (fencedAs() === 'paused' || this.h.state.paused !== null) {
              const ended = jobs.endJob(run.chatId, job.jobId, 'cancelled', 20)
              if (ended) this.emit(run, { type: 'job.ended', jobId: job.jobId, outcome: 'cancelled', durationMs: Math.max(0, ended.endedAt!.ms - ended.startedAt.ms), cost: ended.cost ?? { minor: 0, currency: 'USD' } })
              return
            }
            if (controller.signal.aborted) return
            if (gapRemaining > 0) continue
          }
          needsGap = false
        }

        const contTurnId = this.id22('t')
        const contTurn: MockTurn = {
          turnId: contTurnId, runId: run.runId, chatId: run.chatId,
          input: { clientTurnKey: `job-${contTurnId.slice(2, 16)}`, text: JOB_CARRIED_ON_TEXT, model, priority: 'next' },
          ord: ++this.idSeq, queuedAt: this.nowInstant(), state: 'live',
          interrupt: new AbortController(), hard: new AbortController(),
        }
        active.contTurn = contTurn
        this.turnsById.set(contTurnId, contTurn)
        run.turns.push(contTurn)
        this.h.saveRunInfo(contTurnId, { trace: plan.trace, title: serverTurnTitle('job') })
        this.emit(run, {
          type: 'turn.queued', turnId: contTurnId, messageId: `${contTurnId}.u`, text: JOB_CARRIED_ON_TEXT,
          attachments: [], priority: 'next', by: this.h.k.ME_ID, source: 'job',
        })
        this.emit(run, { type: 'turn.started', turnId: contTurnId, model })
        let sN = 0
        // Its steps' words are the server's too (U-18): a helper, then the reads it makes.
        const step = (tool: string) => stepEvents(contTurnId, `${contTurnId}.s${sN++}`, tool).forEach(ev => this.emit(run, ev))
        const READ_TOOL = 'mcp__apps__orders_search'
        const contAborted = () => isReset() || controller.signal.aborted || contTurn.interrupt.signal.aborted || contTurn.hard.signal.aborted || this.h.state.paused !== null || Boolean(this.h.state.chatDeleted[run.chatId])
        if (stepIdx === 0) {
          step('Agent')
          step(READ_TOOL)
          await this.pause_(6_000, contTurn, controller.signal)
        } else {
          step(READ_TOOL)
          if (stepIdx >= steps.length) await this.pause_(4_000, contTurn, controller.signal)
        }
        while (stepIdx < steps.length) {
          if (contAborted()) break
          const next = steps[stepIdx]!
          jobs.updateProgress(run.chatId, job.jobId, next.label, next.helpers)
          this.emit(run, { type: 'job.progress', jobId: job.jobId, label: next.label, helpers: next.helpers })
          step(READ_TOOL)
          stepIdx++
          await this.pause_(7_000, contTurn, controller.signal)
          if (contAborted()) break
        }
        active.contTurn = undefined
        if (isReset()) return
        if (fencedAs() === 'deleted' || this.h.state.chatDeleted[run.chatId]) {
          if (contTurn.state === 'live') this.finish(run, contTurn, 'stopped')
          this.project(run, contTurn, [], model, true)
          const ended = jobs.endJob(run.chatId, job.jobId, 'cancelled', 40)
          if (ended) this.emit(run, { type: 'job.ended', jobId: job.jobId, outcome: 'cancelled', durationMs: Math.max(0, ended.endedAt!.ms - ended.startedAt.ms), cost: ended.cost ?? { minor: 0, currency: 'USD' } })
          return
        }
        if (fencedAs() === 'paused' || contTurn.hard.signal.aborted || this.h.state.paused !== null) {
          if (contTurn.state === 'live') this.finish(run, contTurn, 'stopped')
          this.project(run, contTurn, [], model, true)
          const ended = jobs.endJob(run.chatId, job.jobId, 'cancelled', 40)
          if (ended) this.emit(run, { type: 'job.ended', jobId: job.jobId, outcome: 'cancelled', durationMs: Math.max(0, ended.endedAt!.ms - ended.startedAt.ms), cost: ended.cost ?? { minor: 0, currency: 'USD' } })
          return
        }
        if (controller.signal.aborted) {
          // cancelJobRun already finished contTurn (if live) and emitted job.ended; project the carry-on note cleanly.
          if (contTurn.state === 'ended') this.project(run, contTurn, [], model, true)
          return
        }
        if (contTurn.interrupt.signal.aborted) {
          if (contTurn.cutByMessage) {
            this.finish(run, contTurn, 'interrupted')
            this.project(run, contTurn, [], model, true)
            await drainNow()
            if (isReset()) return
            if (fencedAs() === 'deleted' || this.h.state.chatDeleted[run.chatId]) {
              const ended = jobs.endJob(run.chatId, job.jobId, 'cancelled', 40)
              if (ended) this.emit(run, { type: 'job.ended', jobId: job.jobId, outcome: 'cancelled', durationMs: Math.max(0, ended.endedAt!.ms - ended.startedAt.ms), cost: ended.cost ?? { minor: 0, currency: 'USD' } })
              return
            }
            if (fencedAs() === 'paused' || this.h.state.paused !== null) {
              const ended = jobs.endJob(run.chatId, job.jobId, 'cancelled', 40)
              if (ended) this.emit(run, { type: 'job.ended', jobId: job.jobId, outcome: 'cancelled', durationMs: Math.max(0, ended.endedAt!.ms - ended.startedAt.ms), cost: ended.cost ?? { minor: 0, currency: 'USD' } })
              return
            }
            if (controller.signal.aborted) return
            continue
          }
          const ended = jobs.endJob(run.chatId, job.jobId, 'cancelled', 40)
          if (ended) this.emit(run, { type: 'job.ended', jobId: job.jobId, outcome: 'cancelled', durationMs: Math.max(0, ended.endedAt!.ms - ended.startedAt.ms), cost: ended.cost ?? { minor: 0, currency: 'USD' } })
          this.finish(run, contTurn, 'interrupted')
          this.project(run, contTurn, [], model, true)
          return
        }
        const jobCapDollars = dollarsIn(this.h.state.settings['s:job_cap'])
        const jobCapMinor = jobCapDollars === null ? null : Math.round(jobCapDollars * 100)
        if (jobCapMinor !== null && jobCapMinor <= LIVE_JOB_COST_MINOR) {
          this.finish(run, contTurn, 'done')
          this.project(run, contTurn, [], model, true)
          const ended = jobs.endJob(run.chatId, job.jobId, 'budget', jobCapMinor)
          if (ended) this.emit(run, { type: 'job.ended', jobId: job.jobId, outcome: 'budget', durationMs: Math.max(0, ended.endedAt!.ms - ended.startedAt.ms), cost: ended.cost ?? { minor: 0, currency: 'USD' } })
          return
        }
        const at = this.nowInstant()
        const part: MessagePart = { type: 'text', text: plan.carryOnText, linksChecked: true }
        const msgId = `${contTurnId}.0`
        this.emit(run, { type: 'part', turnId: contTurnId, messageId: msgId, part, model, at })
        this.finish(run, contTurn, 'done')
        this.project(run, contTurn, [{ messageId: msgId, part, at }], model, true)
        const ended = jobs.endJob(run.chatId, job.jobId, 'done', LIVE_JOB_COST_MINOR)
        if (ended) this.emit(run, { type: 'job.ended', jobId: job.jobId, outcome: 'done', durationMs: Math.max(0, ended.endedAt!.ms - ended.startedAt.ms), cost: ended.cost ?? { minor: 0, currency: 'USD' } })
        return
      }
    } finally {
      if (!isReset()) this.activeJobRuns.delete(job.jobId)
    }
  }

  interrupt(turnId: string): Promise<void> { return this.endTurn(turnId, 'interrupt') }
  stop(turnId: string): Promise<void> { return this.endTurn(turnId, 'hard') }
  endTurn(turnId: string, how: 'interrupt' | 'hard'): Promise<void> {
    const turn = this.turnsById.get(turnId)
    const run = turn && this.h.mockRuns.get(turn.runId)
    if (!turn || !run) return this.h.rejected(NOT_FOUND, 'That answer is not here.', true)
    if (turn.state === 'ended') return this.h.rejected(CONFLICT, this.h.k.FINISHED, true, { reason: REASON.turnEnded })
    if (turn.state === 'queued') this.cancel(run, turn, 'removed')
    else (how === 'interrupt' ? turn.interrupt : turn.hard).abort()
    return Promise.resolve()
  }

  activeRuns(): Promise<ActiveRun[]> {
    return Promise.resolve([...this.h.mockRuns.values()].filter(r => r.live).map(r => ({ runId: r.runId, chatId: r.chatId, lastSeq: r.frames.length, live: true })))
  }

  attach(runId: string, onFrame: (f: RunFrame) => void, fromSeq = 0, onRefused?: (code: AgentErrorCode) => void, onLive?: (frames: LiveFrame[]) => void): () => void {
    const run = this.h.mockRuns.get(runId)
    // A run nobody here knows is refused, as the server's socket answers `refused`.
    if (!run) { onRefused?.(NOT_FOUND); return () => undefined }
    // The replay and the subscription are one step: nothing sent in between is missed or sent twice.
    for (const f of run.frames) if (f.seq > fromSeq) onFrame(f)
    run.subs.add(onFrame)
    if (onLive) (run.liveSubs ??= new Set()).add(onLive)
    return () => { run.subs.delete(onFrame); if (onLive) run.liveSubs?.delete(onLive) }
  }

  activeJobChatIds(): Set<string> {
    return new Set([...this.activeJobRuns.values()].map(e => e.run.chatId))
  }

  /** Everything live ends: queued turns are cancelled with `why`, live ones are stopped (pause, delete). */
  fence(match: (run: MockRun) => boolean, why: 'paused' | 'deleted') {
    for (const run of this.h.mockRuns.values()) {
      if (!run.live || !match(run)) continue
      if (why === 'paused') this.emit(run, { type: 'notice', code: 'paused' })
      for (const t of run.turns) {
        if (t.state === 'queued') this.cancel(run, t, why)
        else if (t.state === 'live' || t.state === 'starting') t.hard.abort()
      }
      for (const entry of this.activeJobRuns.values()) {
        if (entry.run === run) {
          entry.fenced = why
          entry.controller.abort()
        }
      }
    }
  }

}
