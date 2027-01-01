// HttpAgent, part 1 of 3: the state it holds, the socket and every read. client.ts is the entry: the class is split in layers, each extending the one before.
import { crumb } from '../../breadcrumbs'
import { AgentError } from '../types'
import type { AgentData, AgentNotice, LibraryFile, LiveHandlers, LiveRead, Me, MemberRecord, RefreshList, ResourceKey, ResourceStatus, RoutineDef } from '../types'
import { LIVE_LISTS } from '../../../shared/contract/keys'
import { ChangeListeners, staleAfter } from './live'
import type { ChatSummary } from '../../../shared/contract/chats'
import type { Problem } from '../../../shared/contract/problem'
import type { SetAsideRecord } from '../../../shared/contract/state'
import type { TodayAside } from '../../../shared/contract/today'
import { readChats } from './chats'
import { ACTIVITY_PAGE, firstActivityPage, readActivityPage, splitActivity } from './activity'
import { readNotifications } from './bell'
import { PLACES, readLibrary, reconcileSides } from './library'
import { readTeam } from './team'
import { readToday } from './today'
import { readSkills } from './skills'
import { newerMemory, readMemory, stillForgotten } from './memory'
import { readRoutines } from './routines'
import { listedModels, readModels } from './models'
import { readPause } from './pause'
import { Reach } from './reach'
import { ChatSocket, browserSocket } from './stream/socket'
import type { SocketNotice, SocketParts } from './stream/socket'
import { readTools } from './tools'
import { readUsage } from './usage'
import { MESSAGE, Transport } from './transport'
import type { Contract } from './transport'
import { EMPTY_DATA, NO_FILES, EMPTY_STATE, pausedOf, sameFlags, chatState, sameChatState, initialsOf, ROLE_LABEL, NOTHING_TO_READ, REFRESH_LISTS, CHAT_PAGE, CHAT_MORE_PAGE, CATCH_UP_EVERY_MS, mergeChatPage, replaceById, keepEqualSlices, brandDayMemo, SOCKET_VERSION, PREPARE_SOCKET_VERSION, HttpAgentBase, BRAND_LOGO, byRecent, confirmChat } from './client-shared'
import type { ChatPageParts, Slices, HttpAgentOptions, Loaded, SettingsRead } from './client-shared'
import { HttpAgentBase as HttpAgent } from './client-shared'

/**
 * The list this client holds for a stale one, read again by the client itself. The rest (Approvals' cards, the permissions
 * and limits, the Slack channels, the audit log) are held by the pages that show them, which listen (`onChanged`). A
 * person's own settings come with `meta`'s read.
 */
const HELD_AS: Partial<Record<LiveRead, RefreshList>> = {
  meta: 'meta', personal: 'meta', members: 'members', memory: 'memory', tools: 'tools', routines: 'routines', skills: 'skills', library: 'library',
  problems: 'problems', activity: 'activity', notifications: 'notifications', chat: 'chat', usage: 'usage',
}

export class HttpAgentReads extends HttpAgentBase {
  private noticeListeners = new Set<(n: AgentNotice) => void>()
  private listeners = new Set<() => void>()
  protected readonly http: Transport
  protected readonly now: () => number
  protected s: Slices = {
    me: null, members: [], audit: [], auditNext: null, memory: EMPTY_DATA.memory, chats: [], chatsNext: null, served: null, modelList: [],
    usage: null, usageMonths: [], tools: null, pause: { paused: false, at: null, by: null }, activity: [], activityNext: null, notifications: [], files: NO_FILES, gone: {}, routines: [], routinesGone: [], skills: [], problems: [], aside: {}, todaySummary: null, todayScene: EMPTY_DATA.todayScene, todayCheck: EMPTY_DATA.todayCheck, todayFixes: EMPTY_DATA.todayFixes, asideStash: {}, revs: {}, logoUrl: null, state: EMPTY_STATE, res: EMPTY_DATA.resources,
  }
  protected readonly socket: ChatSocket
  /** Whether the server can be reached (reach.ts). */
  private readonly reach = new Reach({ probe: () => this.http.call({ method: 'GET', path: '/api/me', schema: 'me' }), onChange: () => this.listeners.forEach(l => l()), onReturn: () => this.catchUpNow() })
  protected readonly origin: string
  /** The schemas, once the chunk has loaded (it starts loading with the client). */
  protected k: Contract | null = null
  private dataCache = new WeakMap<Slices, { data: AgentData; split: string }>()
  private lastBuilt: { s: Slices; data: AgentData; split: string } | null = null
  private readonly brandDay = brandDayMemo()
  private loading: Promise<void> | null = null
  /** Lists a notice named while their first read (or Retry) was out, which may have left before the change: read again once it lands (`commit`). */
  private afterFirst = new Set<RefreshList>()
  /** The retries under way, by resource. */
  private readonly retrying = new Map<ResourceKey, Promise<void>>()
  /** The Library's page is on screen (`showLibrary`). */
  protected libraryShown = false
  /** The next page on its way, by list. */
  private paging = new Map<'audit' | 'members' | 'chats' | 'activity', Promise<void>>()
  /**
   * The last value the server confirmed for a record: what a refused write goes back to. `setting:<key>`, `member:<id>`
   * and `photo:<id>` for the signed-in person's photo (it is on `me` and on their row, and the client may hold no
   * row for them), and `BRAND_LOGO`. Filled only from what the server answered (`takeMe`, `confirmMember`, a write's answer or refusal), never
   * from what the screen shows.
   */
  protected confirmed = new Map<string, unknown>()
  /** Writes in flight per record, and the end of the chain each record's next write waits for. */
  protected lanes = new Map<string, Promise<void>>()
  protected depth = new Map<string, number>()

