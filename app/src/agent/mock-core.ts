// MockAgent, part 1 of 3: state plumbing, approvals, pause and the member refusals. mock.ts is the entry: the class is split in layers, each extending the one before.
import { adminNames, doOrAsk } from '../lib/admins'
import { problems, routines as sampleRoutines, sampleRuns } from './data'
import { loadSkillBodies, sampleAt } from './data'
import type { ApprovalRule, MemberRecord, Me, ResourceKey, ResourceStatus, AgentData, AgentErrorCode, AgentNotice, AgentState, ApproveResult, LinkState, LiveHandlers, StoredMessage, DemoContext, Instant, BrandSkillVisibility, Problem, SkillDef, StampRecord, ToolDetail } from './types'
import { AgentError, isNoData } from './types'
import type { ChatEngine, Host } from './mock-chat'
import { demoNow } from './demo-clock'
import { instantOf } from '../lib/format'
import { REASON } from '../../shared/contract/error-codes'
import type { ErrorReason } from '../../shared/contract/common'
import { CAN_KEYS, RESOURCE_KEYS } from '../../shared/contract/keys'
import type { Can } from '../../shared/contract/me'
import type { MockActions } from './mock-actions'
import type { DemoNotify } from './mock-notify'
import type { DemoSlack } from './mock-slack'
import type { MockJobs } from './mock-jobs'
import type { MockFixes } from './mock-fixes'
import { CHECK_OFF_SETTING, checkToolsOff, MEMBERS_APPROVE_SETTING, membersApproveTools } from '../../shared/contract/settings-table'
import { skillMaker } from '../state/derive'
import { chats, ME_ID, SESSION, FINISHED, THINKING_STEP_MS, tools, traceKey, STORAGE_KEY, initialState, SAVE_FAILED, dataFor, meta, SAMPLE_MEMBERS, APPROVAL_RULES, isSlackPost, channelOf, asFinding, RUNS_KEY, ACTIONS_KEY, CONNECTIONS_KEY, DATA_OVERRIDE_KEY, problemOf, memberIdOf, ID_BY_NAME, scenesReady, libraryReady, sampleFiles, backgroundLoad, todayWithout, connectedVendors } from './mock-data'
import type { SentBack, HandedOver } from './mock-data'
import { MOCK_MARKER, loadRunInfo, sanitize, defaultServer, ADMIN_ONLY, readSavedConnections } from './mock-saved'
import type { Made } from './mock-connections'
import type { Server, EndedJobRecord, MockRun, ScriptedTurn, Loaded } from './mock-saved'

/** Each sample routine run's recorded steps (its trace key), to who made the routine: one routine per key. */
const ROUTINE_TRACE_BY: ReadonlyMap<string, string | undefined> = (() => {
  const m = new Map<string, string | undefined>()
  for (const r of sampleRoutines) {
    for (const run of sampleRuns[r.name] ?? []) {
      if (run.trace === undefined) continue
      if (m.has(run.trace) && m.get(run.trace) !== r.by) throw new Error(`Sample data: the steps "${run.trace}" belong to routines made by different people.`)
      m.set(run.trace, r.by)
    }
  }
  return m
})()

