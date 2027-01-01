// A fake BrandAgentRpc (p3-design section 12) for the egress's (W3) and the pool's (W2) tests: it records every call
// and answers what a test sets. Token checks go through a real `RunTokens` when one is given (W3's scope property runs
// on the real tokens.ts), else through `grants`, a map from token hash to grant.
import type { ScriptReads } from '../script-reads.ts'
import type {
  Actor, AdmitActionAnswer, AdmitAnswer, AskWaitAnswer, BrandAgentRpc, DeferDecision, RunScope, DrainState, LeaseAnswer, ModelCallEnd, ModelCallUsage, ModelCallWorst, PersonDataAnswer, PoolHealth, Refusal, RunsHealth,
  SubmitTurn,
} from '../ports.ts'
import type { HubAccountFacts } from '../../../outbox/facts.ts'
import type { ConnectionWriteTools, HubWriteTools } from '../write-tools.ts'
import type { CheckBackAnswer, CheckBackAsk } from '../check-back.ts'
import type { StoredScriptRun } from '../invocations.ts'
import type { CleanCardFacts } from '../../../outbox/detail.ts'
import type { KeptQuote, QuoteKey, SpendQuote } from '../../../outbox/spend.ts'
import type { CardFactsAsk } from '../../../outbox/detail.ts'
import type { EgressRoute, RunGrant, RunTokens, TokenRefusal } from '../tokens.ts'
import type { ImagesChosen, ModelAdmitAnswer, ModelAdmitAsk } from '../ports.ts'
import type { ChosenFile } from '../../../files-io/store.ts'
import type { AuditEntry, PushAck, RunEvent } from '../../../../shared/protocol/index.ts'
import type { LiveAck, LiveBatch } from '../../../../shared/protocol/index.ts'
import type { ActiveRun, FilesMarked, PauseState, SendTurnResult } from '../../../../shared/contract/runs.ts'
import type { ProposedRule, RoutineCard } from '../../../../shared/contract/chat.ts'
import type { CallImages } from '../../../../shared/contract/images.ts'
import type { Trace } from '../../../../shared/contract/trace.ts'

const ok = { ok: true } as const
const green = { ok: true }

export class FakeBrandAgentRpc implements BrandAgentRpc {
  calls: { method: keyof BrandAgentRpc; args: unknown[] }[] = []
  grants = new Map<string, RunGrant>()
  /** Each turn's count_tokens calls so far. */
  countTokens = new Map<string, number>()
  ingestAnswer: PushAck | { gone: true } | ((turnId: string, events: RunEvent[]) => Promise<PushAck | { gone: true }>) =
    async (_t, events) => ({ ackSeq: events.length === 0 ? 0 : events[events.length - 1].seq, stop: false })
  admitAnswer: AdmitAnswer | ((turnId: string, callId: string, worst: ModelCallWorst) => Promise<AdmitAnswer>) = { granted: true }
  renewAnswer: LeaseAnswer = ok
  releaseAnswer: LeaseAnswer = ok
  submitAnswer: SendTurnResult | Refusal = { refused: { code: 'unavailable' } }
  /** What `getPause()` answers; `pause` and `resume` change it. */
  pauseState: PauseState = { paused: false, at: null, by: null }
  /** The turns `noteCountTokens` knows (an unknown turn answers false, like the real counter). */
  turns = new Set<string>()
  drainAnswer: DrainState = { live: 0, starting: 0, ending: 0, queued: 0, drainingUntilMs: null }
  poolHealthAnswer: PoolHealth = { protocol: green, restarts: green, shortfall: green }
  runsHealthAnswer: RunsHealth = { failures: green, stuck: green, damaged: green, quarantined: green }
  reviveAnswer: 'revived' | 'not_quarantined' | 'not_found' = 'revived'
  /** Stage 1 M2-D: what `admitAction`, `beginAskWait` and `askTurnLive` answer. */
  admitActionAnswer: AdmitActionAnswer | ((turnId: string, tool: string, inputSha256: string) => AdmitActionAnswer) = { refused: 'no_match' }
  askWaitAnswer: AskWaitAnswer | ((turnId: string, actionId: string) => AskWaitAnswer) = { wait: false, why: 'turn_not_live' }
  askTurnLiveAnswer: boolean | ((turnId: string) => boolean) = false
  /** What `checkBack` answers. */
  checkBackAnswer: CheckBackAnswer | ((turnId: string, ask: CheckBackAsk) => CheckBackAnswer) = { set: false, why: 'off' }