  constructor(o: HttpAgentOptions = {}) {
    super()
    // Only an app that asked for live updates watches: nothing else shows the line or reads again.
    this.http = new Transport({ ...o, onReach: ok => { if (!this.liveOn) return; if (ok) this.reach.answered(); else this.reach.failed() } })
    this.now = o.now ?? (() => Date.now())
    this.origin = o.origin ?? ''
    this.socket = new ChatSocket({
      open: o.openSocket ?? (() => browserSocket(this.origin, SOCKET_VERSION)),
      parts: async (): Promise<SocketParts> => {
        const { SOCKET } = await this.http.contract()
        return {
          accepts: SOCKET.accepts,
          parseEvent: raw => { const r = SOCKET.event.safeParse(raw); return r.success ? r.data : null },
          logSkip: seq => console.warn(`Inhouse: skipped an event it could not read (seq ${seq}).`),
          parseControl: raw => {
            const r = SOCKET.message.safeParse(raw)
            return r.success && (r.data.type === 'attached' || r.data.type === 'refused') ? r.data : null
          },
          parseNotice: raw => {
            const r = SOCKET.message.safeParse(raw)
            return r.success && (r.data.type === 'changed' || r.data.type === 'run.started') ? r.data : null
          },
          parseLive: raw => {
            const r = SOCKET.message.safeParse(raw)
            return r.success && r.data.type === 'live' ? r.data : null
          },
        }
      },
      prepares: SOCKET_VERSION >= PREPARE_SOCKET_VERSION,
      onReauth: () => this.reauth(),
      onNotice: n => this.liveNotice(n),
      ...this.reach.socket,
      onTrouble: (what, e) => this.liveOn?.trouble(what, e),
      ...(o.after ? { after: o.after } : {}),
    })
    // A chunk that fails to load is reported where a write needs it, not here.
    this.http.contract().then(k => { this.k = k }, () => undefined)
  }

  // ---------- state ----------

  /** Replaces the slices and tells the listeners. */
  protected commit(next: Slices) {
    // A read that brings back the same data holds the slices already here, so `read()` and the derived values keep their identities.
    next = keepEqualSlices(this.s, next)
    // What follows from the chats, the pause and the settings is worked out here, so every change to them (a read, a write, a
    // refusal taking one back) keeps it in step.
    // Each derived part is put in only when it differs from what `next.state` already holds: a rollback that hands back the
    // slices it found (write's `commit(before)`) must hand back that very snapshot (useSyncExternalStore reads identity).
    if (next.tools !== this.s.tools) {
      const toolPaused = pausedOf(next.tools)
      if (!sameFlags(toolPaused, next.state.toolPaused)) next = { ...next, state: { ...next.state, toolPaused } }
    }
    if (next.chats !== this.s.chats || next.pause !== this.s.pause) {
      const derived = chatState(next)
      if (!sameChatState(derived, next.state)) next = { ...next, state: derived }
    }
    if (next.served !== this.s.served || next.state.settings !== this.s.state.settings) {
      const modelList = listedModels(next.served, next.state.settings)
      if (modelList.length !== next.modelList.length || modelList.some((m, i) => m !== next.modelList[i])) next = { ...next, modelList }
    }
    this.s = next
    this.listeners.forEach(l => l())
    for (const list of this.afterFirst) if (next.res[list].status !== 'loading') { this.afterFirst.delete(list); if (next.res[list].status === 'ready') void this.refreshList(list, true) }
  }
  protected patch(p: Partial<Slices>) { this.commit({ ...this.s, ...p }) }

