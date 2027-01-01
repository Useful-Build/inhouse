// MockAgent, part 2 of 3: plain reads and writes, records with a rev, notifications and the library.
import { notifications } from './data'
import { loadRunReports, routineIdOf, sampleAt, sampleRuns } from './data'
import type { ResourceKey, AgentErrorCode, AgentNotification, AgentData, AgentState, LibraryFile, RoutineRun, Scenario, ProposalStanding, SetAsideReason, StoredMessage, WaitingMemory } from './types'
import type { TurnFile } from '../../shared/contract/runs'
import { AgentError, isNoData } from './types'
import type { AnswerCovers, CheckRulesClient, ConnectionDetail, ConnectionsClient } from './types'
import { instantOf } from '../lib/format'
import { NOT_FOUND, REASON, RULES_FULL } from '../../shared/contract/error-codes'
import { ROUTINE_RUNS_MAX } from '../../shared/contract/keys'
import type { RoutineHistoryRun, RoutineRunChat, RoutineRunHistory } from '../../shared/contract/routines'
import type { ResultsAnswer } from '../../shared/contract/results'
import type { ActionCard, ActionChoice, ActionFilter, ActionItemsPage, ActionResolution } from '../../shared/contract/actions'
import type { ChatPageCards } from '../../shared/contract/chats'
import type { MockActions } from './mock-actions'
import type { MockCheckRules } from './mock-check-rules'
import type { MockConnections } from './mock-connections'
import type { MockJobs } from './mock-jobs'
import type { Permission } from '../../shared/contract/permissions'
import type { CeilingList, CeilingRow, UpdateCeilingInput } from '../../shared/contract/ceiling'
import type { ToolList } from '../../shared/contract/tools'
import { packOfConnector } from '../../shared/packs/installed'
import type { Question } from '../../shared/contract/questions'
import type { QuestionReply } from '../../shared/question-answers'
import type { Job } from '../../shared/contract/jobs'
import { CHECK_OFF_SETTING, MEMBERS_APPROVE_SETTING, checkToolsOff, meetsRule, membersApproveTools, settingRow } from '../../shared/contract/settings-table'
import { isSupportedTimeZone } from '../lib/format'
import { pendingIds } from '../state/derive'
import { ME_ID, SAVE_FAILED, DEMO_VIEW, APPROVAL_SENT_BACK, APPROVAL_WAITING, QUESTION_WAITING, linkOf, noticeId, problemOf, DATA, dataFor, MORNING_CHECK, checkRunsOf, scenesReady, sampleFiles, connectedVendors } from './mock-data'
import type { SentBack, HandedOver, RawNotification } from './mock-data'
import { WAITING_REFUSED, DECIDING_REFUSED, isRole } from './mock-saved'
import type { Server } from './mock-saved'
import { MockAgentCore } from './mock-core'
import { demoFile } from './demo-files'
import { fileSize, fileType } from '../lib/file-meta'

const NO_FILES: LibraryFile[] = []

export class MockAgentRecords extends MockAgentCore {

  // ----- plain reads and writes -----

