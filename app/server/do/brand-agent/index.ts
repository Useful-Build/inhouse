// The BrandAgent Durable Object (P3, p3-design section 4): one per brand, `env.BRAND_AGENT.getByName('brand')`. Owner:
// W1 (p3-w1.md). The class wires the object's SQLite, its scheduler (the one owner of the alarm), the run tokens and
// the ports (compose.ts) to the turn engine (core.ts), and answers the RPC surface (`BrandAgentRpc`, ports.ts). Route
// 34's socket (`fetch`, then the hibernation handlers) runs on the socket hub (sockets.ts, 4.10).
import type { ScriptReads } from './script-reads.ts'
import { DurableObject } from 'cloudflare:workers'
import { apiError } from '../../http.ts'
import { promptHubReads, turnPromptDeps, turnSystemPrompt } from '../../prompt/connected.ts'
import type { AuditEntry, PushAck, RunEvent } from '../../../shared/protocol/index.ts'
import type { LiveAck, LiveBatch } from '../../../shared/protocol/index.ts'
import type { ActiveRun, FilesMarked, PauseState, SendTurnResult } from '../../../shared/contract/runs.ts'
import type { ProposedRule, RoutineCard } from '../../../shared/contract/chat.ts'
import { ProposedRuleSchema, RoutineCardSchema } from '../../../shared/contract/chat.ts'
import type { CallImages } from '../../../shared/contract/images.ts'
import type { StepsSummary, Trace } from '../../../shared/contract/trace.ts'
import type { Job } from '../../../shared/contract/jobs.ts'
import { asksDeps, checkBackDeps, composePorts, jobDeps, wireP6 } from './compose.ts'
import { CheckBacks } from './check-back.ts'
import type { CheckBackAnswer, CheckBackAsk } from './check-back.ts'
import { Asks, actionsOn, createAskTables } from './asks.ts'
import { createInvocationTables, keepScriptRun, markScriptPlain, readScriptRun, recordInvocation, type StoredScriptRun } from './invocations.ts'
import { hubAccountFacts } from './hub-accounts.ts'
import { hubWriteTools, type HubWriteTools } from './write-tools.ts'
import { syncToolConnections } from './connections-sync.ts'
import { PromptCopy, chosenForLists, hubMemberLists, withOwnOff } from './prompt-copy.ts'
import { cardFactsVia } from './card-facts.ts'
import type { CardFactsAsk } from '../../outbox/detail.ts'
import { keepQuote, takeQuote } from './quotes.ts'
import type { KeptQuote, QuoteKey, SpendQuote } from '../../outbox/spend.ts'
import { taintStore } from '../../egress/taint.ts'
import type { CleanCardFacts } from '../../outbox/detail.ts'
import { alertSpend } from '../../usage/spend-alert.ts'
import { alertApprovalWaiting } from '../../notify-slack/alerts-notices.ts'
import type { HubAccountFacts } from '../../outbox/facts.ts'
import type { ConnectGateway } from '../../../hub/index/contract.ts'
import { questionWaits } from '../../questions/agent.ts'
import { AgentCore } from './core.ts'
import type {
  Actor, AdmitActionAnswer, AdmitAnswer, AskWaitAnswer, BrandAgentParts, BrandAgentPorts, BrandAgentRpc, DeferDecision, DrainState, LeaseAnswer, ModelCallEnd, ModelCallUsage, ModelCallWorst, PersonDataAnswer,
  PoolHealth, Refusal, RunScope, RunsHealth, SubmitTurn,
} from './ports.ts'
import { createAgentTables } from './schema.ts'
import { modelUsable } from './model-check.ts'
import { turnFactsOf } from './turn-facts.ts'
import { savedNotesOf } from '../../mcp/tools/memory/notes.ts'
import { taskSkillFiles } from '../../slack/shared.ts'
import { openStores } from '../../db/stores.ts'
import { chatStore } from '../../db/chats.ts'
import { TASK_LANES, alarmPort, createScheduler, registrySeeds } from './scheduler.ts'
import { poke, revive, taskContext } from './task-ops.ts'
import type { SqlScheduler, TaskContext } from './scheduler.ts'
import { taskHandlers } from './tasks/index.ts'
import { fixTurnFinal } from '../../today/fix-close.ts'
import { slackTurnFinal } from '../../slack/turn-end.ts'
import { summaryMayDiffer } from '../../slack/summary-redraw.ts'
import { armStopAfterBatch, currentTimings, isolateId, loadTestControls, runAlarmNow, seedCursor, setTimings } from '@test-controls'
import { testControlsOn } from '../../ops/test-switch.ts'
import { POKE_ID, TICK_KIND } from '../../routines/tick.ts'
import { actingFor } from '../../routines/acting.ts'
import { createRunTokens } from './tokens.ts'
import { safeError } from '../../safe-error.ts'
import { withSpan } from '../../trace/span.ts'
import { knownSecrets, spanSink } from '../../trace/export.ts'
import { PRINCIPAL_HEADER, SOCKET_REQUEST_ID_HEADER, SocketHub } from './sockets.ts'
import { SOCKET_PING, SOCKET_PONG, isLiveList } from '../../../shared/contract/keys.ts'
import type { HubSocket } from './sockets.ts'
import { SWEEP_EVERY_MS, sweepBy } from './authority.ts'
import type { EgressRoute, RunGrant, TokenRefusal } from './tokens.ts'
import { doPauseState, lagSince } from '../../outbox/gate.ts'
import type { Lag } from '../../ops/signals/needs-check.ts'
import { admitModel } from './admit-model.ts'
import type { ImagesChosen, ModelAdmitAnswer, ModelAdmitAsk } from './ports.ts'
import type { ChosenFile } from '../../files-io/store.ts'
import { brandWebSearch } from './model-check.ts'
import { resolveTurnSettings } from '../../api/runs.ts'

