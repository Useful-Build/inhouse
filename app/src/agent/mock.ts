// Deterministic mock agent. Reads only from sample-data, uses no randomness and
// makes no model calls: same input, same output, same timings. The real client (http/) implements
// the same AgentClient interface.
import { problems } from './data'
import { draftTimes, foundByRoutine, loadSkillBodies } from './data'
import type { MessagePart } from '../../shared/contract/chat'
import type { CreateChatInput, MemberRecord, MemberRole, ResourceKey, AgentClient, AgentErrorCode, ActiveRun, ChatList, ChatPage, ChatSendInput, ChatSummary, LinkState, SlackClient, LiveFrame, RunFrame, SendTurnResult, Instant, BrandSkillVisibility, LiveHandlers, LiveRead, Trace } from './types'
import { CHAT_TITLE_MAX } from './types'
import { readWav } from '../../shared/dictation/wav'
import { DEMO_DICTATION, DEMO_DICTATION_MS } from './demo-dictation'
import { demoNow } from './demo-clock'
import { instantOf } from '../lib/format'
import { INVALID, NOT_FOUND, REASON, SLACK_NOT_SET_UP } from '../../shared/contract/error-codes'
import { BRAND_PRIVATE_SKILLS_MAX, BRAND_TEAM_SKILLS_MAX, MAKER_PRIVATE_SKILLS_FULL_TEXT, PRIVATE_SKILLS_FULL_TEXT, TEAM_SKILLS_FULL_TEXT } from '../../shared/protocol/skill-caps'
import type { InviteInput } from '../../shared/contract/members'
import type { AvailableChannels, NotifyChannelList, PutNotifyChannels } from '../../shared/contract/notify-slack'
import type { DemoNotify } from './mock-notify'
import type { DemoSlack } from './mock-slack'
import { hasDraft, skillMaker } from '../state/derive'
import { DRAFT_TRACE, RUNS_KEPT, RUNS_KEY, chats, slackChats, STORAGE_KEY, SAVE_FAILED, scenesReady } from './mock-data'
import { ADMIN_ONLY, readInvite, isRole, NOTIFY_REFUSED, nextChatRoutineId } from './mock-saved'
import type { RunInfo, ScriptedTurn } from './mock-saved'
import { MockAgentRecords } from './mock-records'
import { demoFile } from './demo-files'
import { stepOf } from '../../shared/step-label'
import type { TraceStep } from '../../shared/contract/trace'
export { dataOverrideActive, memberIdOf, ME_ID } from './mock-data'
export type { Script, ScriptedTurn } from './mock-saved'

export class MockAgent extends MockAgentRecords implements AgentClient {

  // ----- who is signed in, the team, paging and retry -----

  /** The last Admin guard: true when `id` is an active Admin and nobody else is. */
  private isLastAdmin(id: string) {
    const all = this.members().filter(m => m.status === 'active' && m.role === 'admin')
    return all.length === 1 && all[0].id === id
  }
  private memberToWrite(id: string): MemberRecord | Promise<never> {
    const m = this.members().find(x => x.id === id && x.status !== 'removed')
    return m ?? this.rejected(NOT_FOUND, 'No such member.', true)
  }

  inviteMember(input: InviteInput): Promise<void> {
    const refused = this.refuseMember<void>()
    if (refused) return refused
    const parsed = readInvite(input)
    if (!parsed) return this.rejected('invalid', 'Check the name and the email.', true)
    const { name, email, title, role } = parsed
    const norm = email.trim().toLowerCase()
    const same = this.members().filter(m => m.email?.toLowerCase() === norm)
    if (same.some(m => m.status !== 'removed')) return this.rejected('conflict', 'That email is already on the team.', true, { reason: REASON.alreadyMember })
    const back = same[0]
    if (back) {
      // A removed person invited again comes back as an invited member with the new name, title and role.
      const removed = { ...this.server.removed }; delete removed[back.id]
      const rec = `member:${back.id}`
      const invited = this.server.invited.some(m => m.id === back.id)
        ? this.server.invited.map(m => (m.id === back.id ? { ...m, name, title: title ?? null, role, status: 'invited' as const } : m))
        : [...this.server.invited, { ...back, name, title: title ?? null, role, status: 'invited' as const, photo: null }]
      return this.writeRecs([[rec, back.rev]], {}, { removed, invited: invited.filter((m, i, all) => all.findIndex(x => x.id === m.id) === i), roles: { ...this.server.roles, [back.id]: role }, photos: Object.fromEntries(Object.entries(this.server.photos).filter(([k]) => k !== back.id)), revs: { ...this.server.revs, [rec]: back.rev } })
    }
    const id = `m_invited_${this.server.invited.length + 1}`
    const record: MemberRecord = { id, name, email: norm, title: title ?? null, role, status: 'invited', photo: null, rev: 1 }
    return this.write({}, { ...this.server, invited: [...this.server.invited, record] })
  }