  setToggle(key: string, on: boolean) {
    const row = settingRow(key)
    if (row && row.scope !== 'personal') { const refused = this.refuseMember<void>(); if (refused) return refused }
    // `r:<routine>` is a routine's switch; every other key must be a switch in the registry.
    if (row ? !meetsRule(row.rule, on) : !/^r:./.test(key)) return this.rejected('invalid', `"${key}" isn't a switch.`, true, { reason: row ? REASON.badType : REASON.wrongScope })
    const rec = `setting:${key}`
    const stale = this.conflict(rec, 0, () => this.settingRecord(key))
    if (stale) return stale
    return this.writeRecs([[rec, 0]], { toggles: { ...this.state.toggles, [key]: on } })
  }
  setToolPaused(key: string, paused: boolean) {
    const toolPaused = { ...this.state.toolPaused }
    const toolPauses = { ...this.server.toolPauses }
    if (paused) {
      toolPaused[key] = true
      const { by, at } = this.stamp()
      toolPauses[key] = { by, at }
    } else { delete toolPaused[key]; delete toolPauses[key] }
    return this.write({ toolPaused }, { ...this.server, toolPauses })
  }
  /** The demo has no sign-in at a tool: the address is this app's own, which the Tools page reads as "connected" (no navigation). */
  connectTool(key: string): Promise<{ authorizeUrl: string }> { return Promise.resolve({ authorizeUrl: `/tools/${encodeURIComponent(key)}?connected=1` }) }
  signsInBuiltIns(): boolean { return true }
  disconnectTool(_key: string): Promise<{ revoked: boolean }> { return this.rejected('unavailable', "Disconnecting isn't connected in this demo.", true) }
  /**
   * An Admin walks the connect flow in the demo on sample data (mock-connections.ts): an address is found, the sign-in is skipped
   * (nothing is asked of the tool and no page opens), its tools come back and the first connect takes the safe defaults, and the
   * tool joins the Tools list until Reset demo. GitHub's address needs the team's own app, whose first one the demo turns away; a
   * key is taken unread. A connection the sample holds keeps the demo's style of refusal: no sign-in starts and no key is
   * sent or kept, with no notice (the screen says it). A Member reads only the tools, as route 168
   * lets them, and is refused every step, as the product's matrix refuses one.
   */
  readonly connections: ConnectionsClient = (() => {
    const load = this.demoConnections.bind(this)
    // The Admin's own steps: refused for a Member; an AgentError the mock raises (a name taken, a stale revision) is the screen's to say.
    const step = <T,>(run: (c: MockConnections) => T): Promise<T> =>
      this.refuseMember<T>() ?? load().then(run)
    return {
      detect: url => step(c => c.detect(url)),
      prepare: input => step(c => c.prepare(input)),
      // As route 169: a tool that is a read now runs without asking, so its waiting cards are withdrawn.
      confirmTools: (id, input) => step(c => ({ r: c.confirmTools(id, input), tools: c.tools(id).tools })).then(async ({ r, tools }) => {
        const a = await this.demoActions()
        a.toolsRead(id, new Set(tools.filter(t => t.mode === 'read' && t.hidden === null).map(t => t.name)))
        this.persistActions()
        this.approvalsListeners.forEach(l => l())
        return this.asksChanged(r)
      }),
      setTrusted: (id, input) => step(c => c.setTrusted(id, input)),
      startSignIn: id => step(c => c.startSignIn(id)).then(
        s => s ?? this.rejected('unavailable', "Signing in isn't available in this demo.", false),
      ),
      giveCredential: (id, input) => step(c => c.giveCredential(id, input)),
      update: (id, input) => step(c => c.update(id, input)),
      draftAbout: id => step(c => c.draftAbout(id)),
      check: id => step(c => c.check(id)),
      read: id => this.refuseMember<ConnectionDetail>() ?? load().then(c => c.read(id)),
      tools: (id, view) => load().then(c => c.tools(id, view)),
      tool: (id, name) => load().then(c => c.tool(id, name)),
      // As route 171: gone from the Tools list (a sample one too), its pause with it, its waiting cards withdrawn and its
      // "members can use changes" mark taken off, so the same name added again starts fresh.
      remove: id => step(c => c.remove(id)).then(async r => {
        if (this.state.toolPaused[id]) await this.setToolPaused(id, false)
        const a = await this.demoActions()
        a.connectionRemoved(id)
        this.persistActions()
        const marked = membersApproveTools(this.state.settings[MEMBERS_APPROVE_SETTING])
        if (marked.includes(id)) await this.setSetting(MEMBERS_APPROVE_SETTING, marked.filter(m => m !== id).join('\n') || null)
        // The open Approvals list reads again, as route 171's change to it tells the product's; the bell's waiting notices follow.
        this.approvalsListeners.forEach(l => l())
        return this.asksChanged(r)
      }),
    }
  })()
  /** The demo's tools connected by address (mock-connections.ts): loaded with the first read of one, outside Today's first load. */
  private demoConnectionsLoad: Promise<MockConnections> | null = null
  private demoConnections(): Promise<MockConnections> {
    // A Reset demo while this loads belongs to the demo it ended: what the old one publishes after it is dropped.
    const resets = this.resets
    return this.demoConnectionsLoad ??= import('./mock-connections').then(m => new m.MockConnections({
      listed: id => this.read().tools.details[id]?.connection !== undefined,
      row: id => this.read().tools.details[id],
      now: () => this.stamp().at,
      restored: () => this.savedConnections.made,
      publish: (id, row, made) => { if (this.resets === resets) this.addTool(id, row, made) },
      drop: (id, made) => { if (this.resets === resets) this.dropTool(id, made) },
    }))
  }
  /** The store check's rules (mock-check-rules.ts), loaded with the first call. */
  private demoRulesLoad: Promise<MockCheckRules> | null = null
  private demoRules(): Promise<MockCheckRules> {
    return this.demoRulesLoad ??= import('./mock-check-rules').then(m => new m.MockCheckRules({
      record: added => {
        const who = this.meName()
        const { at } = this.stamp()
        this.ruleActivity = [{
          at, actorId: ME_ID, who, kind: 'change', by: { text: who, times: {} },
          text: added ? `${who} added a rule to the store check` : `${who} removed a rule from the store check`,
          why: added ? `${who} said why a card isn't a problem` : `${who} chose to`,
          result: added ? 'The next check follows it' : 'The next check no longer follows it',
        }, ...this.ruleActivity]
        this.commit({})
      },
      meId: ME_ID, now: () => this.stamp().at, checked: () => dataFor(this.demo.scenario).routines.some(r => r.id === MORNING_CHECK && r.last !== undefined),
    }))
  }
  readonly checkRules: CheckRulesClient = {
    list: async () => (await this.demoRules()).list(),
    add: async rule => (await this.demoRules()).add(rule) ?? this.rejected('invalid', 'The check follows as many rules as it can.', false, { reason: RULES_FULL }),
    remove: async id => (await this.demoRules()).remove(id),
  }
  /** Reset demo: the connections made here are gone with their rows (the core drops those), and so are the rules. */
  override reset() { super.reset(); this.demoConnectionsLoad = null; this.demoRulesLoad = null }
  forgetMemory(key: string, forgotten: boolean) {
    // A team line is the brand's (row 45: an admin); a person's own is theirs to forget (row 44).
    if (this.read().memory.team.some(g => g.lines.some(l => l.key === key))) { const refused = this.refuseMember<void>(); if (refused) return refused }
    const rec = `memory:${key}`
    const stale = this.conflict(rec, 1, () => ({ key, rev: this.rev(rec, 1) }))
    if (stale) return stale
    const forgot = { ...this.state.forgot }
    if (forgotten) forgot[key] = true; else delete forgot[key]
    return this.writeRecs([[rec, 1]], { forgot })
  }
  /** A demo action's answer: the card, or the refusal as an AgentError (no notice: the card says it). */
  private async acted<T>(run: (a: MockActions) => T): Promise<T> {
    const a = await this.demoActions()
    try { const out = run(a); this.persistActions(); return out } catch (e) {
      if (!(e instanceof AgentError)) throw e
      return this.rejected(e.code, e.message, false, { ...(e.reason ? { reason: e.reason } : {}), ...(e.current ? { current: e.current } : {}) })
    }
  }
  /**
   * As route 24: the cards a chat page's messages ask for, as this person sees them (none they may not see, no open
   * question). A page that asks none reads nothing (the demo's actions load on first use).
   */
  protected async pageCards(messages: readonly StoredMessage[]): Promise<ChatPageCards> {
    const asks = new Set<string>()
    const asked = new Set<string>()
    for (const m of messages) {
      if (m.role !== 'agent') continue
      if (m.part.type === 'ask' && m.part.actionId !== '') asks.add(m.part.actionId)
      else if (m.part.type === 'question' && m.part.questionId !== '') asked.add(m.part.questionId)
    }
    if (asks.size === 0 && asked.size === 0) return { actions: [], settledQuestions: [] }
    const a = await this.demoActions()
    const actions = [...asks].flatMap(id => {
      try { return [a.get(id)] } catch (e) { if (e instanceof AgentError) return []; throw e }
    })
    const settledQuestions = asked.size === 0 ? [] : a.questions(false).filter(q => asked.has(q.id) && q.state !== 'open')
    const openQuestions = asked.size === 0 ? [] : a.questions(false).filter(q => asked.has(q.id) && q.state === 'open')
    return { actions, settledQuestions, ...(openQuestions.length === 0 ? {} : { openQuestions }) }
  }
  actions(filter?: ActionFilter): Promise<ActionCard[]> { return this.acted(a => a.list(filter)) }
  action(id: string): Promise<ActionCard> { return this.acted(a => a.get(id)) }
  // A card settled anywhere (its chat or Approvals): the bell's notices that said it waited follow at once, as the server's turn read.
  answerAction(id: string, ifRev: number, choice: ActionChoice, covers?: AnswerCovers, changeNote?: string): Promise<ActionCard> {
    return this.acted(a => a.answer(id, ifRev, choice, covers, changeNote)).then(c => { this.fixesInstance?.answered(id); return this.asksChanged(c) })
  }
  resolveAction(id: string, ifRev: number, outcome: ActionResolution): Promise<ActionCard> { return this.acted(a => a.resolve(id, ifRev, outcome)).then(this.asksChanged) }
  withdrawAction(id: string, ifRev: number): Promise<ActionCard> { return this.acted(a => a.withdraw(id, ifRev)).then(this.asksChanged) }
  stopAction(id: string, ifRev: number): Promise<ActionCard> { return this.acted(a => a.stop(id, ifRev)).then(this.asksChanged) }
  /** A question or a card stopped waiting (or a question started): the bell reads what waits again. */
  private asksChanged = <T>(out: T): T => { this.questionsRev++; this.listeners.forEach(l => l()); return out }
  actionItems(id: string, after: number): Promise<ActionItemsPage> { return this.acted(a => a.items(id, after)) }
  onActionUpdated(l: (u: { actionId: string; rev: number }) => void): () => void { this.actionListeners.add(l); return () => { this.actionListeners.delete(l) } }
  // The demo's questions settle in their own card (an answer here), and nothing outside it settles one.
  onQuestionUpdated(): () => void { return () => {} }
  permissions(): Promise<Permission[]> { return this.acted(a => a.permissions()) }
  removePermission(id: string, ifRev: number): Promise<Permission[]> { return this.acted(a => a.removePermission(id, ifRev)) }
  questions(): Promise<Question[]> { return this.acted(a => a.questions()) }
  settledQuestion(id: string): Promise<Question | null> { return this.acted(a => a.questions(false).find(q => q.id === id && q.state !== 'open') ?? null) }
  answerQuestion(id: string, answer: QuestionReply): Promise<Question> {
    return this.acted(a => a.answerQuestion(id, answer)).then(async q => {
      // Only the person's Delete on a delete card deletes its files (the server's tool, run again on the resume), as the
      // page's own delete does. Which files is the card's to say: read from the chunk the answer already loaded, so the
      // first load carries none of it.
      const gone = q.libraryDelete ? (await import('./mock-chat-question')).deletedBy(q) : []
      if (gone.length > 0) await this.deleteFiles(gone)
      return this.asksChanged(q)
    })
  }
  /** The agent asked a question in a chat: the bell's "A question is waiting" and the Approvals list read it again. */
  questionAsked() { this.persistActions(); this.questionsRev++; this.listeners.forEach(l => l()) }
  loadActions(): Promise<MockActions> { return this.demoActions() }
  loadedActions(): MockActions | null { return this.actionsInstance }
  takeBackCards(messages: readonly StoredMessage[], turnId: string): void {
    const at = messages.findIndex(m => m.turnId === turnId)
    if (at < 0) return
    // The person's message and all that came under it, up to their next (the server's core-admit.ts `replacedTurns`).
    const from = messages.findLastIndex((m, i) => i <= at && m.role === 'user')
    const next = messages.findIndex((m, i) => i > at && m.role === 'user')
    const ids = messages.slice(Math.max(0, from), next < 0 ? undefined : next).flatMap(m => (m.role === 'agent' && m.part.type === 'ask' ? [m.part.actionId] : []))
    if (ids.length > 0) void this.acted(a => a.replaced(ids)).then(this.asksChanged)
  }
  loadJobs(): Promise<MockJobs> { return this.demoJobs() }
  loadedJobs(): MockJobs | null { return this.jobsInstance }
  async job(chatId: string): Promise<Job | null> { return (await this.demoJobs()).job(chatId) }
  async cancelJob(jobId: string): Promise<Job> {
    const jobs = await this.demoJobs()
    try {
      const ended = jobs.cancelJob(jobId)
      this.engine?.cancelJobRun(ended)
      return ended
    } catch (e) {
      if (!(e instanceof AgentError)) throw e
      return this.rejected(e.code, e.message, false, { ...(e.reason ? { reason: e.reason } : {}), ...(e.current ? { current: e.current } : {}) })
    }
  }
  // Each action's limits, as the product serves an Admin: every operation's row, and an Admin changes them; a member is
  // refused both. Its rows live with the demo's actions (mock-actions.ts).
  ceiling(): Promise<CeilingList> { return this.acted(a => a.ceiling()) }
  setCeiling(operation: string, input: UpdateCeilingInput): Promise<CeilingRow> { return this.acted(a => a.setCeiling(operation, input)) }
  shopifyTools(): Promise<ToolList> {
    const pack = packOfConnector('shopify')
    if (pack === undefined) throw new Error('demo: no installed pack owns the shopify connector')
    const keys = new Set(pack.operations.map(o => o.key))
    return this.acted(a => { const { items, edit } = a.ceilingOnly(keys); return { reads: [...pack.reads], writes: items, can: { edit } } })
  }

