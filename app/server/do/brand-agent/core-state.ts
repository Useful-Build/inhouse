// AgentCore, part 1 of 4: its parts, reads and events, and the fence and endings the later parts call. core.ts is the entry: the class is split in layers, each extending the one before.
import type { ScriptReads } from './script-reads.ts'
import { CODE_RUN_TOOL } from './invocations.ts'
import type { MessagePart, ProposedRule } from '../../../shared/contract/chat.ts'
import type { QuestionState } from '../../../shared/contract/questions.ts'
import type { LiveList } from '../../../shared/contract/keys.ts'
import type { ChatEvent, SendTurnResult, TurnFile, TurnTiming, WorkerEnd } from '../../../shared/contract/runs.ts'
import type { BrandAgentPorts, OnEnd, Refusal, SubmitTurn, TurnEndPayload } from './ports.ts'
import type { TurnFacts } from '../../prompt/turn-context.ts'
import type { Read } from './start-read.ts'
import type { OwnLimit } from '../../../shared/protocol/index.ts'
import type { TurnOutcome } from './map-events.ts'
import { PARSE_BUDGET, parseBudget, type ParseBudget } from '../../../shared/answer-links.ts'
import { agentStrings, drawEvent, fitRow } from '../../../shared/typed-links-drawn.ts'
import type { StoredAttachment } from './run-start.ts'
import { FLUSH_RETRY_MS, FLUSH_TURN_PREFIX, fixDueRows, storedProjection, writeProjection } from './projection.ts'
import { ModelGate } from './gate.ts'
import { approvalResend, turnTraceFacts } from './trace-export.ts'
import type { ApprovalRow } from './trace-export.ts'
import { buildTurnSpans } from '../../trace/turn-spans.ts'
import { callsMicro } from './turn-calls.ts'
import { safeError } from '../../safe-error.ts'
import { SYSTEM_MEMBER_ID } from '../../db/ids.ts'
import { JobEngine } from './jobs/engine.ts'
import type { JobDeps } from './jobs/types.ts'
import { answerOff } from './called-off.ts'
import { ACTIVE, finishedEvent, parkedTurnIdOf, questionIdOf, resumeKeyOf, endPayload, GRACE_MS, FIRST_ROUTES, turnAttrs, TURN_MAX_MS, leaveCallOut } from './core-shared.ts'
import { markOutcome, withSpan } from '../../trace/span.ts'
import type { CoreDeps, Extra, TurnRow, TurnState, ChatStateRow, Watch, CancelWhy, Resume, Waiting } from './core-shared.ts'
import { TurnTimings } from './turn-timing.ts'
import { PrestartNotes, rolloverChat, type RolloverDeps } from './prestart.ts'
import { SPEED_SWITCHES, toolListCacheOn } from '../../speed-switches.ts'

/** The ledger's answer to a start's hold. */
export type ReserveAnswer = Awaited<ReturnType<BrandAgentPorts['usage']['reserve']>>

declare const __INHOUSE_EVAL_BUILD__: boolean

export abstract class AgentCoreState {
  abstract submitTurn(t: SubmitTurn, extra?: Omit<Extra, 'resume'>): Promise<SendTurnResult | Refusal>
  abstract advance(runId: string): string | null
  protected abstract byKey(chatId: string, key: string): TurnRow | null
  protected abstract requeue(t: TurnRow, counts: boolean, advanceNow?: boolean): void
  protected readonly d: CoreDeps
  protected readonly sql: SqlStorage
  /** Turns whose effects queue is being drained by this instance (one drain per turn at a time). */
  protected readonly draining = new Set<string>()
  /** Each turn's timing while it runs (turn-timing.ts): the start steps, then its model calls. */
  protected readonly timings = new TurnTimings()
  /** What became of each new chat's `prepare`, read by the chat's first start for its timing record (prestart.ts). */
  protected readonly prestartNotes = new PrestartNotes()
  /** `SPEED_SWITCHES.SESSION_PRESTART` (tests turn it off). */
  prestartOn: boolean = SPEED_SWITCHES.SESSION_PRESTART
  /** Whether a session starting now sends its tool list in `system` (`TOOL_LIST_CACHE`); one already started keeps its form. */
  toolListCache: boolean = toolListCacheOn(__INHOUSE_EVAL_BUILD__)
  /** Runs whose `advance` waits while one synchronous step ends several of their turns (`endChats`, a `now` send): none is claimed half-way. */
  protected readonly holding = new Set<string>()
  /** The model gate and the per-turn ledger queue (8.2, gate.ts). */
  readonly gate: ModelGate
  /** Long jobs (jobs/engine.ts). Off until `setJobs` wires its ports with the texts. */
  readonly jobs: JobEngine
  /** Testing seam: runs before each awaited step of a start (a barrier, or a reset injected there). */
  beforeStep?: (step: 'files' | 'model' | 'prompt' | 'reserve' | 'mint' | 'place', turnId: string) => Promise<void>

  constructor(deps: CoreDeps) {
    this.d = deps
    this.sql = deps.sql
    this.gate = new ModelGate({
      sql: deps.sql, scheduler: deps.scheduler, usage: deps.ports.usage, now: deps.now,
      admits: turnId => this.admitsCalls(turnId),
      refuseTurn: (turnId, reason) => {
        const t = this.turn(turnId)
        if (t && t.fenced === 0 && (t.state === 'live' || t.state === 'starting')) this.fence(t, { outcome: 'failed', reason })
      },
      settled: (turnId, s) => {
        this.d.onSettled?.()
        // The turn's trace, read now (this step) and sent after: never in the way of the queue or the turn.
        const sink = this.d.traceSink
        if (sink !== undefined) sink(turnTraceFacts(this.sql, this.d.db, turnId, { settledMicro: s.micro, how: s.how }).then(f => (f === null ? null : buildTurnSpans(f))))
      },
    })
    this.jobs = new JobEngine({
      sql: deps.sql, scheduler: deps.scheduler, now: deps.now, usage: deps.ports.usage,
      turn: id => this.turn(id),
      emitChat: (chatId, event) => {
        if (!this.chatEvent(chatId, event)) throw new Error('job event for a chat with no run')
      },
      stop: t => this.fence(t, { outcome: 'stopped' }),
      drop: t => this.dropWaiting(t),
      askInterrupt: t => this.askInterrupt(t),
      paused: () => this.paused(),
      advanceChat: chatId => { const r = this.liveRun(chatId); if (r !== null) this.advance(r) },
      submit: (t, extra) => this.submitTurn(t, extra),
      abandonWait: (chatId, failure, keep) => {
        const cs = this.chatState(chatId)
        if (cs?.session === 'waiting') this.abandonWait(cs, failure, keep)
      },
      answeredCall: chatId => this.answeredCall(chatId),
      gotPast: (chatId, but) => this.gotPast(chatId, but),
      holdCall: (chatId, stopped) => this.holdCall(chatId, stopped),
      dropAnswered: chatId => this.dropAnswered(chatId, null),
      waitingTurn: chatId => {
        const cs = this.chatState(chatId)
        return cs?.session === 'waiting' ? this.waitingOf(cs)?.turnId ?? null : null
      },
      chatDeleted: chatId => this.sql.exec('SELECT 1 FROM chat_deletion WHERE chat_id = ? AND deleted = 1', chatId).toArray().length > 0,
      memberRemoved: memberId => this.sql.exec("SELECT 1 FROM authority WHERE kind = 'member' AND id = ?", memberId).toArray().length > 0,
      changed: (lists, ownerId) => this.changed(lists, ownerId),
      turnsMicro: ids => ids.reduce((sum, id) => sum + callsMicro(this.sql, id), 0),
    })
  }

