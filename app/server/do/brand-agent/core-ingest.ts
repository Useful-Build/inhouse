// AgentCore, part 3 of 4: endings, the runs reads, the model gate and ingest.
import { HelperIdSchema, type TurnFailure } from '../../../shared/contract/runs.ts'
import type { LiveAck, LiveBatch, LiveWireFrame, PushAck, RunEvent, RunEventBody, RunTiming } from '../../../shared/protocol/index.ts'
import type { LiveFrame, TurnFile } from '../../../shared/contract/runs.ts'
import type { TokenRefusal } from './tokens.ts'
import { LiveOrder } from './live-order.ts'
import type { ChosenFile } from '../../files-io/store.ts'
import type { ChatFile, DeferredQuestion, FileLedgerPort, ImagesChosen } from './ports.ts'
import type { TaskResult } from './scheduler.ts'
import { HELPER_TOOLS, helperReason, helperSummary, mapSdkMessage, mapTaskMessage, mapToolResults, outcomeOf, toolOutcome } from './map-events.ts'
import type { ToolResult, TurnOutcome } from './map-events.ts'
import { keepToolIo, keepsToolIo, toolInputs } from './tool-io.ts'
import { activeRuns, chatSteps, failedTools, runsHealth, traceOf } from './runs-read.ts'
import type { RunScope, RunsHealth } from './ports.ts'
import type { ActiveRun } from '../../../shared/contract/runs.ts'
import { CallImagesSchema, type CallImages } from '../../../shared/contract/images.ts'
import type { StepsSummary, Trace } from '../../../shared/contract/trace.ts'
import type { AdmitAnswer, LeaseAnswer, ModelCallEnd, ModelCallUsage, ModelCallWorst } from './ports.ts'
import { safeError } from '../../safe-error.ts'
import { recoverable, rerunsAfterStop } from './jobs/rules.ts'
import { turnCalledWrite } from './invocations.ts'
import { answerOff } from './called-off.ts'
import { FIRST_ROUTES, LAST_ROUTES, parkedTurnIdOf, questionIdOf, resumeKeyOf, finishedEvent, RELEASE_WAIT_MS, STARTING_DEADLINE_MS, TURN_MAX_MS, EFFECT_RETRY_MS, SERVER_EFFECT_SEQ_FROM, turnAttrs, leaveCallOut } from './core-shared.ts'
import { markOutcome, withSpan } from '../../trace/span.ts'
import type { Resume, TurnRow, Waiting } from './core-shared.ts'
import type { StartWithoutToken } from './run-start.ts'
import { AgentCoreStart } from './core-start.ts'
import { ASK_READ_LABEL, GENERIC_LABEL } from '../../../shared/step-words.ts'
import { isServerTurnSource } from '../../../shared/server-turn-text.ts'
import { cleanTitle } from '../../../shared/chat-title.ts'
import { setShortTitle } from '../../db/chats.ts'

declare const __INHOUSE_EVAL_BUILD__: boolean

const GRACE_EVENTS: ReadonlySet<RunEvent['type']> = new Set(['checkpoint', 'mirror_error', 'released', 'file_refused', 'file_refused_more'])

/** A saved file as the open tabs are told of it: what the history will name, less a preview that is still to come. */
const turnFile = (turnId: string, f: ChatFile): TurnFile => ({
  turnId, fileId: f.id, name: f.name, bytes: f.bytes, contentType: f.contentType, ...(f.parts === undefined ? {} : { parts: f.parts }),
  ...(f.image === undefined ? {} : { image: f.image }), ...(f.pixels === undefined ? {} : { pixels: f.pixels }), ...(f.pick === undefined ? {} : { pick: f.pick }),
})

export class AgentCoreIngest extends AgentCoreStart {
  /** The live frames waiting on the stored lane (live-order.ts). */
  private readonly liveOrder = new LiveOrder()

  addFinalHook(h: (t: TurnRow) => void): void { this.finalHooks.push(h) }
  addPersonMessageHook(h: (chatId: string) => void): void { this.personMessageHooks.push(h) }
  addSessionResetHook(h: (chatId: string) => void): void { this.sessionResetHooks.push(h) }

  // Held live frames belong to their attempt: they go on every final path (ended, cancelled or failed before it
  // started) and when a new attempt starts (a requeue, a placement retry), so a later attempt's stored seqs never
  // release an earlier attempt's words.
  protected override storeFinal(turnId: string, state: 'ended' | 'cancelled', o: { outcome: string | null; failure: string | null; why: string | null }, now: number): void {
    super.storeFinal(turnId, state, o, now)
    this.liveOrder.end(turnId)
  }

  protected override requeue(t: TurnRow, counts: boolean, advanceNow = true): void {
    this.liveOrder.end(t.turn_id)
    super.requeue(t, counts, advanceNow)
  }

  override async retryPlacement(turnId: string): Promise<void> {
    const t = this.turn(turnId)
    if (t?.state === 'starting' && t.pool_queued === 1) {
      this.liveOrder.end(turnId)
      // This attempt may wait out a whole container start, and so do the turns queued behind it. The watchdog runs beside
      // the retry, so each has a whole deadline from here: one set at the claim could end mid-start. Never past a turn's
      // longest life, so one that keeps being queued again still ends.
      this.sql.exec("UPDATE turns SET starting_deadline_ms = MIN(?, COALESCE(claimed_at_ms, created_at_ms) + ?) WHERE state = 'starting' AND pool_queued = 1", this.d.now() + STARTING_DEADLINE_MS, TURN_MAX_MS)
    }
    return super.retryPlacement(turnId)
  }