  waitingMemory(): Promise<WaitingMemory[]> {
    if (!this.me()?.can.approveMemory) return this.rejected('forbidden', WAITING_REFUSED, false)
    return Promise.resolve(this.waitingFacts())
  }
  private waitingFacts(): WaitingMemory[] {
    // A change goes with its line: one the person forgot, or a brand with no such rule yet, has nothing to change.
    const counts = new Set(this.read().memory.team.flatMap(g => g.lines.map(l => l.key)).filter(k => !this.state.forgot[k]))
    const facts = this.server.memoryWaiting.filter(l => (l.proposed === undefined && l.retiring !== true) || counts.has(l.key)).map(l => {
      const rec = `memory:${l.key}`
      this.seen[rec] = this.rev(rec, l.rev)
      return { ...l, rev: this.rev(rec, l.rev), scope: 'brand' as const, waiting: true as const, kind: 'memory' as const }
    })
    return [...facts].reverse()
  }
  reviewMemory(key: string, rev: number, approved: boolean) {
    const me = this.me()
    if (!me?.can.approveMemory) return this.rejected('forbidden', DECIDING_REFUSED, true)
    const line = this.server.memoryWaiting.find(l => l.key === key)
    if (!line) return this.rejected(NOT_FOUND, 'That rule no longer waits for approval.', true)
    const rec = `memory:${key}`
    this.seen[rec] = rev
    const stale = this.conflict(rec, line.rev, () => ({ ...line, rev: this.rev(rec, line.rev), waiting: true }))
    if (stale) return stale
    const memoryWaiting = this.server.memoryWaiting.filter(l => l.key !== key)
    const memoryDecided = { ...this.server.memoryDecided, [`${key}@${rev}`]: approved }
    if (line.retiring === true) return this.writeRecs([[rec, line.rev]], approved ? { forgot: { ...this.state.forgot, [key]: true } } : {}, { memoryWaiting, memoryDecided })
    const { proposed, note: _note, ...rest } = line
    // Words that change count from the approval; a new memory keeps the day it was said, as the server dates them.
    const at = this.stamp().at
    const next = proposed === undefined ? rest : { ...rest, text: proposed, at, previous: { text: line.text, approvedBy: me.name, at } }
    const memoryApproved = approved ? [...this.server.memoryApproved.filter(l => l.key !== key), next] : this.server.memoryApproved
    return this.writeRecs([[rec, line.rev]], {}, { memoryWaiting, memoryApproved, memoryDecided })
  }
  memoryStandingNow(key: string, rev: number): ProposalStanding | undefined {
    const decided = this.server.memoryDecided[`${key}@${rev}`]
    if (decided !== undefined) return { state: decided ? 'approved' : 'rejected' }
    if (this.state.forgot[key]) return { state: 'removed' }
    const line = this.server.memoryWaiting.find(l => l.key === key)
    if (!line) return undefined
    const now = this.me()?.can.approveMemory ? this.waitingFacts().find(l => l.key === key) : undefined
    return { state: this.rev(`memory:${key}`, line.rev) === rev ? 'waiting' : 'replaced', ...(now ? { now } : {}) }
  }
  async memoryProposal(key: string, rev: number): Promise<ProposalStanding> {
    return this.memoryStandingNow(key, rev) ?? this.rejected(NOT_FOUND, 'That rule no longer waits for approval.', false)
  }
  setSetting(key: string, value: string | null) {
    const row = settingRow(key)
    if (row && row.scope !== 'personal') { const refused = this.refuseMember<void>(); if (refused) return refused }
    if (!row) return this.rejected('invalid', `"${key}" isn't a setting.`, true, { reason: REASON.wrongScope })
    if (value !== null && (!meetsRule(row.rule, value) || (row.rule.t === 'timezone' && !isSupportedTimeZone(value)))) return this.rejected('invalid', `That isn't a value for "${key}".`, true, { reason: REASON.badType })
    const rec = `setting:${key}`
    const stale = this.conflict(rec, 0, () => this.settingRecord(key))
    if (stale) return stale
    const settings = { ...this.state.settings }
    if (value === null) delete settings[key]; else settings[key] = value
    // The signed-in person's name is on their member record, so changing it moves that record's rev too.
    const done = this.writeRecs(key === 'g:name' ? [[rec, 0], [`member:${ME_ID}`, 1]] : [[rec, 0]], { settings })
    // The mark's write hands the cards it no longer covers to the admins (db/settings.ts),
    // the cards loaded first if they weren't yet, and saved.
    if (key !== MEMBERS_APPROVE_SETTING) return done
    return done.then(() => this.demoActions()).then(a => { a.handOver(); this.persistActions() })
  }
  setPhoto(memberId: string, dataUrl: string | null) {
    if (!this.members().some(m => m.id === memberId && m.status !== 'removed')) return this.rejected(NOT_FOUND, 'No such member.', true)
    return this.writeRecs([[`member:${memberId}`, 1]], {}, { photos: { ...this.server.photos, [memberId]: dataUrl } })
  }
  setBrandLogo(dataUrl: string | null) {
    return this.refuseMember<void>() ?? this.writeRecs([['brand:logo', 0]], {}, { logo: dataUrl })
  }