export class MockAgentCore {
  readonly marker = MOCK_MARKER
  protected state: AgentState
  /** What the server would keep (members, photos, every record's rev), saved beside the state. */
  protected server: Server
  /** The `rev` of each record as this client last saw it: what a write sends as `ifRev`. A record with no entry is at its current rev. */
  protected seen: Record<string, number> = {}
  /** Resources whose read fails until `retry` (a test hook, `failRead`). */
  protected failed: Partial<Record<ResourceKey, AgentErrorCode>> = {}
  /** When this demo started (epoch ms): set at first load and by Reset demo. The demo clock counts from it. Saved with the
   *  state under the same key, as it always was, but not part of `AgentState`: the real agent has no demo start. */
  protected startedAt: number
  /** Seeded jobs ended by Pause, Delete or Cancel, saved beside the state so `read()` object identity never changes. */
  private endedJobs: Record<string, EndedJobRecord>
  protected listeners = new Set<() => void>()
  /** What an earlier visit connected in the demo (mock-connections.ts), read once: its rows show at once, the connections load with their module. */
  protected savedConnections = readSavedConnections()
  /** The Tools list's rows for the tools an Admin connected in the demo, by connection id: kept across a reload, dropped by Reset demo. */
  protected addedTools: Readonly<Record<string, ToolDetail>> = this.savedConnections.rows
  /** The sample's connections removed here, by id: gone from the Tools list until the same name is added again or Reset demo. */
  protected removedTools: readonly string[] = this.savedConnections.removed
  /** A row of the Tools list for a connection made here, new or as it now stands, with every connection made here: saved, shown by `read()`, and the list redrawn. */
  protected addTool(id: string, row: ToolDetail, made: Record<string, Made>): void {
    this.addedTools = { ...this.addedTools, [id]: row }
    this.removedTools = this.removedTools.filter(r => r !== id)
    this.saveConnections(made)
  }
  /** A connection removed here (route 171 in the demo): its row leaves the Tools list, a sample one's too, and the rest is saved. */
  protected dropTool(id: string, made: Record<string, Made>): void {
    const rest = { ...this.addedTools }
    delete rest[id]
    this.addedTools = rest
    if (!this.removedTools.includes(id)) this.removedTools = [...this.removedTools, id]
    this.saveConnections(made)
  }
  private saveConnections(made: Record<string, Made>): void {
    this.savedConnections = { rows: this.addedTools, made, removed: [...this.removedTools] }
    try { localStorage.setItem(CONNECTIONS_KEY, JSON.stringify({ v: 1, ...this.savedConnections })) } catch (e) { console.warn('Inhouse demo: could not save the connections.', e) }
    // A new snapshot object: the app reads the state's identity to know it should draw again.
    this.state = { ...this.state }
    this.listeners.forEach(l => l())
  }
  /** The sample skills' instructions once `loadSkill` has loaded them (by skill name), and the load while it runs. */
  protected skillBodies: Awaited<ReturnType<typeof loadSkillBodies>> | null = null
  protected skillBodiesLoad: Promise<void> | null = null
  /** The recorded traces (traces.ts, a chunk of its own), once loaded: with the first chat run, or the first trace that opens. */
  protected recorded: typeof import('./traces') | null = null
  private tracesLoad: Promise<void> | null = null
  protected loadTraces(): Promise<void> {
    this.tracesLoad ??= import('./traces').then(
      m => { this.recorded = m },
      (err: unknown) => { this.tracesLoad = null; throw err },
    )
    return this.tracesLoad
  }
  private noticeListeners = new Set<(n: AgentNotice) => void>()
  protected mockRuns = new Map<string, MockRun>()
  /** The chat's messages the server stored, beyond the sample chats' own turns. */
  protected history = new Map<string, StoredMessage[]>()
  scripted: ScriptedTurn | null = null
  /** The chat engine (mock-chat.ts): runs, turns and the chat reads. Loads with the first send, so it isn't in Today's first load. */
  protected engine: ChatEngine | null = null
  protected sendDelayMs = 0
  readonly k = { chats, ME_ID, SESSION, FINISHED, THINKING_STEP_MS, tools, traceKey, meName: () => this.meName(), changeSkill: (name: string) => this.changeSkill(name) }
  protected linkState: LinkState = 'live'
  protected offlineNow = false
  protected linkListeners = new Set<(l: LinkState) => void>()
  /** Run id to what it replayed and made, saved (bounded) so a saved chat's run ids keep their steps after a reload. */
  protected runInfo = loadRunInfo()
  /** Chats the app made with `createChat`. `ask` takes these and the sample chats, nothing else. */
  protected created = new Set<string>()
  /** What each chat made with `createChat` is called and when it began. */
  protected createdInfo = new Map<string, { title: string; at: Instant }>()
  protected demo: DemoContext = { scenario: 'Normal' }

  constructor() {
    const { state, server, startedAt, started, endedJobs } = this.loadSaved()
    this.state = state
    this.server = server
    this.startedAt = startedAt
    this.endedJobs = endedJobs
    // The demo clock counts from the first load: save that moment now, so a reload before any other write doesn't
    // start the clock again at 8:00 AM while the app already shows later times.
    // Any older shape is saved converted at the next real write, not on load: a tab still open on the build before
    // the upgrade reads what this one saves (the storage event), and its own reader would drop what it can't read.
    if (!started) this.commit({})
    // The scenes and the Library's files land after the first load: tell the listeners, so a scenario of its own and the Library read their data.
    // A failed load is reported once, by its background-load entry (mock-data.ts); here it only means no one is told.
    for (const ready of [scenesReady, libraryReady]) ready.then(() => this.listeners.forEach(l => l()), () => undefined)
    this.sendApproved()
    // The chat engine loads now, in the background: not part of the first load, and ready before the first send.
    backgroundLoad(this.loadEngine())
    // Another tab changed the saved state: take it, so two open tabs don't overwrite each other.
    if (typeof window !== 'undefined') {
      window.addEventListener('storage', e => { if (e.key === STORAGE_KEY || e.key === null) this.syncFromStorage() })
    }
  }

  // ----- state plumbing -----

