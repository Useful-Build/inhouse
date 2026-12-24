// AgentCore, part 2 of 4: submit, advance, start and the placement hooks.
import type { SendTurnResult, StartStep } from '../../../shared/contract/runs.ts'
import { RunStart as RunStartSchema, type OutputFormat } from '../../../shared/protocol/index.ts'
import type { BrandAgentPorts, ChatFile, OnEnd, Refusal, SubmitTurn } from './ports.ts'
import type { BrandSkillFile } from '../../../shared/protocol/brand-skills.ts'
import { SYSTEM_MEMBER_ID } from '../../db/ids.ts'
import { hashRunToken } from './tokens.ts'
import { CATALOG } from '../../model/catalog.ts'
import { buildStart, connectionsOffFrom, connectionsOffOf, lastRefused, newId, noFilesOf, submitPayloadHash, titleFromOf, untitledFrom, webFetchOf, webFetchTypedOf } from './run-start.ts'
import { PARSE_BUDGET, parseBudget } from '../../../shared/answer-links.ts'
import { agentStrings, drawEvent, fitRow, linksWrittenIn, stringsIn, type DrawnEvent } from '../../../shared/typed-links-drawn.ts'
import { TYPED_CACHE_MAX, typedBudget, typedLinksOf, type TypedBudget } from '../../../shared/typed-links-text.ts'
import type { StartWithoutToken, StoredAttachment } from './run-start.ts'
import { callsMicro } from './turn-calls.ts'
import { SWEEP_EVERY_MS, sweepBy } from './authority.ts'
import { safeError } from '../../safe-error.ts'
import { markOutcome, withSpan } from '../../trace/span.ts'
import { SYSTEM_PROMPT_V2 } from '../../prompt/system.ts'
import { notSavedLine, restartLine, slackLine, timeLine, turnContext, utcTimeLine } from '../../prompt/turn-context.ts'
import { startNotes, type StartNotes } from './start-notes.ts'
import type { JobSubmit } from './jobs/engine.ts'
import { submitterRefusal, refuse, QUEUE_MAX_CHAT, QUEUE_MAX_MEMBER, QUEUE_MAX_BRAND, ACTIVE, PRIORITY_ORDER, STARTING_DEADLINE_MS, WATCH_EVERY_MS, BUDGET_WAIT_MAX_MS, BUDGET_RETRY_MS, MAX_REQUEUES, TURN_MAX_MS, type TurnRow, type Extra, type Resume, type Watch } from './core-shared.ts'
import { AgentCoreState, type ReserveAnswer } from './core-state.ts'
import { AgentCoreStatics as AgentCore, LAST_ROUTES, turnAttrs } from './core-shared.ts'
import { SPEED_SWITCHES } from '../../speed-switches.ts'
import { eager, once, type Read, type StartPrompt } from './start-read.ts'
import { recheckIds, settleTurnSwitches } from './model-check.ts'
import { reservedByOther, takeReserved } from './prestart-hold.ts'

export class AgentCoreStart extends AgentCoreState {
  // ---------- submit (4.3) ----------

  /**
   * `extra` comes only from inside the object (`TaskContext.runs.submit`, task-ops.ts): the structured-output format and the end
   * task. There the caller chose the effort too, so the hash covers it (A2's field list, run-start.ts); route 29's isn't hashed.
   */
  /** The job a question's resume picks up: the parked turn's own, or the one that turn was a resume of. */
  private parkedJobOf(parkedTurnId: string): string | null {
    const parked = this.turn(parkedTurnId)
    return parked?.job_id ?? parked?.asked_job_id ?? null
  }

  async submitTurn(t: SubmitTurn, extra?: { outputFormat?: OutputFormat; onEnd?: OnEnd; job?: JobSubmit; source?: Extra['source']; askedJobId?: Extra['askedJobId']; admitIf?: Extra['admitIf'] }): Promise<SendTurnResult | Refusal> {
    const who = submitterRefusal(t.by)
    if (who) return who
    // An internal submit into a person's chat reads D1 first, as route 29 does: the object's own state can say live
    // after a failed restore while D1 says the chat is in the trash.
    if (extra !== undefined && t.by.memberId !== SYSTEM_MEMBER_ID && await this.d.chatGone(t.chatId)) return refuse('not_found')
    // Computed before the key check: it writes nothing, so the claim is still before any write's await (4.2.1).
    const hash = await submitPayloadHash(extra === undefined ? t.input
      : { ...t.input, effort: t.effort, outputFormat: extra.outputFormat, onEnd: extra.onEnd })
    // A retried POST answers what the first one did, before any other rule (4.3).
    const prior = this.byKey(t.chatId, t.input.clientTurnKey)
    if (prior) return this.replay(prior, hash, t.by.memberId)
    // The runner refuses a start that names an attachment twice; route 29's schema refuses it, and so does the engine
    // for callers that skip the schema (L9).
    const ids = t.input.attachments.map(a => a.fileId)
    if (new Set(ids).size !== ids.length) return refuse('invalid')
    let files: ChatFile[] = []
    if (t.input.attachments.length > 0) {
      const found = await this.d.ports.files.inputsOf(t.chatId, t.input.attachments.map(a => a.fileId))
      if ('missing' in found) return refuse('invalid')
      files = found.files
    }
    return this.admit(t, hash, files, extra)
  }

  protected byKey(chatId: string, key: string): TurnRow | null {
    return this.sql.exec<TurnRow>('SELECT * FROM turns WHERE chat_id = ? AND client_key = ?', chatId, key).toArray()[0] ?? null
  }

  private replay(prior: TurnRow, hash: string, memberId: string): SendTurnResult | Refusal {
    if (prior.owner_id !== memberId) return refuse('not_found')
    if (prior.payload_hash !== hash) return refuse('conflict', 'key_reused')
    return { runId: prior.run_id, turnId: prior.turn_id, messageId: `${prior.turn_id}.u`, position: prior.answer_position }
  }