  private readonly tokens: RunTokens | undefined
  private readonly now: () => number
  constructor(tokens?: RunTokens, now: () => number = () => Date.now()) {
    this.tokens = tokens
    this.now = now
  }

  private log(method: keyof BrandAgentRpc, ...args: unknown[]) { this.calls.push({ method, args }) }

  async ingest(turnId: string, events: RunEvent[]) {
    this.log('ingest', turnId, events)
    return typeof this.ingestAnswer === 'function' ? this.ingestAnswer(turnId, events) : this.ingestAnswer
  }
  async checkRunToken(tokenHash: string, route: EgressRoute): Promise<RunGrant | { refused: TokenRefusal }> {
    this.log('checkRunToken', tokenHash, route)
    if (this.tokens) return this.tokens.check(tokenHash, route, this.now())
    return this.grants.get(tokenHash) ?? { refused: 'unknown' }
  }
  async noteCountTokens(turnId: string) {
    this.log('noteCountTokens', turnId)
    if (!this.turns.has(turnId)) return false
    const n = this.countTokens.get(turnId) ?? 0
    if (n >= 50) return false
    this.countTokens.set(turnId, n + 1)
    return true
  }
  async admitModelCall(turnId: string, callId: string, worst: ModelCallWorst) {
    this.log('admitModelCall', turnId, callId, worst)
    return typeof this.admitAnswer === 'function' ? this.admitAnswer(turnId, callId, worst) : this.admitAnswer
  }
  async giveUpModelCall(turnId: string, callId: string) { this.log('giveUpModelCall', turnId, callId); return false }
  /** What `modelRoom` answers: null (no clamp) unless a test sets a room. */
  modelRoomAnswer: number | null | ((turnId: string, worstMicro: number) => Promise<number | null>) = null
  async modelRoom(turnId: string, worstMicro: number) {
    this.log('modelRoom', turnId, worstMicro)
    return typeof this.modelRoomAnswer === 'function' ? this.modelRoomAnswer(turnId, worstMicro) : this.modelRoomAnswer
  }
  async renewModelCall(turnId: string, callId: string, usage: ModelCallUsage) { this.log('renewModelCall', turnId, callId, usage); return this.renewAnswer }
  async releaseModelCall(turnId: string, callId: string, end: ModelCallEnd) {
    this.log('releaseModelCall', turnId, callId, end)
    return this.releaseAnswer
  }
  async submitTurn(turn: SubmitTurn) { this.log('submitTurn', turn); return this.submitAnswer }
  async submitFix(turn: SubmitTurn) { this.log('submitFix', turn); return this.submitAnswer }
  async busyChats(chatIds: string[]): Promise<string[]> { this.log('busyChats', chatIds); return [] }
  async failedTools(turnId: string): Promise<string[]> { this.log('failedTools', turnId); return [] }
  async interrupt(turnId: string, by: Actor) { this.log('interrupt', turnId, by); return ok }
  async stop(turnId: string, by: Actor) { this.log('stop', turnId, by); return ok }
  async pause(by: Actor) {
    this.log('pause', by)
    if (!this.pauseState.paused) {
      const ms = this.now()
      this.pauseState = { paused: true, at: { iso: new Date(ms).toISOString(), ms }, by: by.memberId }
    }
    return this.pauseState
  }
  async resume(by: Actor) {
    this.log('resume', by)
    this.pauseState = { paused: false, at: null, by: null }
    return this.pauseState
  }
  async getPause() { this.log('getPause'); return this.pauseState }
  async resetSession(chatId: string, by: Actor) { this.log('resetSession', chatId, by); return ok }
  async activeRuns(scope: RunScope): Promise<ActiveRun[]> { this.log('activeRuns', scope); return [] }
  async getTrace(id: string, scope: RunScope): Promise<Trace | null> { this.log('getTrace', id, scope); return null }
  async onMemberRemoved(memberId: string) { this.log('onMemberRemoved', memberId) }
  async containerExited(runner: string, gen: number, cameUp: boolean) { this.log('containerExited', runner, gen, cameUp) }
  async containerUp(runner: string, gen: number, protocol: number) { this.log('containerUp', runner, gen, protocol) }
  async poolHealth() { this.log('poolHealth'); return this.poolHealthAnswer }
  async runsHealth() { this.log('runsHealth'); return this.runsHealthAnswer }
  async drain() { this.log('drain'); return this.drainAnswer }
  async drainState() { this.log('drainState'); return this.drainAnswer }
  async undrain() { this.log('undrain'); return this.drainAnswer }
  async warmup() { this.log('warmup'); return ok }
  async writeToolCall(turnId: string, n: number, entry: AuditEntry) { this.log('writeToolCall', turnId, n, entry) }
  async poke(p: { kind: string; id: string; dueAtMs?: number }) { this.log('poke', p) }
  async revive(p: { kind: string; id: string }) { this.log('revive', p); return this.reviveAnswer }
  async resumeDeferred(chatId: string, decision: DeferDecision, questionId: string): Promise<SendTurnResult | Refusal> {
    this.log('resumeDeferred', { chatId, decision, questionId })
    return { refused: { code: 'not_found' } }
  }
  async personData(p: { personId: string; mode: 'count' | 'delete' }): Promise<PersonDataAnswer> {
    this.log('personData', p)
    return { busy: true }
  }