  /**
   * `ended` (4.6), one synchronous step: the session rule for a turn that ended without a checkpoint, every route
   * closed, the runner's slot freed, the watchdog cancelled, the hold's return queued, the run's next turn or end.
   */
  protected endTurn(t: TurnRow, noCheckpointMeansDamage: boolean) {
    const now = this.d.now()
    if (noCheckpointMeansDamage && t.query_ran === 1 && t.saw_checkpoint === 0 && t.mirror_error === 0) {
      // N4, the spike's variant A: a turn killed after its checkpoint-to-be keeps the chat `resumable` at the checkpoint
      // it started from (the store as it is; the chat's next turn resumes with the same `expect`). Every route of the
      // attempt closes first, in this same step; anything else is `damaged`.
      this.d.tokens.closeRoutes(t.turn_id, [...FIRST_ROUTES, ...LAST_ROUTES], 'ended')
      if (this.recovers(t)) {
        this.sql.exec('UPDATE turns SET recovered = 1 WHERE turn_id = ?', t.turn_id)
        // One a person had stopped may have worked on past the answered call only as it let go.
        if (t.person_stop === 1) this.holdCall(t.chat_id, [t.turn_id])
      }
      // A person ended this turn before it took an answer in: the checkpoint it began from is as good as after a crash.
      // `storeFinal` drops the session, or keeps it for the long job that lives in the chat.
      else if (t.person_stop !== 1 || t.parts_n + t.steps_n > 0 || !this.answerCalledOff(t.chat_id)) this.damage(t)
    }
    if (t.outcome === null) {
      // A held platform stop not placed again ends with its own outcome, a try-again. Otherwise the runner released
      // without a terminal event: a protocol break, never a silent success.
      const reason: TurnFailure = t.held_json !== null ? 'session_crashed' : 'protocol'
      // The held end's own record (its runner half, an exit's details among it): the end shown now is that end.
      const held = t.held_json === null ? undefined : (JSON.parse(t.held_json) as { timing?: RunTiming }).timing
      const timing = held === undefined ? undefined : this.timings.take(t.turn_id, t.claimed_at_ms, t.started_at_ms, now, held)
      this.emit(t.run_id, t.turn_id, { type: 'turn.finished', turnId: t.turn_id, outcome: 'failed', reason, ...(timing === undefined ? {} : { timing }) })
      this.sql.exec("UPDATE turns SET outcome = 'failed', failure = ? WHERE turn_id = ?", reason, t.turn_id)
    }
    this.storeFinal(t.turn_id, 'ended', { outcome: null, failure: null, why: null }, now)
    this.logAuditGap(t.turn_id)
    this.timings.drop(t.turn_id)
    this.d.tokens.closeRoutes(t.turn_id, [...FIRST_ROUTES, ...LAST_ROUTES], 'ended')
    this.d.tokens.prune(now)
    if (t.runner !== null) this.d.ports.pool.turnEnded(t.runner, t.turn_id)
    this.d.scheduler.cancel(`turn-watch:${t.turn_id}`)
    this.gate.stopWaiters(t.turn_id)
    if (t.reserved > 0) this.queueSettle(t.turn_id, false)
    this.sql.exec('UPDATE chat_state SET last_at_ms = MAX(last_at_ms, ?) WHERE chat_id = ?', now, t.chat_id)
    this.advance(t.run_id)
  }

  /**
   * Logs the audit entries the runner took (its `audit` events) that no `tool_calls` row was written for: with entries
   * sent in the background, a root that dies loses its queue. Counts only, from the object's own rows.
   */
  private logAuditGap(turnId: string): void {
    const { taken, missing } = this.sql.exec<{ taken: number; missing: number }>(
      `SELECT COUNT(*) AS taken, COALESCE(SUM(NOT EXISTS (
          SELECT 1 FROM turns u, json_each(u.audit_stored_json) s WHERE u.turn_id = e.turn_id
            AND json_extract(s.value, '$[0]') = json_extract(e.json, '$.hook') AND json_extract(s.value, '$[1]') IS json_extract(e.json, '$.id'))), 0) AS missing
        FROM turn_trace e WHERE e.turn_id = ? AND json_extract(e.json, '$.audit') IS NOT NULL`, turnId).one()
    if (missing > 0) console.error({ event: 'audit_records_missing', turnId, taken, missing })
  }

  /** N4's recover rule's facts, read now (jobs/rules.ts `recoverable`). */
  private recovers(t: TurnRow): boolean {
    const cs = this.chatState(t.chat_id)
    const start = t.start_json === null ? null : JSON.parse(t.start_json) as { expect?: { mainEntries: number } | null }
    const open = this.sql.exec<{ routes_open: string }>('SELECT routes_open FROM run_tokens WHERE turn_id = ? AND revoked_at_ms IS NULL', t.turn_id).toArray()
    return recoverable(t, {
      expect: start?.expect ?? null, session: cs?.session ?? null, sessionId: cs?.session_id ?? null,
      checkpointMainEntries: cs?.checkpoint_main_entries ?? null, tokensClosed: open.every(r => r.routes_open === ',,'),
    })
  }

  private damage(t: TurnRow) {
    const cs = this.chatState(t.chat_id)
    if (cs) this.fireParked(cs, 'session_damaged')
    this.sql.exec("UPDATE chat_state SET session = 'damaged', waiting_json = NULL, damaged_at_ms = ? WHERE chat_id = ?", this.d.now(), t.chat_id)
    this.emit(t.run_id, null, { type: 'notice', code: 'session_damaged' })
  }

  /** The session still ends in an answered call, and the task of that answer was ended. */
  private answerCalledOff(chatId: string): boolean {
    const answer = this.answeredCall(chatId)
    return answer !== null && answerOff(this.sql, answer)
  }

  /**
   * Whether the answer of this turn's chat to `questionId` may still act: the person hasn't stopped the calling turn, nor
   * ended the answer's task since they answered (`answerOff`): they may answer a card that outlived an earlier Stop. Asked
   * by each tool a question comes from, as its call runs again with the answer: whichever turn runs it (a long job's next
   * step on a session kept for the job, a message already running), an interrupt leaves the turn's tools reachable, and a
   * call already past its token check goes on after a Stop.
   */
  answerStands(turnId: string, questionId: string): boolean {
    const t = this.turn(turnId)
    if (t === null || t.person_stop === 1) return false
    const answer = this.byKey(t.chat_id, resumeKeyOf(questionId))
    return answer !== null && !answerOff(this.sql, answer) && !this.stoppedPast(answer)
  }

  /**
   * A Stop was held for the answered call (`holdCall`), though it didn't end the answer's task. Not for the answer of a long
   * job's task: the job goes on whatever the person stopped beside it.
   */
  private stoppedPast(answer: TurnRow): boolean {
    return answer.stopped_past === 1 && answer.job_id === null && !this.jobs.holdsLiveJob(answer)
  }

  /** The `call-lease:<turnId>` task: leases, confirm deadlines, 5-minute waits, the ledger queue (gate.ts). */
  leaseTask(turnId: string): Promise<TaskResult> {
    return this.gate.leaseTask(turnId)
  }

  // ---------- reads (routes 32, 33; the runs signal; runs-read.ts) ----------

  activeRuns(scope: RunScope): ActiveRun[] { return activeRuns(this.sql, scope) }
  failedTools(turnId: string): string[] { return failedTools(this.sql, turnId) }
  readTrace(id: string, scope: RunScope, asked: readonly number[] = []): Trace | null { return traceOf(this.sql, id, scope, this.d.now(), this.d.evalTrace ?? __INHOUSE_EVAL_BUILD__, this.d.knownSecrets, asked) }
  /** Route 24's steps summaries (`chatSteps`), beside its runs. */
  chatSteps(chatId: string, scope: RunScope, before: number | null, rows: number): Record<string, StepsSummary> {
    return chatSteps(this.sql, chatId, scope, before, rows, this.d.now())
  }
  runsHealth(quarantined: number): RunsHealth { return runsHealth(this.sql, this.d.now(), quarantined) }