  getSnapshot = () => this.s.state
  read = (): AgentData => {
    // Activity's Today/Earlier split also depends on the brand's zone and its day now, which no slice carries.
    const now = this.now()
    const { split } = this.brandDay(this.s.state.settings['g:tz'], now)
    const hit = this.dataCache.get(this.s)
    if (hit?.split === split) return hit.data
    // A change to what read() doesn't carry (a setting, a switch) leaves its object alone, so nothing re-renders for it.
    const last = this.lastBuilt
    // The brand's name is the one setting `build()` reads for `meta` (`b:name`), so a change to it rebuilds.
    const same = last && last.split === split && last.s.state.settings['b:name'] === this.s.state.settings['b:name'] && (['me', 'members', 'audit', 'auditNext', 'memory', 'chats', 'chatsNext', 'modelList', 'served', 'usage', 'usageMonths', 'activity', 'activityNext', 'routines', 'routinesGone', 'skills', 'problems', 'todaySummary', 'todayScene', 'todayCheck', 'todayFixes', 'tools', 'logoUrl', 'imagesReady', 'imageRefusal', 'imagesToday', 'res'] as const).every(k => last.s[k] === this.s[k])
    const data = same ? last.data : this.build(now)
    this.dataCache.set(this.s, { data, split })
    this.lastBuilt = { s: this.s, data, split }
    return data
  }
  private build(now: number): AgentData {
    const { me, members } = this.s
    const person = me ? { id: me.memberId, name: me.name, initials: initialsOf(me.name), email: me.email ?? '', title: members.find(m => m.id === me.memberId)?.title ?? '', role: ROLE_LABEL[me.role] } : EMPTY_DATA.meta.currentUser
    return {
      ...EMPTY_DATA,
      status: this.s.res.meta.status === 'ready' ? 'ready' : 'loading',
      // The brand's name is its `b:name` setting (an Admin edits it on the General page); unset reads as empty.
      meta: { ...EMPTY_DATA.meta, brand: { ...EMPTY_DATA.meta.brand, name: this.s.state.settings['b:name'] ?? '', logoUrl: this.s.logoUrl, staff: members.filter(m => m.status === 'active').length }, currentUser: person },
      people: { ...EMPTY_DATA.people, members },
      auditLog: this.s.audit,
      memory: this.s.memory,
      routines: this.s.routines,
      deletedRoutines: this.s.routinesGone,
      skills: this.s.skills,
      problems: this.s.problems,
      todaySummary: this.s.todaySummary,
      todayScene: this.s.todayScene, todayCheck: this.s.todayCheck, todayFixes: this.s.todayFixes,
      activity: splitActivity(this.s.activity, now, this.brandDay(this.s.state.settings['g:tz'], now).zone),
      ...(this.s.usage ? { usage: this.s.usage, usageMonths: this.s.usageMonths } : {}),
      models: this.s.modelList, imagesReady: this.s.imagesReady, imageRefusal: this.s.imageRefusal, imagesToday: this.s.imagesToday,
      tools: this.s.tools ?? EMPTY_DATA.tools,
      defaultModel: this.s.served?.default ?? '',
      chat: { chats: this.s.chats.map(c => ({ id: c.id, title: c.title, at: c.at, openedAt: c.openedAt, turns: [] })),  },
      library: { places: PLACES },
      more: { audit: this.s.auditNext !== null, members: false, chats: this.s.chatsNext !== null, activity: this.s.activityNext !== null },
      resources: this.s.res,
    }
  }
  me = (): Me | null => this.s.me
  /** Reads start with the first listener (the app's first render), and again never. */
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    void this.whenLoaded()
    return () => { this.listeners.delete(listener) }
  }
  onNotice = (l: (n: AgentNotice) => void) => { this.noticeListeners.add(l); return () => { this.noticeListeners.delete(l) } }
  allChatIds = () => this.s.chats.map(c => c.id)

  protected notify(n: AgentNotice) { this.noticeListeners.forEach(l => l(n)) }

  // ---------- reads ----------

  /** Starts the first reads (once) and resolves when every one has finished, whatever its result. */
  whenLoaded(): Promise<void> {
    return (this.loading ??= this.loadFirst())
  }

  /**
   * Failures of the first list reads, kept back until `meta` says whether this person is in (null once it does, and
   * outside a first load). A person who is signed out or off the team is refused every read alike; `meta` tells that, and
   * the lists' own refusals are not shown.
   */
  private heldFailures: Array<[ResourceKey, unknown]> | null = null

  /**
   * `me`, the settings and every list (but the Library, `showLibrary`) start together, so the first screen waits for one round trip, not three: the app
   * shows when `meta` is in and each list shows when its own read is, not when the last one is. When `meta` fails,
   * that is the one state shown (signed out, not on the team, or the load error), and the other reads' failures are dropped.
   */
  private async loadFirst() {
    const held: Array<[ResourceKey, unknown]> = []
    this.heldFailures = held
    // `me` leaves first: it is the read the first screen waits on.
    const meta = this.loadMeta()
    const lists = this.loadLists()
    // Never waited for: the Library can be many pages, and the runs to follow wait for the first reads.
    if (this.libraryShown) void this.retry('library')
    const signedIn = await meta
    if (this.heldFailures === held) this.heldFailures = null
    if (signedIn) for (const [k, e] of held) this.failStatus(k, e)
    await lists
  }

  private loadLists() {
    return Promise.all([this.loadMembers(), this.loadAudit(), this.loadMemory(), this.loadChats(), this.loadModels(), this.loadUsage(), this.loadPause(), this.loadActivity(), this.loadNotifications(), this.loadRoutines(), this.loadSkills(), this.loadProblems(), this.loadTools()])
  }

  private setStatus(k: ResourceKey, status: ResourceStatus) { this.patch({ res: { ...this.s.res, [k]: status } }) }
  protected failStatus(k: ResourceKey, e: unknown) {
    if (this.heldFailures && k !== 'meta') { this.heldFailures.push([k, e]); return }
    const err = e instanceof AgentError ? e : new AgentError('unknown', MESSAGE.unknown)
    const status: ResourceStatus = { status: 'error', error: err.code, ...(err.reason ? { reason: err.reason } : {}) }
    this.patch({ res: { ...this.s.res, [k]: status, ...(HttpAgent.gone(err) ? { meta: status } : {}) } })
  }

  /** `me` and the settings of every scope this person can read, read together (the settings UI fails closed until `me` is in). Fails `meta` on any error. */
  private async loadMeta(): Promise<boolean> {
    try {
      const read = await this.readMeta()
      // The resources this client has nothing for yet are ready and empty, as `meta` is.
      this.patch({ ...this.takeSettings(read), res: { ...this.s.res, ...NOTHING_TO_READ, meta: { status: 'ready' } } })
      if (this.liveOn) this.socket.keep(true)
      // A first load (or a reload) reads every list: it counts as caught up, so the focus a new page gets reads nothing more.
      this.caughtUpAt = this.now()
      return true
    } catch (e) {
      // Signed out (401) or not on the team (a 403 with reason not invited or removed): `meta` says so, and nothing else is shown.
      this.failStatus('meta', e)
      return false
    }
  }

  /**
   * Route 2 and the settings of every scope this person can read. A setting with a write still on its way keeps what is
   * on screen (its own answer settles it), so a read that crossed it never shows the old value for a moment.
   */
  private async readMeta(): Promise<SettingsRead> {
    const scopes = ['personal', 'brand', 'technical']
    const [meRead, listsRead] = await Promise.allSettled([
      this.http.call({ method: 'GET', path: '/api/me', schema: 'me' }),
      Promise.all(scopes.map(scope => this.http.call({ method: 'GET', path: `/api/settings/${scope}`, schema: 'settings' }))),
    ])
    // `me`'s refusal is the one reported when both fail: it says signed out or not on the team.
    if (meRead.status === 'rejected') throw meRead.reason
    this.takeMe(meRead.value)
    if (listsRead.status === 'rejected') throw listsRead.reason
    const [lists, brand] = [listsRead.value, listsRead.value[scopes.indexOf('brand')]!]
    const read: SettingsRead = { settings: {}, toggles: {}, revs: {}, said: new Map([[BRAND_LOGO, brand.logoUrl ?? null]]), logoUrl: brand.logoUrl ?? null, imagesReady: brand.imagesReady, imageRefusal: brand.imageRefusal, imagesToday: brand.imagesToday }
    const { settings, toggles, revs, said } = read
    const held = this.s.state
    for (const { items } of lists) for (const r of items) {
      if (this.depthOf(`setting:${r.key}`) > 0) {
        if (r.key in held.settings) settings[r.key] = held.settings[r.key]!
        if (r.key in held.toggles) toggles[r.key] = held.toggles[r.key]!
        if (r.key in this.s.revs) revs[r.key] = this.s.revs[r.key]!
        continue
      }
      revs[r.key] = r.rev
      said.set(`setting:${r.key}`, r.value)
      if (typeof r.value === 'string') settings[r.key] = r.value
      else if (typeof r.value === 'boolean') toggles[r.key] = r.value
    }
    return read
  }
  /** Takes a settings read: what to show, and what a refused change goes back to. A routine's switch (`r:<id>`) comes from route 52, not the settings, and stays as it is now. */
  private takeSettings({ settings, toggles, revs, said, logoUrl, imagesReady, imageRefusal, imagesToday }: SettingsRead): Pick<Slices, 'revs' | 'state' | 'logoUrl' | 'imagesReady' | 'imageRefusal' | 'imagesToday'> {
    said.forEach((value, key) => this.confirmed.set(key, value))
    const routines = Object.entries(this.s.state.toggles).filter(([key]) => key.startsWith('r:'))
    return { revs, logoUrl, imagesReady, imageRefusal, imagesToday, state: { ...this.s.state, settings, toggles: { ...toggles, ...Object.fromEntries(routines) } } }
  }
  /** `meta` again (a live notice, a catch-up): who is signed in, the settings and the pause. A failure leaves what is shown. */
  private async refreshMeta() {
    try {
      const read = await this.fresh('meta', () => this.readMeta())
      if (read !== null) this.patch(this.takeSettings(read))
    } catch (e) { this.afterRefreshFailed(e, 'the settings') }
    await this.loadPause()
  }

  private async loadMembers(refresh = false) {
    try {
      const team = await readTeam(this.http)
      this.commit(team.reduce((st, m) => this.takeMember(st, m), this.s))
      this.setStatus('members', { status: 'ready' })
    } catch (e) { if (refresh) return this.afterRefreshFailed(e, 'the team'); this.failStatus('members', e) }
  }

  private async loadAudit(refresh = false) {
    try {
      const page = await this.http.call({ method: 'GET', path: '/api/audit', schema: 'audit' })
      this.patch({ audit: page.items, auditNext: page.nextCursor, res: { ...this.s.res, audit: { status: 'ready' } } })
    } catch (e) { if (refresh) return this.afterRefreshFailed(e, 'the audit log'); this.failStatus('audit', e) }
  }

  private refreshing: Promise<void> | null = null
  /** The Memory page opened: reads memory again (the boot read doesn't hold what the agent saved since). */
  refreshMemory = (): Promise<void> => (this.refreshing ??= this.loadMemory().finally(() => { this.refreshing = null }))

  private refreshingList = new Map<RefreshList, Promise<void>>()
  /** Lists asked again (a run ended) while their read was on its way: that read may have left before the change. */
  private refreshAgain = new Set<RefreshList>()
  /**
   * A list page opened (or the bell's list, on any page): reads that list again, without the page showing as loading. The
   * agent's work since the first read (a file a chat saved, the cards a Run now found) isn't in it. Nothing before the
   * first read is in (or while it failed: Retry is the way back); a failure leaves what is shown. One read at a time: an
   * open while one runs joins it.
   */
  refresh = (list: RefreshList): Promise<void> => this.refreshList(list, false)
  /** `again`: something changed after a running read left (a run ended), so one more read follows it. */
  protected refreshList(list: RefreshList, again: boolean): Promise<void> {
    const { status } = this.s.res[list]
    // Before the page first opens, the Library is `loading` with no read out: that open reads what changed.
    if (status === 'loading' && again && (list !== 'library' || this.retrying.has(list))) this.afterFirst.add(list)
    if (status !== 'ready') return Promise.resolve()
    const running = this.refreshingList.get(list)
    if (running) { if (again) this.refreshAgain.add(list); return running }
    if (again && !this.isShown(list)) return Promise.resolve()
    const p = (async () => {
      do { this.refreshAgain.delete(list); await this.loadList(list) } while (this.refreshAgain.has(list) && this.isShown(list))
    })().finally(() => { this.refreshingList.delete(list) })
    this.refreshingList.set(list, p)
    return p
  }
  /** A change to a list nobody sees isn't read: only the Library has a page that says when it shows. */
  private isShown(list: RefreshList): boolean { return list !== 'library' || this.libraryShown }
  private loadList(list: RefreshList): Promise<void> {
    crumb('refetch', { id: list })
    return {
      library: () => this.loadLibrary(true), problems: () => this.loadProblems(true), activity: () => this.loadActivity(true), notifications: () => this.loadNotifications(true),
      skills: () => this.loadSkills(true, true), routines: () => this.loadRoutines(true), memory: () => this.loadMemory(true), tools: () => this.loadTools(true),
      chat: () => this.loadChats(true), members: () => this.refreshMembers(), meta: () => this.refreshMeta(),
      usage: () => this.loadUsage(true), audit: () => this.refreshAudit(),
    }[list]()
  }

  // ---------- live updates ----------

  /** What the app does with the live notices, while `live` holds the socket open. */
  private liveOn: LiveHandlers | null = null
  /** The pages that keep their own copy of a list (live.ts). */
  private changes = new ChangeListeners()
  /** When every list was last read again (`catchUp`'s 30 seconds count from it). */
  private caughtUpAt = -Infinity

  live = (on: LiveHandlers): (() => void) => {
    this.liveOn = on
    // Signed in already: open now. Otherwise the first `meta` read that succeeds opens it (loadMeta).
    if (this.s.res.meta.status === 'ready') this.socket.keep(true)
    const unwatch = this.reach.watchBrowser()
    return () => {
      unwatch()
      if (this.liveOn !== on) return
      this.liveOn = null
      this.socket.keep(false)
    }
  }
  offline = (): boolean => this.reach.offline
  onChanged = (lists: readonly LiveRead[], l: (chats?: readonly string[]) => void): (() => void) => this.changes.on(lists, l)
  onApprovalsChanged = (l: () => void): (() => void) => this.changes.on(['approvals'], l)
  catchUp = (): void => {
    if (this.now() - this.caughtUpAt < CATCH_UP_EVERY_MS) return
    this.catchUpNow()
  }
  /** Every list again, then the active runs (`caughtUp`): after a reconnect, whatever the 30 seconds say. */
  protected catchUpNow() {
    if (this.s.res.meta.status !== 'ready') return
    this.caughtUpAt = this.now()
    this.stale(LIVE_LISTS)
    this.liveOn?.caughtUp()
  }
  /** A notice: its lists read again, or a run to follow. */
  private liveNotice(n: SocketNotice) {
    if (n.type === 'run.started') { crumb('run.started', { id: n.runId }); this.liveOn?.runStarted({ runId: n.runId, chatId: n.chatId }); return }
    this.stale(n.lists, n.chats); if (n.files) this.liveOn?.filesMarked(n.files)
  }
  /**
   * The named lists are stale (live.ts): the ones held here are read again (one read at a time per list: a notice while
   * one is out asks one more after it), and the pages that keep their own copy are told once.
   */
  private stale(names: readonly string[], chats?: readonly string[]) {
    const lists = staleAfter(names)
    for (const list of new Set(lists.flatMap(l => HELD_AS[l] ?? []))) void this.refreshList(list, true)
    this.changes.tell(lists, chats)
  }
  /**
   * After a run: the bell always, any other list only when the run's events touched it (`touchedBy`; the rest are read
   * when their page opens). The spending comes with the `usage` notice every run's end sends, so it's read once.
   */
  protected afterRun(touched: ReadonlySet<RefreshList>) {
    for (const list of REFRESH_LISTS) if (list === 'notifications' || touched.has(list)) void this.refreshList(list, true)
  }

  /**
   * Route 43. A 403 that isn't "left the team" is nothing to show, not an error.
   */
  private async loadMemory(refresh = false) {
    try {
      const read = await this.fresh('memory', () => readMemory(this.http)); if (read === null) return
      const memory = newerMemory(this.s.memory, read)
      const forgot = stillForgotten(this.s.state.forgot, memory, key => this.depthOf(`memory:${key}`) > 0)
      this.patch({ memory, state: forgot === this.s.state.forgot ? this.s.state : { ...this.s.state, forgot }, res: { ...this.s.res, memory: { status: 'ready' } } })
    } catch (e) {
      if (refresh) return this.afterRefreshFailed(e, 'the memory')
      if (e instanceof AgentError && e.code === 'forbidden' && !HttpAgent.gone(e)) return this.setStatus('memory', { status: 'ready' })
      this.failStatus('memory', e)
    }
  }

  /** Route 22, the first page, with the pinned chats older than it. */
  private async loadChats(refresh = false) {
    try {
      // What the server had confirmed of each held chat when this read began: only those can this read judge gone.
      let before = new Map<string, unknown>()
      const page = await this.fresh('chat', async () => {
        before = new Map(this.s.chats.map(c => [c.id, this.confirmed.get(`chat:${c.id}`)]))
        const read = await readChats(this.http, { limit: CHAT_PAGE })
        // A write that crossed it means its list isn't used, but the server did have these chats (their rev never goes back).
        for (const c of read.items) confirmChat(this.confirmed, c)
        return read
      }, false)
      if (page === null) return
      // A refresh keeps the paging where it is: the pages already read stay merged in.
      this.patch({ chats: this.mergeChats(page.items, { gone: { before, complete: page.nextCursor === null }, pinned: page.pinned }), ...(refresh ? {} : { chatsNext: page.nextCursor }), res: { ...this.s.res, chat: { status: 'ready' } } })
    } catch (e) {
      if (refresh) return this.afterRefreshFailed(e, 'the chats')
      if (e instanceof AgentError && e.code === 'forbidden' && !HttpAgent.gone(e)) return this.setStatus('chat', { status: 'ready' })
      this.failStatus('chat', e)
    }
  }
  /** Chats as the server sent them, merged into what is held (`mergeChatPage`). One with a write on its way stays as shown: the write's own answer settles it. */
  protected mergeChats(items: ChatSummary[], o: ChatPageParts = {}): ChatSummary[] {
    const busy = this.s.chats.filter(c => this.writesTo(c.id) > 0)
    return [...mergeChatPage(this.s.chats, this.confirmed, items, o).filter(c => !busy.some(b => b.id === c.id)), ...busy].sort(byRecent)
  }

  /** Route 59, the first page. */
  private async loadActivity(refresh = false) {
    try {
      const page = await readActivityPage(this.http, { limit: ACTIVITY_PAGE })
      this.patch({ ...firstActivityPage(this.s.activity, page, refresh), res: { ...this.s.res, activity: { status: 'ready' } } })
    } catch (e) {
      if (refresh) return this.afterRefreshFailed(e, 'Activity')
      if (e instanceof AgentError && e.code === 'forbidden' && !HttpAgent.gone(e)) return this.setStatus('activity', { status: 'ready' })
      this.failStatus('activity', e)
    }
  }

  /**
   * Route 62, every page of the live files or of the deleted ones (null: none was). A read a Library write overtook (it
   * finished, or is still on its way, after the read began) may predate it: its answer would undo what the write did. Read
   * again once the writes are done, a few times at most.
   */
  protected async readLibrarySide(deleted: boolean): Promise<LibraryFile[] | null> {
    for (let tries = 0; tries < 3; tries++) {
      await this.lanes.get('library')
      let finished = this.libraryWritesDone
      const read = await this.inTurn(deleted ? 'library, deleted' : 'library', () => { finished = this.libraryWritesDone; return readLibrary(this.http, deleted) })
      if (this.libraryWritesDone === finished && this.libraryInFlight.size === 0) return read
    }
    return null
  }

  /** Route 62, every page. */
  protected async loadLibrary(refresh = false) {
    try {
      const files = await this.readLibrarySide(false)
      if (files === null) {
        // Writes overlapped every try: what was read before stays; with nothing read yet, the page offers Retry.
        if (this.s.res.library.status !== 'ready') this.failStatus('library', new AgentError('unavailable', MESSAGE.unavailable))
        return
      }
      // A file this client holds as deleted at a newer revision than the server lists it live was deleted after this read
      // began its page; one at the same or an older revision was restored elsewhere and isn't ours to undo now.
      this.patch({ ...reconcileSides(files, this.s.gone), res: { ...this.s.res, library: { status: 'ready' } } })
    } catch (e) {
      if (refresh) return this.afterRefreshFailed(e, 'the Library')
      if (e instanceof AgentError && e.code === 'forbidden' && !HttpAgent.gone(e)) return this.setStatus('library', { status: 'ready' })
      this.failStatus('library', e)
    }
  }

  /** Route 52. */
  protected async loadRoutines(refresh = false) {
    try {
      const list = await this.fresh('routines', () => readRoutines(this.http), false)
      if (list === null) return
      this.commit(this.withRoutines(this.s, list.routines, list.deleted, list.enabled, list.purged))
      this.setStatus('routines', { status: 'ready' })
    } catch (e) {
      if (refresh) return this.afterRefreshFailed(e, 'Routines')
      if (e instanceof AgentError && e.code === 'forbidden' && !HttpAgent.gone(e)) return this.setStatus('routines', { status: 'ready' })
      this.failStatus('routines', e)
    }
  }

  /**
   * Route 79: the skills the agent has, ours then the brand's own (technical: everyone reads it; route 84's full text is
   * brand data). A skill's instructions already read stay while the list still names the same version. `quiet` (a
   * refresh): a failure leaves what is shown.
   */
  protected async loadSkills(_asked = false, quiet = false) {
    try {
      const list = await readSkills(this.http)
      // A write on its way decides what shows, and its refusal would put back what this list says is gone: read again after it.
      if (this.listWrites.skills.queued.size > 0) this.listWrites.skills.dirty = true
      const before = new Map(this.s.skills.map(s => [s.n, s]))
      const skills = list.map(s => {
        const old = before.get(s.n)
        return HttpAgent.keepsBody(old, s) ? { ...s, body: old!.body, references: old!.references, tools: old!.tools, updatedAt: old!.updatedAt } : s
      })
      this.patch({ skills })
      this.setStatus('skills', { status: 'ready' })
    } catch (e) {
      if (quiet) return console.warn('Inhouse: could not read the skills again.', e instanceof Error ? e.message : e)
      if (e instanceof AgentError && e.code === 'forbidden' && !HttpAgent.gone(e)) return this.setStatus('skills', { status: 'ready' })
      this.failStatus('skills', e)
    }
  }

  /**
   * Route 57.
   * The cards come as the server lists them (set aside ones left out); `state.setAside` holds the records of the hidden ones.
   */
  protected async loadProblems(refresh = false) {
    try {
      // A read a card's write overlapped may predate it (the card back, its Undo lost): read again once the writes are done.
      const today = await this.fresh('problems', () => readToday(this.http))
      if (today === null) return
      const { handled, previous, progress, receipt, skippedTool, skippedTools, offTools, leftOut, durationMs, stoppedMeta, picks, check, newAt, escalatedIds = [], fixes: open = {}, fixed: closed = [], can = {} } = today
      const todayScene = { handled, previous, progress, receipt, skippedTool, skippedTools, offTools, leftOut, durationMs, stoppedMeta, picks }
      this.commit({ ...this.withToday(this.s, today.items, today.aside), todaySummary: today.summary, todayScene, todayCheck: { ...check, newAt, escalatedIds }, todayFixes: { open, closed, can } })
      this.setStatus('problems', { status: 'ready' })
    } catch (e) {
      if (refresh) return this.afterRefreshFailed(e, 'Today')
      if (e instanceof AgentError && e.code === 'forbidden' && !HttpAgent.gone(e)) return this.setStatus('problems', { status: 'ready' })
      this.failStatus('problems', e)
    }
  }

  /** The cards and records as given; `state.setAside` is the records of the cards left out (a snooze that has ended lists its card again, so it isn't one).
   *  The handled list keeps in step: an item back on Today or brought back (an Undo) leaves it; the others carry their record as it is now. */
  protected withToday(s: Slices, problems: Problem[], aside: Record<string, TodayAside>): Slices {
    const listed = new Set(problems.map(p => p.id))
    const setAside: Record<string, SetAsideRecord> = {}
    for (const [id, r] of Object.entries(aside)) if (r.reason !== null && !listed.has(id)) setAside[id] = { reason: r.reason, asked: r.asked, at: r.at, by: r.by, loggedAt: r.loggedAt }
    const asideStash = Object.fromEntries(Object.entries(s.asideStash).filter(([id]) => id in setAside))
    const handled = s.todayScene.handled.flatMap(h => (listed.has(h.item.id) || aside[h.item.id]?.reason === null ? [] : [{ ...h, aside: aside[h.item.id] ?? h.aside }]))
    return { ...s, problems, aside, asideStash, state: { ...s.state, setAside }, todayScene: { ...s.todayScene, handled } }
  }

  /** Route 60. */
  private async loadNotifications(refresh = false) {
    try {
      // As Today: a read that a mark-read overlapped would put the dots back.
      const notifications = await this.fresh('notifications', () => readNotifications(this.http))
      if (notifications === null) return
      this.patch({ notifications, res: { ...this.s.res, notifications: { status: 'ready' } } })
    } catch (e) {
      if (refresh) return this.afterRefreshFailed(e, 'the notifications')
      if (e instanceof AgentError && e.code === 'forbidden' && !HttpAgent.gone(e)) return this.setStatus('notifications', { status: 'ready' })
      this.failStatus('notifications', e)
    }
  }

  /** Route C: the tools, with each one's pause. */
  protected async loadTools(refresh = false) {
    try {
      const tools = await this.fresh('tools', () => readTools(this.http))
      if (tools !== null) this.patch({ tools, res: { ...this.s.res, tools: { status: 'ready' } } })
    } catch (e) {
      if (refresh) return this.afterRefreshFailed(e, 'the tools')
      this.failStatus('tools', e)
    }
  }

  /** Route 38. */
  private async loadModels(refresh = false) {
    try { this.patch({ served: await readModels(this.http), res: { ...this.s.res, models: { status: 'ready' } } }) } catch (e) { if (refresh) return this.afterRefreshFailed(e, 'the models'); this.failStatus('models', e) }
  }
  /** Route 42, this month: the first read, a `usage` notice, or a cap or alert save. The earlier months already picked stay (the first held is this one, as it was). */
  protected async loadUsage(refresh = false) {
    try {
      const usage = await readUsage(this.http)
      this.patch({ usage, usageMonths: [usage, ...this.s.usageMonths.slice(1)], res: { ...this.s.res, usage: { status: 'ready' } } })
    } catch (e) { if (refresh) return this.afterRefreshFailed(e, 'the spending'); this.failStatus('usage', e) }
  }
  /**
   * Route 19's first page again: the lines newer than the newest one held join the top, so the pages already read stay
   * (and the place in them). A whole page of new lines may have a gap after it: the list starts over from that page.
   */
  private async refreshAudit() {
    try {
      const page = await this.http.call({ method: 'GET', path: '/api/audit', schema: 'audit' })
      const newest = this.s.audit[0]?.id
      const fresh = newest === undefined ? page.items : page.items.filter(l => l.id > newest)
      if (fresh.length === 0) return
      if (fresh.length === page.items.length) this.patch({ audit: page.items, auditNext: page.nextCursor })
      else this.patch({ audit: [...fresh, ...this.s.audit] })
    } catch (e) { this.afterRefreshFailed(e, 'the audit log') }
  }
  protected async refreshModels() {
    try { this.patch({ served: await readModels(this.http) }) } catch (e) { this.afterRefreshFailed(e, 'the models') }
  }
  /** Route 35. */
  protected async loadPause() {
    try { this.patch({ pause: await readPause(this.http) }) } catch (e) { console.warn('Inhouse: could not read whether the agent is paused.', e) }
  }

  /**
   * Reads a resource again after its read failed (nothing to read resolves at once; a retry under way joins it). A list already held ready stays ready, its failure handled as a failed refresh's, so its rows never flash to loading; `meta` reloads in full.
   */
  retry = (resource: ResourceKey): Promise<void> => {
    const held = resource !== 'meta' && this.s.res[resource].status === 'ready'
    const load = { meta: () => this.loadFirst(), members: () => this.loadMembers(held), audit: () => this.loadAudit(held), memory: () => this.loadMemory(held), usage: () => this.loadUsage(held), models: () => this.loadModels(held), chat: () => this.loadChats(held), activity: () => this.loadActivity(held), notifications: () => this.loadNotifications(held), library: () => this.loadLibrary(held), routines: () => this.loadRoutines(held), skills: () => this.loadSkills(true, held), problems: () => this.loadProblems(held), tools: () => this.loadTools(held) }[resource as Loaded] as (() => Promise<unknown>) | undefined
    if (!load) return Promise.resolve()
    const running = this.retrying.get(resource)
    if (running) return running
    if (!held) this.setStatus(resource, { status: 'loading' })
    const p = load().then(() => undefined).finally(() => { this.retrying.delete(resource) })
    this.retrying.set(resource, p)
    return p
  }

  /** The next page of a list. A call while one is on its way for the same list waits for that one. */
  loadMore = (list: 'audit' | 'members' | 'chats' | 'activity'): Promise<void> => {
    const running = this.paging.get(list)
    if (running) return running
    const p = this.nextPage(list).finally(() => { this.paging.delete(list) })
    this.paging.set(list, p)
    return p
  }
  private async nextPage(list: 'audit' | 'members' | 'chats' | 'activity'): Promise<void> {
    // The team is always read whole (`readTeam`).
    if (list === 'members') return
    const cursor = { audit: this.s.auditNext, chats: this.s.chatsNext, activity: this.s.activityNext }[list]
    if (cursor === null) return
    if (list === 'chats') {
      try {
        const page = await readChats(this.http, { cursor, limit: CHAT_MORE_PAGE })
        this.patch({ chats: this.mergeChats(page.items), chatsNext: page.nextCursor })
      } catch (e) {
        // Read without the person asking for it: the list says so in place, so no notice.
        if (e instanceof AgentError && HttpAgent.gone(e)) this.failStatus('meta', e)
        throw e
      }
      return
    }
    if (list === 'activity') {
      try {
        const page = await readActivityPage(this.http, { cursor, limit: ACTIVITY_PAGE })
        // The cursor is a keyset: the next page never repeats a held line.
        this.patch({ activity: [...this.s.activity, ...page.items], activityNext: page.nextCursor })
      } catch (e) { throw this.fail(e) }
      return
    }
    try {
      const page = await this.http.call({ method: 'GET', path: `/api/audit?cursor=${encodeURIComponent(cursor)}`, schema: 'audit' })
      this.patch({ audit: [...this.s.audit, ...page.items], auditNext: page.nextCursor })
    } catch (e) {
      throw this.fail(e)
    }
  }

  /** The whole team again, merged in (a write changed a record the server also stamps: the rev). */
  protected async refreshMembers() {
    try {
      const team = await readTeam(this.http)
      this.commit(team.reduce((st, m) => this.takeMember(st, m), this.s))
    } catch (e) { this.afterRefreshFailed(e, 'the team') }
  }
  protected async refreshMe() {
    try { this.takeMe(await this.http.call({ method: 'GET', path: '/api/me', schema: 'me' })) } catch (e) { this.afterRefreshFailed(e, 'who is signed in') }
  }
  /**
   * Who is signed in, as the server says. Its photo is confirmed here, so a refused photo write has the server's value to go
   * back to whether or not the team list holds this person's row. A photo write on screen that isn't done yet keeps showing
   * (as `takeMember` keeps it on the row); everything else comes from the server.
   */
  private takeMe(me: Me) {
    this.confirmed.set(`photo:${me.memberId}`, me.photoUrl)
    const cur = this.s.me
    this.patch({ me: cur && cur.memberId === me.memberId && this.depthOf(`member:${me.memberId}:photo`) > 0 ? { ...me, photoUrl: cur.photoUrl } : me })
  }

  /** A read after a save failed: the save stands. A person who has left the team is told like any other request would tell them. */
  private afterRefreshFailed(e: unknown, what: string) {
    if (e instanceof AgentError && HttpAgent.gone(e)) this.failStatus('meta', e)
    else console.warn(`Inhouse: could not read ${what} again.`, e)
  }

  /** Tells the person once (`quiet`: the caller does) and returns the error to reject with. A 401, or a 403 that says the person left the team, puts the client in the signed-out state. */
  protected fail(e: unknown, quiet = false): AgentError {
    const err = e instanceof AgentError ? e : new AgentError('unknown', MESSAGE.unknown)
    if (!quiet) this.notify({ type: 'error', code: err.code, text: err.message })
    if (HttpAgent.gone(err)) this.failStatus('meta', err)
    return err
  }
  /**
   * `unraced` for a list's every read. When every try was overlapped, a list on screen keeps what it shows (null), and one
   * still waiting for its first answer takes one more read as it comes, so its page never stays loading. `waits` false:
   * the list keeps what a write on its way shows by itself, so a read may land during one, and one more follows the write.
   */
  private async fresh<T>(list: keyof HttpAgent['listWrites'], read: () => Promise<T>, waits = true): Promise<T | null> {
    return (await this.unraced(list, read, waits)) ?? (this.s.res[list].status === 'ready' ? null : this.plainRead(list, read))
  }

  // ----- the team -----

  /** A member's record as the server sent it. The signed-in person's row carries their photo, confirmed with it. */
  protected confirmMember = (m: MemberRecord) => {
    this.confirmed.set(`member:${m.id}`, m)
    if (m.id === this.s.me?.memberId) this.confirmed.set(`photo:${m.id}`, m.photo)
  }
  protected depthOf = (field: string) => this.depth.get(field) ?? 0
  /** How many writes on their way name this chat: its start, a rename or a pin, and a delete or a restore, which leave side by side. The last to finish settles it. */
  protected writesTo = (id: string) => [...this.depth].reduce((n, [f, d]) => (f === `chat:${id}` || (f.startsWith('chats:') && f.slice(6).split(',').includes(id)) ? n + d : n), 0)
  /** A row as the server sent it, unless a newer one is already known: a page served before a write must not lower the rev or bring back a photo. */
  private newest = (m: MemberRecord): MemberRecord => {
    const c = this.confirmed.get(`member:${m.id}`) as MemberRecord | undefined
    return c && c.rev > m.rev ? c : m
  }
  /**
   * The server's record for a member comes in. A field with a write on screen that isn't done yet (a queued role, a photo
   * in flight, `own` still counting itself) keeps what the screen shows; the rev and every other field come from the server.
   */
  protected takeMember = (s: Slices, row: MemberRecord, own?: 'role' | 'status' | 'photo'): Slices => {
    const m = this.newest(row)
    this.confirmMember(m)
    const cur = s.members.find(x => x.id === m.id)
    if (!cur) return { ...s, members: [...s.members, m] }
    const keep = (f: 'role' | 'status' | 'photo') => this.depthOf(`member:${m.id}:${f}`) > (own === f ? 1 : 0)
    const next: MemberRecord = { ...m, role: keep('role') ? cur.role : m.role, status: keep('status') ? cur.status : m.status, photo: keep('photo') ? cur.photo : m.photo }
    return { ...s, members: replaceById(s.members, next), me: s.me && s.me.memberId === m.id && !keep('photo') ? { ...s.me, photoUrl: next.photo } : s.me }
  }

  /** The socket closed 4401: the session or the lease ended. Still signed in (the cookie renews) means reconnect; not means the signed-out state. */
  private async reauth(): Promise<boolean> {
    try { this.takeMe(await this.http.call({ method: 'GET', path: '/api/me', schema: 'me' })); return true } catch (e) {
      if (e instanceof AgentError && (e.code === 'unauthorized' || HttpAgent.gone(e))) { this.failStatus('meta', e); return false }
      // Offline or the server busy: the sign-in isn't known to be gone, so try the socket again.
      return true
    }
  }
  /** Library writes on their way, per file id (how many name it), and how many have finished: what `loadLibrary` checks. */
  protected libraryInFlight = new Map<string, number>()
  protected libraryWritesDone = 0
  // ----- routines (routes 53 to 56) -----

  /**
   * The list as the server said it: the routines, the deleted ones, each one's switch (`r:<id>`) and `routinesDeleted`. A
   * routine with a write still on its way keeps what's on screen for it (its switch, its deleted mark): the write's own
   * answer settles it, never a read that left before it. One removed for good stays so whatever a read says (it never comes
   * back), and reads as deleted.
   */
  private withRoutines(s: Slices, live: RoutineDef[], gone: RoutineDef[], enabled: Record<string, boolean>, purged: string[]): Slices {
    const busy = (id: string) => this.depthOf(`r:${id}`) > 0 || this.depthOf(`routine:${id}`) > 0
    const toggles = Object.fromEntries(Object.entries(s.state.toggles).filter(([key]) => !key.startsWith('r:') || busy(key.slice(2))))
    for (const [id, on] of Object.entries(enabled)) if (!busy(id)) toggles[`r:${id}`] = on
    const routinesDeleted: Record<string, true> = {}
    for (const r of gone) if (!busy(r.id)) routinesDeleted[r.id] = true
    for (const [id, v] of Object.entries(s.state.routinesDeleted)) if (busy(id) && v) routinesDeleted[id] = true
    const routinesPurged = { ...s.state.routinesPurged }
    for (const id of purged) routinesPurged[id] = true
    for (const id of Object.keys(routinesPurged)) routinesDeleted[id] = true
    return { ...s, routines: live, routinesGone: gone, state: { ...s.state, toggles, routinesDeleted, routinesPurged } }
  }
}