  /** Wires the job engine's ports (index.ts once per object; tests with fakes). */
  setJobs(d: JobDeps | null): void { this.jobs.setDeps(d) }

  /** A turn takes model calls while it runs on a runner, unfenced and not interrupted (8.2). */
  protected admitsCalls(turnId: string): boolean {
    const t = this.turn(turnId)
    if (!t || t.fenced === 1 || t.interrupt_asked === 1) return false
    // Admitted and pushing before the placement's answer came back is running too (obligation 6).
    return t.state === 'live' || (t.state === 'starting' && t.placed === 1 && t.pool_queued === 0)
  }

  // ---------- reads ----------

  turn(turnId: string): TurnRow | null {
    return this.sql.exec<TurnRow>('SELECT * FROM turns WHERE turn_id = ?', turnId).toArray()[0] ?? null
  }
  /** What a submit answers for a turn it finds admitted already. */
  protected answerOf(t: TurnRow): SendTurnResult {
    return { runId: t.run_id, turnId: t.turn_id, messageId: `${t.turn_id}.u`, position: t.answer_position }
  }
  /** The turn only while it still has this generation and one of these states. */
  protected current(turnId: string, gen: number, ...states: TurnState[]): TurnRow | null {
    const t = this.turn(turnId)
    return t && t.gen === gen && states.includes(t.state) ? t : null
  }
  protected chatState(chatId: string): ChatStateRow | null {
    return this.sql.exec<ChatStateRow>('SELECT * FROM chat_state WHERE chat_id = ?', chatId).toArray()[0] ?? null
  }
  protected flag(key: string): number | string | null {
    const row = this.sql.exec<{ value: number | string | null }>('SELECT value FROM flags WHERE key = ?', key).toArray()[0]
    return row ? row.value : null
  }
  protected paused(): boolean { return this.flag('paused_at_ms') !== null }
  /** `TaskContext.paused` (P6 ask 3): the flag as stored now, read synchronously. */
  isPaused(): boolean { return this.paused() }
  /**
   * `TaskContext.pauseGen` (Stage 1, N12): raised by one in every pause and every resume, in their synchronous step,
   * and kept in `flags`, so it survives a restart. 0 before the first. The outbox's claim compares it with its gate row.
   */
  pauseGen(): number {
    const v = this.flag('pause_gen')
    return typeof v === 'number' ? v : 0
  }
  protected raisePauseGen(): void {
    this.sql.exec("INSERT INTO flags (key, value) VALUES ('pause_gen', 1) ON CONFLICT(key) DO UPDATE SET value = value + 1")
  }
  /**
   * A drain holds only while its expiry is ahead (obligation 1), read through the pool (`drainState`, synchronous, the
   * owner of the drain's flags: obligation 11), never from the flag's presence.
   */
  protected draining_(): boolean {
    const until = this.d.ports.pool.drainState().drainingUntilMs
    return until !== null && until > this.d.now()
  }
  /** What a spare asked for ahead of a turn reads (prestart.ts): the switch, whether anything may start, the pool and the token. */
  protected rolloverDeps(): RolloverDeps {
    return {
      sql: this.sql, on: this.prestartOn, brandSkills: this.d.brandSkills, pool: this.d.ports.pool,
      mintPrestart: (memberId, chatId, sessionId, transcript) => this.d.tokens.mintPrestart({ memberId, chatId, sessionId }, this.d.now(), transcript),
      shut: member => this.paused() || this.draining_() || this.sql.exec("SELECT 1 FROM authority WHERE kind = 'member' AND id = ?", member).toArray().length > 0,
    }
  }
  /** The last rollover asked for (`rollover`), for tests to await. */
  rolling: Promise<unknown> = Promise.resolve()
  /** A turn was released: the chat's next turn may get a resumed spare (prestart.ts `rolloverChat`). Never throws, never awaited. */
  protected rollover(t: TurnRow): void {
    this.rolling = rolloverChat(this.rolloverDeps(), { chatId: t.chat_id, ownerId: t.owner_id, source: t.source ?? '', startJson: t.start_json })
  }
  protected count(where: string, ...args: SqlStorageValue[]): number {
    return this.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM turns WHERE ${where}`, ...args).one().n
  }
  protected attachments(t: TurnRow): StoredAttachment[] { return JSON.parse(t.attachments_json) as StoredAttachment[] }
  protected watchOf(t: TurnRow): Watch { return t.watch_json === null ? {} : JSON.parse(t.watch_json) as Watch }
  protected setWatch(turnId: string, gen: number, w: Watch) {
    this.sql.exec('UPDATE turns SET watch_json = ? WHERE turn_id = ? AND gen = ?', JSON.stringify(w), turnId, gen)
  }

  // ---------- events ----------

  /**
   * A chat event outside a turn's own stream (`action.updated`), under the chat's live run, else its
   * newest one. False when this object has no run of the chat (nothing here streams it).
   */
  chatEvent(chatId: string, event: ChatEvent): boolean {
    const run = this.sql.exec<{ run_id: string }>(
      "SELECT run_id FROM runs WHERE chat_id = ? ORDER BY state = 'live' DESC, started_at_ms DESC LIMIT 1", chatId).toArray()[0]
    if (!run) return false
    this.emit(run.run_id, null, event)
    return true
  }

  /**
   * A part for an open turn (an `ask`, a `question`, a `routine` or a `memory` card), the turn's next part (its parts are fixed
   * into D1 when it ends). False for a turn that has ended or never started.
   */
  addPart(turnId: string, part: MessagePart): boolean {
    const t = this.turn(turnId)
    if (!t || t.state === 'ended' || t.state === 'cancelled' || t.state === 'queued') return false
    const now = this.d.now()
    this.emit(t.run_id, t.turn_id, {
      type: 'part', turnId: t.turn_id, messageId: `${t.turn_id}.${t.parts_n}`, part, model: t.picker_id,
      at: { iso: new Date(now).toISOString(), ms: now },
    })
    this.sql.exec('UPDATE turns SET parts_n = parts_n + 1 WHERE turn_id = ?', t.turn_id)
    return true
  }

  /** The asking turn's `ask` part (`{ type: 'ask', actionId }`). */
  askPart(turnId: string, actionId: string): boolean {
    return this.addPart(turnId, { type: 'ask', actionId })
  }

  /** A proposed team rule's `memory` part, once per proposal (a tool call retried finds the same one waiting). */
  rulePart(turnId: string, rule: ProposedRule): boolean {
    const had = this.sql.exec(
      "SELECT 1 FROM events WHERE run_id = ? AND json_extract(json, '$.type') = 'part' AND json_extract(json, '$.part.rule.key') = ? AND json_extract(json, '$.part.rule.rev') = ? LIMIT 1",
      this.turn(turnId)?.run_id ?? null, rule.key, rule.rev).toArray().length > 0
    return !had && this.addPart(turnId, { type: 'memory', rule })
  }

  /**
   * A deferred `question_ask` was asked: the asking turn's `question` part, once (the hook is retried), and the chat's
   * `question.updated`. A turn that has ended already is stored without it, and D1 shows its card from the question's
   * row (db/chats.ts, as `<turnId>.q`): the live stream gets that same card as a frame of the run, outside the turn's
   * own events, and the run waits for it before it ends (`askingHookDue`), so a chat following the run shows it.
   */
  questionAsked(turnId: string, chatId: string, questionId: string): void {
    const t = this.turn(turnId)
    const had = t !== null && this.sql.exec(
      "SELECT 1 FROM events WHERE run_id = ? AND json_extract(json, '$.type') = 'part' AND json_extract(json, '$.part.questionId') = ? LIMIT 1",
      t.run_id, questionId).toArray().length > 0
    const part: MessagePart = { type: 'question', questionId }
    if (t !== null && !had && !this.addPart(turnId, part)) {
      const now = this.d.now()
      this.emit(t.run_id, null, { type: 'part', turnId, messageId: `${turnId}.q`, part, model: t.picker_id, at: { iso: new Date(now).toISOString(), ms: now } })
    }
    this.chatEvent(chatId, { type: 'question.updated', questionId, state: 'open' })
    this.changed(['approvals', 'notifications'], null, chatId)
  }

  fileMade(chatId: string, file: TurnFile): void {
    this.chatEvent(chatId, { type: 'file', ...file })
    this.changed(['library', 'activity'], null)
  }

  /**
   * Whether this run's end waits for the question its chat waits on: the run asked it, and the `deferred-hook` that
   * puts its card in the stream (`questionAsked`) hasn't had its first try. That try advances the run again
   * (core.ts `deferredHook`), whatever it answers, so a hook that fails holds the run no longer than one try.
   */
  protected askingHookDue(chatId: string, runId: string): boolean {
    const cs = this.chatState(chatId)
    const w = cs?.session === 'waiting' ? this.waitingOf(cs) : null
    if (w === null || this.turn(w.turnId)?.run_id !== runId) return false
    return this.sql.exec("SELECT 1 FROM due_tasks WHERE id = ? AND attempts = 0 AND state = 'ready'", `deferred-hook:${w.questionId}`).toArray().length > 0
  }

  /** An action's row changed (asks.ts `deliver`): its approval span again, when the turn's trace was already sent. */
  approvalChanged(row: ApprovalRow): void {
    const sink = this.d.traceSink
    if (sink === undefined) return
    // Called from `deliver` outside its own try: a throw here would skip that delivery's report, so it stops here.
    let span
    try {
      span = approvalResend(this.sql, row)
    } catch (err) {
      console.warn({ event: 'trace_export_failed', status: 'build', error: safeError(err) })
      return
    }
    if (span !== null) sink([span])
  }

  /** A question of this chat was settled: answered, expired or withdrawn. */
  questionUpdated(chatId: string, questionId: string, state: QuestionState): void {
    this.chatEvent(chatId, { type: 'question.updated', questionId, state })
    this.changed(['approvals', 'notifications'], null, chatId)
  }

  /** Lists this object's own work changed (a run's end, a routine's slot, the outbox, a sync): the sockets' notice. */
  changed(lists: readonly LiveList[], ownerId: string | null, chatId?: string): void {
    if (chatId === undefined) this.d.live?.changed(lists, ownerId)
    else this.d.live?.changed(lists, ownerId, this.aboutChat(chatId))
  }

  /**
   * The chat a notice concerns, with its owner when that is a person: a chat is its owner's alone, so only their sockets are
   * told its id. A chat with no state row or a system owner (a routine's run, any admin may open) names no one: the notice
   * then carries no chat, and every chat a tab holds may be stale.
   */
  private aboutChat(chatId: string): { chatId: string; ownerId: string | null } {
    const owner = this.chatState(chatId)?.owner_id
    return { chatId, ownerId: owner === undefined || owner === SYSTEM_MEMBER_ID ? null : owner }
  }

  /**
   * The parser time left for drawing the events of this synchronous step: one `PARSE_BUDGET` for everything a
   * step stores (a pushed batch is one step, `ingest`), as the answer check allows one per batch, so a batch of costly
   * texts can't hold the object for longer. Fresh again once the step is over.
   */
  private drawing: ParseBudget | null = null
  private drawBudget(): ParseBudget {
    if (this.drawing === null) {
      this.drawing = parseBudget()
      queueMicrotask(() => { this.drawing = null })
    }
    return this.drawing
  }

  /**
   * Stores one chat event under the run's next seq (one synchronous step, 4.2.4), with what the chat draws of the
   * strings an agent wrote in it (S-29, `drawEvent`: parsed here, once, so no send has to).
   */
  protected emit(runId: string, turnId: string | null, event: ChatEvent): number {
    const now = this.d.now()
    const run = this.sql.exec<{ last_seq: number; chat_id: string }>(
      'UPDATE runs SET last_seq = last_seq + 1 WHERE run_id = ? RETURNING last_seq, chat_id', runId).one()
    const own = event.type === 'turn.queued' && turnId !== null && this.turn(turnId)?.source === 'person'
    const json = JSON.stringify(event)
    const budget = this.drawBudget()
    const fresh = budget.left === PARSE_BUDGET
    const { drawn, undrawable, why } = fitRow(json, drawEvent(agentStrings(event, own), budget))
    // Out of room only because an earlier event of this step used the budget: stored undrawn (`drawn` NULL), and the
    // first send that types a link draws it under its own budget (`typedToGrant`), so one big batch costs no later link.
    const later = undrawable && !fresh && why === 'budget'
    // Every typed link after this event counts as the agent's (`typedToGrant`): a hostile or broken text, never a long one.
    if (undrawable && !later) console.log({ event: 'typed_links_undrawable', runId, seq: run.last_seq, why })
    this.sql.exec('INSERT INTO events (run_id, seq, turn_id, at_ms, json, drawn, undrawable) VALUES (?, ?, ?, ?, ?, ?, ?)',
      runId, run.last_seq, turnId, now, json, later ? null : drawn, undrawable && !later ? 1 : 0)
    this.d.onEvent?.({ runId, seq: run.last_seq, atMs: now, chatId: run.chat_id, event })
    return run.last_seq
  }

  protected watchTask(turnId: string, dueAtMs: number) {
    this.d.scheduler.schedule({ id: `turn-watch:${turnId}`, kind: 'turn-watch', dueAtMs })
  }

  protected liveRun(chatId: string): string | null {
    const row = this.sql.exec<{ run_id: string }>("SELECT run_id FROM runs WHERE chat_id = ? AND state = 'live'", chatId).toArray()[0]
    return row ? row.run_id : null
  }

  // ---------- endings ----------

  /**
   * An answer's resume kept from starting by something that passes. The answer is taken once and the chat no longer
   * waits on its question, so a resume cancelled for good would lose it: the same turn goes back to its run's queue, its
   * end task still ahead of it. For a free runner, like for money (`budgetBusy`), it waits as long as another turn may
   * run: both count on one clock (`budget_wait_since_ms`), which a pause starts again. Not a job's on a pause: Pause ends
   * the job, and its turns with it.
   */
  private outwaits(t: TurnRow, why: CancelWhy): boolean {
    if (t.resume_json === null) return false
    // A pause ends a long job, and with it every answer of the job's task.
    if (why === 'paused') return !this.jobs.partOfLiveJob(t)
    const now = this.d.now()
    return why === 'pool_full' && now - (t.budget_wait_since_ms ?? now) < TURN_MAX_MS
  }
  /** The brand is resumed: the answers that waited the pause out (`outwaits`) start now. Nothing else starts by itself. */
  protected wakeAnswers() {
    for (const r of this.sql.exec<{ run_id: string }>("SELECT DISTINCT run_id FROM turns WHERE state = 'queued' AND resume_json IS NOT NULL").toArray()) {
      this.d.scheduler.schedule({ id: `run-advance:${r.run_id}`, kind: 'run-advance', dueAtMs: this.d.now() })
    }
  }
  /** A turn that never ran ends here (`cancelled` with a why), unless it's an answer's resume that waits (`outwaits`). */
  protected cancelUnstarted(t: TurnRow, why: CancelWhy) {
    if (this.outwaits(t, why)) {
      this.requeue(t, false, false)
      if (why === 'pool_full') this.sql.exec('UPDATE turns SET budget_wait_since_ms = ? WHERE turn_id = ?', t.budget_wait_since_ms ?? this.d.now(), t.turn_id)
      return
    }
    this.emit(t.run_id, t.turn_id, { type: 'turn.cancelled', turnId: t.turn_id, why })
    this.closeUnstarted(t, 'cancelled', null, null, why)
  }
  /** A turn that never ran fails here (`ended`, `turn.finished`). */
  /** `by`: the server ended the turn itself, on that (`WorkerEnd`): its `turn.finished` carries a record saying so. */
  protected failUnstarted(t: TurnRow, o: TurnOutcome, by?: WorkerEnd) {
    this.emit(t.run_id, t.turn_id, finishedEvent(t, o, this.endedBy(t, by)))
    this.closeUnstarted(t, 'ended', o.outcome, 'reason' in o ? o.reason : null, null)
  }
  /** A waiting turn goes with the Stop of another turn of its task: stored as stopped, and the chat says so once, at that turn. */
  private dropWaiting(t: TurnRow) {
    this.emit(t.run_id, t.turn_id, { type: 'turn.cancelled', turnId: t.turn_id, why: 'stopped' })
    this.closeUnstarted(t, 'ended', 'stopped', null, 'stopped')
  }
  private closeUnstarted(t: TurnRow, state: 'ended' | 'cancelled', outcome: string | null, failure: string | null, why: string | null) {
    const now = this.d.now()
    this.d.tokens.revokeTurn(t.turn_id, state)
    if (t.pool_queued === 1) this.d.ports.pool.dequeue(t.turn_id)
    this.storeFinal(t.turn_id, state, { outcome, failure, why }, now)
    this.d.scheduler.cancel(`turn-watch:${t.turn_id}`)
    this.gate.stopWaiters(t.turn_id)
    if (t.reserved > 0) this.queueSettle(t.turn_id, false)
    this.advance(t.run_id)
  }

  /** The API error the turn's query ended on, from the timing record on its `turn.finished`: its status, and our own limit when that gave it. */
  private apiErrorOf(t: TurnRow): Pick<TurnEndPayload, 'apiStatus' | 'ownLimit'> {
    // By the primary key's `run_id` first: `turn_id` alone has no index.
    const row = this.sql.exec<{ status: number | null; own_limit: OwnLimit | null }>(
      `SELECT json_extract(json, '$.timing.container.sdk_end.api_status') AS status,
        json_extract(json, '$.timing.container.sdk_end.own_limit') AS own_limit FROM events
        WHERE run_id = ? AND turn_id = ? AND json_extract(json, '$.type') = 'turn.finished'`, t.run_id, t.turn_id).toArray()[0]
    return { ...(row?.status == null ? {} : { apiStatus: row.status }), ...(row?.own_limit == null ? {} : { ownLimit: row.own_limit }) }
  }

  /**
   * Keeps how one script's reads went, under its `code_run` call, so the turn's end can settle it among the direct reads
   * in the order the calls were made. The call is the newest of that input: its record is stored before it runs.
   */
  noteFailedReads(turnId: string, inputSha256: string, reads: ScriptReads): void {
    const call = this.sql.exec<{ tool_use_id: string }>(
      'SELECT tool_use_id FROM tool_invocations WHERE turn_id = ? AND tool_name = ? AND input_sha256 = ? ORDER BY at_ms DESC, rowid DESC LIMIT 1',
      turnId, CODE_RUN_TOOL, inputSha256).toArray()[0]
    this.sql.exec("UPDATE turns SET script_reads_json = json_insert(COALESCE(script_reads_json, '[]'), '$[#]', json(?)) WHERE turn_id = ?",
      JSON.stringify({ call: call?.tool_use_id ?? null, ...reads }), turnId)
  }

  /**
   * How many of the connected apps' reads the turn made failed with no later one of the same name that worked: its direct
   * calls (its helpers' too) and the reads inside its scripts, taken in the order of the calls.
   */
  private failedReadsOf(t: TurnRow): number {
    const notes = new Map((JSON.parse(t.script_reads_json ?? '[]') as (ScriptReads & { call: string | null })[]).map((n, i) => [n.call ?? `unplaced:${i}`, n]))
    const unread = new Set<string>()
    const steps = this.sql.exec<{ id: string | null; tool: string; outcome: string | null }>(
      `SELECT json_extract(json, '$.id') AS id, json_extract(json, '$.tool') AS tool, outcome FROM turn_trace
        WHERE turn_id = ? AND json_extract(json, '$.tool') GLOB 'mcp__apps__*' ORDER BY n`, t.turn_id).toArray()
    for (const s of steps) {
      const name = s.tool.slice('mcp__apps__'.length)
      if (s.outcome === 'ok') unread.delete(name)
      else if (s.outcome === 'error') unread.add(name)
      const note = s.id === null ? undefined : notes.get(s.id)
      if (!note) continue
      notes.delete(s.id!)
      for (const n of note.worked) unread.delete(n)
      for (const n of note.failed) unread.add(n)
    }
    // A note whose call has no step here can't be placed: its failures stand.
    for (const note of notes.values()) for (const n of note.failed) unread.add(n)
    return unread.size
  }

  /** The actions the chat's turns asked for or were answered with, those of the turns before a question included. */
  private askedActionsOf(t: TurnRow): string[] {
    return this.sql.exec<{ action_id: string }>(
      'SELECT DISTINCT p.action_id FROM ask_parts p JOIN turns a ON a.turn_id = p.turn_id WHERE a.chat_id = ? ORDER BY p.action_id', t.chat_id)
      .toArray().map(r => r.action_id)
  }

  /**
   * THE one synchronous step that stores a turn as final (`ended` or `cancelled`), on every path: finished, failed,
   * stopped, interrupted, cancelled while queued or starting (pause, stop, removal, delete), fence and watchdog
   * deadlines. An outcome already fixed (by the terminal event or the fence) is kept. PR 5's `onEnd` task is ensured
   * here, in the same step; `onFinal` is that seam (tests count it).
   */
  protected storeFinal(turnId: string, state: 'ended' | 'cancelled', o: { outcome: string | null; failure: string | null; why: string | null }, now: number) {
    const before = this.turn(turnId)!
    // The chat's last activity is when the turn's end was shown, not this step a moment after it: an open tab saves "opened"
    // as it sees the end, and a later time here would mark a task the person just watched finish as not read. A held end
    // (`held_json`) wasn't shown when `ending` began.
    const shownAt = before.outcome !== null && before.held_json === null ? before.ending_since_ms ?? now : now
    this.sql.exec(
      `UPDATE turns SET state = ?, gen = gen + 1, outcome = COALESCE(outcome, ?), failure = COALESCE(failure, ?),
        cancel_why = COALESCE(cancel_why, ?), pool_queued = 0, ended_at_ms = ? WHERE turn_id = ?`,
      state, o.outcome, o.failure, o.why, now, turnId)
    const t = this.turn(turnId)!
    // Why the turn ended, on every path (the end, a stop, an interrupt, the fence, a watchdog deadline): our closed
    // codes only. A `failed` turn is an error a filter finds.
    withSpan('turn.ended', {
      ...turnAttrs(t), 'inhouse.state': state, 'inhouse.failure': t.failure ?? undefined, 'inhouse.cancel_why': t.cancel_why ?? undefined,
      'inhouse.cut_cause': t.cut_cause ?? undefined, 'inhouse.person_stop': t.person_stop === 1, 'inhouse.interrupt_asked': t.interrupt_asked === 1,
      'inhouse.duration_ms': Math.max(0, now - t.created_at_ms),
    }, span => markOutcome(span, t.outcome ?? state, t.outcome === 'failed'))
    this.dropAnswered(t.chat_id, turnId)
    // PR 5, ask B: the turn's end task, in this same synchronous step (one implicit SQLite transaction), so no path can
    // store a final turn without it. `ensure`: a second final write can't move or replace it.
    // A deferral is not the turn's end (#168 r1 item 5): when this turn's own `deferred` (turns.deferred_json) left the
    // chat `waiting` (its checkpoint, 4.5), the end task waits for the resume turn, which inherits `on_end_json`.
    // A deferred turn that never reached `waiting` (stopped, crashed or damaged before its checkpoint) ends as any turn.
    // Parked only while the chat still waits on this turn's own question; a resume that took the question over
    // cleared `on_end_json` here, and a path that abandons the wait fires the parked end itself (`fireParked`).
    const cs = this.chatState(t.chat_id)
    const deferredEnd = t.deferred_json !== null && cs?.session === 'waiting' && this.waitingOf(cs)?.turnId === t.turn_id
    if (t.on_end_json !== null && !deferredEnd) {
      const onEnd = JSON.parse(t.on_end_json) as OnEnd
      this.d.scheduler.ensure({ id: onEnd.id, kind: onEnd.kind, dueAtMs: now, payload: endPayload(t, this.apiErrorOf(t), this.failedReadsOf(t), this.askedActionsOf(t)) })
    }
    // A job's end task parked on a question makes the job wait; a person's turn that hit a limit becomes a job.
    if (t.on_end_json !== null && deferredEnd) this.jobs.parked(JSON.parse(t.on_end_json) as OnEnd)
    if (state === 'ended') this.jobs.promoteIfDue(t)
    // A question's resume turn ended, however its resume came (the answer route, the object's own retry after a
    // pause, the expiry): the chat no longer waits on it, so a job continuation waiting it out runs now (jobs/engine.ts).
    // Not when this resume deferred again (the chat still waits), nor for the job's own resume (its end task, ensured
    // above, is that job's next step already).
    if (t.resume_json !== null && !deferredEnd && t.job_id === null) this.jobs.answered(t.chat_id)
    // The D1 projection (4.8): the rows fixed here, the batch after; the task is its durable retry.
    for (const id of fixDueRows(this.sql, t, shownAt)) {
      this.d.scheduler.schedule({ id: `${FLUSH_TURN_PREFIX}${id}`, kind: 'flush-turn', dueAtMs: now + FLUSH_RETRY_MS })
      void this.flushTurn(id)
    }
    this.onFinal?.(this.turn(turnId)!)
    for (const h of this.finalHooks) h(this.turn(turnId)!)
  }

  /** Hooks run in `storeFinal`'s synchronous step, after `onFinal` (asks.ts schedules its turn-end task). */
  protected readonly finalHooks: ((t: TurnRow) => void)[] = []
  /** Hooks run in the admission's synchronous step, for a person's own new message only (never a retried send). */
  protected readonly personMessageHooks: ((chatId: string) => void)[] = []
  /** Hooks run in the synchronous step of the owner's session reset (route 49). */
  protected readonly sessionResetHooks: ((chatId: string) => void)[] = []
  /** What a start says, after its own lines, of the changes a Stop called off (asks.ts `owedLine`; index.ts wires it). */
  owedLine: (t: TurnRow, context: string) => Promise<string> = async () => ''

  /**
   * Writes the turn's fixed rows to D1 (idempotent: the same ids and positions every time). True once they're in; a
   * failure stays for the `flush-turn` task, which retries with the scheduler's backoff.
   */
  async flushTurn(turnId: string): Promise<boolean> {
    // The whole flush under one error path: a stored row that won't read fails like a batch that won't land (the task
    // retries it, then quarantines it), never an unhandled rejection of the immediate flush.
    try {
      const p = storedProjection(this.sql, turnId)
      if (!p) return true
      if (this.turn(turnId)?.d1_flushed === 1) return true
      await writeProjection(this.d.db, p)
      this.sql.exec('UPDATE turns SET d1_flushed = 1 WHERE turn_id = ?', turnId)
      this.d.scheduler.cancel(`${FLUSH_TURN_PREFIX}${turnId}`)
      // The chat's last activity moved with the rows (its place in the list, and the not-read dot when it ended after the
      // owner last opened it): the run's end told the tabs before these rows may have landed, so they read it again now.
      const owner = this.turn(turnId)?.owner_id
      if (owner !== undefined) this.changed(['chat'], owner)
      return true
    } catch (err) {
      console.error({ event: 'flush_turn_failed', turnId, error: safeError(err) })
      return false
    }
  }

  /** With the switch on, a start notes what became of its chat's last `prepare` for the turn's record (`TurnTiming.prestart`). */
  protected notePrestart(t: TurnRow): void {
    const note = this.prestartNotes.take(t.chat_id, this.d.now())
    if (this.prestartOn) this.timings.prestart(t.turn_id, note)
  }

  /** The record of a turn the server ended itself (`by`), without the runner's half; none otherwise. */
  private endedBy(t: TurnRow, by: WorkerEnd | undefined): TurnTiming | undefined {
    return by === undefined ? undefined : this.timings.take(t.turn_id, t.claimed_at_ms, t.started_at_ms, this.d.now(), undefined, by)
  }

  /** Testing seam (and PR 5's join point): called once per turn, inside `storeFinal`'s synchronous step. */
  onFinal?: (t: TurnRow) => void

  /**
   * The fence (4.6): `gen++`, the outcome fixed now (terminal once), `model|mcp|files|audit` closed, the runner asked to
   * stop; its session's end and its unsaved files (`GRACE_EVENTS`) are still ingested for a 60 s grace, then it's `ended`. A turn
   * that never reached a runner just ends. `by`: as `failUnstarted`'s.
   */
  fence(t: TurnRow, end: TurnOutcome | { cancel: CancelWhy }, by?: WorkerEnd): void {
    if (t.state === 'queued' || (t.state === 'starting' && t.placed === 0) || (t.state === 'starting' && t.pool_queued === 1)) {
      if ('cancel' in end) return this.cancelUnstarted(t, end.cancel)
      return this.failUnstarted(t, end, by)
    }
    if (t.state === 'ended' || t.state === 'cancelled') return
    // Its placement is still out: the attempt's token goes, so a runner that took it can do nothing, and it's told to stop.
    if (t.state === 'starting' && 'cancel' in end && this.outwaits(t, end.cancel)) {
      this.requeue(t, false, false)
      this.stopOnRunner(t)
      return
    }
    if (t.fenced === 1) {
      // Fenced already (the gate's `turn_budget`, say): a later pause, removal or delete still says so, so the turn's
      // end never reads as a clean limit (M1-B: a job never starts from it). The outcome stays the first fence's.
      if ('cancel' in end) this.sql.exec('UPDATE turns SET cancel_why = COALESCE(cancel_why, ?) WHERE turn_id = ?', end.cancel, t.turn_id)
      return
    }
    const now = this.d.now()
    // A held turn is `ending` with no outcome and no `turn.finished` yet: the fence shows its own, so its `ending` begins now.
    const terminalAlready = t.state === 'ending' && t.outcome !== null
    if (!terminalAlready) {
      if ('cancel' in end) this.emit(t.run_id, t.turn_id, { type: 'turn.cancelled', turnId: t.turn_id, why: end.cancel })
      else this.emit(t.run_id, t.turn_id, finishedEvent(t, end, this.endedBy(t, by)))
    }
    this.sql.exec(
      `UPDATE turns SET state = 'ending', gen = gen + 1, fenced = 1, grace_until_ms = ?, ending_since_ms = CASE WHEN outcome IS NULL THEN ? ELSE ending_since_ms END, held_json = NULL,
        outcome = COALESCE(outcome, ?), failure = COALESCE(failure, ?), cancel_why = COALESCE(cancel_why, ?) WHERE turn_id = ?`,
      now + GRACE_MS, now, 'cancel' in end ? 'cancelled' : end.outcome, 'reason' in end ? end.reason : null,
      'cancel' in end ? end.cancel : null, t.turn_id)
    this.d.tokens.closeRoutes(t.turn_id, FIRST_ROUTES, 'fenced')
    this.gate.stopWaiters(t.turn_id)
    this.watchTask(t.turn_id, now + GRACE_MS)
    this.stopOnRunner(t)
  }
  /**
   * A `now` message takes the place of the run's turn that isn't live yet: still starting, or the person's own (their
   * message, or a fix they started) put back in the queue after a start (for the budget, a drain, a lost placement). Left
   * alone it would be answered in full, before that message or after it. The run is held meanwhile, so the caller's
   * `advance` claims the message. Never an answer's resume, an action's result or a check-back: the message doesn't take
   * their place, and ending one would lose what it tells the agent. A job's step put back stays too: it's how the job
   * carries on after the message.
   */
  protected endReplaced(runId: string) {
    const unstarted = this.sql.exec<TurnRow>(
      "SELECT * FROM turns WHERE run_id = ? AND (state = 'starting' AND source IN ('person', 'fix', 'job') OR state = 'queued' AND source IN ('person', 'fix') AND claimed_at_ms IS NOT NULL)", runId).toArray()
    this.holding.add(runId)
    try {
      for (const u of unstarted) {
        // A job's starting turn carries the job on too (Q4 = B).
        if (u.job_id !== null) this.sql.exec("UPDATE turns SET cut_cause = COALESCE(cut_cause, 'message') WHERE turn_id = ?", u.turn_id)
        this.fence(this.turn(u.turn_id)!, { outcome: 'interrupted' })
      }
    } finally {
      this.holding.delete(runId)
    }
  }
  private stopOnRunner(t: TurnRow) {
    if (t.runner !== null) void this.d.ports.pool.stop(t.runner, t.turn_id).catch(err => console.error({ event: 'turn_stop_failed', error: safeError(err) }))
  }

  /**
   * The turn's hold goes back through its ledger queue (gate.ts: settle once every call closed and every close was
   * answered; retried until answered). `again`: a reservation that may have landed after an earlier return; send it
   * once more.
   */
  protected queueSettle(turnId: string, again: boolean) {
    if (again) this.gate.settleAgain(turnId)
    else this.gate.maybeSettle(turnId)
  }

  /**
   * The start hold (section 9): the ledger's answer, or null when the start ends with it. `reserved = 1` before the
   * await, so a fence during it gives the hold back; one that lands after a fence is given back again once the turn has
   * ended (a turn back in the queue keeps it: the next attempt's reserve finds the same one). A ledger that throws is
   * logged and leaves the turn `starting`: the watchdog requeues it, and the retry's reserve answers the same one.
   */
  protected async askHold(t: TurnRow, gen: number, facts: Read<TurnFacts> | null): Promise<ReserveAnswer | null> {
    const turnId = t.turn_id
    this.sql.exec('UPDATE turns SET reserved = MAX(reserved, 1) WHERE turn_id = ?', turnId)
    let r: ReserveAnswer
    try {
      await this.beforeStep?.('reserve', turnId)
      // The brand's zone as the start's own facts read it, so the ledger needn't read it again; unread, the ledger does.
      const zone = facts === null ? null : await facts()
      const reserve = {
        turnId, runId: t.run_id, chatId: t.chat_id, memberId: t.owner_id, model: t.model, nowMs: this.d.now(),
        ...(zone?.ok === true ? { timeZone: zone.value.timeZone } : {}), ...(t.job_id === null ? {} : { jobId: t.job_id }),
      }
      const since = this.d.now()
      r = await withSpan('usage.reserve', { 'inhouse.turn_id': turnId }, async span => {
        const a = await this.d.ports.usage.reserve(reserve)
        if ('refused' in a) markOutcome(span, a.refused, false)
        else span.setAttribute('inhouse.reserved_micro', a.reservedMicro)
        return a
      })
      this.timings.step(turnId, 'reserve', this.d.now() - since)
    } catch (err) {
      console.error({ event: 'turn_reserve_failed', turnId, error: safeError(err) })
      return null
    }
    if (this.current(turnId, gen, 'starting')) return r
    const now = this.turn(turnId)
    if (now && (now.state === 'ended' || now.state === 'cancelled')) this.queueSettle(turnId, true)
    else if (now && now.state === 'ending') this.sql.exec('UPDATE turns SET settled = 0 WHERE turn_id = ?', turnId)
    return null
  }

  protected waitingOf(cs: ChatStateRow): Waiting | null {
    return cs.waiting_json === null ? null : JSON.parse(cs.waiting_json) as Waiting
  }

  /**
   * A path that abandons a chat's wait without a resume (a resume into a deleted chat, route 49's reset, damage) ends
   * the parked turn's end task here, `cancelled` with `failure` (A8: exactly once; the caller clears `waiting_json` in
   * the same synchronous step). A parked turn not yet final (still `ending`) is made unparkable in this same step: its
   * `deferred_json` cleared and the reason kept in `abandoned`, so a late `released` checkpoint can't make the chat wait
   * again and its own `storeFinal` fires its end once, `cancelled` with this reason (never its `done`: the question
   * was closed, so its result is never delivered).
   */
  protected fireParked(cs: ChatStateRow, failure: string) {
    const w = cs.session === 'waiting' ? this.waitingOf(cs) : null
    if (!w) return
    const t = this.turn(w.turnId)
    if (!t) return
    if (t.state !== 'ended' && t.state !== 'cancelled') {
      this.sql.exec('UPDATE turns SET deferred_json = NULL, abandoned = ? WHERE turn_id = ?', failure, t.turn_id)
      return
    }
    if (t.on_end_json === null) return
    const onEnd = JSON.parse(t.on_end_json) as OnEnd
    const payload: TurnEndPayload = { turnId: t.turn_id, runId: t.run_id, chatId: t.chat_id, outcome: 'cancelled', failure, structuredOutput: null }
    this.d.scheduler.ensure({ id: onEnd.id, kind: onEnd.kind, dueAtMs: this.d.now(), payload })
    this.sql.exec('UPDATE turns SET on_end_json = NULL WHERE turn_id = ?', t.turn_id)
  }

  /**
   * Marks the interrupt asked and sends it. A failed send clears the mark, so the next click asks again (L4). A live turn
   * always has its runner named (the pool writes it before it awaits the admission); with none, nothing is sent and
   * the mark stays: the outcome reads `interrupted` when the runner's answer comes.
   */
  protected askInterrupt(t: TurnRow) {
    this.sql.exec('UPDATE turns SET interrupt_asked = 1 WHERE turn_id = ?', t.turn_id)
    this.gate.stopWaiters(t.turn_id)
    const runner = t.runner
    if (runner === null) return
    const gen = t.gen
    void this.d.ports.pool.interrupt(runner, t.turn_id).catch(err => {
      console.error({ event: 'turn_interrupt_failed', error: safeError(err) })
      this.sql.exec("UPDATE turns SET interrupt_asked = 0 WHERE turn_id = ? AND gen = ? AND state = 'live' AND outcome IS NULL", t.turn_id, gen)
    })
  }

  /**
   * Gives up a chat's wait: the parked end fired (`fireParked`), the session settled and any turn the wait held back
   * advanced, in one synchronous step. `keep` (its long job ended): the session goes on; else it starts fresh.
   */
  protected abandonWait(cs: ChatStateRow, failure: string, keep = false) {
    this.fireParked(cs, failure)
    if (keep) leaveCallOut(this.sql, cs.chat_id, this.waitingOf(cs)!.toolUseId)
    else this.freshSession(cs.chat_id)
    const run = this.liveRun(cs.chat_id)
    if (run !== null) this.advance(run)
  }

  /**
   * The answered question's turn whose answer the chat's session has yet to take in, or null: the session still ends in the
   * call that asked, and whatever resumes it runs that call again with the stored answer first, be it that turn, a job's
   * next step or a message after a crash. Read from the turns: the one that last moved the session (`held_prompt`; each
   * began further in than the one before) is the one that asked. An interrupted call is saved with a result of its own.
   */
  protected answeredCall(chatId: string): TurnRow | null {
    const cs = this.chatState(chatId)
    if (cs?.session !== 'resumable') return null
    const last = this.sql.exec<{ turn_id: string; asked: number }>(
      `SELECT turn_id, deferred_json IS NOT NULL AS asked FROM turns WHERE chat_id = ? AND session_id = ? AND held_prompt = 1
        ORDER BY COALESCE(json_extract(start_json, '$.expect.mainEntries'), 0) DESC LIMIT 1`, chatId, cs.session_id).toArray()[0]
    return last?.asked === 1 ? this.byKey(chatId, resumeKeyOf(questionIdOf(last.turn_id))) : null
  }

  /**
   * The session starts fresh once the task of its answered call was ended (`answerOff`: Stop, an interrupt, its job's Cancel
   * or a pause that ended the job; never a `now` message), in the step that ends the turn (`ending`) or the job, before
   * `advance` claims the next message. Not while another turn runs on the session or waits to take the answer in, nor while a
   * long job lives in the chat: it would carry on in a session it never saw, so its next step runs the call again and is told
   * the answer is off (`answerStands`). Nor once a turn from this checkpoint got past the call and then crashed: a checkpoint
   * comes only at a turn's end, and the store holds what it did.
   */
  private dropAnswered(chatId: string, ending: string | null) {
    const answer = this.answeredCall(chatId)
    if (answer === null || !answerOff(this.sql, answer) || this.jobs.liveJobOf(chatId) !== null || this.gotPast(chatId)) return
    const asked = parkedTurnIdOf((JSON.parse(answer.resume_json!) as Resume).questionId)
    const others = this.count(`chat_id = ? AND turn_id NOT IN (?, ?) AND (state IN ${ACTIVE} OR (state = 'queued' AND resume_json IS NOT NULL))`,
      chatId, ending ?? '', asked)
    if (others > 0) return
    // The asking turn may not have let go yet: the checkpoint its `released` brings must not put that session back.
    this.sql.exec("UPDATE turns SET abandoned = 'answer_stopped' WHERE turn_id = ? AND state NOT IN ('ended', 'cancelled')", asked)
    this.freshSession(chatId)
  }

  /**
   * A turn begun from the chat's checkpoint, other than `but`, did something after the call it ends in: the call run again
   * adds no part or step of its own.
   */
  protected gotPast(chatId: string, but = ''): boolean {
    return this.sql.exec(`SELECT 1 FROM turns t JOIN chat_state c ON c.chat_id = t.chat_id AND c.session_id = t.session_id
      WHERE t.chat_id = ? AND t.query_ran = 1 AND t.parts_n + t.steps_n > 0
        AND json_extract(t.start_json, '$.expect.mainEntries') = c.checkpoint_main_entries AND t.turn_id != ? LIMIT 1`, chatId, but).toArray().length > 0
  }

  /**
   * A person ended these turns' task once a turn had worked on past the answered call and crashed. That doesn't end the
   * answer's task, but the call was theirs to run, should the store have lost the work, so the Stop holds for it: written on
   * the answer now, since work done after the Stop doesn't count (core-ingest.ts `stoppedPast`). Not for a turn that only
   * waited, nor for one over before the answer came: the call was never theirs.
   */
  protected holdCall(chatId: string, stopped: readonly string[]): void {
    const answer = this.answeredCall(chatId)
    if (answer === null || (answer.state !== 'ended' && answer.state !== 'cancelled') || !this.gotPast(chatId)) return
    const theirs = stopped.some(id => this.sql.exec(`SELECT 1 FROM turns t JOIN chat_state c ON c.chat_id = t.chat_id
      WHERE t.turn_id = ? AND t.person_stop = 1 AND t.claimed_at_ms IS NOT NULL AND (t.state NOT IN ('ended', 'cancelled')
        OR t.rowid > (SELECT rowid FROM turns WHERE turn_id = ?)
        OR (t.session_id = c.session_id AND json_extract(t.start_json, '$.expect.mainEntries') = c.checkpoint_main_entries))`, id, answer.turn_id).toArray().length > 0)
    if (theirs) this.sql.exec('UPDATE turns SET stopped_past = 1 WHERE turn_id = ?', answer.turn_id)
  }

  protected freshSession(chatId: string) {
    this.sql.exec(`UPDATE chat_state SET session = 'none', session_id = NULL, checkpoint_main_entries = NULL,
      checkpoint_last_uuid = NULL, checkpoint_last_uuid_index = NULL, waiting_json = NULL, dropped_calls = NULL WHERE chat_id = ?`, chatId)
  }
}