  // ---------- the model gate (8.2; the egress's calls) ----------

  /** The gate's admission in a span: how long the call waited and the gate's answer (a refusal is our code). */
  admitModelCall(turnId: string, callId: string, worst: ModelCallWorst): Promise<AdmitAnswer> {
    const t = this.turn(turnId)
    return withSpan('model.gate', { ...(t ? turnAttrs(t) : { 'inhouse.turn_id': turnId }), 'inhouse.call_id': callId, 'inhouse.worst_micro': worst.micro }, async span => {
      const started = this.d.now()
      const a = await this.gate.admit(turnId, callId, worst)
      span.setAttribute('inhouse.wait_ms', Math.max(0, this.d.now() - started))
      // A refusal or `busy` is the gate doing its job (a cap, a budget, a closed turn), not an error.
      markOutcome(span, 'granted' in a ? 'granted' : 'busy' in a ? 'busy' : a.refused, false)
      return a
    })
  }
  giveUpModelCall(turnId: string, callId: string): boolean {
    return this.gate.giveUp(turnId, callId)
  }
  modelRoom(turnId: string, worstMicro: number): Promise<number | null> {
    return this.gate.room(turnId, worstMicro)
  }
  renewModelCall(turnId: string, callId: string, usage: ModelCallUsage): LeaseAnswer {
    return this.gate.renew(turnId, callId, usage)
  }
  /** The egress's renew: the lease renewed now, answered once the call's money is held (a ride's extend answered, gate.ts). */
  renewModelCallHeld(turnId: string, callId: string, usage: ModelCallUsage): Promise<LeaseAnswer> {
    return this.gate.renewHeld(turnId, callId, usage)
  }
  releaseModelCall(turnId: string, callId: string, end: ModelCallEnd): LeaseAnswer {
    if (end.timing !== undefined) this.timings.call(turnId, end.timing)
    const a = this.gate.release(turnId, callId, end)
    if ('ok' in a && end.clamped === true) this.capShortNotice(turnId)
    return a
  }

  /** Tells a running turn's person once that the cap clamped a step's `max_tokens`, so its answer may be cut short. */
  private capShortNotice(turnId: string): void {
    const t = this.turn(turnId)
    if (t === null || t.fenced !== 0 || t.state !== 'live') return
    const told = this.sql.exec('SELECT 1 FROM events WHERE turn_id = ? AND json = ? LIMIT 1', turnId, JSON.stringify({ type: 'notice', code: 'cap_short' })).toArray().length > 0
    if (!told) this.emit(t.run_id, t.turn_id, { type: 'notice', code: 'cap_short' })
  }

  // ---------- ingest (4.5, 4.2.6, 4.2.7) ----------

  ingest(turnId: string, events: RunEvent[]): PushAck | { gone: true } {
    let t = this.turn(turnId)
    if (!t || t.state === 'ended' || t.state === 'cancelled') return { gone: true }
    const lastSeq = events.length === 0 ? t.runner_last_seq : events[events.length - 1].seq
    // An attempt that went back to the queue: nothing of it is kept; the runner stops it.
    if (t.state === 'queued') return { ackSeq: Math.max(0, lastSeq), stop: true }
    if (t.state === 'starting') {
      if (t.placed === 0) return { ackSeq: Math.max(0, lastSeq), stop: true }
      // Admitted: the runner pushes before (or instead of) the placement's answer (obligation 6).
      this.goLive(t, null)
      t = this.turn(turnId)!
    }
    const now = this.d.now()
    for (const ev of events) {
      if (ev.seq <= t.runner_last_seq) continue
      if (ev.seq !== t.runner_last_seq + 1) {
        if (t.fenced === 0) this.fence(t, { outcome: 'failed', reason: 'protocol' })
        return { ackSeq: Math.max(0, this.turn(turnId)!.runner_last_seq), stop: true }
      }
      this.sql.exec('UPDATE turns SET runner_last_seq = ?, last_push_ms = ?, watch_json = NULL WHERE turn_id = ?', ev.seq, now, turnId)
      t = this.turn(turnId)!
      const ended = this.ingestOne(t, ev, now)
      if (ev.type === 'file_saved' || ev.type === 'file_preview') void this.drainEffects(turnId)
      if (ended) {
        this.liveOrder.end(turnId)
        return { ackSeq: ev.seq, stop: false }
      }
      const released = this.liveOrder.stored(turnId, ev.seq)
      if (released.length > 0) this.sendLive(t, released)
      t = this.turn(turnId)!
    }
    return { ackSeq: Math.max(0, t.runner_last_seq), stop: t.fenced === 1 }
  }

  // ---------- the live lane (`SPEED_VERSION`, live-order.ts) ----------

  /**
   * `POST /events/live`: the run token checked as every egress call is (route `events`), then the batch sent to the
   * owner's sockets in the stored events' order. Never stored. `followed` false: no socket follows the run live and no
   * frame waits, so the runner pauses its live sends.
   */
  liveFrames(tokenHash: string, batch: LiveBatch): LiveAck | { refused: TokenRefusal | 'scope' } {
    const grant = this.d.tokens.check(tokenHash, 'events', this.d.now())
    if ('refused' in grant) return grant
    if (grant.turnId !== batch.turnId) return { refused: 'scope' }
    const t = this.turn(batch.turnId)
    // A placed turn not yet live (its first stored events are still on their way, the lanes race): its frames wait on them.
    if (t === null || t.fenced === 1 || !(t.state === 'live' || (t.state === 'starting' && t.placed === 1))) return { followed: false }
    const now = this.liveOrder.offer(t.turn_id, t.runner_last_seq, batch.frames)
    const followed = this.sendLive(t, now)
    return { followed: followed || this.liveOrder.holds(t.turn_id) }
  }

  /** Frames (none: only the question) to the turn's owner's sockets that follow its run; true when one does. */
  private sendLive(t: TurnRow, frames: readonly LiveWireFrame[]): boolean {
    const hub = this.d.live
    if (hub === undefined) return false
    const out: LiveFrame[] = frames.map(f =>
      f.kind === 'text' ? { kind: 'text', turnId: t.turn_id, block: f.block, offset: f.offset, text: f.text } : { kind: 'state', turnId: t.turn_id, state: f.state })
    return hub.live(t.run_id, t.owner_id, out)
  }