  /** The admission and the claim, in one synchronous step. */
  protected admit(t: SubmitTurn, hash: string, files: ChatFile[], extra?: Extra): SendTurnResult | Refusal {
    const prior = this.byKey(t.chatId, t.input.clientTurnKey)
    if (prior) return this.replay(prior, hash, t.by.memberId)
    if (extra?.admitIf !== undefined && !extra.admitIf()) return refuse('conflict')
    // A job's continuation: only while its job runs, at its gen and step, before its cap. A stale one is `conflict`.
    if (extra?.job !== undefined) {
      const stale = this.jobs.admitRefusal(extra.job, t.chatId)
      if (stale) return stale
    }
    const member = t.by.memberId
    if (this.sql.exec("SELECT 1 FROM authority WHERE kind = 'member' AND id = ?", member).toArray().length > 0) {
      // A re-invited member keeps their id and nothing tells the object: the sweep checks D1 now (authority.ts).
      sweepBy(this.sql, this.d.scheduler, this.d.now())
      return refuse('forbidden', 'removed')
    }
    // A deleted chat is not found, as route 29 answers it from D1 (that read may predate the delete).
    if (this.sql.exec('SELECT 1 FROM chat_deletion WHERE chat_id = ? AND deleted = 1', t.chatId).toArray().length > 0) return refuse('not_found')
    if (this.paused()) return refuse('forbidden', 'paused')
    if (this.draining_()) return refuse('unavailable', 'draining')
    const cs = this.chatState(t.chatId)
    // Another person's chat, or a new chat's id another person's page holds (prestart-hold.ts), is not found.
    if (cs ? cs.owner_id !== member : reservedByOther(this.sql, t.chatId, member, this.d.now())) return refuse('not_found')
    if (cs?.session === 'damaged') return refuse('conflict', 'session_damaged')
    // Only the resume of the question the chat waits on passes a waiting chat.
    if (cs?.session === 'waiting' && !(extra?.resume !== undefined && this.waitingOf(cs)?.questionId === extra.resume.questionId)) {
      return refuse('conflict', 'waiting_answer')
    }
    // An answer's resume not yet running goes first (`advance`): a person's message (even `now`) or their fix queues behind
    // it. The server's own turns come back by themselves (`RETRY_REFUSALS`, the job engine).
    const answering = extra?.resume === undefined && this.count("chat_id = ? AND resume_json IS NOT NULL AND state IN ('queued', 'starting')", t.chatId) > 0
    if (answering && extra !== undefined && extra.source !== 'fix') return refuse('conflict', 'waiting_answer')
    if (cs?.provider !== undefined && cs.provider !== null && cs.provider !== 'anthropic') return refuse('conflict', 'provider_changed')
    // Never an answer's resume (one per waiting chat): what fills the queue may be the messages waiting behind it.
    if (extra?.resume === undefined && (this.count("chat_id = ? AND state = 'queued'", t.chatId) >= QUEUE_MAX_CHAT
      || this.count("owner_id = ? AND state = 'queued'", member) >= QUEUE_MAX_MEMBER
      || this.count("state = 'queued'") >= QUEUE_MAX_BRAND)) return refuse('rate_limited', 'queue_full')

    const now = this.d.now()
    if (!cs) {
      this.sql.exec("INSERT INTO chat_state (chat_id, owner_id, provider, session, next_pos, last_at_ms) VALUES (?, ?, 'anthropic', 'none', 0, ?)", t.chatId, member, now)
    } else if (cs.provider === null) {
      this.sql.exec("UPDATE chat_state SET provider = 'anthropic' WHERE chat_id = ?", t.chatId)
    }
    let runId = this.liveRun(t.chatId)
    if (runId === null) {
      runId = newId('r_')
      this.sql.exec("INSERT INTO runs (run_id, chat_id, owner_id, state, last_seq, started_at_ms) VALUES (?, ?, ?, 'live', 0, ?)", runId, t.chatId, member, now)
      this.sql.exec('UPDATE chat_state SET live_run_id = ?, last_at_ms = ? WHERE chat_id = ?', runId, now, t.chatId)
      this.emit(runId, null, { type: 'run.started', runId, chatId: t.chatId })
      this.d.live?.runStarted(runId, t.chatId, member)
      this.d.live?.changed(['chat'], member)
    }
    const turnId = newId('t_')
    const atts: StoredAttachment[] = files.map(f => ({ fileId: f.id, name: f.name, path: f.path }))
    const ord = this.sql.exec<{ o: number | null }>('SELECT MAX(ord) AS o FROM turns WHERE run_id = ?', runId).one().o ?? -1
    // The links the person typed in this message, from its own text only (never the quote, an attachment or anything
    // a tool returned), and only on a person's own send (route 29: no `extra`) in list mode (`webFetchTyped`).
    const typed = extra === undefined && t.webFetchTyped === true && t.webFetchDomains !== null ? this.typedToGrant(t) : []
    const off = connectionsOffOf(t.input.connectionsOff)
    const offJson = off === undefined ? null : JSON.stringify(off)
    this.sql.exec(
      `INSERT INTO turns (turn_id, run_id, chat_id, owner_id, ord, client_key, payload_hash, gen, state, priority, text, quote,
        attachments_json, model, picker_id, side_model, effort, max_turns, web_fetch_json, answer_position, created_at_ms,
        output_format_json, on_end_json, resume_json, web_search, source, subagent_model, web_fetch_on, web_fetch_typed_json,
        connections_off_json, request_id, asked_job_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'queued', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      turnId, runId, t.chatId, member, ord + 1, t.input.clientTurnKey, hash, t.input.priority, t.input.text,
      t.input.quote ?? null, JSON.stringify(atts), t.model, t.pickerId, t.sideModel, t.effort, t.maxTurns,
      // A list, or the JSON text `null` for any public host (open mode, M3-F). SQL NULL is only a turn stored before P8a S.
      JSON.stringify(t.webFetchDomains), now,
      extra?.outputFormat === undefined ? null : JSON.stringify(extra.outputFormat),
      extra?.onEnd === undefined ? null : JSON.stringify({ kind: extra.onEnd.kind, id: extra.onEnd.id }),
      extra?.resume === undefined ? null
        : JSON.stringify({ questionId: extra.resume.questionId, decision: extra.resume.decision, toolUseId: extra.resume.toolUseId } satisfies Resume),
      t.webSearch === true ? 'on' : null,
      extra === undefined ? 'person' : extra.job !== undefined ? 'job' : extra.resume !== undefined ? 'question' : extra.source ?? 'task',
      t.subagentModel ?? null,
      t.webFetchOn === false ? 'off' : null,
      typed.length === 0 ? null : JSON.stringify(typed),
      offJson,
      // A turn no request sent (a routine, a job's step, an alarm's) takes its own id, so every turn has one join key.
      t.requestId ?? turnId,
      // Whose task a resume picks up: the parked turn's job for a question, the action's for its result (jobs/rules.ts).
      // A parked turn in no job that was itself a resume passes its own on, so every turn a spent job's late resume leads
      // to, until a person's own message, keeps deciding by that job.
      extra?.resume !== undefined ? this.parkedJobOf(extra.resume.parkedTurnId) : extra?.askedJobId ?? null,
    )
    if (extra?.job !== undefined) this.jobs.admitted(extra.job, turnId)
    // A person's own message in a job's chat (Q4 = B: the job carries on; one rule in jobs/ M1-I could change).
    if (extra === undefined) this.jobs.personMessage(t.chatId)
    if (extra === undefined) for (const h of this.personMessageHooks) h(t.chatId)
    if (extra?.resume !== undefined) {
      // The resume takes the question over, in this same step (A8: the end fires exactly once): the chat leaves
      // `waiting` (its checkpoint stays, so the resume starts from it) and the parked turn's end task moves to this turn.
      this.sql.exec("UPDATE chat_state SET session = 'resumable', waiting_json = NULL WHERE chat_id = ?", t.chatId)
      this.sql.exec('UPDATE turns SET on_end_json = NULL WHERE turn_id = ?', extra.resume.parkedTurnId)
      // A job's parked end moved to this turn: the job runs again (an ended one stays ended).
      if (extra.onEnd !== undefined) this.jobs.resumed(extra.onEnd, turnId, this.turn(extra.resume.parkedTurnId)?.job_n ?? null)
    }
    this.emit(runId, turnId, {
      type: 'turn.queued', turnId, messageId: `${turnId}.u`, text: t.input.text,
      ...(t.input.quote === undefined ? {} : { quote: t.input.quote }),
      attachments: atts.map(a => ({ fileId: a.fileId, name: a.name })), priority: t.input.priority, by: member,
      ...(extra?.job !== undefined ? { source: 'job' as const } : extra?.source !== undefined ? { source: extra.source } : {}),
    })
    // `now` interrupts the live turn (not one already ending or interrupted) or ends the one still starting, and goes next (4.3).
    if (t.input.priority === 'now') {
      const live = this.sql.exec<TurnRow>("SELECT * FROM turns WHERE run_id = ? AND state = 'live' AND interrupt_asked = 0 AND fenced = 0", runId).toArray()[0]
      // A job's live turn interrupted by a person's message carries the job on after the answer (Q4 = B).
      if (live && live.job_id !== null) this.sql.exec("UPDATE turns SET cut_cause = COALESCE(cut_cause, 'message') WHERE turn_id = ?", live.turn_id)
      // While an answer waits to run, the live turn is the one that asked: it's ending, and its answer goes first anyway.
      if (live && !answering) this.askInterrupt(this.turn(live.turn_id)!)
      // A held platform stop is the person's earlier question: `now` ends it `interrupted`, as `interrupt` does,
      // so it isn't placed again after the new answer.
      const held = this.sql.exec<TurnRow>("SELECT * FROM turns WHERE run_id = ? AND state = 'ending' AND outcome IS NULL AND held_json IS NOT NULL", runId).toArray()[0]
      // A held job turn ended by a person's message carries the job on too (Q4 = B).
      if (held && held.job_id !== null) this.sql.exec("UPDATE turns SET cut_cause = COALESCE(cut_cause, 'message') WHERE turn_id = ?", held.turn_id)
      if (held) this.fence(this.turn(held.turn_id)!, { outcome: 'interrupted' })
      this.endReplaced(runId)
    }
    // While a turn exists the authority sweep runs every 5 minutes (4.10).
    sweepBy(this.sql, this.d.scheduler, now + SWEEP_EVERY_MS)
    const claimed = this.advance(runId)
    const position = claimed === turnId ? 'starting' : 'queued'
    this.sql.exec('UPDATE turns SET answer_position = ? WHERE turn_id = ?', position, turnId)
    return { runId, turnId, messageId: `${turnId}.u`, position }
  }

  // ---------- advance (1.3.4) ----------

  /**
   * If the run has no turn in `starting|live|ending`, start its next queued turn (unless paused or draining, or the chat
   * waits on a question), or end it when nothing is queued and no file confirm is pending. Idempotent. The turn it claimed, or null.
   */
  advance(runId: string): string | null {
    const run = this.sql.exec<{ state: string; chat_id: string; owner_id: string; started_at_ms: number }>('SELECT state, chat_id, owner_id, started_at_ms FROM runs WHERE run_id = ?', runId).toArray()[0]
    if (!run || run.state !== 'live' || this.holding.has(runId)) return null
    if (this.count(`run_id = ? AND state IN ${ACTIVE}`, runId) > 0) return null
    // A question's resume first: a turn queued behind the asking turn before it deferred must never run on the
    // deferred session ahead of the resume (it would leave the resume nothing to resume).
    const next = this.sql.exec<TurnRow>(`SELECT * FROM turns WHERE run_id = ? AND state = 'queued' ORDER BY (resume_json IS NULL), ${PRIORITY_ORDER}, ord LIMIT 1`, runId).toArray()[0]
    if (next) {
      if (this.paused()) return null
      // The chat waits on a question: only its resume may run on the parked session, so a message queued behind the
      // asking turn stays queued, the run live. The resume's end advances the run to it, and so does a wait given up
      // (`abandonWait`). A job's continuation isn't held: its start is refused and the engine waits the question out
      // (jobs/rules.ts), so it never keeps its place ahead of a message.
      if (next.resume_json === null && next.job_id === null && this.chatState(run.chat_id)?.session === 'waiting') return null
      if (this.draining_()) {
        // Comes back at the drain's expiry, whatever re-armed this run's advance earlier (a budget retry, a file
        // confirm's retry), so the expiry's advance is never overwritten into nothing (L5).
        const until = this.d.ports.pool.drainState().drainingUntilMs!
        this.d.scheduler.schedule({ id: `run-advance:${runId}`, kind: 'run-advance', dueAtMs: until })
        return null
      }
      this.claim(next)
      return next.turn_id
    }
    if (this.sql.exec('SELECT 1 FROM turn_effects e JOIN turns t ON t.turn_id = e.turn_id WHERE t.run_id = ? LIMIT 1', runId).toArray().length > 0) return null
    if (this.askingHookDue(run.chat_id, runId)) return null // a question's card joins the stream before the run ends
    // A running job keeps its run live between its turns: its end advances the run again.
    if (this.jobs.keepsRunLive(run.chat_id)) return null
    const now = this.d.now()
    const turns = this.count("run_id = ? AND state = 'ended'", runId)
    // The run's cost from the tally (8.3): closed calls at their price, any still open at their worst case; in cents.
    let micro = 0
    for (const r of this.sql.exec<{ turn_id: string }>('SELECT turn_id FROM turns WHERE run_id = ?', runId).toArray()) micro += callsMicro(this.sql, r.turn_id)
    const durationMs = Math.max(0, now - run.started_at_ms)
    withSpan('run.finished', { 'inhouse.run_id': runId, 'inhouse.chat_id': run.chat_id, 'inhouse.turns': turns, 'inhouse.duration_ms': durationMs, 'inhouse.cost_micro': micro }, () => {
      this.emit(runId, null, { type: 'run.finished', runId, turns, durationMs, cost: { minor: Math.round(micro / 10_000), currency: 'USD' } })
    })
    this.sql.exec("UPDATE runs SET state = 'ended', ended_at_ms = ? WHERE run_id = ?", now, runId)
    this.sql.exec('UPDATE chat_state SET live_run_id = NULL WHERE chat_id = ? AND live_run_id = ?', run.chat_id, runId)
    this.d.live?.changed(['chat'], run.owner_id)
    // What the run spent is the whole team's month: every open Usage page reads it again.
    this.d.live?.changed(['usage'], null)
    return null
  }

  /** The claim (4.4 step 1), synchronous, then the start's awaited steps. */
  private claim(t: TurnRow) {
    const now = this.d.now()
    const gen = t.gen + 1
    this.sql.exec(
      `UPDATE turns SET state = 'starting', gen = ?, starting_deadline_ms = ?, claimed_at_ms = ?, placed = 0, pool_queued = 0,
        runner = NULL, runner_last_seq = -1, watch_json = NULL WHERE turn_id = ?`, gen, now + STARTING_DEADLINE_MS, now, t.turn_id)
    this.watchTask(t.turn_id, now + WATCH_EVERY_MS)
    // The start's awaited steps in one span (files, model, prompt, reserve, mint, place), its child spans under it.
    void withSpan('turn.start', { ...turnAttrs(t), 'inhouse.gen': gen, 'inhouse.queue_wait_ms': Math.max(0, now - t.created_at_ms) }, () => this.start(t.turn_id, gen))
      .catch(err => console.error({ event: 'turn_start_failed', turnId: t.turn_id, requestId: t.request_id, error: safeError(err) }))
  }

  // ---------- start (4.4) ----------

  /** Whether the start's reads run side by side (`START_PARALLEL`); a test sets it to compare with the reads in a row. */
  startParallel: boolean = SPEED_SWITCHES.START_PARALLEL
  /** One check per model call (`ADMIT_ONE_CALL`): the model check settles the turn's models and web search, before the mint. */
  admitOneCall: boolean = SPEED_SWITCHES.ADMIT_ONE_CALL

  /** A start step that began at `since` ended now (turn-timing.ts; a test seam's wait is never in it). */
  private timed(turnId: string, step: StartStep, since: number): void {
    this.timings.step(turnId, step, this.d.now() - since)
  }

  /** A start read, after its test seam, timed as `step` when it answers. Started once, when first asked for. */
  private startRead<T>(turnId: string, step: StartStep, read: () => Promise<T>, seam?: 'files' | 'model' | 'prompt'): Read<T> {
    return once(async () => {
      if (seam !== undefined) await this.beforeStep?.(seam, turnId)
      const since = this.d.now()
      const value = await read()
      this.timed(turnId, step, since)
      return value
    })
  }

  private async start(turnId: string, gen: number): Promise<void> {
    let t = this.current(turnId, gen, 'starting')
    if (!t) return
    this.timings.begin(turnId)
    // A job's turn starts only while its job runs and before its cap (N3: nothing starts past 8 hours).
    if (t.job_id !== null && !this.jobs.mayStart(t.job_id)) {
      const f = this.current(turnId, gen, 'starting')
      if (f) this.fence(f, { outcome: 'stopped' })
      return
    }
    const atts = this.attachments(t)
    const { chat_id: chatId, owner_id: ownerId, picker_id: pickerId } = t
    const web = { fetch: webFetchOf(t.web_fetch_json), fetchOn: t.web_fetch_on !== 'off', search: t.web_search === 'on' }
    const run = { ownerId, chatId, ...connectionsOffFrom(t.connections_off_json) }
    const builder = this.d.systemPrompt
    const turnFacts = t.resume_json === null ? this.d.turnFacts : undefined
    // Not for a store check: it follows its own rules, and its message stays as its slot stored it.
    const savedNotes = t.resume_json === null && t.output_format_json === null ? this.d.savedNotes : undefined
    const asked = [pickerId, CATALOG.at(-1)!.id, ...(this.admitOneCall ? recheckIds(t) : [])]
    const actionsOn = this.d.actionsOn
    // The start's reads. None of them writes, so each may run before the steps it is judged after: with
    // `START_PARALLEL` they all start now and the start waits for every one; without, each starts where it is judged.
    // Either way they are judged below in one order, so two that fail give the outcome of the first, as in a row.
    const reads = {
      files: this.startRead(turnId, 'files', () => this.d.ports.files.inputsOf(chatId, atts.map(a => a.fileId)), 'files'),
      model: this.startRead(turnId, 'model_check', () => Promise.all([this.d.modelUsable(asked), this.admitOneCall ? this.d.webSearchOn?.() : undefined]), 'model'),
      prompt: typeof builder === 'string'
        ? once(async (): Promise<StartPrompt> => { await this.beforeStep?.('prompt', turnId); return { text: builder, version: null } })
        : this.startRead<StartPrompt>(turnId, 'prompt', () => builder(turnId, web, run), 'prompt'),
      facts: turnFacts === undefined ? null : this.startRead(turnId, 'facts', () => turnFacts(ownerId, chatId)),
      notes: savedNotes === undefined ? null : this.startRead(turnId, 'notes', () => savedNotes(ownerId, chatId)),
      actions: this.startRead(turnId, 'actions', async () => (await actionsOn?.()) === true),
      skills: this.startRead(turnId, 'skills', () => this.d.brandSkills(ownerId, chatId)),
      held: eager(() => this.d.ports.files.holdsAny(chatId)),
    }
    // The start hold. Side by side, it is asked for as soon as the files and model checks pass (the same answers judged
    // below), so it runs beside the prompt build and is part of the join; a check that fails still ends the turn before
    // any hold. In a row it is asked for where it is judged. Either way it is judged after the prompt.
    let holding: Promise<ReserveAnswer | null> | undefined
    if (this.startParallel) {
      const holdOnceChecked = async () => {
        const [files, model] = await Promise.all([atts.length > 0 ? reads.files() : null, reads.model()])
        const now = this.current(turnId, gen, 'starting')
        if (now && (files === null || files.ok && !('missing' in files.value)) && model.ok && model.value[0][0]) await (holding = this.askHold(now, gen, reads.facts))
      }
      // The actions read only counts when the prompt has no word on acting, which a fixed prompt never has; a built one
      // gives it (connected.ts), so the read starts below only if a builder left it out.
      const joinedAt = this.d.now()
      await Promise.all([
        atts.length > 0 ? reads.files() : null, reads.model(), reads.prompt(), reads.facts?.(), reads.notes?.(),
        typeof builder === 'string' ? reads.actions() : null, reads.skills(), holdOnceChecked(),
      ])
      this.timings.joined(turnId, [
        'files', 'model_check', 'prompt', 'facts', 'notes', 'skills', ...(typeof builder === 'string' ? ['actions' as const] : []), ...(holding === undefined ? [] : ['reserve' as const]),
      ], this.d.now() - joinedAt)
    }

    // The attachments are checked again when a queued turn starts (4.9).
    if (atts.length > 0) {
      const found = await reads.files()
      // A read that throws rejects the start, as it always has (claim logs it; the watchdog requeues the turn).
      if (!found.ok) throw found.error
      t = this.current(turnId, gen, 'starting')
      if (!t) return
      if ('missing' in found.value) return this.failUnstarted(t, { outcome: 'failed', reason: 'files' })
    }

    // The model again (A3, from #153's review): switched off or unpriced while the turn waited → `model_off`, before
    // any hold or runner is spent (the egress would refuse its every call anyway). A settings read that fails leaves the
    // turn `starting`: the watchdog requeues it at the deadline (counted, so it can't loop).
    const model = await reads.model()
    if (!model.ok) {
      console.error({ event: 'turn_model_check_failed', error: safeError(model.error) })
      return
    }
    const [[usable, cheaperOn, ...more], webSearch] = model.value
    t = this.current(turnId, gen, 'starting')
    if (!t) return
    if (!usable) return this.failUnstarted(t, { outcome: 'failed', reason: 'model_off' })
    this.sql.exec('UPDATE turns SET cheaper_on = ? WHERE turn_id = ?', cheaperOn ? 1 : 0, turnId)
    if (this.admitOneCall) settleTurnSwitches(this.sql, t, more, webSearch)
    // The turn's system prompt (P5: built per turn, v3). A builder that rejects falls back to the static v2 prompt, so the
    // turn is never stranded in `starting`.
    // The version sent is kept beside the start record (`prompt_version`, #337 review): null for a fixed prompt.
    let systemPrompt: string
    let promptVersion: number | null = null
    let promptApps: string | null = null
    // The prompt's own word on acting. A builder that failed sent the static v2, which names no operation: false.
    let promptActions: boolean | undefined
    let toolStamp: string | undefined
    const prompt = await reads.prompt()
    if (prompt.ok) {
      systemPrompt = prompt.value.text
      promptVersion = prompt.value.version
      promptApps = prompt.value.apps === undefined || prompt.value.apps === null ? null : JSON.stringify(prompt.value.apps)
      promptActions = prompt.value.actions
      toolStamp = prompt.value.toolStamp
    } else {
      // The error's name only: a builder's message could carry hub or D1 text (P8a's log guard, A10).
      console.error({ event: 'turn_prompt_failed', turnId, error: safeError(prompt.error) })
      systemPrompt = SYSTEM_PROMPT_V2
      promptVersion = 2
      promptActions = false
    }
    // Prompt v9: the turn's own lines, the time line and the files the chat's last turns didn't keep. Always
    // at least the time line (UTC only when the facts can't be read), so the prompt never ends with the person's text or an
    // attachment's name, which could pass for a line from Inhouse. Not on a resume turn: its prompt is empty (the runner
    // resumes the deferred call on `""`), so nothing of the person's is there to end it, and the next turn names its files.
    let time: string | null = null, slack: string | null = null
    if (reads.facts !== null) {
      const facts = await reads.facts()
      if (facts.ok) [time, slack] = [timeLine(this.d.now(), facts.value), slackLine(facts.value.slack)]
      else console.error({ event: 'turn_facts_unread', turnId, error: safeError(facts.error) })
    }
    // The saved notes, in what the message leaves of the runner's cap. Whether they are sent is settled with the session.
    let notes: StartNotes | null = null, othersRead = true
    if (reads.notes !== null) {
      const saved = await reads.notes()
      if (saved.ok) [notes, othersRead] = [await startNotes(saved.value, { text: t.text, quote: t.quote ?? undefined, attachments: atts }), saved.value.shared]
      else console.error({ event: 'turn_notes_unread', turnId, error: safeError(saved.error) })
    }
    // The connections' copy synced beside the start (never in its way).
    this.d.onTurnStart?.()
    let actions = false
    if (promptActions !== undefined) actions = promptActions
    else {
      const on = await reads.actions()
      if (on.ok) actions = on.value
      else console.error({ event: 'turn_actions_unreadable', turnId, error: safeError(on.error) })
    }
    // The fence once more after the reads: a stop, a pause or a reset during any of them ends the start here (a hold
    // asked for already gives itself back: `askHold`).
    t = this.current(turnId, gen, 'starting')
    if (!t) return
    // The start hold's amount, or the ledger's refusal (a cap or a budget: the ledger doing its job, not an error).
    const r = await (holding ?? this.askHold(t, gen, reads.facts))
    if (r === null) return
    t = this.current(turnId, gen, 'starting')
    if (!t) return
    if ('refused' in r) {
      if (r.refused === 'cap_reached') {
        this.emit(t.run_id, null, { type: 'notice', code: 'cap_reached' })
        return this.cancelUnstarted(t, 'cap_reached')
      }
      // The job's budget can't take this turn's start hold: cancelled, never retried; the job ends `budget`.
      if (r.refused === 'job_budget') return this.cancelUnstarted(t, 'job_budget')
      return this.budgetBusy(t)
    }
    // The ledger's first answer is the start hold (the floor of every close's hold, 8.2); a later attempt's reserve
    // answers the same reservation and leaves the queue's last answer alone. Its room plus the hold it answered is the
    // turn's reach (the gate's quarter rule, gate.ts): both are the ledger's own, read together.
    this.sql.exec(
      `UPDATE turns SET reserved = 2, budget_wait_since_ms = CASE WHEN resume_json IS NULL THEN NULL ELSE budget_wait_since_ms END, ledger_reach_micro = ?, ledger_reach_at_ms = ?,
        ledger_hold_micro = CASE WHEN start_hold_micro = 0 THEN ? ELSE ledger_hold_micro END,
        start_hold_micro = CASE WHEN start_hold_micro = 0 THEN ? ELSE start_hold_micro END WHERE turn_id = ?`,
      r.roomMicro + r.reservedMicro, this.d.now(), r.reservedMicro, r.reservedMicro, turnId)

    // The session (sync).
    const cs = this.chatState(t.chat_id)
    // A resume admitted during this start's awaits answers first (as `admit()` holds a send while a resume is queued or
    // starting), so this one ends here. `advance` holds all but a job's continuation while the chat waits.
    if (t.resume_json === null && this.count("chat_id = ? AND resume_json IS NOT NULL AND state IN ('queued', 'starting') AND turn_id != ?", t.chat_id, t.turn_id) > 0) {
      return this.cancelUnstarted(t, 'session_unusable')
    }
    this.notePrestart(t)
    let sessionId: string
    let expect: StartWithoutToken['expect'] = null
    if (!cs || cs.session === 'none' || cs.session_id === null) {
      // The id its chat's `prepare` held, if any: the spare was started under it.
      sessionId = takeReserved(this.sql, t.chat_id, t.owner_id) ?? this.d.newSessionId?.() ?? crypto.randomUUID()
      this.sql.exec("UPDATE chat_state SET session_id = ?, session = 'none' WHERE chat_id = ?", sessionId, t.chat_id)
    } else if (cs.session === 'resumable' && cs.checkpoint_main_entries !== null && cs.checkpoint_main_entries >= 1) {
      sessionId = cs.session_id
      expect = { mainEntries: cs.checkpoint_main_entries, lastUuid: cs.checkpoint_last_uuid, lastUuidIndex: cs.checkpoint_last_uuid_index }
    } else {
      return this.cancelUnstarted(t, 'session_unusable')
    }
    // The notes go with a session's first message, and again only once they changed: `held` is what it holds already.
    const held = expect === null ? null : cs!.notes_stamp
    const notesDue = notes !== null && notes.stamp !== held ? notes : null
    let context = ''
    if (t.resume_json === null) {
      const refused = lastRefused(this.sql, t.chat_id, t.turn_id)
      const restarted = expect === null && t.owner_id !== SYSTEM_MEMBER_ID && this.count('chat_id = ? AND turn_id != ? AND query_ran = 1', t.chat_id, t.turn_id) > 0
      context = (notesDue === null ? '' : `${notesDue.text}\n`)
        + turnContext([time ?? utcTimeLine(this.d.now()), slack, restarted ? restartLine(t.chat_id, othersRead) : null, notSavedLine(refused.files, refused.more)])
    }
    let start: StartWithoutToken
    try {
      start = buildStart({
        turnId, chatId: t.chat_id, sessionId, expect, text: t.text, quote: t.quote, attachments: atts, model: t.model,
        sideModel: t.side_model, effort: t.effort as StartWithoutToken['effort'], maxTurns: t.max_turns,
        webFetchDomains: webFetchOf(t.web_fetch_json), webFetchTyped: webFetchTypedOf(t.web_fetch_typed_json), webSearch: t.web_search === 'on',
        systemPrompt,
        outputFormat: t.output_format_json === null ? undefined : JSON.parse(t.output_format_json) as OutputFormat,
        subagentModel: t.subagent_model,
        actions, context, toolStamp, auditLate: LAST_ROUTES.includes('audit'), storeDelta: SPEED_SWITCHES.STORE_DELTA_CHECK,
        // Nobody writes next in a routine's task or a store check's: kept, it would only take a waiting person's place.
        keepSession: SPEED_SWITCHES.SESSION_KEEP && t.owner_id !== SYSTEM_MEMBER_ID, live: SPEED_SWITCHES.STREAM_LIVE,
        titleFrom: titleFromOf({
          text: t.text, ownerId: t.owner_id, resume: t.resume_json !== null, job: t.job_id !== null, structured: t.output_format_json !== null, named: t.source === 'fix',
          otherTurns: this.count('chat_id = ? AND turn_id != ?', t.chat_id, t.turn_id), untitled: untitledFrom(this.sql, t.chat_id, t.turn_id),
        }),
      })
    } catch (err) {
      console.error({ event: 'turn_start_unbuildable', error: safeError(err) })
      return this.failUnstarted(t, { outcome: 'failed', reason: 'protocol' })
    }
    this.sql.exec('UPDATE turns SET session_id = ?, start_json = ?, prompt_version = ?, prompt_apps = ?, notes_stamp = ?, titled = CASE WHEN ? = 1 THEN COALESCE(titled, 0) END WHERE turn_id = ?', sessionId, JSON.stringify(start), promptVersion, promptApps, notesDue?.stamp ?? held, start.titleFrom === undefined ? 0 : 1, turnId)
    await this.mintAndPlace(turnId, gen, reads.skills, reads.held)
  }

  /**
   * 4.4 steps 4 and 5: a fresh token (fenced on return: obligation 2), then the placement. `skills` and `held`: the start's
   * own reads of the brand's skills and of whether the chat holds files; a placement retry reads both afresh.
   */
  private async mintAndPlace(turnId: string, gen: number, skills?: Read<BrandSkillFile[]>, held?: Read<boolean>): Promise<void> {
    let t = this.current(turnId, gen, 'starting')
    if (!t || t.start_json === null || t.session_id === null) return
    const { owner_id: ownerId, chat_id: chatId } = t
    const holds = held ?? eager(() => this.d.ports.files.holdsAny(chatId))
    // The brand's skills. A read that fails leaves the turn `starting`, as the model check does: the watchdog requeues it.
    const read = await (skills ?? this.startRead(turnId, 'skills', () => this.d.brandSkills(ownerId, chatId)))()
    if (!read.ok) {
      console.error({ event: 'turn_brand_skills_failed', error: safeError(read.error) })
      return
    }
    const brandSkills = read.value
    const noFiles = noFilesOf(turnId, await holds())
    t = this.current(turnId, gen, 'starting')
    if (!t || t.start_json === null || t.session_id === null) return
    await this.beforeStep?.('mint', turnId)
    const mintSince = this.d.now()
    const token = await this.d.tokens.mint({
      turnId, runId: t.run_id, chatId: t.chat_id, memberId: t.owner_id, sessionId: t.session_id, model: t.model, sideModel: t.side_model,
      subagentModel: t.subagent_model,
    }, this.d.now())
    const tokenHash = await hashRunToken(token)
    this.timed(turnId, 'mint', mintSince)
    t = this.current(turnId, gen, 'starting')
    if (!t || t.placed === 1 && t.pool_queued === 0) {
      // Fenced (or another attempt placed it) while the token was minted: this token never leaves.
      this.d.tokens.revokeToken(tokenHash, 'fenced')
      return
    }
    let rs
    try {
      rs = RunStartSchema.parse({ ...JSON.parse(t.start_json!), ...(brandSkills.length > 0 ? { brandSkills } : {}), ...noFiles, runToken: token })
    } catch (err) {
      this.d.tokens.revokeToken(tokenHash, 'unbuildable')
      console.error({ event: 'turn_start_unbuildable', error: safeError(err) })
      return this.failUnstarted(t, { outcome: 'failed', reason: 'protocol' })
    }
    this.sql.exec('UPDATE turns SET placed = 1, pool_queued = 0 WHERE turn_id = ? AND gen = ?', turnId, gen)
    await this.beforeStep?.('place', turnId)
    const placeSince = this.d.now()
    const answer = await withSpan('turn.place', turnAttrs(t), async span => {
      const a = await this.d.ports.pool.place(rs, gen)
      const outcome = 'admitted' in a ? 'admitted' : 'queued' in a ? 'queued' : 'ambiguous' in a ? 'ambiguous' : a.refused
      // A full or draining pool is capacity (the turn waits); an ambiguous answer or a refusal of the turn itself fails.
      markOutcome(span, outcome, outcome === 'ambiguous' || outcome === 'rejected' || outcome === 'files')
      return a
    })
    this.timed(turnId, 'place', placeSince)
    this.placed(turnId, gen, answer, tokenHash)
  }

  /** The pool's answer to a placement (4.4 step 5; obligations 6 and 7). */
  private placed(turnId: string, gen: number, answer: Awaited<ReturnType<BrandAgentPorts['pool']['place']>>, tokenHash: string) {
    const t = this.turn(turnId)
    if (!t) return
    const named = 'admitted' in answer ? answer.admitted : 'ambiguous' in answer ? answer.ambiguous : null
    if (t.gen === gen && t.state === 'starting') {
      if ('admitted' in answer) return this.goLive(t, answer.admitted)
    } else {
      // A late answer (obligation 6, H1 of #153's review). This attempt is still the turn's own while its token stands
      // (a requeue or a cancel before admission revokes it; a terminal event or a fence only closes routes): then it
      // is the attempt a push made live, or that ended or was fenced since, so keep its token (the grace still needs
      // `store` and `events`), name the runner if none is, and never stop it.
      if (this.tokenStands(tokenHash)) {
        if (named !== null && (t.state === 'live' || t.state === 'ending')) {
          this.sql.exec('UPDATE turns SET runner = ? WHERE turn_id = ? AND runner IS NULL', named, turnId)
        }
        // Fenced while the placement was in flight: the fence's own stop may have reached the runner before the run was
        // admitted there (a 404 the runner takes as done), so stop it again now that it is (round 2 low). The token
        // stays: the grace still flushes through `store` and `events`.
        if (named !== null && t.fenced === 1) {
          void this.d.ports.pool.stop(named, turnId).catch(err => console.error({ event: 'turn_fenced_stop_failed', turnId, requestId: t.request_id, error: safeError(err) }))
        }
        return
      }
      // An attempt requeued or cancelled before admission: its token goes, and a runner it reached is stopped (best
      // effort), unless a newer attempt of the turn (same turn id) is on that runner now.
      this.d.tokens.revokeToken(tokenHash, 'fenced')
      const newerThere = t.runner === named && (t.state === 'starting' || t.state === 'live' || t.state === 'ending')
      if (named !== null && !newerThere) {
        void this.d.ports.pool.stop(named, turnId).catch(err => console.error({ event: 'turn_undo_stop_failed', turnId, requestId: t.request_id, error: safeError(err) }))
      }
      return
    }
    if ('queued' in answer) {
      this.d.tokens.revokeToken(tokenHash, 'queued')
      // Once per turn, whatever its later attempts do (L6).
      const told = this.sql.exec("SELECT 1 FROM events WHERE turn_id = ? AND json = ? LIMIT 1", turnId, JSON.stringify({ type: 'notice', code: 'pool_busy' })).toArray().length > 0
      if (!told) this.emit(t.run_id, turnId, { type: 'notice', code: 'pool_busy' })
      this.sql.exec('UPDATE turns SET pool_queued = 1 WHERE turn_id = ?', turnId)
      return
    }
    if ('ambiguous' in answer) {
      // Never another runner: stop it there, then ask until the answer is certain (1.3, `starting`).
      this.sql.exec('UPDATE turns SET runner = ?, watch_json = ? WHERE turn_id = ?', answer.ambiguous, JSON.stringify({ ambiguous: true } satisfies Watch), turnId)
      this.watchTask(turnId, this.d.now())
      return
    }
    this.d.tokens.revokeToken(tokenHash, 'refused')
    switch (answer.refused) {
      case 'pool_full': return this.cancelUnstarted(this.turn(turnId)!, 'pool_full')
      case 'files': return this.failUnstarted(this.turn(turnId)!, { outcome: 'failed', reason: 'files' })
      case 'rejected': return this.failUnstarted(this.turn(turnId)!, { outcome: 'failed', reason: 'protocol' })
      // Back to the run's queue, tried again by `run-advance` (not at once: a pool that answers `draining` while
      // `drainState` says none would otherwise loop the claim).
      case 'draining': return this.requeue(this.turn(turnId)!, false, false)
    }
  }

  /** Whether this token was never revoked (its routes may be closed). */
  private tokenStands(tokenHash: string): boolean {
    return this.sql.exec('SELECT 1 FROM run_tokens WHERE token_hash = ? AND revoked_at_ms IS NULL', tokenHash).toArray().length > 0
  }

  protected goLive(t: TurnRow, runner: string | null) {
    const now = this.d.now()
    // The turn went live: the runner, the time from its claim to here (the start steps and the placement), and each
    // step's own time (`inhouse.t.<step>_ms`; a push that made it live before the placement answered has no `place`).
    withSpan('turn.live', {
      ...turnAttrs(t), 'inhouse.runner': runner ?? t.runner ?? undefined, 'inhouse.start_ms': t.claimed_at_ms === null ? undefined : Math.max(0, now - t.claimed_at_ms),
      ...this.timings.startAttrs(t.turn_id),
    }, () => {
      this.sql.exec(
        `UPDATE turns SET state = 'live', runner = COALESCE(?, runner), pool_queued = 0, last_push_ms = COALESCE(last_push_ms, ?),
          last_progress_ms = COALESCE(last_progress_ms, ?), started_at_ms = ?, watch_json = NULL WHERE turn_id = ?`,
        runner, now, now, now, t.turn_id)
      this.emit(t.run_id, t.turn_id, { type: 'turn.started', turnId: t.turn_id, model: t.picker_id })
      // The first check no later than the server's cut (a short `JOB_CUT_MS` cuts on time).
      this.watchTask(t.turn_id, Math.min(now + WATCH_EVERY_MS, this.jobs.cutAt(this.turn(t.turn_id)!) ?? Number.POSITIVE_INFINITY))
    })
  }

  /**
   * `budget_busy`: back to `queued`, tried again in 15 s, failed after 2 minutes of waiting (4.4 step 2). An answer's
   * resume waits as long as another turn may hold the money: its answer can't be sent again.
   */
  private budgetBusy(t: TurnRow) {
    const now = this.d.now()
    const since = t.budget_wait_since_ms ?? now
    if (now - since >= (t.resume_json === null ? BUDGET_WAIT_MAX_MS : TURN_MAX_MS)) return this.failUnstarted(t, { outcome: 'failed', reason: 'budget_busy' })
    if (t.budget_wait_since_ms === null) this.emit(t.run_id, null, { type: 'notice', code: 'budget_busy' })
    this.sql.exec(
      `UPDATE turns SET state = 'queued', gen = gen + 1, budget_wait_since_ms = ?, placed = 0, starting_deadline_ms = NULL
        WHERE turn_id = ?`, since, t.turn_id)
    this.d.scheduler.cancel(`turn-watch:${t.turn_id}`)
    this.d.scheduler.schedule({ id: `run-advance:${t.run_id}`, kind: 'run-advance', dueAtMs: now + BUDGET_RETRY_MS })
  }

  /**
   * Back to `queued` for another attempt (1.3): the attempt's tokens are revoked first; past 2 requeues (counted when
   * `counts`) the turn fails `session_crashed`. Reachable from a held live attempt too (A9, `released`), so that
   * attempt's timings, held end and checkpoint mark are cleared: the next attempt starts its own.
   */
  protected requeue(t: TurnRow, counts: boolean, advanceNow = true) {
    this.d.tokens.revokeTurn(t.turn_id, 'requeued')
    this.gate.stopWaiters(t.turn_id)
    if (counts && t.requeues >= MAX_REQUEUES) return this.failUnstarted(t, { outcome: 'failed', reason: 'session_crashed' }, 'requeues')
    if (t.pool_queued === 1) this.d.ports.pool.dequeue(t.turn_id)
    this.sql.exec(
      `UPDATE turns SET state = 'queued', gen = gen + 1, placed = 0, pool_queued = 0, runner = NULL, runner_last_seq = -1,
        watch_json = NULL, starting_deadline_ms = NULL, started_at_ms = NULL, last_push_ms = NULL, last_progress_ms = NULL,
        ending_since_ms = NULL, held_json = NULL, saw_checkpoint = 0, cap_cut = 0, budget_wait_since_ms = NULL,
        requeues = requeues + ? WHERE turn_id = ?`, counts ? 1 : 0, t.turn_id)
    this.d.scheduler.cancel(`turn-watch:${t.turn_id}`)
    if (advanceNow) this.advance(t.run_id)
    else this.d.scheduler.schedule({ id: `run-advance:${t.run_id}`, kind: 'run-advance', dueAtMs: this.d.now() + BUDGET_RETRY_MS })
  }

  // ---------- the placement hooks (W2 fit point 3; obligation 9) ----------

  /** A turn in the placement queue may try again: revoke the old attempt's token, mint a new one, place again. */
  async retryPlacement(turnId: string): Promise<void> {
    const t = this.turn(turnId)
    if (!t || t.state !== 'starting' || t.pool_queued !== 1) return
    this.d.tokens.revokeTurn(turnId, 'placement_retry')
    await this.mintAndPlace(turnId, t.gen)
  }

  /** The turn waited 60 s in the placement queue: it fails `pool_full` (an answer's resume goes back to its run's queue). */
  placementExpired(turnId: string): void {
    const t = this.turn(turnId)
    if (!t || t.state !== 'starting' || t.pool_queued !== 1) return
    this.sql.exec('UPDATE turns SET pool_queued = 0 WHERE turn_id = ?', turnId)
    this.cancelUnstarted(this.turn(turnId)!, 'pool_full')
  }

  /**
   * Each person turn's typed links (`typedLinksOf`), cached by turn id: a turn's text never changes, so the chat's
   * earlier messages are parsed once per object, not on every send and answer check. A text skipped for the budget is
   * never cached (it counts none now, and is tried again later). Cleared past `TYPED_CACHE_MAX` turns.
   */
  private typedCache = new Map<string, string[]>()
  private typedOf(turnId: string, text: string, budget: TypedBudget): string[] {
    const hit = this.typedCache.get(turnId)
    if (hit !== undefined) return hit
    const skipped = budget.skipped
    const links = typedLinksOf(text, budget)
    if (budget.skipped === skipped) {
      if (this.typedCache.size >= TYPED_CACHE_MAX) this.typedCache.clear()
      this.typedCache.set(turnId, links)
    }
    return links
  }

  /**
   * The links a person typed in their own messages in `chatId` so far, under the caller's budget: a message past it
   * counts none and `budget.skipped` says so (the answer check then checks its links like any other).
   */
  protected typedInChat(chatId: string, budget: TypedBudget): Set<string> {
    const out = new Set<string>()
    for (const r of this.sql.exec<{ turn_id: string; text: string }>("SELECT turn_id, text FROM turns WHERE chat_id = ? AND source = 'person' ORDER BY created_at_ms", chatId)) {
      for (const l of this.typedOf(r.turn_id, r.text, budget)) out.add(l)
    }
    return out
  }

  /**
   * The links a person's send may read once: those they typed in it (`typedLinksOf`), less
   * - every link an agent wrote in this chat before any person typed it (`linksWrittenIn`: as written and as the chat
   *   draws it), in the order the chat's events were stored: in its answers and every other event the chat shows
   *   (steps, questions, suggestions), a question still waiting (`deferred_json`), a quote (this send's too), and
   *   every turn text no person typed; only a person's own message (their turn's `turn.queued`) is theirs. A page the
   *   agent read can make it write an address carrying data and ask the person to paste it; a link the person typed
   *   first and the agent then repeated stays theirs. Known gap: an action card's text and a file's contents aren't
   *   read here;
   * - on a resend that replaces an answer (Regenerate, an edited question: `replacesRun`), every link a person already
   *   typed in this chat, and every link at all when one of the chat's messages was past the budget (its links unknown):
   *   a click re-sends the text, and a link read (or tried) once comes back only when the person sends it again.
   * Nothing an agent wrote is parsed here: each event's drawn text was stored with it (`emit`), so a send reads the
   * chat's events once, in order, and compares strings. Three things are drawn on the send, under one `PARSE_BUDGET`:
   * an event stored undrawn (before the column, or in a step whose budget an earlier event used up; drawn once and
   * kept), a waiting question and this send's quote. An event that
   * couldn't be drawn, when stored or now, counts as writing every link (fail closed; one log line per send).
   */
  private typedToGrant(t: SubmitTurn): string[] {
    const budget = typedBudget()
    const typed = typedLinksOf(t.input.text, budget)
    if (typed.length === 0) return []
    const resend = t.input.replacesRun !== undefined
    const earlier = resend ? this.typedInChat(t.chatId, budget) : new Set<string>()
    if (resend && budget.skipped > 0) {
      console.log({ event: 'typed_links_dropped', typed: typed.length, kept: 0, resend, skipped: budget.skipped, undrawable: 0 })
      return []
    }
    // Who wrote each link first, in the order the chat's events were stored (their rowid): a person's own message is its
    // `turn.queued` event; everything else is the agent's.
    const byPerson = new Map<string, number>()
    const byAgent = new Map<string, number>()
    const first = (m: Map<string, number>, links: readonly string[], n: number) => { for (const l of links) if (!m.has(l)) m.set(l, n) }
    const late = parseBudget()
    let undrawable = 0
    const written = (strings: readonly string[], stored: DrawnEvent, n: number) => {
      if (stored.undrawable) undrawable++
      if (strings.length > 0) first(byAgent, linksWrittenIn(typed, strings.join('\n'), stored), n)
    }
    // Texts drawn on this send are held until the cursor is done, so they share one allowance too (`LATE_DRAWN_MAX`).
    const drawnLate: { n: number; stored: DrawnEvent }[] = []
    let heldLate = 0
    const events = this.sql.exec<{ n: number; run_id: string; seq: number; turn_id: string | null; json: string; source: string | null; drawn: string | null; undrawable: number }>(
      `SELECT e.rowid AS n, e.run_id, e.seq, e.turn_id, e.json, t.source, e.drawn, e.undrawable FROM events e JOIN runs r ON r.run_id = e.run_id LEFT JOIN turns t ON t.turn_id = e.turn_id
        WHERE r.chat_id = ? ORDER BY e.rowid`, t.chatId)
    for (const e of events) {
      // Once an agent event holds every typed link, no later event changes who wrote one first.
      if (byAgent.size === typed.length) break
      const ev = JSON.parse(e.json) as { type?: unknown; text?: unknown }
      const own = ev.type === 'turn.queued' && e.source === 'person' && e.turn_id !== null
      if (own && typeof ev.text === 'string') first(byPerson, this.typedOf(e.turn_id!, ev.text, budget), e.n)
      const strings = agentStrings(ev, own)
      let stored: DrawnEvent
      if (e.drawn !== null) stored = { drawn: e.drawn, undrawable: e.undrawable === 1 }
      else if (heldLate > AgentCore.LATE_DRAWN_MAX) stored = { drawn: '', undrawable: true }
      else {
        // Stored before the column, or in a step whose budget had no room left for it: drawn now and kept. One this
        // send's budget or its allowance of held text had no room left for is tried again on the next send (it counts
        // as undrawable on this one).
        const fresh = late.left === PARSE_BUDGET
        const now = fitRow(e.json, drawEvent(strings, late))
        if (!now.undrawable || fresh || now.why !== 'budget') {
          drawnLate.push({ n: e.n, stored: now })
          heldLate += now.drawn.length
          // Undrawable for good, found only now: said once, as `emit` says it for an event it stores (no text of it).
          if (now.undrawable) console.log({ event: 'typed_links_undrawable', runId: e.run_id, seq: e.seq, why: now.why, late: true })
        }
        stored = now
      }
      written(strings, stored, e.n)
    }
    for (const d of drawnLate) this.sql.exec('UPDATE events SET drawn = ?, undrawable = ? WHERE rowid = ?', d.stored.drawn, d.stored.undrawable ? 1 : 0, d.n)
    // A question the agent asked that still waits: shown to the person, after every stored event.
    for (const r of this.sql.exec<{ deferred_json: string }>('SELECT deferred_json FROM turns WHERE chat_id = ? AND deferred_json IS NOT NULL', t.chatId)) {
      const strings = stringsIn(JSON.parse(r.deferred_json) as unknown)
      written(strings, drawEvent(strings, late), Number.MAX_SAFE_INTEGER - 1)
    }
    if (t.input.quote !== undefined) written([t.input.quote], drawEvent([t.input.quote], late), Number.MAX_SAFE_INTEGER)
    const out = typed.filter(l => {
      const agentAt = byAgent.get(l)
      const personAt = byPerson.get(l)
      return (agentAt === undefined || (personAt !== undefined && personAt < agentAt)) && !earlier.has(l)
    })
    if (out.length < typed.length) console.log({ event: 'typed_links_dropped', typed: typed.length, kept: out.length, resend, skipped: budget.skipped, undrawable })
    return out
  }
}