  setMemberRole(id: string, role: MemberRole): Promise<void> {
    const refused = this.refuseMember<void>()
    if (refused) return refused
    if (!isRole(role)) return this.rejected('invalid', 'A member is an Admin or a Member.', true)
    const m = this.memberToWrite(id)
    if (m instanceof Promise) return m
    const rec = `member:${id}`
    const stale = this.conflict(rec, m.rev, () => ({ ...m }))
    if (stale) return stale
    if (role === 'member' && this.isLastAdmin(id)) return this.rejected('conflict', "There has to be at least one Admin.", true, { reason: REASON.lastAdmin })
    return this.writeRecs([[rec, 1]], {}, { roles: { ...this.server.roles, [id]: role } })
  }

  removeMember(id: string): Promise<void> {
    const refused = this.refuseMember<void>()
    if (refused) return refused
    const m = this.memberToWrite(id)
    if (m instanceof Promise) return m
    const rec = `member:${id}`
    const stale = this.conflict(rec, m.rev, () => ({ ...m }))
    if (stale) return stale
    if (this.isLastAdmin(id)) return this.rejected('conflict', "There has to be at least one Admin.", true, { reason: REASON.lastAdmin })
    return this.writeRecs([[rec, 1]], {}, { removed: { ...this.server.removed, [id]: true } })
  }

  /** The demo pages nothing: every list comes whole. */
  loadMore(_list: 'audit' | 'members' | 'chats' | 'activity'): Promise<void> { return Promise.resolve() }

  retry(resource: ResourceKey): Promise<void> {
    if (this.failed[resource]) this.failRead(resource, null)
    return Promise.resolve()
  }