  // ----- records with a rev -----

  /** A setting as the server serves it: what `conflict` carries as `current`. */
  private settingRecord(key: string): Record<string, unknown> {
    const v = this.state.settings[key] ?? this.state.toggles[key] ?? null
    return { key, value: v, rev: this.rev(`setting:${key}`, 0), updatedAt: null, updatedBy: null }
  }
  /**
   * A write to a record this client last saw at another rev is stale: it never applies, and rejects with `conflict` carrying
   * the record as it is now (the state already holds that value, so the UI shows it). Null when it isn't stale.
   */
  protected conflict(rec: string, base: number, current: () => Record<string, unknown>): Promise<never> | null {
    const now = this.rev(rec, base)
    // A rev above the current one is a write taken back (the contract suite's refusal): not stale.
    if ((this.seen[rec] ?? now) >= now) return null
    this.seen[rec] = now
    return this.rejected('conflict', 'Someone changed this.', true, { current: current() })
  }
  /** A server with each record's rev bumped (`recs` are `[record, its first rev]`). */
  protected bumped(recs: [string, number][]): Server {
    const revs = { ...this.server.revs }
    for (const [rec, base] of recs) revs[rec] = (revs[rec] ?? base) + 1
    return { ...this.server, revs }
  }
  /** A chat-made routine is a card in the state: its rev moves there too, so the snapshot shows it. */
  protected routineNext(ids: string[], next: Partial<AgentState>): Partial<AgentState> {
    const extra = next.routinesExtra ?? this.state.routinesExtra
    if (!extra.some(c => ids.includes(c.id))) return next
    return { ...next, routinesExtra: extra.map(c => (ids.includes(c.id) ? { ...c, rev: this.rev(`routine:${c.id}`, 1) + 1 } : c)) }
  }
  /** A write that bumps each record's rev in the same commit as the change. `recs` are `[record, its first rev]`. */
  protected writeRecs(recs: [string, number][], next: Partial<AgentState>, patch: Partial<Server> = {}): Promise<void> {
    const revs = { ...this.server.revs, ...patch.revs }
    for (const [rec, base] of recs) revs[rec] = (revs[rec] ?? base) + 1
    const ok = this.commit(next, true, { ...this.server, ...patch, revs })
    if (!ok) return this.rejected('unknown', SAVE_FAILED, false)
    for (const [rec] of recs) this.seen[rec] = revs[rec]
    return Promise.resolve()
  }