/** What the test build's observe control answers (route 67, `{ action: 'observe' }`). */
export interface TestObservation {
  isolateId: string
  constructedAtMs: number
  nowMs: number
  timings: Record<string, number>
  turn: { state: string; startedAtMs: number | null; cutCause: string | null; interruptAsked: number } | null
  turnWatch: { gen: number; dueAtMs: number; attempts: number; state: string; lastError: string | null } | null
  quarantined: number
}

/** The fields a route sends, picked by name: anything else on the object is dropped. */
function sentTurn(turn: SubmitTurn): SubmitTurn {
  const { chatId, input, by, model, pickerId, effort, sideModel, maxTurns, webFetchDomains, webFetchOn, webFetchTyped, webSearch, subagentModel, requestId } = turn
  return {
    chatId, input, by, model, pickerId, effort, sideModel, maxTurns, webFetchDomains, webFetchTyped: webFetchTyped === true, webSearch,
    ...(webFetchOn === undefined ? {} : { webFetchOn }), ...(subagentModel === undefined ? {} : { subagentModel }),
    ...(requestId === undefined ? {} : { requestId }),
  }
}

export class BrandAgent extends DurableObject<Env> implements BrandAgentRpc {
  private core!: AgentCore
  private sched!: SqlScheduler
  private ports!: BrandAgentPorts
  private hub!: SocketHub
  /** When this instance was constructed (the test build's observe control reports it). */
  private readonly constructedAtMs = Date.now()
  /** The prompt's answers from the hub, kept so a turn's prompt never waits on it (prompt-copy.ts). */
  private promptCopy!: PromptCopy

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    // The sockets' heartbeat, answered by the runtime without waking the object (keys.ts).
    // https://developers.cloudflare.com/durable-objects/api/state/#setwebsocketautoresponse
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(SOCKET_PING, SOCKET_PONG))
    void ctx.blockConcurrencyWhile(async () => {
      const sql = ctx.storage.sql
      createAgentTables(sql)
      // The test build's controls kept in this object's SQLite (the job timings), back in memory: an eviction or a
      // hibernation since a spec set them must not drop them. Only while the controls are switched on (route 67's own
      // switch, test-switch.ts); every other build's module has nothing to load anyway.
      if (testControlsOn(env)) loadTestControls(sql)
      // The admitted calls and the asks' records.
      createInvocationTables(sql)
      createAskTables(sql)
      const now = () => Date.now()
      const tokens = createRunTokens(sql, now)
      const sched: SqlScheduler = createScheduler<TaskContext>({
        sql, alarm: alarmPort(ctx.storage), now, handlers: taskHandlers, lanes: { of: TASK_LANES, waitUntil: work => ctx.waitUntil(work) },
        context: (nowMs): TaskContext => taskContext({ nowMs, env, sql, scheduler: sched, tokens, ports: this.ports, core: this.core, registry: taskHandlers, waitUntil: work => ctx.waitUntil(work) }),
      })
      this.sched = sched
      const parts: BrandAgentParts = {
        sql, scheduler: sched, now,
        hooks: { retryPlacement: id => this.core.retryPlacement(id), placementExpired: id => this.core.placementExpired(id) },
      }
      this.ports = composePorts(env, parts)
      this.promptCopy = new PromptCopy({ sql, now, hub: promptHubReads(env), lists: hubMemberLists(env) })
      this.hub = new SocketHub({
        sql, now,
        sockets: tag => (tag === undefined ? ctx.getWebSockets() : ctx.getWebSockets(tag)) as HubSocket[],
        wakeBy: atMs => sweepBy(sql, sched, Math.min(atMs, now() + SWEEP_EVERY_MS)),
        // A new chat's page is open: its session may start ahead (prestart.ts), after the socket's message is answered.
        prepare: (memberId, chatId, pickerId) => ctx.waitUntil(this.core.prepareChat(memberId, chatId, pickerId, {
          ownerOf: id => chatStore({ db: env.DB }).ownerOf(id),
          settings: id => resolveTurnSettings(openStores(env).settings, id),
        })),
        listsChanged: lists => {
          this.promptCopy.listsChanged(lists)
          // Every way a Today card is handled, or comes back, says so here.
          if (lists.includes('problems')) summaryMayDiffer(sql, sched, now())
        },
      })
      this.core = new AgentCore({
        sql, scheduler: sched, tokens, ports: this.ports, now, db: env.DB,
        // The turn's prompt and what its tool servers list, both from the copy, side by side.
        systemPrompt: async (turnId, web, run) => {
          const acting = run === undefined ? null : actingFor(env.DB, run)
          const [prompt, toolStamp] = await Promise.all([
            turnSystemPrompt(withOwnOff(turnPromptDeps(env, run ?? null, undefined, this.promptCopy.reads()), acting), turnId, web),
            // What they may do with a connection of their own is in the stamp: a role change lists the tools again.
            run === undefined || acting === null ? undefined : this.promptCopy.toolStamp(
              run, env.CF_VERSION_METADATA.id, async () => ({ ...await chosenForLists(env.DB), ownWrites: (await acting).writes !== null, ownOff: (await acting).off }), async () => (await acting).reads,
            ),
          ])
          return { ...prompt, ...(toolStamp === undefined ? {} : { toolStamp }) }
        },
        modelUsable: modelUsable(openStores(env)), defaultSettings: jobDeps(env).defaultSettings, webSearchOn: brandWebSearch(openStores(env)), brandSkills: (ownerId, chatId) => taskSkillFiles(env.DB, ownerId, chatId), taskSeeds: registrySeeds(taskHandlers),
        turnFacts: turnFactsOf(env.DB),
        savedNotes: savedNotesOf(env.DB),
        // Each settled turn's trace to Langfuse, only while the Worker holds the key.
        traceSink: spanSink(env, p => ctx.waitUntil(p)),
        onSettled: () => ctx.waitUntil(alertSpend(env, { nowMs: now() }).then(
          told => { if (told) this.core.changed(['notifications'], null) },
          // The hourly sweep asks again.
          (err: unknown) => console.error({ event: 'spend_alert_failed', error: safeError(err) }),
        )),
        // The Worker's own secret values, scrubbed out of a failed tool's text in the owner's trace.
        knownSecrets: knownSecrets(env),
        onEvent: e => this.hub.onEvent(e),
        sockets: this.hub,
        live: this.hub,
        // The write tools' server only while an operation is enabled.
        actionsOn: () => actionsOn(env.DB),
        asksToRead: tool => this.promptCopy.asksToRead(tool),
        // The connections' copy and the prompt's, refreshed beside each turn's start.
        onTurnStart: () => ctx.waitUntil(Promise.all([syncToolConnections(env, 'run_start', lists => this.hub.changed(lists, null)), this.promptCopy.refresh('run_start')])),
        chatGone: async chatId => {
          const c = await chatStore({ db: env.DB }).ownerOf(chatId)
          return c === null || c.deleted
        },
      })
      wireP6(this.core, env, parts)
      this.core.setJobs(jobDeps(env))
      // A turn that proposed a write gets its turn-end task in `storeFinal`'s own step.
      this.core.addFinalHook(t => this.asks().onTurnFinal(t))
      // The person's Stop takes the turn's check-back with it; a check-back turn cancelled before it started is sent again.
      this.core.addFinalHook(t => this.checkBacks().onTurnFinal(t))
      // A fix started from Today may close once its task's turn is over.
      this.core.addFinalHook(t => fixTurnFinal(sql, sched, t, now()))
      // A Slack thread's task answers there.
      this.core.addFinalHook(t => slackTurnFinal(sql, sched, t, now()))
      // Their new message takes the chat's waiting check-back: its reply answers with the job in mind.
      this.core.addPersonMessageHook(chatId => this.checkBacks().onPersonMessage(chatId))
      // What a Stop called off and went out anyway is told by the chat's next start.
      this.core.owedLine = (t, context) => this.asks().owedLine(t, context)
      // Start fresh: what settled while the session was damaged is told to the new one.
      this.core.addSessionResetHook(chatId => this.asks().onSessionReset(chatId))
      this.core.ensureSeeds()
      await sched.syncAlarm()
    })
  }

  async alarm(): Promise<void> {
    await this.sched.alarm()
  }

  /**
   * The test build's alarm-now control (route 67, server/ops/alarm-now.ts; p4-w6.md OC 2): one scheduler pass, as
   * `alarm()` runs it, called directly (no `blockConcurrencyWhile`: it would hold inbound calls, reset the object after
   * 30 s, and deadlock a handler that calls back into the object). So this pass may overlap the runtime's own alarm:
   * that rests on what the scheduler already relies on for at-least-once alarms, handlers idempotent by task id and
   * results that commit only for the generation they started with (W6's "fire twice, exactly one turn" case tests it).
   * Outside the test build `@test-controls` is the off module, which throws; route 67 answers 404 there first.
   */
  async testRunAlarm(p: { pokeTick?: boolean } = {}): Promise<{ ran: true }> {
    // `pokeTick` makes the routine tick due first (as a routine write does), so a spec can fire a tick again after a stop.
    return runAlarmNow(async () => {
      if (p.pokeTick === true) await this.poke({ kind: TICK_KIND, id: POKE_ID })
      await this.sched.alarm()
    })
  }

  /** The test build's stop-after-batch control (route 67): the next routine tick pass in this object stops after its batch. */
  async testStopAfterBatch(): Promise<{ armed: true }> {
    return armStopAfterBatch()
  }

  async testSetTimings(overrides: Record<string, number>): Promise<{ set: true }> {
    return setTimings(overrides, this.ctx.storage.sql)
  }

  /**
   * The test build's observe control (route 67, read only): this isolate and instance, the job timings in effect, and
   * one turn's cut facts with its `turn-watch` task, so a job spec can say why a cut didn't come (#454/#455's runs).
   */
  async testObserve(turnId: string | null): Promise<TestObservation> {
    // Fails before any read when the controls are off (route 67 never calls it then; this is the object's own guard).
    if (!testControlsOn(this.env)) throw new Error('The test controls are not switched on.')
    const turn = turnId === null ? null : this.core.turn(turnId)
    const watch = turnId === null ? undefined
      : this.ctx.storage.sql.exec<{ id: string; gen: number; due_at_ms: number; attempts: number; state: string; last_error: string | null }>(
        'SELECT id, gen, due_at_ms, attempts, state, last_error FROM due_tasks WHERE id = ?', `turn-watch:${turnId}`).toArray()[0]
    return {
      isolateId: isolateId(), constructedAtMs: this.constructedAtMs, nowMs: Date.now(), timings: currentTimings(),
      turn: turn === null ? null : { state: turn.state, startedAtMs: turn.started_at_ms, cutCause: turn.cut_cause, interruptAsked: turn.interrupt_asked },
      turnWatch: watch === undefined ? null : { gen: watch.gen, dueAtMs: watch.due_at_ms, attempts: watch.attempts, state: watch.state, lastError: watch.last_error },
      quarantined: this.sched.quarantinedCount(),
    }
  }

  /** The test build's cursor seed (route 67): one routine's `checked_until_ms`, written to D1 from here. */
  async testSeedCursor(routineId: string, checkedUntilMs: number): Promise<{ seeded: boolean }> {
    return seedCursor(this.env.DB, routineId, checkedUntilMs)
  }

  /**
   * Route 34's socket upgrade (4.10). Reached only through route 34's handler, which verified the caller and set
   * `x-inhouse-principal`. A sign-in past its end is refused (401); a version this build doesn't speak, or a window of
   * 0, is accepted and closed at once with its code (`4409`, `4401`), so the browser reads why.
   */
  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return apiError('invalid')
    const opened = this.hub.open(request.headers.get(PRINCIPAL_HEADER), new URL(request.url).searchParams.get('v'), request.headers.get(SOCKET_REQUEST_ID_HEADER))
    if ('refuse' in opened) return apiError(opened.refuse)
    const [client, server] = Object.values(new WebSocketPair())
    if ('close' in opened) {
      server.accept()
      server.close(opened.close, opened.reason)
    } else {
      this.ctx.acceptWebSocket(server, opened.tags)
      this.hub.accepted(server, opened.accept)
      // A person's page is open: their next turn's prompt reads a copy read from the hub now.
      if (opened.accept.p.kind === 'person') this.ctx.waitUntil(this.promptCopy.refresh('socket', opened.accept.p.memberId))
    }
    return new Response(null, { status: 101, webSocket: client })
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    await this.hub.message(ws, message)
  }
  // The runtime answers a Close frame itself (`web_socket_auto_reply_to_close`, compatibility date 2026-11-13), and a
  // closed socket leaves `getWebSockets()`; nothing else is kept per socket.
  async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    // The browser's close code, under the upgrade's request id (no span is held open for the socket's life).
    withSpan('socket.close', { 'inhouse.request_id': this.hub.requestIdOf(ws) ?? undefined, 'inhouse.close_code': code, 'inhouse.by': 'client' }, () => undefined)
    this.hub.closed(ws)
  }
  // A socket's error is logged under the request that opened it; the runtime closes the socket itself.
  async webSocketError(ws: WebSocket, error: unknown): Promise<void> {
    console.error({ event: 'socket_error', requestId: this.hub.requestIdOf(ws), error: safeError(error) })
  }

  // ---------- the egress (8.1, 8.2, 8.6, 8.7) ----------
  async ingest(turnId: string, events: RunEvent[]): Promise<PushAck | { gone: true }> {
    return this.core.ingest(turnId, events)
  }
  async checkRunToken(tokenHash: string, route: EgressRoute): Promise<RunGrant | { refused: TokenRefusal }> {
    return this.core.checkRunToken(tokenHash, route)
  }
  async noteCountTokens(turnId: string): Promise<boolean> {
    return this.core.noteCountTokens(turnId)
  }
  /** The model gate (8.2, gate.ts): answered once the call is granted, refused, or 503 (`busy`). */
  async admitModelCall(turnId: string, callId: string, worst: ModelCallWorst): Promise<AdmitAnswer> {
    return this.core.admitModelCall(turnId, callId, worst)
  }
  async giveUpModelCall(turnId: string, callId: string): Promise<boolean> {
    return this.core.giveUpModelCall(turnId, callId)
  }
  /** The most a lone call may hold now, asked before admission (S-45, gate.ts `room`); null: no clamp. */
  async modelRoom(turnId: string, worstMicro: number): Promise<number | null> {
    return this.core.modelRoom(turnId, worstMicro)
  }
  async renewModelCall(turnId: string, callId: string, usage: ModelCallUsage): Promise<LeaseAnswer> {
    return this.core.renewModelCallHeld(turnId, callId, usage)
  }
  async releaseModelCall(turnId: string, callId: string, end: ModelCallEnd): Promise<LeaseAnswer> {
    return this.core.releaseModelCall(turnId, callId, end)
  }
  async writeToolCall(turnId: string, n: number, entry: AuditEntry): Promise<void> {
    await this.core.writeToolCall(turnId, n, entry)
    // A call that can propose a write is kept for admission, before the audit route's 204 lets it run.
    recordInvocation(this.ctx.storage.sql, turnId, entry, Date.now())
  }

  // ---------- Stage 1 M2-D: the ask flow (N14, asks.ts) ----------
  private asks(): Asks {
    return new Asks({ sql: this.ctx.storage.sql, scheduler: this.sched, db: this.env.DB, core: this.core, deps: asksDeps(this.env), now: () => Date.now() })
  }
  async admitAction(turnId: string, tool: string, inputSha256: string): Promise<AdmitActionAnswer> {
    return this.asks().admit(turnId, tool, inputSha256)
  }
  /** An admitted code_run call's stored set, or null (invocations.ts). */
  async scriptRun(turnId: string, toolUseId: string): Promise<StoredScriptRun | null> {
    return readScriptRun(this.ctx.storage.sql, turnId, toolUseId)
  }
  /** Keeps an admitted code_run call's set once; answers the set that stands (invocations.ts). */
  async keepScriptRun(turnId: string, toolUseId: string, run: StoredScriptRun): Promise<StoredScriptRun | null> {
    return keepScriptRun(this.ctx.storage.sql, turnId, toolUseId, run, Date.now())
  }
  /** Marks a code_run call run as a plain read, never to be admitted (invocations.ts). */
  async markScriptPlain(turnId: string, inputSha256: string): Promise<boolean> {
    return markScriptPlain(this.ctx.storage.sql, turnId, inputSha256)
  }
  async askNoted(turnId: string, actionId: string): Promise<void> {
    this.asks().noted(turnId, actionId)
    // Stage 1 M2-N (Q3 = A): a new waiting card's fixed notice goes to the alerts channel, after the answer (the tool's
    // answer never waits on Slack). The card stands whatever the notice does, so a failed notice is logged by name.
    this.ctx.waitUntil(alertApprovalWaiting(this.env, actionId).catch((err: unknown) => {
      console.error({ event: 'alerts_notice_failed', kind: 'approval_waiting', actionId, error: err instanceof Error ? err.name : 'unknown' })
    }))
  }
  async beginAskWait(turnId: string, actionId: string): Promise<AskWaitAnswer> {
    return this.asks().beginWait(turnId, actionId)
  }
  async endAskWait(actionId: string, delivered: boolean): Promise<void> {
    this.asks().endWait(actionId, delivered)
  }
  async askTurnLive(turnId: string): Promise<boolean> {
    return this.asks().turnWanted(turnId)
  }
  async actionChanged(actionId: string): Promise<void> {
    this.asks().changed(actionId)
  }
  async hubAccounts(): Promise<HubAccountFacts[]> {
    return hubAccountFacts({
      connect: this.env.HUB_CONNECT as unknown as Pick<ConnectGateway, 'listAccounts'>, db: this.env.DB, nowMs: Date.now(),
      requestId: `actions-accounts-${crypto.randomUUID()}`, log: entry => console.log(entry),
    })
  }

  /** The hub's confirmed write tools now (write-tools.ts); `only`: one connection's. */
  async writeTools(actingMemberId: string | null, only?: string): Promise<HubWriteTools> {
    return hubWriteTools({
      connect: this.env.HUB_CONNECT as unknown as Pick<ConnectGateway, 'listWriteTools'>, db: this.env.DB, actingMemberId, ...(only !== undefined ? { only } : {}),
      requestId: `actions-write-tools-${crypto.randomUUID()}`, log: entry => console.log(entry),
    })
  }

  /** Stage 1 M3 (card details, #488): card-facts.ts. The answer's tokens go to the fetch leak check's store first. */
  async cardFacts(req: CardFactsAsk): Promise<CleanCardFacts | null> {
    const taint = taintStore(this.env.DB, this.env.AUDIT_HASH_KEY)
    return cardFactsVia({
      connect: this.env.HUB_CONNECT as unknown as Pick<ConnectGateway, 'cardFacts' | 'cardStock'>, requestId: `actions-card-facts-${crypto.randomUUID()}`,
      captureTaint: async body => { await taint.capture(body, { route: 'hub', tool: null }) }, log: entry => console.log(entry),
    }, req)
  }

  async noteFailedReads(turnId: string, inputSha256: string, reads: ScriptReads): Promise<void> {
    this.core.noteFailedReads(turnId, inputSha256, reads)
  }
  async keepQuote(turnId: string, quote: SpendQuote): Promise<void> {
    keepQuote(this.ctx.storage.sql, turnId, quote, Date.now())
  }
  async takeQuote(turnId: string, key: QuoteKey): Promise<KeptQuote | null> {
    return takeQuote(this.ctx.storage.sql, turnId, key)
  }

  // ---------- the API (routes 24, 27, 29-31, 35-37, 49) ----------
  /** Route 29's turn only: a structured-output format or an end task sent over RPC is dropped (`TaskContext.runs.submit` adds them). */
  async submitTurn(turn: SubmitTurn): Promise<SendTurnResult | Refusal> {
    return this.core.submitTurn(sentTurn(turn))
  }
  async submitFix(turn: SubmitTurn): Promise<SendTurnResult | Refusal> {
    return this.core.submitTurn(sentTurn(turn), { source: 'fix' })
  }
  async busyChats(chatIds: string[]): Promise<string[]> {
    const live = new Set(this.core.chatRuns(chatIds).filter(r => r.live).map(r => r.chatId))
    const checkBacks = this.checkBacks()
    return chatIds.filter(id => live.has(id) || checkBacks.waits(id))
  }
  async failedTools(turnId: string): Promise<string[]> {
    return this.core.failedTools(turnId)
  }
  /** The member who owns a turn, or null: route 30 and 31 answer another person's turn 404 before acting. */
  async turnOwner(turnId: string): Promise<string | null> {
    return this.core.turnOwner(turnId)
  }
  async interrupt(turnId: string, by: Actor): Promise<{ ok: true } | Refusal> {
    return this.core.interrupt(turnId, by)
  }
  async stop(turnId: string, by: Actor): Promise<{ ok: true } | Refusal> {
    return this.core.stop(turnId, by)
  }
  /** The flag and its fences, then P6's pause hooks in order (a throwing hook throws here with the flag kept). */
  async pause(by: Actor): Promise<PauseState> {
    return this.core.pause(by)
  }
  async resume(by: Actor): Promise<PauseState> {
    return this.core.resume(by)
  }
  async getPause(): Promise<PauseState> {
    return this.core.pauseState()
  }
  async resetSession(chatId: string, by: Actor): Promise<{ ok: true } | Refusal> {
    return this.core.resetSession(chatId, by)
  }
  /** Route 24's `runs` and every summary's `running` (4.8): the chats' live runs and ended runs not yet all in D1. */
  async chatRuns(chatIds: string[]): Promise<ActiveRun[]> {
    return this.core.chatRuns(chatIds)
  }
  /**
   * Route 24, in one call: the chat's runs (`chatRuns`) and the steps summaries of its turns at the newest `rows` positions
   * below `before` (runs-read.ts `chatSteps`), in the reader's scope.
   */
  async chatOpen(chatId: string, scope: RunScope, before: number | null, rows: number): Promise<{ runs: ActiveRun[]; steps: Record<string, StepsSummary> }> {
    return { runs: this.core.chatRuns([chatId]), steps: this.core.chatSteps(chatId, scope, before, rows) }
  }
  /** Route 27: the chats were deleted (each with its D1 rev); their queued turns are cancelled, their running ones fenced. */
  async endChats(chats: { id: string; rev: number }[]): Promise<void> {
    this.core.endChats(chats)
  }
  /** Route 28: the chats are being restored (each with the D1 rev it was read deleted at); sends into them are admitted again. */
  async restoreChats(chats: { id: string; rev: number }[]): Promise<void> {
    this.core.restoreChats(chats)
  }
  /** Route 32: live runs and ended ones with a turn not yet in D1, in the scope. */
  async activeRuns(scope: RunScope): Promise<ActiveRun[]> {
    return this.core.activeRuns(scope)
  }
  /** Route 33: a run's or a turn's trace, null when it isn't there or isn't in the scope. */
  async getTrace(id: string, scope: RunScope): Promise<Trace | null> {
    return this.core.readTrace(id, scope, await this.asks().askedIn(id))
  }

  // ---------- jobs ----------
  /** `GET /api/chats/:id/job`: the chat's newest job, or null. The route checked the reader's access to the chat. */
  async chatJob(chatId: string): Promise<Job | null> {
    return this.core.chatJob(chatId)
  }
  /** The member who owns a job, or null: route 101 answers another person's job 404 before acting. */
  async jobOwner(jobId: string): Promise<string | null> {
    return this.core.jobOwner(jobId)
  }
  /** `POST /api/jobs/:id/cancel`: the owner's Cancel, one synchronous step. */
  async cancelJob(jobId: string, by: Actor): Promise<{ job: Job } | Refusal> {
    return this.core.cancelJob(jobId, by)
  }

  // ---------- authority (4.10) ----------
  async onMemberRemoved(memberId: string): Promise<void> {
    this.core.onMemberRemoved(memberId)
  }

  // ---------- the pool ----------
  async containerExited(runner: string, gen: number, cameUp: boolean): Promise<void> {
    this.core.containerExited(runner, gen, cameUp)
  }
  async containerUp(runner: string, gen: number, protocol: number): Promise<void> {
    this.ports.pool.containerUp(runner, gen, protocol)
  }
  async poolHealth(): Promise<PoolHealth> {
    return this.ports.pool.health()
  }
  /** The runs signal (ops/signals/runs.ts): failures, stuck turns, damaged sessions, quarantined tasks. */
  async runsHealth(): Promise<RunsHealth> {
    return this.core.runsHealth(this.sched.quarantinedCount())
  }
  /** The web egress's claim on a link a person typed (S-29, core.ts `claimTypedLink`): true once, for a live turn on `runner`. */
  async claimTypedLink(runner: string, link: string): Promise<boolean> {
    return this.core.claimTypedLink(runner, link)
  }
  /** The links a person typed in the turn's chat (core.ts `chatTypedLinks`), which the answer check keeps. */
  async chatTypedLinks(turnId: string): Promise<string[]> {
    return this.core.chatTypedLinks(turnId)
  }
  /** Keep the last failure in this object's flags so a D1 write failure is observable after D1 recovers. */
  async noteEgressRecordFailure(): Promise<void> {
    this.ctx.storage.sql.exec(
      "INSERT INTO flags (key, value) VALUES ('egress_record_failed_at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      Date.now(),
    )
  }
  async lastEgressRecordFailure(): Promise<number | null> {
    return this.ctx.storage.sql.exec<{ value: number }>("SELECT value FROM flags WHERE key = 'egress_record_failed_at'").toArray()[0]?.value ?? null
  }
  async drain(): Promise<DrainState> {
    return this.core.drain()
  }
  async drainState(): Promise<DrainState> {
    return this.ports.pool.drainState()
  }
  async undrain(): Promise<DrainState> {
    return this.ports.pool.undrain()
  }
  async warmup(): Promise<{ ok: true } | Refusal> {
    return this.core.warmup()
  }

  // ---------- due tasks (PR 5, asks D and E, `revive`) ----------
  async poke(p: { kind: string; id: string; dueAtMs?: number }): Promise<void> {
    poke(this.sched, this.ctx.storage.sql, taskHandlers, Date.now(), p)
  }
  async revive(p: { kind: string; id: string }): Promise<'revived' | 'not_quarantined' | 'not_found'> {
    return revive(this.sched, taskHandlers, p)
  }

  // ---------- PR 6: the P6 seams and P8 C1's person data ----------
  async resumeDeferred(chatId: string, decision: DeferDecision, questionId: string): Promise<SendTurnResult | Refusal> {
    return this.core.resumeDeferred(chatId, decision, questionId)
  }
  async personData(p: { personId: string; mode: 'count' | 'delete' }): Promise<PersonDataAnswer> {
    // Before the rows go, so no refresh (pending or in flight) writes the person's copy back.
    if (p.mode === 'delete') this.promptCopy.forget(p.personId)
    return this.core.personData(p.personId, p.mode)
  }

  // ---------- Stage 1 M2-B: the outbox gate's health signal ----------
  /** This object's pause generation, and since when it has seen the outbox's gate behind it (null: not behind). */
  async outboxLag(): Promise<Lag> {
    return { pauseGen: doPauseState(this.ctx.storage.sql).pauseGen, lagSinceMs: lagSince(this.ctx.storage.sql) }
  }

  // ---------- Stage 1 M2-Q: questions ----------
  /** The question each chat waits on, or null (server/questions/agent.ts). */
  async questionWaits(chatIds: string[]): Promise<Record<string, string | null>> {
    return questionWaits(this.ctx.storage.sql, chatIds)
  }
  /** An answered question's resume (`resumeDeferred`, `allow`). A job waiting on the chat wakes when it ends (core.ts). */
  async questionResume(chatId: string, questionId: string, answeredAtMs: number): Promise<SendTurnResult | Refusal> {
    return this.core.resumeDeferred(chatId, 'allow', questionId, answeredAtMs)
  }
  /** A file the server saved for an open turn (core-ingest.ts `emitTurnFile`): its confirm and its `file` event, as a runner's save. */
  async emitTurnFile(turnId: string, path: string, sha256: string): Promise<boolean> {
    return this.core.emitTurnFile(turnId, path, sha256)
  }
  async imagesNoted(turnId: string, images: CallImages): Promise<void> {
    this.core.imagesNoted(turnId, images)
  }
  async chooseImages(turnId: string, results: readonly ChosenFile[]): Promise<ImagesChosen | { refused: 'stopped' }> {
    return this.core.chooseImages(turnId, results)
  }
  /** A routine the agent made or changed: its card in the asking turn (the part of a turn that ended is never added). */
  async routineNoted(turnId: string, card: RoutineCard): Promise<void> {
    this.core.addPart(turnId, { type: 'routine', routine: RoutineCardSchema.parse(card) })
  }
  /** A team rule the agent proposed: its card in the asking turn, as a routine's. */
  async ruleNoted(turnId: string, rule: ProposedRule): Promise<void> {
    this.core.rulePart(turnId, ProposedRuleSchema.parse(rule))
  }

  /** Whether a question's answer may still act: the person hasn't stopped its task, nor the turn that takes it in (core-ingest.ts). */
  async answerStands(turnId: string, questionId: string): Promise<boolean> {
    return this.core.answerStands(turnId, questionId)
  }

  // ---------- check-backs (check-back.ts) ----------
  private checkBacks(): CheckBacks {
    return new CheckBacks({ sql: this.ctx.storage.sql, scheduler: this.sched, core: this.core, deps: checkBackDeps(this.env), now: () => Date.now() })
  }
  /** `check_back`: the turn's chat opens again in `ask.minutes` (one synchronous step). */
  async checkBack(turnId: string, ask: CheckBackAsk): Promise<CheckBackAnswer> {
    return this.checkBacks().set(turnId, ask)
  }
  /** A route's or a tool's declared lists (`Route.changes`, `InhouseTool.changes`): the sockets' notice. An RPC's names are checked here. */
  async listsChanged(lists: readonly string[], ownerId: string | null, files?: FilesMarked): Promise<void> {
    this.hub.changed(lists.filter(isLiveList), ownerId, undefined, files)
  }
  /** `POST /events/live`: a run's live frames, checked and sent to its owner's sockets in one call (core-ingest.ts). */
  async liveFrames(tokenHash: string, batch: LiveBatch): Promise<LiveAck | { refused: TokenRefusal | 'scope' }> {
    return this.core.liveFrames(tokenHash, batch)
  }

  // ---------- the one check before a model call (`ADMIT_ONE_CALL`) ----------
  async admitModel(ask: ModelAdmitAsk): Promise<ModelAdmitAnswer> {
    return admitModel({ checkRunToken: (hash, route) => this.core.checkRunToken(hash, route), gate: this.core.gate, sql: this.ctx.storage.sql, now: () => Date.now() }, ask)
  }
}