  auditExportUrl = (): string | null => null
  /** The demo has no server export: Data and access builds a small invented file instead (settings/content.ts). */
  dataExportUrl = (): string | null => null
  checkDataExport = (): Promise<void> => Promise.resolve()
  refreshMemory = (): Promise<void> => Promise.resolve()
  refresh = (): Promise<void> => Promise.resolve()
  showLibrary = (): (() => void) => () => undefined
  libraryVisit = (): Promise<void> => Promise.resolve()
  /** Every month's usage comes with the sample data. */
  loadUsageMonth = (): Promise<void> => Promise.resolve()
  uploadsFiles = (): boolean => false
  uploadFile = (): Promise<{ fileId: string; name: string }> => this.rejected('unknown', 'Files are not kept in the demo.', false)
  /**
   * The demo keeps no file: an answer's saved file (demo-files.ts) comes from its sample in the demo build, and every
   * other id answers a small sample, named by the chip that asked.
   */
  downloadFile = async (fileId: string, o?: { preview?: boolean }): Promise<{ blob: Blob; name: string | null }> => {
    const saved = demoFile(fileId)
    if (o?.preview === true) {
      // A deck's preview: the sample deck's PDF beside it in the demo build; any other file has none (as route 174's 404).
      if (saved?.preview === undefined) return this.rejected(NOT_FOUND, 'This file has no preview.', false)
      const res = await fetch(saved.preview.path)
      if (!res.ok) return this.rejected('unavailable', `Couldn't read ${saved.name}.`, false)
      return { blob: await res.blob(), name: saved.name.replace(/\.pptx$/i, '.pdf') }
    }
    if (!saved) return { blob: new Blob(['A sample file from the demo.\n'], { type: 'text/plain' }), name: null }
    const res = await fetch(saved.path)
    if (!res.ok) return this.rejected('unavailable', `Couldn't read ${saved.name}.`, false)
    return { blob: await res.blob(), name: saved.name }
  }
  /** The demo has no model for speech: it checks the clip as the product's route does (so a broken encoder or a stray tap fails the same way), then after a short pause answers one sample sentence (src/agent/demo-dictation.ts). */
  dictate = async (wav: Blob, signal?: AbortSignal): Promise<string> => {
    const clip = readWav(new Uint8Array(await wav.arrayBuffer()))
    if (!clip.ok) return this.rejected('invalid', 'That recording could not be used.', false, { reason: clip.reason })
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => resolve(DEMO_DICTATION), DEMO_DICTATION_MS)
      signal?.addEventListener('abort', () => { clearTimeout(t); reject(new DOMException('Aborted', 'AbortError')) }, { once: true })
    })
  }
  signOutUrl = (): string | null => null

  // ---------- The Slack channels listed for notices ----------
  // The demo's list lives in ./mock-notify, loaded on first use, so none of it weighs on Today's first load.
  private notifyLoad: Promise<DemoNotify> | null = null
  /** This demo's own channel list (one per `MockAgent`, never shared), made on first use. */
  private loadNotify = () => (this.notifyLoad ??= import('./mock-notify').then(m => (this.notifyInstance = m.createDemoNotify())))
  /** The list with the alerts channel's standing permission on it, when an admin's mark gave one, and whether the morning summary may still post. */
  private withAlertsPermission = async (list: NotifyChannelList): Promise<NotifyChannelList> => {
    const a = await this.demoActions()
    return { ...list, channels: list.channels.map(c => { const permission = c.alerts ? a.alertsPermission(c.name) : undefined; return { ...c, ...(permission ? { permission } : {}), ...(c.summary ? { summary: { on: a.summaryAllowed(c.name) } } : {}) } }) }
  }
  listNotifyChannels = (): Promise<NotifyChannelList> => this.loadNotify().then(async m => this.withAlertsPermission(await m.list()))
  /** Routes 74 and 75: an Admin picks and saves the list; a Member reads it only (the server's matrix refuses them). */
  private mayEditNotify = () => this.me()?.role !== 'member'
  availableNotifyChannels = (): Promise<AvailableChannels> => this.mayEditNotify()
    ? this.loadNotify().then(m => m.available())
    : this.rejected('forbidden', NOTIFY_REFUSED, false)
  saveNotifyChannels = (input: PutNotifyChannels): Promise<NotifyChannelList> => !this.mayEditNotify() ? this.rejected('forbidden', NOTIFY_REFUSED, false) : this.loadNotify().then(async m => {
    const was = (await m.list()).channels
    const before = was.find(c => c.alerts)?.channelId ?? null
    const summaryBefore = was.find(c => c.summary)?.channelId ?? null
    const list = await m.save(input)
    // Moving the alerts mark gives the brand's standing permission to the channel it lands on (an admin's mark only), and takes it from the one it left.
    const marked = list.channels.find(c => c.alerts)
    if ((marked?.channelId ?? null) !== before) { (await this.demoActions()).markAlerts(marked?.name ?? null); this.persistActions() }
    const summary = list.channels.find(c => c.summary)
    if ((summary?.channelId ?? null) !== summaryBefore) { (await this.demoActions()).markSummary(summary?.name ?? null); this.persistActions() }
    // The demo's Slack cards and permissions follow the list.
    this.slackListed = m.names()
    // A post to a channel that left the list is a finding now, and one in its hold goes back with the outbox's words.
    void this.demoActions().then(a => { a.channelsChanged(); this.persistActions() })
    this.listeners.forEach(l => l())
    return this.withAlertsPermission(list)
  })

  // ---------- Inhouse in Slack ----------
  // Its settings live in ./mock-slack, loaded on first use, so none of it weighs on Today's first load.
  private slackLoad: Promise<DemoSlack> | null = null
  private loadSlack = () => (this.slackLoad ??= import('./mock-slack').then(m => (this.slackInstance = m.createDemoSlack({
    // A brand with no Slack (day one, say) has no Slack app yet either.
    hasSlack: () => this.read().tools.channels.some(c => c.key === 'slack'),
    now: () => this.stamp().at,
    name: () => this.meName(),
  }))))
  /** Refused with no notice, as the product's calls are: the page says it. */
  private forAdmins = <T>(run: (s: DemoSlack) => Promise<T>): Promise<T> =>
    this.isMember() ? this.rejected('forbidden', ADMIN_ONLY, false) : this.loadSlack().then(run)
  readonly slack: SlackClient = {
    read: () => this.loadSlack().then(s => s.read()),
    channels: () => this.forAdmins(s => s.channels()),
    // The tools' notice, as the server's: an open task from Slack says whether Inhouse is still on there.
    save: async input => { const saved = await this.forAdmins(s => s.save(input)); this.toolsListeners.forEach(l => l()); return saved },
    link: () => this.loadSlack().then(s => s.link()),
    unlink: () => this.loadSlack().then(s => s.unlink()),
  }
  disconnect = (): void => undefined
  // The demo has no socket and no server: nothing else changes behind its back, so nothing else is live. The exceptions
  // are the approvals notice (a settled card or an answered question adds the agent's follow-up to its chat, and an open
  // chat reads its thread again on that notice, as in the product) and a check-back's run, announced as the server's
  // `run.started` is, so the open chat follows it.
  private liveHandlers = new Set<LiveHandlers>()
  live = (on: LiveHandlers): (() => void) => {
    this.liveHandlers.add(on)
    return () => { this.liveHandlers.delete(on) }
  }
  announceRun(run: { runId: string; chatId: string }): void { this.liveHandlers.forEach(on => on.runStarted(run)) }
  catchUp = (): void => undefined
  onApprovalsChanged = (): (() => void) => () => undefined
  onChanged = (lists: readonly LiveRead[], l: () => void): (() => void) => {
    const hears = [...(lists.includes('approvals') ? [this.approvalsListeners] : []), ...(lists.includes('tools') ? [this.toolsListeners] : [])]
    hears.forEach(set => set.add(l))
    return () => { hears.forEach(set => set.delete(l)) }
  }

  // ----- skills -----

  /** One of the brand's own (made in a chat this session, or the sample's) is deleted; ours never are. */
  deleteSkill(name: string): Promise<void> {
    const extra = this.state.skillsExtra.find(s => s.n === name)
    if (extra) return this.write({ skillsExtra: this.state.skillsExtra.filter(s => s.n !== name) })
    const sample = this.read().skills.find(s => s.n === name)
    // Already gone (another tab deleted it): a conflict with what this page showed.
    if (!sample) return this.rejected('conflict', 'That skill is already gone.', true)
    if (!sample.mine) return this.rejected('forbidden', "Only your team's own skills can be deleted.", true)
    return this.write({}, { ...this.server, skillsDeleted: { ...this.server.skillsDeleted, [name]: true } })
  }

  /** One of the brand's own skills is shared with the team or taken back. The sample's are kept by name in the server; a chat's own sit in the state. */
  setSkillSharing(name: string, visibility: BrandSkillVisibility, _reviewed?: { id: string; rev: number }): Promise<void> {
    const extra = this.state.skillsExtra.find(s => s.n === name)
    const sample = extra ? undefined : this.read().skills.find(s => s.n === name)
    const skill = extra ?? sample
    if (!skill) return this.rejected('conflict', 'That skill is already gone.', true)
    if (!skill.mine || !this.mayChange(skill)) return this.rejected('forbidden', "Only a skill's maker or an admin can change who uses it.", true)
    // The product's caps, in its words: 25 shared by the team, 10 private for each person.
    if (this.sharing(skill) !== visibility) {
      const all = [...this.state.skillsExtra, ...this.read().skills.filter(s => !this.state.skillsExtra.some(x => x.n === s.n))].filter(s => s.mine)
      if (visibility === 'team' && all.filter(s => this.sharing(s) === 'team').length >= BRAND_TEAM_SKILLS_MAX) return this.rejected('invalid', TEAM_SKILLS_FULL_TEXT, true)
      if (visibility === 'private' && all.filter(s => this.sharing(s) === 'private' && skillMaker(s) === skillMaker(skill)).length >= BRAND_PRIVATE_SKILLS_MAX) return this.rejected('invalid', skillMaker(skill) === this.meName() ? PRIVATE_SKILLS_FULL_TEXT : MAKER_PRIVATE_SKILLS_FULL_TEXT, true)
    }
    if (extra) return this.write({ skillsExtra: this.state.skillsExtra.map(s => (s.n === name ? { ...s, visibility } : s)) })
    return this.write({}, { ...this.server, skillsSharing: { ...this.server.skillsSharing, [name]: visibility } })
  }

  /** Loads every sample skill's instructions at once (their own chunk), the first time any skill's page asks. */
  loadSkill(_name: string): Promise<void> {
    if (this.skillBodies) return Promise.resolve()
    this.skillBodiesLoad ??= loadSkillBodies().then(
      bodies => { this.skillBodies = bodies; this.listeners.forEach(l => l()) },
      (err: unknown) => { this.skillBodiesLoad = null; throw err },
    )
    return this.skillBodiesLoad
  }

  // ----- traces -----

  getTrace(id: string): Promise<Trace | null> { return this.loadTraces().then(() => this.traceOf(id)) }
  /** The trace for `id`, or null before `loadTraces` has finished. */
  traceOf(id: string): Trace | null {
    if (!this.recorded) return null
    const { traces, traceDisconnectedVariant } = this.recorded
    const problem = id.startsWith(DRAFT_TRACE) ? problems.find(p => p.id === id.slice(DRAFT_TRACE.length)) : undefined
    // A finding opens the routine run that found it (the morning check, as the product's does); a draft opens how it was made,
    // and so does another routine's find: that routine's own steps aren't recorded.
    const finding = problem && !foundByRoutine.has(problem.id) && !hasDraft(this.read().problems.find(p => p.id === problem.id) ?? { ...problem, draftedAt: draftTimes[problem.id] })
    const info = this.runInfo.get(id)
    const key = finding ? 'morning' : problem ? 'draft' : info?.trace ?? id
    const found = Object.hasOwn(traces, key) ? traces[key] : undefined
    if (!found) return null
    const base = problem && !finding ? { ...found, title: `Drafted a fix for ${problem.title}` } : found
    let steps = base.steps
    if (key === 'morning' && this.demo.scenario === 'Tool disconnected') {
      const v = traceDisconnectedVariant
      steps = steps.map(s => s.label.startsWith(v.replaceStepStartingWith)
        ? { ...s, kind: 'fail' as const, label: v.with.label, endMs: v.with.endMs, detail: v.with.detail }
        : s)
    }
    // The helpers the turn started, as the server keeps them (runs-read.ts): each on its `Agent` step, then its own steps, within the trace.
    if (info?.helpers !== undefined) {
      const within = (ms: number) => Math.min(Math.max(0, ms), base.durationMs)
      const label = stepOf('Agent').label
      const started = info.helpers.map(({ startMs, helper }): TraceStep => ({
        label, kind: 'tool', startMs: within(startMs), endMs: within(startMs), depth: 1, detail: 'Agent',
        helper: helper.ended === undefined ? helper : { ...helper, ended: { ...helper.ended, ms: within(helper.ended.ms) } },
      }))
      const made = info.helpers.flatMap(({ helper, steps: own = [] }) => own.map(({ ms, tool }): TraceStep => ({
        label: stepOf(tool).label, kind: 'tool', startMs: within(ms), endMs: within(ms), depth: 1, detail: tool, by: helper.id,
      })))
      steps = [...steps, ...started, ...made].sort((a, b) => a.startMs - b.startMs)
    }
    return { ...base, id, steps, ...(info?.title === undefined ? {} : { title: info.title }), ...(info?.outcome === undefined ? {} : { outcome: info.outcome }) }
  }

  /** Remembers what a run replayed and made, keeping the newest RUNS_KEPT. */
  saveRunInfo(runId: string, info: RunInfo) {
    this.runInfo.delete(runId)
    this.runInfo.set(runId, { ...info })
    while (this.runInfo.size > RUNS_KEPT) this.runInfo.delete(this.runInfo.keys().next().value!)
    try { localStorage.setItem(RUNS_KEY, JSON.stringify([...this.runInfo])) }
    catch (e) { console.warn("Inhouse demo: could not save the run's steps; they won't open after a reload.", e) }
  }

  // ----- chat -----

  /** A routine part's card, saved as it appears. With `replaces`, the routine that run made is updated in place (same id). */
  saveRoutine(part: Extract<MessagePart, { type: 'routine' }>, replaces: string | undefined, info: RunInfo): MessagePart {
    const was = replaces ? this.runInfo.get(replaces) : undefined
    const old = was?.routine ?? was?.kept
    const reuse = old !== undefined && this.state.routinesExtra.some(x => x.id === old) ? old : null
    const id = reuse ?? nextChatRoutineId(this.state.routinesExtra)
    const routine = { ...part.routine, id, rev: reuse ? this.rev(`routine:${id}`, 1) + 1 : 1 }
    const routinesDeleted = { ...this.state.routinesDeleted }; delete routinesDeleted[routine.id]
    const routinesPurged = { ...this.state.routinesPurged }; delete routinesPurged[routine.id]
    this.commit({
      routinesExtra: reuse ? this.state.routinesExtra.map(x => (x.id === reuse ? routine : x)) : [...this.state.routinesExtra, routine],
      routinesDeleted, routinesPurged,
    }, false, reuse ? this.bumped([[`routine:${id}`, 1]]) : undefined)
    if (reuse) this.seen[`routine:${id}`] = routine.rev
    info.routine = routine.id
    return { ...part, routine }
  }

  /**
   * The replacing answer made no routine in place of the one the replaced run made: that routine is deleted the way a
   * person deletes one (`routinesDeleted`), so Regenerate's Undo can restore it. A skill is never taken back.
   */
  takeBack(replaced: string, info: RunInfo) {
    const old = this.runInfo.get(replaced)
    if (!old?.routine || info.routine) return
    const rec = `routine:${old.routine}`
    this.commit(this.routineNext([old.routine], { routinesDeleted: { ...this.state.routinesDeleted, [old.routine]: true } }), false, this.bumped([[rec, 1]]))
    this.seen[rec] = this.rev(rec, 1)
  }

  private knownChat(id: string) { return this.created.has(id) || chats.some(c => c.id === id) }

  // ----- chats (the server's side of chat reads, in memory and in the saved state) -----

  /**
   * A chat's id, when it began and when the person last opened it, for the sample chats the scenario shows and the ones the
   * app made (opened as it was made, as route 23 saves it).
   */
  chatUniverse(): { id: string; title: string; at: Instant; openedAt: Instant | null }[] {
    const seed = this.read().chat.chats.filter(c => !this.created.has(c.id)).map(c => ({ id: c.id, title: c.title, at: c.at, openedAt: c.openedAt }))
    const made = [...this.created].flatMap(id => { const i = this.createdInfo.get(id); return i ? [{ id, ...i, openedAt: i.at }] : [] })
    return [...made, ...seed]
  }
  private chatBase(id: string): { id: string; title: string; at: Instant; openedAt: Instant | null } | undefined {
    const c = chats.find(x => x.id === id)
    if (c) return { id, title: c.title, at: c.at, openedAt: c.openedAt }
    const i = this.createdInfo.get(id)
    return this.created.has(id) && i ? { id, ...i, openedAt: i.at } : undefined
  }
  private chatRecord(id: string): Record<string, unknown> | null {
    const base = this.chatBase(id)
    return base ? { ...this.summary(base) } : null
  }
  /** The last time anything happened in the chat: its start, or its newest stored message. */
  private lastAt(id: string, began: Instant): Instant {
    const h = this.history.get(id)
    return h?.length ? h[h.length - 1].at : began
  }
  private summary(c: { id: string; title: string; at: Instant; openedAt: Instant | null }): ChatSummary {
    const custom = this.state.chatTitles[c.id] ?? null
    return {
      id: c.id, title: custom ?? c.title, customTitle: custom, pinned: !!this.state.chatPinned[c.id], deleted: !!this.state.chatDeleted[c.id],
      at: this.lastAt(c.id, c.at), rev: this.rev(`chat:${c.id}`, 1),
      running: [...this.mockRuns.values()].some(r => r.live && r.chatId === c.id),
      openedAt: Object.hasOwn(this.server.chatsOpened, c.id) ? this.server.chatsOpened[c.id] : c.openedAt,
    }
  }
  /** A paging cursor: opaque to the caller, base64url (no padding) of the last key. */
  cursorOf = (key: string) => btoa(key).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  keyOf(cursor: string): string | null {
    try { return atob(cursor.replace(/-/g, '+').replace(/_/g, '/')) } catch { return null }
  }

  createChat(chat: CreateChatInput): Promise<void> {
    const id = chat.id
    if (!id.trim()) return this.rejected(INVALID, "Couldn't start the task.", true)
    // Saying it twice is fine: the chat is the same one (idempotent for its owner).
    if (this.created.has(id)) return Promise.resolve()
    if (chats.some(c => c.id === id)) return Promise.resolve()
    this.created.add(id)
    this.createdInfo.set(id, { title: chat.title.slice(0, 200) || 'New Task', at: instantOf(demoNow(this.startedAt).getTime()) })
    // A write changes the snapshot's identity (the contract), so a React reader of `getSnapshot` sees the new chat. Saved
    // like any write: a refused save takes the chat back, and `commit` already told the person.
    const before = this.state
    this.state = { ...this.state }
    // Saved without `commit`, which tells the listeners in this call: the store makes the chats it restored at load while
    // it is still being created.
    try { localStorage.setItem(STORAGE_KEY, this.saved()) }
    catch (e) {
      console.warn('Inhouse demo: could not save state.', e)
      this.state = before
      this.created.delete(id); this.createdInfo.delete(id)
      this.notify({ type: 'save.failed', text: SAVE_FAILED })
      queueMicrotask(() => this.listeners.forEach(l => l()))
      return this.rejected('unknown', SAVE_FAILED, false)
    }
    // `allChatIds` changed, so `subscribe` listeners are told. On the next microtask, not in this call: the store makes the
    // chats it restored at load while it is still being created, and a listener must not run into it half made.
    queueMicrotask(() => this.listeners.forEach(l => l()))
    return Promise.resolve()
  }
  /** Waits for the engine and lazy demo stores (for tests under fake clocks). */
  preload(): Promise<void> { return Promise.all([this.loadEngine(), this.demoJobs(), this.demoActions(), scenesReady]).then(() => undefined) }
  async listChats(opts: { cursor?: string; limit?: number; deleted?: boolean } = {}): Promise<ChatList> { return (await this.loadEngine()).listChats(opts) }
  /** Where a sample chat from Slack is asked: null while Inhouse is off there. A brand with no Slack has it as one of its own. */
  private async slackPlace(id: string): Promise<string | null | undefined> {
    const state = slackChats.has(id) ? (await (await this.loadSlack()).read()).state : SLACK_NOT_SET_UP
    return state === SLACK_NOT_SET_UP ? undefined : state === 'on' ? 'https://slack.com/app_redirect?channel=C0DEMO0005' : null
  }
  async getChat(id: string, cursor?: string): Promise<ChatPage> {
    const page = await (await this.loadEngine()).getChat(id, cursor)
    const slack = await this.slackPlace(id)
    return { ...page, cards: await this.pageCards(page.messages), ...(slack === undefined ? {} : { slack }) }
  }
  async resetSession(chatId: string): Promise<void> { return (await this.loadEngine()).resetSession(chatId) }
  async send(chatId: string, input: ChatSendInput): Promise<SendTurnResult> {
    const engine = await this.loadEngine()
    if (await this.slackPlace(chatId) !== undefined) return this.rejected('conflict', 'This task is from Slack.', true, { reason: REASON.inSlack })
    // Test hook (`delaySends`): the answer takes this long to get back, as over a network; the server has the message only then.
    if (this.sendDelayMs > 0) await new Promise<void>(resolve => setTimeout(resolve, this.sendDelayMs))
    return engine.send(chatId, input)
  }
  /** Test hook: every send takes `ms` of demo time before the agent has it (default 0, as before). */
  delaySends(ms: number) { this.sendDelayMs = ms }
  // Before the first send nothing runs: a turn can't be found, there are no active runs and nothing to attach to.
  interrupt(turnId: string): Promise<void> { return this.engine ? this.engine.interrupt(turnId) : this.rejected(NOT_FOUND, 'That answer is not here.', true) }
  stop(turnId: string): Promise<void> { return this.engine ? this.engine.stop(turnId) : this.rejected(NOT_FOUND, 'That answer is not here.', true) }
  activeRuns(): Promise<ActiveRun[]> { return this.engine ? this.engine.activeRuns() : Promise.resolve([]) }
  attach(runId: string, onFrame: (f: RunFrame) => void, fromSeq = 0, onRefused?: (code: AgentErrorCode) => void, onLive?: (frames: LiveFrame[]) => void): () => void {
    if (this.engine) return this.engine.attach(runId, onFrame, fromSeq, onRefused, onLive)
    onRefused?.(NOT_FOUND)
    return () => undefined
  }

  /** The next turn of the run this test hook names starts as it says (a spending cap, a busy budget, a damaged session). */
  scriptNextTurn(kind: ScriptedTurn | null) { this.scripted = kind }
  /** Test hook: the connection state the app shows (the mock has no socket). */
  setLink(state: LinkState) { this.linkState = state; this.linkListeners.forEach(l => l(state)) }

  link = (): LinkState => this.linkState
  /** The demo's switch for a lost connection. */
  setOffline(on: boolean) { this.offlineNow = on; this.listeners.forEach(l => l()) }
  offline = (): boolean => this.offlineNow
  onLink = (l: (s: LinkState) => void) => { this.linkListeners.add(l); return () => { this.linkListeners.delete(l) } }

  // ----- managing chats -----

  /** The ids of a delete or restore: 1 to 50, every one the person's own (else nothing changes). */
  private idsRefusal(ids: string[]): Promise<never> | null {
    if (ids.length < 1 || ids.length > 50) return this.rejected(INVALID, 'Pick 1 to 50 tasks.', true, ids.length > 50 ? { reason: REASON.tooMany } : undefined)
    if (ids.some(id => !this.knownChat(id))) return this.rejected(NOT_FOUND, "One of those tasks isn't available.", true)
    return null
  }
  private chatConflict(id: string) { return this.conflict(`chat:${id}`, 1, () => this.chatRecord(id) ?? { id }) }

  renameChat(id: string, title: string | null) {
    if (!this.knownChat(id)) return this.rejected(NOT_FOUND, "That task isn't available. It may have been deleted.", true)
    const stale = this.chatConflict(id)
    if (stale) return stale
    const chatTitles = { ...this.state.chatTitles }
    const t = title?.trim().replace(/\s+/g, ' ').slice(0, CHAT_TITLE_MAX).trimEnd()
    if (t) chatTitles[id] = t; else delete chatTitles[id]
    return this.writeRecs([[`chat:${id}`, 1]], { chatTitles })
  }
  pinChat(id: string, pinned: boolean) {
    if (!this.knownChat(id)) return this.rejected(NOT_FOUND, "That task isn't available. It may have been deleted.", true)
    const stale = this.chatConflict(id)
    if (stale) return stale
    const chatPinned = { ...this.state.chatPinned }
    if (pinned) chatPinned[id] = true; else delete chatPinned[id]
    return this.writeRecs([[`chat:${id}`, 1]], { chatPinned })
  }
  openedChat(id: string) {
    // As route 177: no notice (the person didn't ask for it; the caller says what failed), and the rev doesn't move.
    if (!this.knownChat(id)) return this.rejected(NOT_FOUND, "That task isn't available. It may have been deleted.", false)
    return this.write({}, { ...this.server, chatsOpened: { ...this.server.chatsOpened, [id]: instantOf(demoNow(this.startedAt).getTime()) } })
  }
  deleteChats(ids: string[]) {
    const bad = this.idsRefusal(ids)
    if (bad) return bad
    const chatDeleted = { ...this.state.chatDeleted }
    for (const id of ids) chatDeleted[id] = true
    const done = this.writeRecs(ids.map(id => [`chat:${id}`, 1] as [string, number]), { chatDeleted })
    // Their queued turns are cancelled and their live/seeded jobs ended, once the delete is saved.
    if (this.state.chatDeleted === chatDeleted) {
      this.engine?.fence(run => ids.includes(run.chatId), 'deleted')
      const pending = this.endUnboundJobs(ids, true)
      if (pending) return pending.then(() => done)
    }
    return done
  }
  restoreChats(ids: string[]) {
    const bad = this.idsRefusal(ids)
    if (bad) return bad
    const chatDeleted = { ...this.state.chatDeleted }
    for (const id of ids) delete chatDeleted[id]
    return this.writeRecs(ids.map(id => [`chat:${id}`, 1] as [string, number]), { chatDeleted })
  }
}