  /** Test hook (the contract suite's `writeElsewhere`): change a record behind this client, as another session would, so its next write is stale. */
  changeElsewhere(ref: { kind: 'setting'; key: string } | { kind: 'member'; id: string } | { kind: 'routine' | 'memory' | 'file' | 'chat'; id: string }, value?: string | boolean): void {
    const rec = ref.kind === 'setting' ? `setting:${ref.key}` : ref.kind === 'memory' ? `memory:${ref.id}` : `${ref.kind}:${ref.id}`
    const base = ref.kind === 'setting' ? 0 : 1
    this.seen[rec] ??= this.rev(rec, base)
    const revs = { ...this.server.revs, [rec]: this.rev(rec, base) + 1 }
    let server: Server = { ...this.server, revs }
    let state = this.state
    if (ref.kind === 'setting') {
      if (typeof value === 'boolean') state = { ...state, toggles: { ...state.toggles, [ref.key]: value } }
      else if (typeof value === 'string') state = { ...state, settings: { ...state.settings, [ref.key]: value } }
    } else if (ref.kind === 'member' && isRole(value)) server = { ...server, roles: { ...server.roles, [ref.id]: value } }
    this.state = state
    this.commit(ref.kind === 'routine' ? this.routineNext([ref.id], {}) : {}, false, server)
  }
  /** Test hook (`failRead`): this resource's read fails with `code` until `retry`; null undoes it. */
  failRead(resource: ResourceKey, code: AgentErrorCode | null = 'unavailable') {
    const failed = { ...this.failed }
    if (code) failed[resource] = code; else delete failed[resource]
    this.failed = failed
    this.listeners.forEach(l => l())
  }
  markNoticesRead(ids: string[]) {
    const fresh = ids.filter(id => !this.state.readNotices[id])
    return fresh.length ? this.write({ readNotices: { ...this.state.readNotices, ...Object.fromEntries(fresh.map(id => [id, true as const])) } }) : Promise.resolve()
  }

  // ----- notifications -----

  private notesFor: [AgentState, Scenario, readonly SentBack[], number, number, readonly HandedOver[], string | undefined, AgentData] | null = null
  private notes: AgentNotification[] = []
  /** Rebuilt only when state, scenario, its data (the scenes' chunk landing), the notices sent back, or job notices change, so React sees the same array until then. */
  listNotifications = (): AgentNotification[] => {
    const { scenario } = this.demo
    const f = this.notesFor
    const base = dataFor(scenario)
    if (f && f[0] === this.state && f[1] === scenario && f[2] === this.sentBack && f[3] === this.jobRev && f[4] === this.questionsRev && f[5] === this.handedOver && f[6] === this.demo.viewAs && f[7] === base) return this.notes
    this.notesFor = [this.state, scenario, this.sentBack, this.jobRev, this.questionsRev, this.handedOver, this.demo.viewAs, base]
    this.notes = this.buildNotifications(scenario)
    return this.notes
  }