  /** The saved demo (see `sanitize`), or a fresh one when storage can't be read. */
  private loadSaved(): Loaded {
    try {
      return sanitize(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null'))
    } catch (e) {
      console.warn('Inhouse demo: could not read saved state, starting fresh.', e)
      const startedAt = Date.now()
      return { state: initialState(), server: defaultServer(), startedAt, started: false, endedJobs: {} }
    }
  }

  /** What is saved under STORAGE_KEY: the state with the demo's start, in the shape it always had. */
  protected saved(): string {
    return JSON.stringify({
      ...this.state,
      demoStartedAt: this.startedAt,
      server: this.server,
      ...(Object.keys(this.endedJobs).length ? { endedJobs: this.endedJobs } : {}),
    })
  }

  /** DemoControls (demo-controls.ts): when this demo started, as epoch ms. The demo clock counts from it. */
  demoStartedAt(): number { return this.startedAt }

  /** Apply a change and save it. A failed save is reported to the UI; `revert` also drops the change from memory. False when the save failed. */
  protected commit(next: Partial<AgentState>, revert = false, server?: Server): boolean {
    const before = this.state, serverBefore = this.server
    this.state = { ...this.state, ...next }
    if (server) this.server = server
    let ok = true
    try { localStorage.setItem(STORAGE_KEY, this.saved()) }
    catch (e) {
      console.warn('Inhouse demo: could not save state.', e)
      ok = false
      if (revert) { this.state = before; this.server = serverBefore }
      this.notify({ type: 'save.failed', text: SAVE_FAILED })
    }
    this.listeners.forEach(l => l())
    return ok
  }

  /** A failed write: an AgentError the caller can await. `tell` also sends it as a notice (a failed save already sent one). */
  protected rejected(code: AgentErrorCode, text: string, tell: boolean, extra?: { reason?: ErrorReason; current?: Record<string, unknown> }): Promise<never> {
    if (tell) this.notify({ type: 'error', code, text })
    const p = Promise.reject(new AgentError(code, text, extra))
    // The person was told by a notice and the console has the cause, so a caller that doesn't await must not also
    // raise an unhandled rejection. A caller that awaits still gets the rejection: this handler is on `p` only.
    p.catch(() => undefined)
    return p
  }

  /** A write: applied at once, taken back if it can't be saved. */
  protected write(next: Partial<AgentState>, server?: Server): Promise<void> { return this.writeThen(next, undefined, server) }
  /** A write that resolves to `value`. A failed save rejects through `rejected()`, so a caller that doesn't await raises nothing. */
  protected writeThen<T>(next: Partial<AgentState>, value: T, server?: Server): Promise<T> {
    return this.commit(next, true, server) ? Promise.resolve(value) : this.rejected('unknown', SAVE_FAILED, false)
  }

  /**
   * Another tab changed the saved state. Drop holds that are no longer pending, take over holds this tab
   * has no timer for (the tab that started one may have closed), and tell this tab when a hold went out.
   */
  private syncFromStorage() {
    const wasSent = this.state.sent
    const { state, server, startedAt, endedJobs } = this.loadSaved()
    this.state = state
    this.server = server
    // Another tab's changes are taken as read: this client's next write is against what it now shows.
    this.seen = {}
    this.startedAt = startedAt
    this.endedJobs = endedJobs
    this.sendApproved()
    this.jobsInstance?.syncEnded()
    this.listeners.forEach(l => l())
    for (const id of Object.keys(this.state.sent)) {
      const rec = this.state.approved[id]
      if (!wasSent[id] && rec) this.notify({ type: 'approval.sent', id, text: rec.doneText })
    }
  }

  protected notify(n: AgentNotice) { this.noticeListeners.forEach(l => l(n)) }

  /** Now on the demo clock: shown, sortable, and who is doing it. */
  protected stamp(): StampRecord {
    return { at: instantOf(demoNow(this.startedAt).getTime()), by: ME_ID }
  }

  getSnapshot = () => this.state
  /** `read()` with what the server holds laid over the scenario's data: members, rules, revs, resource status. Rebuilt only when one of those changes. */
  /** The last few views by what they were built from, so a write taken back reads the very object it read before. */
  protected ruleActivity: AgentData['activity']['today'] = []
  private views: { base: AgentData; key: unknown[]; v: AgentData }[] = []
  read = (): AgentData => {
    const base = dataFor(this.demo.scenario)
    const key = [this.server, this.state.settings, this.state.toolPaused, this.failed, this.skillBodies, this.slackListed, this.state.sent, this.demo.viewAs, this.addedTools, this.removedTools, sampleFiles(), this.fixing, this.fixesOver, this.ruleActivity]
    const hit = this.views.find(x => x.base === base && x.key.every((k, i) => k === key[i]))
    if (hit) return hit.v
    const v = this.overlay(base)
    this.views = [{ base, key, v }, ...this.views].slice(0, 8)
    return v
  }

  protected rev(rec: string, base: number) { return this.server.revs[rec] ?? base }
  /**
   * One door, as route 33: who may read a routine run's steps, by who made the routine. A built-in routine's ("Inhouse",
   * the system's), an Admin; a person's, its maker; one made in this session's chat (no "Made by"), the viewer.
   */
  protected mayReadSteps(by: string | undefined): boolean {
    return by === 'Inhouse' ? this.demo.viewAs !== 'member' : by === undefined || by === this.meName()
  }
  /** An Activity line as this viewer gets it: a routine run's trace only when they may read its steps (route 59). */
  private lineSteps<L extends { trace?: string }>(line: L): L {
    if (line.trace === undefined || !ROUTINE_TRACE_BY.has(line.trace) || this.mayReadSteps(ROUTINE_TRACE_BY.get(line.trace))) return line
    const { trace: _trace, ...rest } = line
    return rest as L
  }
  protected meName() { return this.state.settings['g:name']?.trim() || meta.currentUser.name }
  /** The team as the server serves it: the sample people and the ones invited, with their role, photo, status and rev. */
  protected members(): MemberRecord[] {
    const s = this.server
    // A sample member invited again is one record (the invited one), kept where they were in the list.
    const again = new Map(s.invited.map(m => [m.id, m]))
    const sampleIds = new Set(SAMPLE_MEMBERS.map(m => m.id))
    return [...SAMPLE_MEMBERS.map(m => again.get(m.id) ?? m), ...s.invited.filter(m => !sampleIds.has(m.id))].map(m => ({
      ...m,
      name: m.id === ME_ID ? this.meName() : m.name,
      // The demo's "View as" shows the signed-in person as a member: their saved role stays what it is.
      role: m.id === ME_ID && this.demo.viewAs === 'member' ? 'member' as const : s.roles[m.id] ?? m.role,
      photo: m.id in s.photos ? s.photos[m.id] : m.photo,
      status: s.removed[m.id] ? 'removed' as const : m.status,
      rev: this.rev(`member:${m.id}`, m.rev),
    }))
  }
  private overlay(base: AgentData): AgentData {
    const failed = this.failed
    const status = (k: ResourceKey): ResourceStatus => (failed[k] ? { status: 'error', error: failed[k] } : k === 'library' && !sampleFiles() ? { status: 'loading' } : base.resources[k])
    const revs = this.server.revs
    const sampleSkills = this.skillBodies
    const { skillsDeleted, skillsChanged, skillsSharing, chatsOpened } = this.server
    // The brand's name is its `b:name` setting as in the product (trimmed; unset or blank keeps the sample's name).
    const brandName = this.state.settings['b:name']?.trim() || base.meta.brand.name
    const logoUrl = this.server.logo
    const checkOff = checkToolsOff(this.state.settings[CHECK_OFF_SETTING])
    const details = Object.fromEntries(Object.entries({ ...base.tools.details, ...this.addedTools })
      .filter(([k]) => !this.removedTools.includes(k))
      .map(([k, d]) => {
        if (this.state.toolPaused[k] !== true) return [k, d]
        const pause = this.server.toolPauses[k]
        return [k, { ...d, paused: true, ...(pause === undefined ? {} : { pausedBy: pause.by, pausedAt: pause.at }) }]
      }))
    const members = failed.members ? [] : this.members()
    const off = checkOff.length === 0 ? null : todayWithout(base, checkOff, connectedVendors({ ...base.tools, details }), tool => details[tool]?.name)
    return {
      ...base,
      problems: this.slackPosts(off?.problems ?? base.problems).map(p => {
        if (!p.id.startsWith('p_check_') || !p.next.startsWith('Ask an admin to ')) return p
        const next = doOrAsk(this.demo.viewAs === 'member' ? adminNames(members) : null, p.next.slice('Ask an admin to '.length))
        return { ...p, next, draft: { ...p.draft, title: next } }
      }),
      tools: { ...base.tools, details },
      // The demo has no next check to wait for: a tool an Admin switches off for the check shows as off on Today at once,
      // and every check that needs it leaves the receipt, as it would have had the check run without it.
      ...(off ? { todayScene: off.todayScene } : {}),
      ...(brandName === base.meta.brand.name && logoUrl === base.meta.brand.logoUrl ? {} : { meta: { ...base.meta, brand: { ...base.meta.brand, name: brandName, logoUrl } } }),
      todayFixes: this.fixesNow(base.todayFixes),
      // When the person last opened each sample chat, as the demo's server keeps it; the tasks its fixes made come first.
      ...(Object.keys(chatsOpened).length === 0 && this.fixTasks.length === 0 ? {} : { chat: { ...base.chat, chats: [...this.fixTasks, ...base.chat.chats].map(c => (Object.hasOwn(chatsOpened, c.id) ? { ...c, openedAt: chatsOpened[c.id] } : c)) } }),
      // The sample's own skills (`mine`) as the demo's people left them: deleted ones gone, changed ones dated. Who may
      // change one: its maker or an admin, so the demo's admin may change them all. The sample's are shared with the
      // whole team (`visibility`), as every skill made before sharing came in.
      skills: base.skills.filter(s => !(s.mine && skillsDeleted[s.n]) && this.mayRead(s)).map(s => {
        const changed = s.mine && Object.hasOwn(skillsChanged, s.n) ? skillsChanged[s.n] : undefined
        return {
          ...s,
          ...(sampleSkills && Object.hasOwn(sampleSkills.bodies, s.n) ? { body: sampleSkills.bodies[s.n] } : {}),
          ...(sampleSkills && Object.hasOwn(sampleSkills.references, s.n) ? { references: sampleSkills.references[s.n] } : {}),
          ...(changed ? { updatedAt: changed, used: 'Changed today' } : {}),
          ...(s.mine ? { canChange: this.mayChange(s), madeByMe: skillMaker(s) === this.meName(), makerLeft: !this.onTeam(skillMaker(s)), visibility: Object.hasOwn(skillsSharing, s.n) ? skillsSharing[s.n] : s.visibility ?? 'team' } : {}),
        }
      }),
      people: {
        ...base.people,
        members,
        approvalRules: APPROVAL_RULES.map((r, i) => ({ ...r, approver: this.approverOf(i, r.approver), rev: revs[`setting:a:${i}`] ?? 0 })),
      },
      routines: base.routines.map(r => ({ ...r, rev: revs[`routine:${r.id}`] ?? r.rev })),
      activity: { today: [...this.ruleActivity, ...base.activity.today.map(l => this.lineSteps(l))], earlier: base.activity.earlier.map(l => this.lineSteps(l)) },
      memory: {
        team: this.withApproved(base.memory.team).map(g => ({ ...g, lines: g.lines.map(l => ({ ...l, rev: revs[`memory:${l.key}`] ?? l.rev })) })),
        personal: base.memory.personal.map(l => ({ ...l, rev: revs[`memory:${l.key}`] ?? l.rev })),
      },
      auditLog: failed.audit ? [] : base.auditLog,
      resources: Object.fromEntries(RESOURCE_KEYS.map(k => [k, status(k)])) as Record<ResourceKey, ResourceStatus>,
    }
  }
  // The fixes started from Today's cards (mock-fixes.ts, loaded with the first press), over the scenario's own.
  /** What they came to, for the scenario they were started in. */
  private fixing: { scenario: string; open: AgentData['todayFixes']['open']; closed: AgentData['todayFixes']['closed'] } | null = null
  /** The cards set aside since: whatever fix each had is over, and an Undo brings the card back without it. */
  protected fixesOver: readonly string[] = []
  /** The tasks they made, newest first. */
  private fixTasks: AgentData['chat']['chats'] = []
  protected fixesInstance: MockFixes | null = null
  private fixesNow(base: AgentData['todayFixes']): AgentData['todayFixes'] {
    const mine = this.fixing?.scenario === this.demo.scenario ? this.fixing : null
    const member = this.demo.viewAs === 'member'
    if (mine === null && this.fixesOver.length === 0 && !member) return base
    // A setup step is an Admin's: a Member is told who to ask.
    const can = !member ? base.can : Object.fromEntries(Object.entries(base.can).map(([id, c]) => [id, !('step' in c) ? c
      : { ...c, step: { ...c.step, by: 'admin' as const, text: `${doOrAsk(adminNames(this.members()), c.step.text.charAt(0).toLowerCase() + c.step.text.slice(1).replace(/\.$/, ''))}.` } }]))
    // A fix that finished took over the scenario's own of its card, as one set aside ended it: neither shows again.
    const over = new Set([...this.fixesOver, ...(mine?.closed ?? []).map(f => f.cardId)])
    return { can, closed: [...mine?.closed ?? [], ...base.closed], open: { ...Object.fromEntries(Object.entries(base.open).filter(([id]) => !over.has(id))), ...mine?.open } }
  }
  protected async demoFixes(): Promise<MockFixes> {
    if (!this.fixesInstance) {
      const [{ MockFixes: Fixes }, engine] = await Promise.all([import('./mock-fixes'), this.loadEngine()])
      const now = () => instantOf(demoNow(this.startedAt).getTime())
      this.fixesInstance ??= new Fixes({
        meId: ME_ID, session: SESSION, now, actions: () => this.demoActions(),
        makeTask: (id, title) => {
          this.created.add(id)
          const at = now()
          this.createdInfo.set(id, { title, at })
          this.fixTasks = [{ id, title, at, openedAt: at, turns: [] }, ...this.fixTasks]
        },
        turn: (chatId, source, text, script, model) => engine.serverTurn(chatId, text, source, { wrote: { source, script } }, model),
        running: chatId => [...this.mockRuns.values()].some(r => r.live && r.chatId === chatId),
        show: fixes => { this.fixing = { scenario: this.demo.scenario, ...fixes }; this.listeners.forEach(l => l()) },
      })
    }
    return this.fixesInstance
  }
  /** The team's groups as approved in this demo: a changed line in its own place, a new one after the first group's own (a group of their own when there is none). */
  private withApproved(team: AgentData['memory']['team']): AgentData['memory']['team'] {
    const approved = new Map(this.server.memoryApproved.map(l => [l.key, l]))
    if (approved.size === 0) return team
    const own = new Set(team.flatMap(g => g.lines.map(l => l.key)))
    const extra = this.server.memoryApproved.filter(l => !own.has(l.key))
    if (team.length === 0) return [{ group: 'Shared with the team', lines: extra }]
    return team.map((g, i) => ({ ...g, lines: [...g.lines.map(l => approved.get(l.key) ?? l), ...(i === 0 ? extra : [])] }))
  }
  private approverOf(i: number, sample: ApprovalRule['approver']): ApprovalRule['approver'] {
    const saved = this.state.settings[`a:${i}`]
    return saved === 'anyone' || (saved !== undefined && saved.startsWith('m_')) ? saved : sample
  }

  /**
   * The Slack posts as the product's post card allows them: one to a channel that isn't listed is a finding, not
   * offered (a post that already went out stays as it was). An approved post goes out at once, so none waits again.
   */
  private slackPosts(list: Problem[]): Problem[] {
    return list.map(p => (isSlackPost(p) && !this.slackListed.includes(channelOf(p)) && !this.state.sent[p.id] ? asFinding(p) : p))
  }

  private meSnap: { key: unknown[]; me: Me } | null = null
  /** The signed-in person: the sample Admin. `can` follows the role (the demo's Admin may do everything, call 10). */
  me = (): Me | null => {
    if (dataFor(this.demo.scenario).status === 'loading') return null
    const key = [this.server, this.state.settings['g:name'], this.demo.viewAs]
    if (this.meSnap && key.every((k, i) => k === this.meSnap!.key[i])) return this.meSnap.me
    const m = this.members().find(x => x.id === ME_ID)!
    const admin = m.role === 'admin'
    const can = Object.fromEntries(CAN_KEYS.map(k => [k, admin])) as Can
    const me: Me = { memberId: ME_ID, name: m.name, email: m.email, role: m.role, can, photoUrl: m.photo }
    this.meSnap = { key, me }
    return me
  }
  allChatIds = () => [...chats.map(c => c.id), ...this.created]
  subscribe = (l: () => void) => { this.listeners.add(l); return () => { this.listeners.delete(l) } }
  onNotice = (l: (n: AgentNotice) => void) => { this.noticeListeners.add(l); return () => { this.noticeListeners.delete(l) } }
  /** DemoControls (demo-controls.ts), not AgentClient: the real client has neither. */
  setDemo(ctx: DemoContext) {
    const changed = ctx.scenario !== this.demo.scenario || ctx.viewAs !== this.demo.viewAs
    // A job that runs when the scenario stops showing jobs ends cancelled, while it can still be ended (the way Pause ends one).
    if (isNoData(ctx.scenario) && !isNoData(this.demo.scenario)) {
      for (const ended of this.jobsInstance?.endLive('cancelled') ?? []) this.engine?.cancelJobRun(ended)
    }
    this.demo = ctx
    // What `read`, `listFiles` and `listNotifications` return follows the scenario.
    if (changed) { this.listeners.forEach(l => l()); this.toolsListeners.forEach(l => l()) }
  }

  reset() {
    this.ruleActivity = []
    this.offlineNow = false
    Object.values(this.sendTimers).forEach(clearTimeout)
    this.sendTimers = {}
    this.mockRuns.forEach(r => r.turns.forEach(t => t.hard.abort()))
    this.mockRuns.clear(); this.history.clear(); this.engine?.clear(); this.scripted = null; this.sendDelayMs = 0
    this.created.clear(); this.createdInfo.clear()
    this.fixesInstance?.reset(); this.fixing = null; this.fixesOver = []; this.fixTasks = []
    this.runInfo.clear()
    // A demo whose actions or jobs loaded starts them again; one that never read them has nothing to reset.
    this.jobsResetEpoch++
    // At once, not when a load next settles: a read right after the reset must see the fresh cards.
    this.actionsInstance?.reset()
    this.questionsRev++
    this.sentBack = []
    this.handedOver = []
    this.addedTools = {}
    this.removedTools = []
    this.savedConnections = { rows: {}, made: {}, removed: [] }
    try { localStorage.removeItem(CONNECTIONS_KEY) } catch (e) { console.warn('Inhouse demo: could not clear the saved connections.', e) }
    this.slackListed = ['ops-alerts']
    this.notifyInstance?.reset()
    // A Pause sent just before (its cards' lapse still queued) belongs to the demo this reset ends.
    this.resets++
    try { localStorage.removeItem(RUNS_KEY) } catch (e) { console.warn('Inhouse demo: could not clear saved runs.', e) }
    try { localStorage.removeItem(ACTIONS_KEY) } catch (e) { console.warn('Inhouse demo: could not clear the saved cards.', e) }
    try { localStorage.removeItem(DATA_OVERRIDE_KEY) } catch (e) { console.warn('Inhouse demo: could not clear the data override.', e) }
    this.startedAt = Date.now()
    this.seen = {}
    this.failed = {}
    this.endedJobs = {}
    this.commit(initialState(), false, defaultServer())
    // After the state is fresh: it starts linked under the person's own name.
    this.slackInstance?.reset()
    this.toolsListeners.forEach(l => l())
    if (this.jobsInstance) {
      this.jobsInstance.reset()
      this.jobRev++
    } else if (this.demoJobsLoad) {
      this.jobRev++
      void this.demoJobsLoad.then(j => j.reset())
    }
  }

  // ----- approvals -----

  /**
   * The send an approved post starts: right after the approval's own answer, as the server's send task runs (no hold
   * since 2026-12-11). By id, so a refused approval taken back before it runs sends nothing.
   */
  private sendTimers: Record<string, ReturnType<typeof setTimeout>> = {}
  private scheduleSend(id: string) {
    clearTimeout(this.sendTimers[id])
    this.sendTimers[id] = setTimeout(() => { delete this.sendTimers[id]; this.sendPost(id) }, 0)
  }

  /** Sends an approved Slack post, with the outbox's sent notice. */
  private sendPost(id: string) {
    const rec = this.state.approved[id]
    if (!rec || this.state.sent[id]) return
    this.commit({ sent: { ...this.state.sent, [id]: true } })
    this.notify({ type: 'approval.sent', id, text: rec.doneText })
  }

  /** A post saved approved but not sent (a tab from before approvals stopped holding, another tab's write): it goes now. */
  private sendApproved() {
    for (const id of Object.keys(this.state.approved)) {
      const p = problems.find(x => x.id === id)
      if (p && !p.draft.rev) this.sendPost(id)
    }
  }

  approve(id: string): Promise<ApproveResult> {
    const p = problemOf(id)
    const existing = this.state.approved[id]
    if (existing) return Promise.resolve({ record: existing, doneText: existing.doneText })
    if (isSlackPost(p)) {
      // The outbox's gate and the post's scope (server/outbox): no approval while paused, none for a channel that isn't listed.
      if (this.state.paused !== null) return this.rejected('conflict', 'The agent is paused.', false, { reason: REASON.paused })
      if (!this.slackListed.includes(channelOf(p))) return this.demoActions().then(a => this.rejected('conflict', a.lapseText('channel'), false))
    }
    // Wording is fixed now, so history never rewrites itself later.
    const record = { ...this.stamp(), loggedAt: instantOf(Date.now()), title: p.draft.title, doneText: p.doneText, partial: false }
    // Approving a problem that was set aside brings it back as a normal approval everywhere.
    const setAside = { ...this.state.setAside }; delete setAside[id]
    if (!this.commit({ approved: { ...this.state.approved, [id]: record }, setAside }, true)) return this.rejected('unknown', SAVE_FAILED, false)
    if (!p.draft.rev) this.scheduleSend(id)
    return Promise.resolve({ record, doneText: record.doneText })
  }

  editDraft(id: string, body: string) {
    // The product's Slack post card has no edit: it goes out as the agent wrote it.
    if (isSlackPost(problemOf(id))) return this.rejected('invalid', "A Slack post can't be edited.", true)
    return this.write({ edits: { ...this.state.edits, [id]: body } })
  }

  undoHandled(id: string): Promise<string> {
    const p = problemOf(id)
    const text = p.partial ? 'Undone: the variant is live again' : `Undone: ${p.doneText.toLowerCase()}`
    return this.writeThen({ undone: { ...this.state.undone, [id]: this.stamp() } }, text)
  }
  redoHandled(id: string) { const undone = { ...this.state.undone }; delete undone[id]; return this.write({ undone }) }

  // ----- Pause and resume -----

  pause(): Promise<Instant> {
    const refused = this.refuseMember<Instant>()
    if (refused) return refused
    const { at } = this.stamp()
    const done = this.writeThen({ paused: at }, at)
    // A paused agent ends every running job, cancels what waits (the server's fence + idle/seeded jobs), and sends every
    // approval still in its hold back to waiting. Actions never read have none in a hold.
    if (this.state.paused === at) {
      this.engine?.fence(() => true, 'paused')
      const resets = this.resets
      // The waiting cards hear the pause, with the outbox's words (mock-actions.ts holds them).
      void this.demoActions().then(a => { if (this.resets !== resets) return; a.pause(); this.persistActions() })
      const pending = this.endUnboundJobs(undefined, true)
      if (pending) return pending.then(() => done)
    }
    return done
  }
  resume() { return this.refuseMember<void>() ?? this.write({ paused: null }) }

  // ----- what a member may not do: the matrix's admin rows, refused as the server refuses them -----

  protected isMember = () => this.me()?.role === 'member'
  /**
   * The demo's "View as" Member: the server's access matrix lets only an admin make these writes (rows 4 to 6,
   * 10, 12, 36, 37, 45 and 75), so the mock refuses a member the same way
   * before it changes anything. Null when the person may.
   */
  protected refuseMember<T>(): Promise<T> | null {
    return this.isMember() ? this.rejected('forbidden', ADMIN_ONLY, true) : null
  }
  // The demo's actions, permissions, questions and ceiling are the real
  // agent's cards, Always allowed list, "Questions for you" and "What the agent can do" on sample data (mock-actions.ts), in
  // the Normal scenario; in the other scenarios none (the ceiling aside), as before. They load with the first read of them
  // (their module and sample data), outside Today's first load (check-bundle).
  private demoActionsLoad: Promise<MockActions> | null = null
  protected actionListeners = new Set<(u: { actionId: string; rev: number }) => void>()
  /** What reads again on the approvals notice (`onChanged`), the demo's one live list: an open chat gets the agent's follow-up. */
  protected approvalsListeners = new Set<() => void>()
  /** What reads again when the tools change (`onChanged`): another scenario or Reset demo shows other tools behind an open page. */
  protected toolsListeners = new Set<() => void>()
  /** What reads again when a Library file is deleted or restored (`onChanged`): a routine's run open on its sheet. */
  protected libraryListeners = new Set<() => void>()
  protected liveHandlers = new Set<LiveHandlers>()
  /** The Slack channels listed (mock-notify.ts), by name: a fresh demo lists #ops-alerts. */
  protected slackListed: readonly string[] = ['ops-alerts']
  /** Counts Reset demo, so a Pause queued before one never lapses the fresh demo's cards. */
  protected resets = 0
  protected actionsInstance: MockActions | null = null
  /** Where the demo's cards, permissions and answers are kept across a reload (the saved state's own key keeps the rest). */
  protected persistActions() {
    const a = this.actionsInstance
    if (!a) return
    try { localStorage.setItem(ACTIONS_KEY, JSON.stringify(a.snapshot())) } catch (e) { console.warn('Inhouse demo: could not save the cards.', e) }
  }
  protected demoActions(): Promise<MockActions> {
    return this.demoActionsLoad ??= import('./mock-actions').then(m => { const a = new m.MockActions({
      now: () => demoNow(this.startedAt).getTime(),
      shown: () => this.demo.scenario === 'Normal',
      hasTool: tool => { const t = this.read().tools; return tool !== 'slack' || t.connected.includes('slack') || t.channels.some(c => c.key === 'slack') },
      listedChannels: () => this.slackListed,
      meId: ME_ID,
      meName: () => this.meName(),
      memberId: memberIdOf,
      session: SESSION,
      role: () => (this.demo.viewAs === 'member' ? 'member' : 'admin'),
      paused: () => this.state.paused !== null,
      membersApprove: () => membersApproveTools(this.state.settings[MEMBERS_APPROVE_SETTING]),
      changed: u => { this.actionListeners.forEach(l => l(u)) },
      handedOver: u => { this.handedOver = [{ id: `n-handed-over-${u.actionId}-${u.rev}`, actionId: u.actionId, atMs: u.atMs }, ...this.handedOver]; this.listeners.forEach(l => l()) },
      sentBack: u => { this.sentBack = [{ ...u, id: `n-sent-back-${u.actionId}-${u.rev}` }, ...this.sentBack]; this.listeners.forEach(l => l()) },
      followedUp: () => { this.approvalsListeners.forEach(l => l()) },
      resumed: (chatId, reply) => { void this.loadEngine().then(e => e.serverTurn(chatId, '', 'question', { reply })) },
    })
    // What an earlier visit left (an answered card, a permission made or removed, an answered question) is taken back.
    try { a.restore(JSON.parse(localStorage.getItem(ACTIONS_KEY) ?? 'null')) } catch (e) { console.warn('Inhouse demo: could not read the saved cards.', e) }
    this.actionsInstance = a
    // The questions an earlier visit answered change what the bell says waits.
    this.questionsRev++
    this.listeners.forEach(l => l())
    return a
  })
  }
  // The demo's long jobs live in mock-jobs.ts + sample-data/jobs.json, loaded lazily on
  // first job read or long-task run so none of its sample data sits on Today's first load.
  private demoJobsLoad: Promise<MockJobs> | null = null
  protected jobsInstance: MockJobs | null = null
  protected jobRev = 0
  private jobsResetEpoch = 0
  /** Defers `chatEnded` auto-ending while a cold `endUnboundJobs` constructs MockJobs so `endWhere` notifies once. */
  private deferChatEnded = 0
  protected demoJobs(): Promise<MockJobs> {
    return this.demoJobsLoad ??= import('./mock-jobs').then(m => {
      const j = new m.MockJobs({
        session: SESSION,
        now: () => demoNow(this.startedAt).getTime(),
        shown: () => !isNoData(this.demo.scenario),
        at: sampleTime => sampleAt('a job', sampleTime),
        endedRecords: () => this.endedJobs,
        chatEnded: chatId => this.deferChatEnded === 0 && (this.state.paused !== null || Boolean(this.state.chatDeleted[chatId])),
        onJobEnded: (job, noticeId) => {
          if (!job.outcome || !job.endedAt) return
          this.endedJobs = {
            ...this.endedJobs,
            [job.jobId]: { outcome: job.outcome, endedAt: job.endedAt, cost: job.cost ?? { minor: 0, currency: 'USD' }, ...(noticeId ? { noticeId } : {}) },
          }
          try { localStorage.setItem(STORAGE_KEY, this.saved()) }
          catch (e) { console.warn('Inhouse demo: could not save state.', e); this.notify({ type: 'save.failed', text: SAVE_FAILED }) }
        },
        onChanged: () => { this.jobRev++; this.listeners.forEach(l => l()) },
      })
      this.jobsInstance = j
      return j
    })
  }
  protected endUnboundJobs(chatIds: string[] | undefined, notify: boolean): Promise<void> | null {
    const excluded = this.engine?.activeJobChatIds()
    if (this.jobsInstance) {
      this.jobsInstance.endWhere(chatIds, 'cancelled', { notify, excludeChatIds: excluded })
      return null
    }
    const epoch = this.jobsResetEpoch
    this.deferChatEnded++
    return this.demoJobs().then(j => {
      if (this.jobsResetEpoch !== epoch) return
      j.endWhere(chatIds, 'cancelled', { notify, excludeChatIds: excluded })
    }).finally(() => { this.deferChatEnded-- })
  }
  /**
   * Bumped when a question is asked or answered, a card is answered, resolved or withdrawn, or the saved ones are taken
   * back: the bell's notices for what waits on this person follow what still waits.
   */
  protected questionsRev = 0
  /** The approvals a Pause sent back (mock-actions.ts), newest first: each one's bell notice. In memory, like the cards. */
  protected sentBack: readonly SentBack[] = []
  protected handedOver: readonly HandedOver[] = []
  protected notifyInstance: DemoNotify | null = null
  protected slackInstance: DemoSlack | null = null

  /** A chat changed one of the brand's own skills (mock-script's "Change the ... skill"): dated now. */
  private changeSkill(name: string): void {
    const at = instantOf(demoNow(this.startedAt).getTime())
    const extra = this.state.skillsExtra.find(s => s.n === name)
    if (extra) {
      this.commit({ skillsExtra: this.state.skillsExtra.map(s => (s.n === name ? { ...s, updatedAt: at, used: 'Changed today' } : s)) })
      return
    }
    this.commit({}, false, { ...this.server, skillsChanged: { ...this.server.skillsChanged, [name]: at } })
  }

  /**
   * Who may change or share a brand skill: its maker or an admin (the server's rule, route 87). And who sees it:
   * the team's and their own; an admin every one (a Member never sees another person's private skill).
   */
  /**
   * The skill's maker is still a person on the team (`makerLeft` is the opposite), as the server says it: a sample person
   * (the demo never deletes one; a removed member keeps their name, as in the product) or one invited this session.
   */
  private onTeam = (who: string) => ID_BY_NAME.has(who) || this.members().some(m => m.name === who)
  protected mayChange = (s: SkillDef) => !this.isMember() || skillMaker(s) === this.meName()
  private mayRead = (s: SkillDef) => !s.mine || !this.isMember() || (this.sharing(s) === 'team') || skillMaker(s) === this.meName()
  protected sharing = (s: SkillDef): BrandSkillVisibility => (Object.hasOwn(this.server.skillsSharing, s.n) ? this.server.skillsSharing[s.n]! : s.visibility ?? 'team')

  // ----- the chat engine: the chat reads and runs (mock-chat.ts) -----

  protected loadEngine = async (): Promise<ChatEngine> => {
    if (!this.engine) {
      // The recorded traces and the Library's files come with the engine: a run's end reads its last trace at once
      // (`traceOf` is synchronous), and a delete card reads the file it names.
      const [{ ChatEngine: Engine }] = await Promise.all([import('./mock-chat'), this.loadTraces(), libraryReady])
      this.engine ??= new Engine(this as unknown as Host)
    }
    return this.engine
  }
}