  // Stage 1 M2-D (N14)
  /** Stage 1 M4-K3: the stored sets, first write wins (as invocations.ts's `keepScriptRun`, without its admission check). */
  readonly scriptRuns = new Map<string, StoredScriptRun>()
  async scriptRun(turnId: string, toolUseId: string): Promise<StoredScriptRun | null> {
    this.log('scriptRun', turnId, toolUseId)
    return this.scriptRuns.get(`${turnId} ${toolUseId}`) ?? null
  }
  async keepScriptRun(turnId: string, toolUseId: string, run: StoredScriptRun): Promise<StoredScriptRun | null> {
    this.log('keepScriptRun', turnId, toolUseId)
    const key = `${turnId} ${toolUseId}`
    if (!this.scriptRuns.has(key)) this.scriptRuns.set(key, structuredClone(run))
    return this.scriptRuns.get(key)!
  }
  async markScriptPlain(turnId: string, inputSha256: string): Promise<boolean> {
    this.log('markScriptPlain', turnId, inputSha256)
    return true
  }
  async admitAction(turnId: string, tool: string, inputSha256: string): Promise<AdmitActionAnswer> {
    this.log('admitAction', turnId, tool, inputSha256)
    return typeof this.admitActionAnswer === 'function' ? this.admitActionAnswer(turnId, tool, inputSha256) : this.admitActionAnswer
  }
  async askNoted(turnId: string, actionId: string): Promise<void> { this.log('askNoted', turnId, actionId) }
  /** What `answerStands` answers. */
  answersStand = true
  async answerStands(turnId: string, questionId: string): Promise<boolean> { this.log('answerStands', turnId, questionId); return this.answersStand }
  async routineNoted(turnId: string, card: RoutineCard): Promise<void> { this.log('routineNoted', turnId, card) }
  async ruleNoted(turnId: string, rule: ProposedRule): Promise<void> { this.log('ruleNoted', turnId, rule) }
  async emitTurnFile(turnId: string, path: string, sha256: string): Promise<boolean> {
    this.log('emitTurnFile', turnId, path, sha256)
    return true
  }
  async imagesNoted(turnId: string, images: CallImages): Promise<void> { this.log('imagesNoted', turnId, images) }
  async chooseImages(turnId: string, results: readonly ChosenFile[]): Promise<ImagesChosen | { refused: 'stopped' }> { this.log('chooseImages', turnId, results); return { results: [], drafts: 0 } }
  async checkBack(turnId: string, ask: CheckBackAsk): Promise<CheckBackAnswer> {
    this.log('checkBack', turnId, ask)
    return typeof this.checkBackAnswer === 'function' ? this.checkBackAnswer(turnId, ask) : this.checkBackAnswer
  }
  async listsChanged(lists: readonly string[], ownerId: string | null, files?: FilesMarked): Promise<void> { this.log('listsChanged', [...lists], ownerId, ...(files === undefined ? [] : [files])) }
  async beginAskWait(turnId: string, actionId: string): Promise<AskWaitAnswer> {
    this.log('beginAskWait', turnId, actionId)
    return typeof this.askWaitAnswer === 'function' ? this.askWaitAnswer(turnId, actionId) : this.askWaitAnswer
  }
  async endAskWait(actionId: string, delivered: boolean): Promise<void> { this.log('endAskWait', actionId, delivered) }
  async askTurnLive(turnId: string): Promise<boolean> {
    this.log('askTurnLive', turnId)
    return typeof this.askTurnLiveAnswer === 'function' ? this.askTurnLiveAnswer(turnId) : this.askTurnLiveAnswer
  }
  async actionChanged(actionId: string): Promise<void> { this.log('actionChanged', actionId) }
  /** Stage 1 M3 (card details): `cardFacts`'s answer, and the requests it was asked. */
  cardFactsAnswer: CleanCardFacts | null = null
  cardFactsAsked: CardFactsAsk[] = []
  async cardFacts(req: CardFactsAsk): Promise<CleanCardFacts | null> {
    this.log('cardFacts')
    this.cardFactsAsked.push(req)
    return this.cardFactsAnswer
  }
  /** The quotes kept, by turn (`keepQuote`); `takeQuote` finds one from the same turn only, marked used as the object does. */
  quotes = new Map<string, KeptQuote[]>()
  async noteFailedReads(turnId: string, inputSha256: string, reads: ScriptReads): Promise<void> {
    this.calls.push({ method: 'noteFailedReads', args: [turnId, inputSha256, reads] })
  }
  async keepQuote(turnId: string, quote: SpendQuote): Promise<void> {
    this.log('keepQuote', turnId, quote)
    this.quotes.set(turnId, [...(this.quotes.get(turnId) ?? []), { ...quote, atMs: this.now() }])
  }
  async takeQuote(turnId: string, key: QuoteKey): Promise<KeptQuote | null> {
    this.log('takeQuote', turnId, key)
    const found = this.quotes.get(turnId)?.find(q => q.accountId === key.accountId && q.tool === key.tool && q.ref === key.ref)
    if (!found) return null
    const before = { ...found }
    found.used = true
    return before
  }
  hubAccountsAnswer: HubAccountFacts[] = []
  async hubAccounts(): Promise<HubAccountFacts[]> {
    this.log('hubAccounts')
    return this.hubAccountsAnswer
  }
  /** Stage 1 M4-W2: the hub's confirmed write tools, as a test sets them. */
  writeToolsAnswer: ConnectionWriteTools[] = []
  /** Whether the hub said the write list is short of a connection it couldn't read now. */
  writeToolsPartial = false
  async writeTools(actingMemberId: string | null, only?: string): Promise<HubWriteTools> {
    this.log('writeTools', actingMemberId, ...(only !== undefined ? [only] : []))
    return { connections: structuredClone(this.writeToolsAnswer.filter(c => only === undefined || c.accountId === only)), ...(this.writeToolsPartial ? { partial: true as const } : {}) }
  }
  /** The live lane: the token checked as `checkRunToken` checks it (route `events`), then `liveAnswer`. */
  liveAnswer: LiveAck = { followed: true }
  async liveFrames(tokenHash: string, batch: LiveBatch): Promise<LiveAck | { refused: TokenRefusal | 'scope' }> {
    this.log('liveFrames', tokenHash, batch)
    const grant = this.tokens ? this.tokens.check(tokenHash, 'events', this.now()) : (this.grants.get(tokenHash) ?? { refused: 'unknown' as const })
    if ('refused' in grant) return grant
    if (grant.turnId !== batch.turnId) return { refused: 'scope' }
    return this.liveAnswer
  }
  /**
   * The one check before a model call: what a test sets, else the token through `checkRunToken`'s own rule (not logged
   * as a second call), the turn's models, then `count` for `check` and `granted` with the asked worst case otherwise.
   */
  admitModelAnswer: ModelAdmitAnswer | ((ask: ModelAdmitAsk) => Promise<ModelAdmitAnswer>) | null = null
  async admitModel(ask: ModelAdmitAsk): Promise<ModelAdmitAnswer> {
    this.log('admitModel' as keyof BrandAgentRpc, ask)
    if (this.admitModelAnswer !== null) return typeof this.admitModelAnswer === 'function' ? this.admitModelAnswer(ask) : this.admitModelAnswer
    const grant = this.tokens ? this.tokens.check(ask.tokenHash, 'model', this.now()) : this.grants.get(ask.tokenHash) ?? { refused: 'unknown' as const }
    if ('refused' in grant) return { token: grant.refused }
    if (ask.model !== grant.model && ask.model !== grant.sideModel && ask.model !== grant.subagentModel) return { wrongModel: true }
    if (ask.call.kind === 'check') return { count: true, grant }
    return { granted: true, grant, worst: ask.call.worst }
  }
}