  private buildNotifications(scenario: Scenario): AgentNotification[] {
    // On day one, and while loading, nothing has happened yet.
    if (isNoData(scenario)) return []
    const st = this.state
    const data = this.read()
    // The product's view (no stages): the same count as Approvals' drafts.
    const nNeed = pendingIds({ S: DEMO_VIEW, agent: st, data, noStages: true }).length
    const actions = scenario === 'Normal'
    // A notice for something waiting on this person (a card, a question) is unread and waiting only while it waits: once it
    // is dealt with anywhere, it is read and stays in the bell as what happened (server/notices/settle.ts).
    const cards = this.actionsInstance
    const waitingNote = (waits: boolean, id: string) => ({ unread: waits && !st.readNotices[id], ...(waits ? { waiting: true as const } : {}) })
    // A Pause's notices, as the outbox sends them: "Approval sent back", to Approvals, waiting on this person again;
    // then any live/cancelled job notices from MockJobs.
    const sentBackNotes: AgentNotification[] = !actions ? [] : this.sentBack.map(b => ({
      id: b.id, icon: 'undo', text: APPROVAL_SENT_BACK, who: 'Inhouse', at: instantOf(b.atMs), ...waitingNote(cards?.waits(b.actionId) === true, b.id), link: { to: 'page', page: b.page ?? 'approvals' },
    }))
    const jobNotes: AgentNotification[] = (this.jobsInstance?.notifications() ?? []).map(n => ({ ...n, unread: !st.readNotices[n.id] }))
    // A card handed to the admins reaches an Admin's bell, as the server's notice does (not the member's: their card says it waits for an admin).
    const handedNotes: AgentNotification[] = !actions || this.demo.viewAs === 'member' ? [] : this.handedOver.map(b => ({
      id: b.id, icon: 'task_alt', text: APPROVAL_WAITING, who: 'Inhouse', at: instantOf(b.atMs), ...waitingNote(cards?.waits(b.actionId) === true, b.id), link: { to: 'page', page: 'approvals' },
    }))
    // Each question the agent asks in a chat rings the bell of the person it asks, as the server's `qw_` notice does.
    const askedNotes: AgentNotification[] = !actions ? [] : (cards?.chatAsked() ?? []).reverse().map(q => ({
      id: `qw_${q.id}`, icon: 'forum', text: QUESTION_WAITING, who: 'Inhouse', at: q.askedAt, ...waitingNote(q.state === 'open', `qw_${q.id}`), link: { to: 'page', page: 'approvals' },
    }))
    const out: AgentNotification[] = [...askedNotes, ...handedNotes, ...sentBackNotes, ...jobNotes]
    for (const n of notifications.notifications as RawNotification[]) {
      if (n.approval && !actions) continue
      if (n.drafts !== undefined) {
        // The waiting line. Its id carries the count, so a higher count arrives unread again; a count that fell (a draft
        // was approved) stays read.
        if (nNeed === 0) continue
        const kind = 'waiting-drafts'
        const read = Object.keys(st.readNotices).some(k => k.startsWith(`${kind}-`) && Number(k.slice(kind.length + 1)) >= nNeed)
        out.push({
          id: `${kind}-${nNeed}`, icon: 'task_alt', who: n.who, at: sampleAt('a notification', n.at), unread: n.unread && !read, waiting: true,
          text: nNeed === 1 ? n.drafts.replace('{pending} drafts are', '1 draft is') : n.drafts.replace('{pending}', String(nNeed)),
          link: linkOf(n.opens),
        })
        continue
      }
      if (n.text === undefined) throw new Error(`Sample data: the notification at "${n.at}" has no text.`)
      const link = linkOf(n.opens)
      // A tool connected by address the scenario doesn't list (the hub couldn't answer for them) has no page to open.
      if (link.to === 'tool' && !Object.hasOwn(data.tools.details, link.key)) continue
      const person = data.people.members.some(m => m.name === n.who) ? n.who : undefined
      const id = noticeId(n.text)
      // A sample notice for a card or a question says it waits only while that one waits. (They load with the demo's
      // actions: until then the sample's all wait. A card this viewer doesn't have keeps the sample's words.)
      const waits = n.question !== undefined ? cards?.questions().some(q => q.id === n.question) ?? true
        : n.action !== undefined ? cards?.waits(n.action) ?? true : true
      out.push({
        id, text: n.text, who: n.who, person, at: sampleAt(`the notification "${n.text}"`, n.at), unread: waits && n.unread && !st.readNotices[id], link,
        icon: n.icon ?? (person ? 'check_circle' : link.to === 'tool' ? 'support_agent' : link.to === 'chat' ? 'summarize' : 'notifications'),
        ...(n.waiting && waits ? { waiting: true } : {}),
      })
    }
    return out
  }

  // ----- library -----