  /** One new event; true when it ended the turn. */
  private ingestOne(t: TurnRow, ev: RunEvent, now: number): boolean {
    const progress = () => this.sql.exec('UPDATE turns SET last_progress_ms = ? WHERE turn_id = ?', now, t.turn_id)
    // The run's structured output (C; at most 64 KiB, the protocol's cap) is kept even in a fenced turn's grace: a result
    // the SDK already gave wins over a stop that raced it (R3 #151). Only the value; the outcome stays the fence's.
    if (ev.type === 'finished' && ev.structuredOutput !== undefined) {
      this.sql.exec('UPDATE turns SET structured_output_json = ? WHERE turn_id = ? AND structured_output_json IS NULL', JSON.stringify(ev.structuredOutput), t.turn_id)
    }
    // A fenced turn's grace keeps only what the session state needs (4.2.7), and the files its runner then couldn't save
    // (the fence closed their route), so the chat and the next turn are told of them.
    if (t.fenced === 1 && !GRACE_EVENTS.has(ev.type)) return false
    switch (ev.type) {
      case 'started': progress(); return false
      case 'heartbeat': return false
      case 'sdk': {
        progress()
        this.sql.exec('UPDATE turns SET query_ran = 1 WHERE turn_id = ?', t.turn_id)
        this.mapSdk(t, ev, now)
        return false
      }
      case 'file_saved':
        progress()
        this.sql.exec('INSERT INTO turn_effects (turn_id, seq, kind, json) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING',
          t.turn_id, ev.seq, 'confirm', JSON.stringify({ path: ev.path, sha256: ev.sha256, parts: ev.parts }))
        return false
      case 'file_preview':
        progress()
        this.sql.exec('INSERT INTO turn_effects (turn_id, seq, kind, json) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING',
          t.turn_id, ev.seq, 'preview', JSON.stringify({ path: ev.path, sha256: ev.sha256, pages: ev.pages }))
        return false
      case 'file_refused':
        progress()
        this.emit(t.run_id, t.turn_id, { type: 'file.refused', turnId: t.turn_id, name: ev.path.replace(/^outputs\//, ''), reason: ev.reason })
        return false
      case 'title':
        this.nameChat(t, ev.text)
        return false
      case 'file_refused_more':
        progress()
        // Counted for the next turn's not-saved line (v9, S-04): the runner names the first 50 and counts the rest.
        this.sql.exec('UPDATE turns SET refused_more = refused_more + ? WHERE turn_id = ?', ev.count, t.turn_id)
        return false
      case 'files_restored':
        progress()
        this.emit(t.run_id, t.turn_id, { type: 'files.restored', turnId: t.turn_id, restored: ev.restored, leftOut: ev.leftOut })
        return false
      case 'audit':
        this.trace(t.turn_id, now, { audit: ev.entry.toolName, hook: ev.entry.hook, decision: ev.entry.decision, ...(ev.entry.toolUseId === undefined ? {} : { id: ev.entry.toolUseId }) })
        return false
      case 'deferred':
        progress()
        this.sql.exec('UPDATE turns SET deferred_json = ? WHERE turn_id = ?', JSON.stringify({ toolUseId: ev.toolUseId, toolName: ev.toolName, input: ev.input }), t.turn_id)
        return false
      case 'mirror_error':
        this.sql.exec('UPDATE turns SET mirror_error = 1 WHERE turn_id = ?', t.turn_id)
        this.damage(t)
        return false
      case 'checkpoint':
        this.checkpoint(t, ev)
        return false
      case 'finished':
      case 'failed':
        // The runner's own cost estimate, beside the tally at settle (design 9: logged, never booked).
        if (ev.type === 'finished') this.sql.exec('UPDATE turns SET runner_cost_micro = ? WHERE turn_id = ?', Math.round(ev.costUsd * 1_000_000), t.turn_id)
        this.terminal(t, ev)
        return false
      case 'released': {
        if (ev.checkpoint !== null) this.checkpoint(t, ev.checkpoint)
        const fresh = this.turn(t.turn_id)!
        if (!ev.queryRan && fresh.query_ran === 0) {
          // A held platform stop before the query started: placed once more, only on the turn's first attempt
          // (`requeues` 0: one re-run, though MAX_REQUEUES allows 2) and only when no model call reached the gate (the
          // runner's `queryRan` alone isn't trusted for that). No `turn.finished` was shown for it.
          const noCall = this.sql.exec('SELECT 1 FROM model_calls WHERE turn_id = ? LIMIT 1', fresh.turn_id).toArray().length === 0
          if (this.held(fresh) && fresh.requeues === 0 && noCall) {
            this.requeue(fresh, true)
            return true
          }
          // Nothing ran: the session keeps its last good state (a stop during the file restore, a root timeout).
          this.endTurn(fresh, false)
        } else {
          if (ev.queryRan) this.sql.exec('UPDATE turns SET query_ran = 1 WHERE turn_id = ?', t.turn_id)
          this.endUnlessRerun(this.turn(t.turn_id)!)
        }
        // The chat's session is as the turn left it now (its checkpoint taken, the turn ended).
        this.rollover(this.turn(t.turn_id)!)
        return true
      }
    }
  }

  private mapSdk(t: TurnRow, ev: Extract<RunEvent, { type: 'sdk' }>, now: number) {
    // A job turn's background tasks are its progress.
    if (t.job_id !== null) this.jobs.progress(t, ev.message, ev.truncated)
    this.recordTaskProgress(t, ev.message, ev.truncated, now)
    for (const r of mapToolResults(ev.message, ev.truncated)) this.recordToolOutcome(t, r, now)
    const blocks = mapSdkMessage(ev.message, ev.truncated, !isServerTurnSource(t.source) && t.owner_id !== 'm_system')
    if (blocks.length === 0) return
    let parts = t.parts_n
    let steps = t.steps_n
    const at = { iso: new Date(now).toISOString(), ms: now }
    // Tool content is kept for the exported trace only: with export off, none is.
    const inputs = this.d.traceSink === undefined ? undefined : toolInputs(ev.message)
    for (const b of blocks) {
      if (b.kind === 'text') {
        this.emit(t.run_id, t.turn_id, { type: 'part', turnId: t.turn_id, messageId: `${t.turn_id}.${parts}`, part: { type: 'text', text: b.text, ...(b.linksChecked === true ? { linksChecked: true as const } : {}), ...(b.toolLinks !== undefined ? { toolLinks: b.toolLinks } : {}) }, model: t.picker_id, at })
        parts++
      } else {
        const stepId = `${t.turn_id}.s${steps}`
        const label = b.label === GENERIC_LABEL && this.d.asksToRead?.(b.tool) === true ? ASK_READ_LABEL : b.label
        this.emit(t.run_id, t.turn_id, {
          type: 'step', turnId: t.turn_id, stepId, label, tool: b.tool,
          ...(b.app !== undefined ? { app: b.app } : {}), ...(b.helperId !== undefined ? { helper: b.helperId } : {}),
        })
        // The helper the step started, after the step: the chat's helper rows (its name is the main agent's words).
        if (b.startsHelper !== undefined) this.emit(t.run_id, t.turn_id, { type: 'helper.started', turnId: t.turn_id, ...b.startsHelper })
        // The helper's name and kind are kept with its step, so a reopened task draws its helper rows (runs-read.ts).
        const hasHelper = b.helperId !== undefined && this.hasHelper(t.turn_id, b.helperId)
        const stepsBefore = hasHelper ? this.helperStepCount(t.turn_id, b.helperId!) : 0
        this.trace(t.turn_id, now, {
          step: label, stepId, tool: b.tool, ...(b.toolUseId === undefined ? {} : { id: b.toolUseId }), ...(b.parentToolUseId === undefined ? {} : { parent: b.parentToolUseId }),
          ...(b.startsHelper === undefined ? {} : { helperName: b.startsHelper.name, helperWork: b.startsHelper.work }),
        })
        if (hasHelper) {
          const count = this.helperStepCount(t.turn_id, b.helperId!)
          if (count > stepsBefore) {
            this.trace(t.turn_id, now, { helperProgress: b.helperId!, steps: count })
            this.emit(t.run_id, t.turn_id, { type: 'helper.progress', turnId: t.turn_id, helperId: b.helperId!, steps: count })
          }
        }
        if (b.toolUseId !== undefined && inputs?.has(b.toolUseId) && keepsToolIo(b.tool)) keepToolIo(this.sql, t.turn_id, b.toolUseId, 'args', inputs.get(b.toolUseId), this.d.knownSecrets ?? [])
        steps++
      }
    }
    this.sql.exec('UPDATE turns SET parts_n = ?, steps_n = ? WHERE turn_id = ?', parts, steps, t.turn_id)
  }

  /** Whether the turn recorded a chat helper for `helperId` (its `Agent` step kept `helperName`). */
  private hasHelper(turnId: string, helperId: string): boolean {
    return this.sql.exec(
      "SELECT 1 FROM turn_trace WHERE turn_id = ? AND json_extract(json, '$.step') IS NOT NULL AND json_extract(json, '$.id') = ? AND json_extract(json, '$.helperName') IS NOT NULL LIMIT 1",
      turnId, helperId,
    ).toArray().length > 0
  }

  /** The helper id linked to an SDK background `task_id` via `task_started`, if any. */
  private helperOfTask(turnId: string, taskId: string): string | null {
    const row = this.sql.exec<{ helper_id: string | null }>(
      "SELECT json_extract(json, '$.helperId') AS helper_id FROM turn_trace WHERE turn_id = ? AND json_extract(json, '$.taskStarted') = ? LIMIT 1",
      turnId, taskId,
    ).toArray()[0]
    return row?.helper_id ?? null
  }

  /**
   * Done-so-far step count for a helper from SQLite `turn_trace` (restart-safe, never an estimated total). Takes the max
   * across its recorded tool steps, reported `usage.tool_uses` counts and bare `task_progress` events so signals never
   * double-count.
   */
  private helperStepCount(turnId: string, helperId: string): number {
    const row = this.sql.exec<{ step_rows: number; progress_max: number; progress_bare: number }>(
      `SELECT
        COALESCE(SUM(CASE WHEN json_extract(json, '$.step') IS NOT NULL AND json_extract(json, '$.parent') = ? THEN 1 ELSE 0 END), 0) AS step_rows,
        COALESCE(MAX(CASE WHEN json_extract(json, '$.helperProgress') = ? THEN json_extract(json, '$.steps') END), 0) AS progress_max,
        COALESCE(SUM(CASE WHEN json_extract(json, '$.helperProgress') = ? AND json_extract(json, '$.steps') IS NULL THEN 1 ELSE 0 END), 0) AS progress_bare
      FROM turn_trace WHERE turn_id = ?`,
      helperId, helperId, helperId, turnId,
    ).one()
    return Math.max(row.step_rows, row.progress_max, row.progress_bare)
  }

  /** Records SDK `task_started` / `task_progress` messages for chat helpers in `turn_trace` and emits `helper.progress`. */
  private recordTaskProgress(t: TurnRow, message: Record<string, unknown>, truncated: boolean, now: number): void {
    const task = mapTaskMessage(message, truncated)
    if (task === null) return
    if (task.kind === 'started' && task.helper && task.toolUseId !== undefined) {
      this.trace(t.turn_id, now, { taskStarted: task.taskId, helperId: task.toolUseId })
      return
    }
    if (task.kind !== 'progress') return
    const helperId = task.toolUseId ?? this.helperOfTask(t.turn_id, task.taskId)
    if (helperId === null || !this.hasHelper(t.turn_id, helperId)) return
    const before = this.helperStepCount(t.turn_id, helperId)
    if (task.steps !== undefined && task.steps <= before) return
    this.trace(t.turn_id, now, { helperProgress: helperId, ...(task.steps === undefined ? {} : { steps: task.steps }) })
    const count = this.helperStepCount(t.turn_id, helperId)
    if (count > before) this.emit(t.run_id, t.turn_id, { type: 'helper.progress', turnId: t.turn_id, helperId, steps: count })
  }

  /**
   * Pairs a tool_result's outcome onto its recorded tool_use step; unrecorded steps (e.g. StructuredOutput) match no row.
   * A deferred call's result comes in its resume turn, which never records the call's tool_use again, so that one id
   * pairs onto the parked turn's step (the same chat's, never another's).
   */
  private recordToolOutcome(t: TurnRow, result: ToolResult, now: number): void {
    let turnId = t.turn_id
    if (t.resume_json !== null) {
      const resume = JSON.parse(t.resume_json) as Resume
      const parked = this.turn(parkedTurnIdOf(resume.questionId))
      if (resume.toolUseId === result.toolUseId && parked?.chat_id === t.chat_id) turnId = parked.turn_id
    }
    const row = this.sql.exec<{ tool: string | null; parent: string | null; helper: string | null; step_id: string | null }>(
      "SELECT json_extract(json, '$.tool') AS tool, json_extract(json, '$.parent') AS parent, json_extract(json, '$.helperName') AS helper, json_extract(json, '$.stepId') AS step_id FROM turn_trace WHERE turn_id = ? AND json_extract(json, '$.step') IS NOT NULL AND json_extract(json, '$.id') = ? LIMIT 1",
      turnId, result.toolUseId,
    ).toArray()[0]
    if (row === undefined) return
    // Stored, so a tab that joins mid-answer knows the step is over: the live Thinking after it is never kept.
    if (turnId === t.turn_id && row.parent === null && row.step_id !== null) this.emit(t.run_id, turnId, { type: 'step.ended', turnId, stepId: row.step_id })
    // The main agent's `Agent` call answered: its helper ended, done or not (the chat ignores an id it never started).
    if (turnId === t.turn_id && row.parent === null && row.tool !== null && HELPER_TOOLS.has(row.tool) && HelperIdSchema.safeParse(result.toolUseId).success) {
      const outcome = result.isError ? 'failed' : 'done'
      // A result over the runner's cap arrives cut, with no text: it has no finding or reason to keep.
      const summary = outcome === 'done' && result.text !== '' && !result.cut ? helperSummary(result.text, this.d.knownSecrets) : null
      const reason = outcome === 'failed' && result.text !== '' && !result.cut ? helperReason(result.text, this.d.knownSecrets) : null
      const steps = this.helperStepCount(t.turn_id, result.toolUseId)
      this.emit(t.run_id, t.turn_id, {
        type: 'helper.ended', turnId: t.turn_id, helperId: result.toolUseId, outcome,
        ...(summary === null ? {} : { summary }),
        ...(steps > 0 ? { steps } : {}),
        ...(reason === null ? {} : { reason }),
      })
      // And kept with the trace for a helper it kept: a reopened task's helper row says how it ended, how long it took, its steps and its finding or reason.
      if (row.helper !== null) this.trace(t.turn_id, now, {
        helperEnded: result.toolUseId, outcome,
        ...(summary === null ? {} : { summary }),
        ...(steps > 0 ? { steps } : {}),
        ...(reason === null ? {} : { reason }),
      })
    }
    const o = toolOutcome(result, row.tool, this.d.knownSecrets)
    if (o === null) return
    this.sql.exec(
      "UPDATE turn_trace SET outcome = ?, error_text = ? WHERE turn_id = ? AND json_extract(json, '$.step') IS NOT NULL AND json_extract(json, '$.id') = ?",
      o.outcome, o.errorText ?? null, turnId, result.toolUseId,
    )
    if (this.d.traceSink !== undefined && o.outcome === 'ok' && row.tool !== null && keepsToolIo(row.tool)) keepToolIo(this.sql, turnId, result.toolUseId, 'result', result.text, this.d.knownSecrets ?? [])
    if (o.ran === true) {
      this.sql.exec("UPDATE turn_trace SET json = json_set(json, '$.ran', json('true')) WHERE turn_id = ? AND json_extract(json, '$.step') IS NOT NULL AND json_extract(json, '$.id') = ?", turnId, result.toolUseId)
    }
    // The tabs that saw the step hear it failed, or that its change went out (a parked turn's step keeps its own turn).
    const heard = o.outcome === 'error' ? 'step.failed' as const : o.ran === true ? 'step.ran' as const : null
    if (heard !== null && row.step_id !== null) this.emit(t.run_id, turnId, { type: heard, turnId, stepId: row.step_id })
  }

  protected trace(turnId: string, now: number, record: Record<string, string | number>) {
    const n = this.sql.exec<{ n: number | null }>('SELECT MAX(n) AS n FROM turn_trace WHERE turn_id = ?', turnId).one().n ?? -1
    this.sql.exec('INSERT INTO turn_trace (turn_id, n, at_ms, json) VALUES (?, ?, ?, ?)', turnId, n + 1, now, JSON.stringify(record))
  }

  /** A checkpoint (in its event or in `released`): resumable, waiting after a `deferred`, none at 0 entries (R3). */
  private checkpoint(t: TurnRow, cp: { mainEntries: number; lastUuid: string | null; lastUuidIndex: number | null }) {
    this.sql.exec('UPDATE turns SET saw_checkpoint = 1 WHERE turn_id = ?', t.turn_id)
    const fresh = this.turn(t.turn_id)!
    if (fresh.mirror_error === 1) return
    // A run that ended during start-up saves the session it resumed from: only a message past that holds what this start said.
    const from = fresh.start_json === null ? null : (JSON.parse(fresh.start_json) as Pick<StartWithoutToken, 'expect'>).expect
    const moved = cp.lastUuid !== null && cp.mainEntries > (from?.mainEntries ?? 0) && cp.lastUuid !== from?.lastUuid
    if (moved) this.sql.exec('UPDATE turns SET held_prompt = 1 WHERE turn_id = ?', t.turn_id)
    // A wait given up before this turn was final (r1): the chat state is what the abandonment left; nothing parks again.
    if (fresh.abandoned !== null) return
    if (cp.mainEntries === 0) {
      this.freshSession(t.chat_id)
      return
    }
    // A deferral the chat waits on, unless its resume was already admitted (the parked turn's late `released`).
    const questionId = questionIdOf(t.turn_id)
    const deferred = fresh.deferred_json !== null && this.byKey(t.chat_id, resumeKeyOf(questionId)) === null
      ? JSON.parse(fresh.deferred_json) as Omit<Waiting, 'questionId' | 'turnId'>
      : null
    // A job turn whose job has ended never parks the chat: its question went with the job, so it saves `resumable`, and
    // the call it ends in is left out of what resumes it.
    const waiting = deferred !== null && !this.jobs.endedJob(fresh.job_id)
    if (deferred !== null && !waiting) leaveCallOut(this.sql, t.chat_id, deferred.toolUseId)
    const before = this.chatState(t.chat_id)
    const waitingJson = waiting
      ? JSON.stringify({ questionId, turnId: t.turn_id, ...deferred! } satisfies Waiting)
      : null
    // The saved notes too: a session that didn't move holds what it held before, and one that began with this turn, none.
    const notesStamp = moved ? fresh.notes_stamp : from ? before?.notes_stamp ?? null : null
    this.sql.exec(
      `UPDATE chat_state SET session = ?, session_id = ?, checkpoint_main_entries = ?, checkpoint_last_uuid = ?,
        checkpoint_last_uuid_index = ?, waiting_json = ?, notes_stamp = ? WHERE chat_id = ?`,
      waiting ? 'waiting' : 'resumable', fresh.session_id, cp.mainEntries, cp.lastUuid, cp.lastUuidIndex,
      waitingJson, notesStamp, t.chat_id)
    // P6's `onDeferred`, once the checkpoint marks the chat waiting (P6 ask 4): never inline, always through the
    // `deferred-hook:<questionId>` task (retried, quarantined after 10). Once per question: a second checkpoint of the
    // same wait (the event, then `released`) schedules nothing.
    if (waiting && !(before?.session === 'waiting' && this.waitingOf(before)?.questionId === questionId)) {
      const w = JSON.parse(waitingJson!) as Waiting
      const q: DeferredQuestion = {
        questionId, chatId: t.chat_id, turnId: t.turn_id, runId: t.run_id, ownerId: t.owner_id, toolUseId: w.toolUseId,
        toolName: w.toolName, input: w.input,
      }
      this.d.scheduler.ensure({ id: `deferred-hook:${questionId}`, kind: 'deferred-hook', dueAtMs: this.d.now(), payload: q })
    }
  }

  /**
   * The terminal event (terminal once): the outcome, `ending`, the first routes closed, `turn.finished`.
   *
   * A `failed stopped|session_crashed` that reaches here was never asked for by a person. A person's stop and every
   * stop of ours that ends the turn (pause, delete, removal, the live and ending watchdog, `containerExited`, the gate)
   * fence first, and a fenced turn's terminal event never gets here (`ingestOne`). The one unfenced stop of ours is
   * `watchStarting`'s ambiguous path, which stops a placement it isn't sure was admitted and requeues the turn itself,
   * so a re-run there is what that path wants. What's left is the platform stopping the runner (a rollout, a host
   * restart) or the session crashing (it couldn't start, or it died): it shows as `failed session_crashed` (a
   * try-again), never as a stop nobody pressed. With nothing shown yet (no query, part or step), the event is held
   * instead (`held_json`, no outcome, no `turn.finished`): `released` places the turn once more if its query never
   * started and no model call reached the gate, else `endTurn` ends it with the held end. An interrupt the person asked
   * for is theirs, never held. A task turn the platform stopped after its query ran is held too, when it may run once
   * more (jobs/rules.ts `rerunsAfterStop`): a rollout cut a routine's run, which our release, not the agent, ended.
   */
  private terminal(t: TurnRow, ev: Extract<RunEventBody, { type: 'finished' | 'failed' }>) {
    if (t.outcome !== null || t.state !== 'live') return
    const unasked = ev.type === 'failed' && (ev.reason === 'stopped' || ev.reason === 'session_crashed') && t.interrupt_asked === 0
    const mapped: TurnOutcome = unasked ? { outcome: 'failed', reason: 'session_crashed' } : outcomeOf(ev, t.interrupt_asked === 1)
    // The CLI continues an answer cut at max_tokens and, when every continuation is cut too, ends with an error
    // result (runner/test/run/max-tokens.test.ts). When the gate clamped a call the model stopped at its max_tokens
    // (`cap_cut`), the cap cut the answer: its end says so, not "something went wrong". A whole answer stays done.
    const o: TurnOutcome = t.cap_cut === 1 && mapped.outcome === 'failed' && mapped.reason === 'sdk_error' ? { outcome: 'failed', reason: 'cap_reached' } : mapped
    const nothingRan = t.query_ran === 0 && t.parts_n === 0 && t.steps_n === 0
    const hold = unasked && (nothingRan || rerunsAfterStop(t, ev.type === 'failed' ? ev.reason : undefined, turnCalledWrite(this.sql, t.turn_id)))
    const now = this.d.now()
    if (hold) {
      this.sql.exec("UPDATE turns SET state = 'ending', ending_since_ms = ?, held_json = ? WHERE turn_id = ?", now, JSON.stringify(ev), t.turn_id)
    } else {
      this.sql.exec("UPDATE turns SET state = 'ending', ending_since_ms = ?, outcome = ?, failure = ? WHERE turn_id = ?",
        now, o.outcome, 'reason' in o ? o.reason : null, t.turn_id)
    }
    this.d.tokens.closeRoutes(t.turn_id, FIRST_ROUTES, 'terminal')
    this.gate.stopWaiters(t.turn_id)
    if (!hold) {
      this.toolTimes(t.turn_id, ev.timing)
      // It asked a question, not answered already: what's queued behind it waits with the chat (`advance`), and an open tab says so.
      const waits = t.deferred_json !== null && this.byKey(t.chat_id, resumeKeyOf(questionIdOf(t.turn_id))) === null
      this.emit(t.run_id, t.turn_id, finishedEvent(t, o, this.timings.take(t.turn_id, t.claimed_at_ms, t.started_at_ms, now, ev.timing), waits))
    }
    this.watchTask(t.turn_id, now + RELEASE_WAIT_MS)
  }

  /**
   * Each tool call's real length (`ms`) and its audit's wait (`audit_ms`) on its step's trace row, by its tool_use id,
   * for the trace's tool spans (trace-export.ts). Numbers only; a call the runner didn't time keeps its row as it is.
   */
  private toolTimes(turnId: string, timing: RunTiming | undefined): void {
    for (const c of timing?.tools ?? []) {
      if (c.ms === null && c.audit_ms === undefined) continue
      this.sql.exec(
        "UPDATE turn_trace SET json = json_set(json, '$.ms', ?, '$.audit_ms', ?) WHERE turn_id = ? AND json_extract(json, '$.step') IS NOT NULL AND json_extract(json, '$.id') = ?",
        c.ms, c.audit_ms ?? null, turnId, c.id,
      )
    }
  }

  /** A held platform stop (A9, `terminal`): `ending` with no outcome yet and no `turn.finished` shown. */
  protected held(t: TurnRow): boolean {
    return t.state === 'ending' && t.outcome === null && t.held_json !== null
  }

  /**
   * A held task turn the platform stopped after its query ran, read again now (`rerunsAfterStop`: a write call may have
   * come since the hold): placed once more, with the chat's session as it is, never `damaged` for this stop.
   */
  protected rerunsHeld(t: TurnRow): boolean {
    if (!this.held(t)) return false
    const stop = (JSON.parse(t.held_json!) as { reason?: string }).reason
    return rerunsAfterStop(t, stop, turnCalledWrite(this.sql, t.turn_id))
  }

  /** The end of an attempt its runner no longer holds: a held stop that runs once more is placed again instead. */
  protected endUnlessRerun(t: TurnRow): void {
    if (this.rerunsHeld(t)) return this.requeue(t, true)
    this.endTurn(t, true)
  }

  /**
   * The runner's short title for a new chat, kept in D1 when it cleans to a title and the turn's start asked for one
   * (`titleFrom`): a runner can't name a chat the Worker didn't ask it to. The person's tabs read the chat list again.
   * A title that doesn't clean, or a failed write, leaves the first message as the title (logged, never thrown).
   */
  private nameChat(t: TurnRow, text: string): void {
    const asked = t.start_json !== null && (JSON.parse(t.start_json) as { titleFrom?: unknown }).titleFrom !== undefined
    if (!asked) return void console.error({ event: 'chat_title_unasked', turnId: t.turn_id })
    const title = cleanTitle(text)
    if (title === null) return void console.warn({ event: 'chat_title_unusable', turnId: t.turn_id })
    const ownerId = t.owner_id
    void setShortTitle(this.d.db, { chatId: t.chat_id, ownerId, title }).then(
      changed => {
        // Saved: the chat's next turn doesn't ask again (core-start.ts `untitledFrom`). A failed save leaves it asking.
        this.sql.exec('UPDATE turns SET titled = 1 WHERE turn_id = ?', t.turn_id)
        if (changed) this.d.live?.changed(['chat'], ownerId)
      },
      err => console.error({ event: 'chat_title_save_failed', turnId: t.turn_id, error: safeError(err) }),
    )
  }

  /**
   * A file the server itself saved for a turn (a connected tool's picture or video, egress/media.ts), its bytes
   * already in R2 and its row complete: queued as the runner's own `file_saved` is, so its confirm, its `file` event and
   * the Library's change go the one way and the run doesn't end before them. The runner counts its events up from 0;
   * these count up from far below it, so the two never share a key and files waiting together are shown in the order
   * they were saved. False when the turn isn't open any more or was stopped (the runner's own save is dropped then too,
   * `ingestOne`): nothing is queued, and the caller drops the file.
   */
  emitTurnFile(turnId: string, path: string, sha256: string): boolean {
    const t = this.turn(turnId)
    if (!t || t.fenced === 1 || !['starting', 'live', 'ending'].includes(t.state)) return false
    const seq = this.sql.exec<{ seq: number }>('SELECT COALESCE(MAX(seq) + 1, ?) AS seq FROM turn_effects WHERE turn_id = ? AND seq < 0', SERVER_EFFECT_SEQ_FROM, turnId).one().seq
    this.sql.exec('INSERT INTO turn_effects (turn_id, seq, kind, json) VALUES (?, ?, ?, ?)', turnId, seq, 'confirm', JSON.stringify({ path, sha256 }))
    void this.drainEffects(turnId)
    return true
  }

  /** One call's pictures as they stand: the open tabs' `images` event, kept with the turn's trace for a reopened task (runs-read.ts). */
  imagesNoted(turnId: string, images: CallImages): void {
    const t = this.turn(turnId)
    if (!t || t.fenced === 1 || !['starting', 'live', 'ending'].includes(t.state)) return
    const noted = CallImagesSchema.parse(images)
    this.emit(t.run_id, turnId, { type: 'images', turnId, ...noted })
    this.trace(turnId, this.d.now(), { images: JSON.stringify(noted) })
  }

  /**
   * The agent's choice of the turn's results: stored in one write and told to the open tabs in one event. The turn is asked
   * last thing before that write, as for a model call, so a Stop or a message that cut in first leaves nothing of the
   * choice. One that comes while the write is on its way finds it made: it's whole, and told, as a reload will read it.
   */
  async chooseImages(turnId: string, results: readonly ChosenFile[]): Promise<ImagesChosen | { refused: 'stopped' }> {
    const t = this.turn(turnId)
    if (!t || !this.admitsCalls(turnId)) return { refused: 'stopped' }
    const chosen = await this.d.ports.files.choose(t.chat_id, turnId, results, this.d.now())
    if (['starting', 'live', 'ending'].includes(this.turn(turnId)?.state ?? '')) this.sayChosen(t.run_id, turnId, chosen)
    return { results: chosen.results.map(f => ({ id: f.id, name: f.name })), drafts: chosen.drafts.length }
  }

  private sayChosen(runId: string, turnId: string, { results, drafts }: Awaited<ReturnType<FileLedgerPort['chosenOf']>>): void {
    if (results.length > 0) this.emit(runId, turnId, { type: 'images.chosen', turnId, results: results.map(f => turnFile(turnId, f)), drafts })
  }

  /** File confirms, one at a time per turn, each idempotent by `(turnId, seq)` (4.2.6). */
  async drainEffects(turnId: string): Promise<void> {
    if (this.draining.has(turnId)) return
    this.draining.add(turnId)
    try {
      for (let i = 0; i < 1000; i++) {
        const row = this.sql.exec<{ seq: number; kind: string; json: string; chat_id: string; run_id: string }>(
          `SELECT e.seq, e.kind, e.json, t.chat_id, t.run_id FROM turn_effects e JOIN turns t ON t.turn_id = e.turn_id
            WHERE e.turn_id = ? ORDER BY e.seq LIMIT 1`, turnId).toArray()[0]
        if (!row) break
        const { path, sha256, pages, parts } = JSON.parse(row.json) as { path: string; sha256: string; pages?: number | null; parts?: number }
        // A preview follows its deck's confirm in seq order, so the deck is saved by the time its word is recorded.
        const preview = row.kind === 'preview'
        let file: ChatFile | null
        let chosen: Awaited<ReturnType<FileLedgerPort['chosenOf']>> | null = null
        try {
          file = preview
            ? await this.d.ports.files.previewed(row.chat_id, turnId, path, sha256, pages ?? null)
            : await this.d.ports.files.confirm(row.chat_id, turnId, path, sha256, this.d.now(), parts)
          // One that is a result now (the agent changed a file it had chosen) moves another out of its place: told as the
          // whole choice, in one event, never as a file beside the old one.
          if (!preview && (file?.pick ?? 0) > 0) chosen = await this.d.ports.files.chosenOf(row.chat_id, turnId)
        } catch (err) {
          console.error({ event: 'file_confirm_failed', error: safeError(err) })
          this.d.scheduler.schedule({ id: `run-advance:${row.run_id}`, kind: 'run-advance', dueAtMs: this.d.now() + EFFECT_RETRY_MS })
          return
        }
        const gone = this.sql.exec('DELETE FROM turn_effects WHERE turn_id = ? AND seq = ?', turnId, row.seq).rowsWritten === 0
        if (!gone && file && preview) {
          this.emit(row.run_id, turnId, { type: 'file.preview', turnId, fileId: file.id, pages: file.previewPages ?? 0 })
        } else if (!gone && file) {
          if (chosen !== null) this.sayChosen(row.run_id, turnId, chosen)
          else this.emit(row.run_id, turnId, { type: 'file', ...turnFile(turnId, file) })
          // A saved file is a Library file and an Activity line for the whole team.
          this.d.live?.changed(['library', 'activity'], null)
        }
        if (!gone) this.advance(row.run_id)
      }
    } finally {
      this.draining.delete(turnId)
    }
  }
}