  private filesFor: [AgentState['libraryDeleted'], LibraryFile[], Server['revs']] | null = null
  private files: LibraryFile[] = []
  /** The sample files the scenario has: none on a day with no data, and none until their chunk lands. */
  private sampleLibrary = () => (isNoData(this.demo.scenario) ? null : sampleFiles()) ?? NO_FILES
  /** Rebuilt only when the deleted set or the scenario's data changes, so React sees the same array until then. */
  listFiles = () => {
    const all = this.sampleLibrary()
    if (!this.filesFor || this.filesFor[0] !== this.state.libraryDeleted || this.filesFor[1] !== all || this.filesFor[2] !== this.server.revs) {
      this.filesFor = [this.state.libraryDeleted, all, this.server.revs]
      const deleted = this.state.libraryDeleted
      this.files = all.filter(f => !deleted[f.id]).map(f => ({ ...f, rev: this.rev(`file:${f.id}`, f.rev) }))
    }
    return this.files
  }
  private goneFor: LibraryFile[] | null = null
  private gone: LibraryFile[] = []
  /** The sample files that were deleted, last deleted first; rebuilt only when what is deleted changes. */
  listDeletedFiles = () => {
    const live = this.listFiles()
    if (this.goneFor !== live) {
      this.goneFor = live
      const deleted = this.state.libraryDeleted
      const when = this.server.filesDeleted
      this.gone = this.sampleLibrary().filter(f => deleted[f.id])
        .map(f => ({ ...f, rev: this.rev(`file:${f.id}`, f.rev), deletedAt: when[f.id] }))
        .sort((a, b) => (b.deletedAt?.ms ?? 0) - (a.deletedAt?.ms ?? 0) || b.at.ms - a.at.ms)
    }
    return this.gone
  }
  /** Nothing to read: the demo holds its deleted files itself. */
  loadDeletedFiles = (): Promise<void> => Promise.resolve()
  /** The first stale record among `ids`, as a rejection, or null. */
  private staleAmong(prefix: string, ids: string[]) {
    for (const id of ids) { const s = this.conflict(`${prefix}:${id}`, 1, () => ({ id, rev: this.rev(`${prefix}:${id}`, 1) })); if (s) return s }
    return null
  }
  /** As the server's notice after a delete or a restore: the tasks that show the files hear of it. */
  private async tellMarked(written: Promise<void>, ids: string[], deleted: boolean) {
    await written
    this.liveHandlers.forEach(on => on.filesMarked({ ids, deleted }))
    this.libraryListeners.forEach(l => l())
  }
  /** A file an answer saved, as the task's history names it now: marked while it's in the Library's trash. */
  protected asKept = (f: TurnFile): TurnFile => (this.state.libraryDeleted[f.fileId] ? { ...f, deleted: true } : f)
  /** The Library doesn't list drafts. */
  protected inLibrary = (saved: readonly TurnFile[] = []): TurnFile[] => saved.filter(f => f.pick !== 0 && !this.state.libraryDeleted[f.fileId])
  /** What a delete card can list: the Library's live files, and the ones the asking chat saved. */
  protected deletable = (saved?: readonly TurnFile[]) =>
    [...this.listFiles(), ...this.inLibrary(saved).map(f => ({ id: f.fileId, name: f.name, type: fileType(f.name), size: fileSize(f.bytes) }))]
  deleteFiles(ids: string[]) {
    const stale = this.staleAmong('file', ids)
    if (stale) return stale
    const libraryDeleted = { ...this.state.libraryDeleted }
    for (const id of ids) libraryDeleted[id] = true
    const { at } = this.stamp()
    const filesDeleted = { ...this.server.filesDeleted, ...Object.fromEntries(ids.map(id => [id, at])) }
    return this.tellMarked(this.writeRecs([...new Set(ids)].map(id => [`file:${id}`, 1] as [string, number]), { libraryDeleted }, { filesDeleted }), ids, true)
  }
  restoreFiles(ids: string[]) {
    const stale = this.staleAmong('file', ids)
    if (stale) return stale
    const libraryDeleted = { ...this.state.libraryDeleted }
    for (const id of ids) delete libraryDeleted[id]
    return this.tellMarked(this.writeRecs([...new Set(ids)].map(id => [`file:${id}`, 1] as [string, number]), { libraryDeleted }), ids, false)
  }

  uploadFiles = (_files: File[]): Promise<LibraryFile[]> => this.rejected('unavailable', "Uploads aren't connected in this demo.", true)
  fileDownloadUrl = (id: string): string | null => demoFile(id)?.path ?? null
  taskFileUrl = (id: string): string | null => demoFile(id)?.path ?? null
  filePreviewUrl = (id: string): string | null => demoFile(id)?.path ?? null

  setAside(id: string, reason: SetAsideReason | null, asked = false, _why?: string) {
    problemOf(id)
    const setAside = { ...this.state.setAside }
    if (reason) setAside[id] = { reason, ...(reason === 'done' ? { asked } : {}), ...this.stamp(), loggedAt: instantOf(Date.now()) }; else delete setAside[id]
    const fixing = Object.hasOwn(this.read().todayFixes.open, id)
    const saved = this.write({ setAside })
    // Setting a card aside ends its fix, as the server does; one that couldn't be saved ends nothing.
    if (reason && this.state.setAside === setAside) {
      if (fixing) { this.fixesOver = [...this.fixesOver.filter(x => x !== id), id]; this.listeners.forEach(l => l()) }
      this.fixesInstance?.aside(id)
    }
    return saved
  }
  /** Route 179: the card's fix, started or already running, in this person's own task. */
  async startFix(cardId: string, model: string): Promise<{ taskId: string }> {
    const { problems, todayFixes } = this.read()
    const card = problems.find(p => p.id === cardId)
    const theirs = Object.hasOwn(todayFixes.open, cardId) ? todayFixes.open[cardId]! : null
    if (!card) return this.rejected(NOT_FOUND, "That isn't there any more.", false)
    if (this.state.paused !== null) return this.rejected('forbidden', 'The agent is paused.', false, { reason: REASON.paused })
    if (theirs !== null && theirs.by !== ME_ID && theirs.state !== 'stopped') return this.rejected('conflict', 'Someone changed this first.', false, { current: { ...theirs } })
    const can = Object.hasOwn(todayFixes.can, cardId) ? todayFixes.can[cardId]! : null
    return { taskId: await (await this.demoFixes()).start(card, model, can?.mode === 'agent' && can.text !== undefined) }
  }
  /** A run ended: the fix it worked on may stand somewhere else now. */
  runEnded() { void this.fixesInstance?.moved() }

  runRoutine(id: string): Promise<RoutineRun> {
    if (!DATA.routines.some(r => r.id === id) && !this.state.routinesExtra.some(r => r.id === id)) throw new Error(`Unknown routine id: ${id}`)
    const { at } = this.stamp()
    // The morning check replays its recorded steps; other routines have none recorded.
    // The demo's result is the routine's own last run's ("found 6 things"); none if it has no last run (day one has none).
    const note = dataFor(this.demo.scenario).routines.find(r => r.id === id)?.last?.result
    const run: RoutineRun = { routine: id, at, ...(note ? { result: note } : {}), ...(id === routineIdOf('Morning check') ? { trace: 'morning' } : {}) }
    const done = this.writeThen({ routineRuns: [run, ...this.state.routineRuns] }, run)
    // The routine that posts to a channel asks its write as a card with "Always allow for this routine".
    const known = DATA.routines.find(r => r.id === id)
    if (!known) return done
    return done.then(r => this.demoActions().then(a => {
      if (id === MORNING_CHECK) this.fixesInstance?.checked()
      a.routineAsk({ id, name: known.name })
      this.persistActions()
      return r
    }))
  }
  /**
   * Route 86's answer from the sample data: this session's Run nows (each finished: the demo has no run to follow), then the
   * routine's sample runs where this scenario has them (not on day one) and the stage runs it.
   */
  async results(period: string): Promise<ResultsAnswer> {
    const { sampleResults } = await import('./sample-results')
    return sampleResults(period, isNoData(this.demo.scenario))
  }
  async routineRunHistory(id: string): Promise<RoutineRunHistory> {
    if (this.state.routinesDeleted[id]) return this.rejected(NOT_FOUND, "This routine isn't here any more.", false)
    return this.keptRuns(id)
  }
  /** A routine's runs, a deleted one's too: they stay, as the server keeps them. */
  private async keptRuns(id: string): Promise<RoutineRunHistory> {
    if (id === MORNING_CHECK) await scenesReady
    const r = dataFor(this.demo.scenario).routines.find(x => x.id === id) ?? this.state.routinesExtra.find(x => x.id === id)
    if (!r) return this.rejected(NOT_FOUND, "This routine isn't here any more.", false)
    const now = this.state.routineRuns.filter(x => x.routine === id).map((x): RoutineHistoryRun => ({
      at: x.at, outcome: 'done', result: x.result ?? 'It finished', manual: true, ...(x.trace ? { trace: x.trace } : {}),
    }))
    const need = 'need' in r ? r.need : 1
    const sample = 'last' in r && r.last && DEMO_VIEW >= need ? (id === MORNING_CHECK ? checkRunsOf(this.demo.scenario)?.map(c => c.run) : undefined) ?? sampleRuns[r.name] ?? [] : []
    // One door, as route 86: the steps link only for whoever may read them (`mayReadSteps`), so nobody else is offered Steps.
    const steps = this.mayReadSteps('by' in r ? r.by : undefined)
    const runs = [...now, ...sample].sort((a, b) => b.at.ms - a.at.ms).slice(0, ROUTINE_RUNS_MAX)
      .map(({ trace, ...run }) => (steps && trace ? { ...run, trace } : run))
    return { runs }
  }
  /**
   * Route 175's answer from the sample data: the report the run wrote as its chat's one message (a morning check's in the
   * product's own fixed words, run-report.ts), the files it saved and the approvals it asked for as they stand now. Only
   * a run route 86 lists, or listed before its routine was deleted.
   */
  async routineRunChat(id: string, chatId: string): Promise<RoutineRunChat> {
    const run = (await this.keptRuns(id)).runs.find(x => x.chatId === chatId)
    const scene = id === MORNING_CHECK ? checkRunsOf(this.demo.scenario) : undefined
    const report = !run ? undefined : scene ? scene.find(c => c.run.chatId === chatId)?.report : (await loadRunReports())[chatId]
    if (!run || report === undefined) return this.rejected(NOT_FOUND, "This run isn't here any more.", false)
    const key = chatId.slice(3).replace(/[^A-Za-z0-9]/g, '').padEnd(22, '0').slice(0, 22)
    const turnId = `t_${key}`
    const { runReportText } = await import('./run-report')
    // The newest check's report leaves out the tools switched off for the check, as Today's receipt does at once (the
    // demo has no next run to wait for); an older run's stays as it ran.
    const newest = id === MORNING_CHECK && (await this.keptRuns(id)).runs.find(x => x.chatId !== undefined)?.chatId === chatId
    const off = newest ? checkToolsOff(this.state.settings[CHECK_OFF_SETTING]).filter(t => connectedVendors(dataFor(this.demo.scenario).tools).includes(t)) : []
    const gone = this.state.routinesDeleted[id] ? DATA.routines.find(r => r.id === id) ?? this.state.routinesExtra.find(r => r.id === id) : undefined
    return {
      ...(gone ? { deletedRoutine: { name: gone.name } } : {}),
      messages: [{ id: `${turnId}.0`, role: 'agent', part: { type: 'text', text: runReportText(`the run "${chatId}"`, report, problemOf, off) }, trace: run.trace ?? '', at: run.at, turnId, runId: `r_${key}`, pos: 0 }],
      files: (report.files ?? []).map(fileId => {
        const f = demoFile(fileId)
        if (!f) throw new Error(`Sample data: the run "${chatId}" saved "${fileId}", which isn't one of the demo's files.`)
        return this.asKept({ turnId, fileId, name: f.name, bytes: f.bytes, contentType: f.contentType, ...(f.preview ? { previewPages: f.preview.pages } : {}), ...(f.parts === undefined ? {} : { parts: f.parts }) })
      }),
      nextCursor: null,
      approvals: (await this.demoActions()).list().filter(c => c.routineRun?.runChatId === chatId),
    }
  }
  deleteRoutine(id: string) {
    const stale = this.staleAmong('routine', [id])
    if (stale) return stale
    return this.writeRecs([[`routine:${id}`, 1]], this.routineNext([id], { routinesDeleted: { ...this.state.routinesDeleted, [id]: true } }))
  }
  restoreRoutine(id: string) {
    const stale = this.staleAmong('routine', [id])
    if (stale) return stale
    if (this.state.routinesPurged[id]) return this.rejected(NOT_FOUND, "This routine isn't here any more.", true)
    const routinesDeleted = { ...this.state.routinesDeleted }
    delete routinesDeleted[id]
    return this.writeRecs([[`routine:${id}`, 1]], this.routineNext([id], { routinesDeleted }))
  }
  /** As route 194: a deleted routine only, never a built-in check. */
  purgeRoutine(id: string) {
    const stale = this.staleAmong('routine', [id])
    if (stale) return stale
    if (!this.state.routinesDeleted[id] || this.state.routinesPurged[id]) return this.rejected(NOT_FOUND, "This routine isn't here any more.", true)
    if (DATA.routines.some(r => r.id === id && r.builtIn)) return this.rejected('forbidden', "A built-in check can't be removed for good.", true)
    return this.writeRecs([[`routine:${id}`, 1]], this.routineNext([id], { routinesPurged: { ...this.state.routinesPurged, [id]: true } }))
  }
}
