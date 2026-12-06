// HttpAgent, part 1 of 3: the state it holds, the socket and every read. client.ts is the entry: the class is split in layers, each extending the one before.
import { deviceTimeZone } from '../../lib/format'
import { AgentError } from '../types'
import type { AgentData, AgentNotice, LibraryFile, Me, MemberRecord, RefreshList, ResourceKey, ResourceStatus, RoutineDef } from '../types'
import type { ChatSummary } from '../../../shared/contract/chats'
import type { Problem } from '../../../shared/contract/problem'
import type { SetAsideRecord } from '../../../shared/contract/state'
import type { TodayAside } from '../../../shared/contract/today'
import type { TeamRequestRecord } from '../../../shared/contract/team-requests'
import { readChats } from './chats'
import { ACTIVITY_PAGE, readActivityPage, splitActivity } from './activity'
import { readNotifications } from './bell'
import { PLACES, readLibrary } from './library'
import { readToday } from './today'
import { readSkills } from './skills'
import { fromRequests, readTeamRequests } from './team-requests'
import { readMemory } from './memory'
import { readRoutines } from './routines'
import { listedModels, readModels } from './models'
import { readPause } from './pause'
import { ChatSocket } from './stream/socket'
import type { SocketLike, SocketParts } from './stream/socket'
import { readTools } from './tools'
import { readUsage, readUsageMonths } from './usage'
import { MESSAGE, Transport } from './transport'
import type { Contract } from './transport'
import { EMPTY_DATA, NO_FILES, EMPTY_STATE, guard, pausedOf, sameFlags, chatState, sameChatState, isLive, initialsOf, ROLE_LABEL, RECENT_CHATS, NOTHING_TO_READ, REFRESH_LISTS, NOT_READ, CHAT_PAGE, replaceChat, byRecent, replaceById, SOCKET_VERSION, HttpAgentBase } from './client-shared'
import type { Slices, HttpAgentOptions, Loaded } from './client-shared'
import { HttpAgentBase as HttpAgent } from './client-shared'

export class HttpAgentReads extends HttpAgentBase {
  private noticeListeners = new Set<(n: AgentNotice) => void>()
  private listeners = new Set<() => void>()
  protected readonly http: Transport
  protected readonly now: () => number
  protected s: Slices = {
    me: null, members: [], membersNext: null, audit: [], auditNext: null, grant: null, memory: EMPTY_DATA.memory, chats: [], chatsNext: null, served: null, modelList: [],
    usage: null, usageMonths: [], tools: null, pause: { paused: false, at: null, by: null }, activity: [], notifications: [], files: NO_FILES, gone: {}, routines: [], routinesGone: [], skills: [], requests: [], problems: [], aside: {}, todaySummary: null, asideStash: {}, revs: {}, state: EMPTY_STATE, res: EMPTY_DATA.resources,
  }
  protected readonly socket: ChatSocket
  protected readonly origin: string
  /** The schemas, once the chunk has loaded (it starts loading with the client). */
  protected k: Contract | null = null
  private dataCache = new WeakMap<Slices, { live: boolean; data: AgentData }>()
  private lastBuilt: { s: Slices; live: boolean; data: AgentData } | null = null
  private loading: Promise<void> | null = null
  /** The retries under way, by resource. */
  private readonly retrying = new Map<ResourceKey, Promise<void>>()
  private paging = new Set<'audit' | 'members'>()
  private expiry: ReturnType<typeof setTimeout> | undefined
  /**
   * The last value the server confirmed for a record: what a refused write goes back to. `setting:<key>`, `member:<id>`,
   * `grant`, and `photo:<id>` for the signed-in person's photo (it is on `me` and on their row, and the client may hold no
   * row for them). Filled only from what the server answered (`takeMe`, `confirmMember`, a write's answer or refusal), never
   * from what the screen shows.
   */
  protected confirmed = new Map<string, unknown>()
  /** Writes in flight per record, and the end of the chain each record's next write waits for. */
  protected lanes = new Map<string, Promise<void>>()
  protected depth = new Map<string, number>()

  constructor(o: HttpAgentOptions = {}) {
    super()
    this.http = new Transport(o)
    this.now = o.now ?? (() => Date.now())
    this.origin = o.origin ?? ''
    this.socket = new ChatSocket({
      open: o.openSocket ?? (() => this.browserSocket()),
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
        }
      },
      onReauth: () => this.reauth(),
      onGrantEnded: () => this.dropPrivileged(),
      ...(o.after ? { after: o.after } : {}),
    })
    // A chunk that fails to load is reported where a write needs it, not here.
    this.http.contract().then(k => { this.k = k }, () => undefined)
  }

  /**
   * A write that needs the schemas: it runs at once when they are here (so its change shows in the same turn), and after
   * they arrive when it was called before (a write made before the first reads are in).
   */
  protected needs<A extends unknown[]>(run: (k: Contract, ...a: A) => Promise<void>): (...a: A) => Promise<void> {
    return (...a) => (this.k ? run(this.k, ...a) : guard(this.http.contract().then(k => run(k, ...a), (e: unknown) => {
      // The schemas chunk couldn't load (offline, a stale deploy): a fault of the client, told once, nothing sent.
      console.error('Inhouse: the schemas chunk did not load.', e)
      throw this.fail(new AgentError('unavailable', MESSAGE.unavailable))
    })))
  }

  // ---------- state ----------

  /** Replaces the slices and tells the listeners. */
  protected commit(next: Slices) {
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
  }
  protected patch(p: Partial<Slices>) { this.commit({ ...this.s, ...p }) }

  getSnapshot = () => this.s.state
  read = (): AgentData => {
    const g = this.s.grant
    const live = g ? isLive(g, this.now()) : false
    const hit = this.dataCache.get(this.s)
    if (hit && hit.live === live) return hit.data
    // A change to what read() doesn't carry (a setting, a switch) leaves its object alone, so nothing re-renders for it.
    const last = this.lastBuilt
    // The brand's name is the one setting `build()` reads for `meta` (`b:name`), so a change to it rebuilds.
    const same = last && last.live === live && last.s.state.settings['b:name'] === this.s.state.settings['b:name'] && (['me', 'members', 'membersNext', 'audit', 'auditNext', 'grant', 'memory', 'chats', 'modelList', 'served', 'usage', 'usageMonths', 'activity', 'routines', 'skills', 'problems', 'todaySummary', 'tools', 'res'] as const).every(k => last.s[k] === this.s[k])
    const data = same ? last.data : this.build(live)
    this.dataCache.set(this.s, { live, data })
    this.lastBuilt = { s: this.s, live, data }
    return data
  }
  private build(live: boolean): AgentData {
    const { me, members, grant } = this.s
    const meta = this.s.res.meta
    const person = me ? { id: me.memberId, name: me.name, initials: initialsOf(me.name), email: me.email ?? '', title: members.find(m => m.id === me.memberId)?.title ?? '', role: ROLE_LABEL[me.role] } : EMPTY_DATA.meta.currentUser
    return {
      ...EMPTY_DATA,
      status: meta.status === 'ready' ? 'ready' : 'loading',
      // The brand's name is its `b:name` setting (an Admin edits it on the Inhouse agent page); unset reads as empty.
      meta: { ...EMPTY_DATA.meta, brand: { ...EMPTY_DATA.meta.brand, name: this.s.state.settings['b:name'] ?? '', staff: members.filter(m => m.status === 'active').length }, currentUser: person },
      people: { ...EMPTY_DATA.people, members, supportGrant: grant ? { ...grant, live } : null },
      auditLog: this.s.audit,
      memory: this.s.memory,
      routines: this.s.routines,
      skills: this.s.skills,
      problems: this.s.problems,
      todaySummary: this.s.todaySummary,
      activity: splitActivity(this.s.activity, this.now(), { timeZone: this.s.state.settings['g:tz'] ?? deviceTimeZone(), locale: 'en-US' }),
      ...(this.s.usage ? { usage: this.s.usage, usageMonths: this.s.usageMonths } : {}),
      models: this.s.modelList,
      tools: this.s.tools ?? EMPTY_DATA.tools,
      defaultModel: this.s.served?.default ?? '',
      chat: { chats: this.s.chats.map(c => ({ id: c.id, title: c.title, at: c.at, turns: [] })), recentCount: Math.min(this.s.chats.length, RECENT_CHATS) },
      library: { places: PLACES },
      more: { audit: this.s.auditNext !== null, members: this.s.membersNext !== null },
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
    return (this.loading ??= this.loadAll())
  }

  private async loadAll() {
    if (!(await this.loadMeta())) return
    await Promise.all([this.loadMembers(), this.loadGrants(), this.loadAudit(), this.loadMemory(), this.loadChats(), this.loadModels(), this.loadUsage(), this.loadPause(), this.loadActivity(), this.loadNotifications(), this.loadLibrary(), this.loadRoutines(), this.loadSkills(), this.loadTeamRequests(), this.loadProblems(), this.loadTools()])
  }

  private setStatus(k: ResourceKey, status: ResourceStatus) { this.patch({ res: { ...this.s.res, [k]: status } }) }
  protected failStatus(k: ResourceKey, e: unknown) {
    const err = e instanceof AgentError ? e : new AgentError('unknown', MESSAGE.unknown)
    const status: ResourceStatus = { status: 'error', error: err.code, ...(err.reason ? { reason: err.reason } : {}) }
    this.patch({ res: { ...this.s.res, [k]: status, ...(HttpAgent.gone(err) ? { meta: status } : {}) } })
  }

  /** `me` first (the settings UI fails closed until it arrives), then the settings of every scope this person can read. Fails `meta` on any error. */
  private async loadMeta(): Promise<boolean> {
    try {
      const me = await this.http.call({ method: 'GET', path: '/api/me', schema: 'me' })
      this.takeMe(me)
      // Personal settings belong to a member; the Inhouse team has none.
      const scopes = me.role === 'inhouse' ? ['brand', 'technical'] : ['personal', 'brand', 'technical']
      const lists = await Promise.all(scopes.map(scope => this.http.call({ method: 'GET', path: `/api/settings/${scope}`, schema: 'settings' })))
      const settings: Record<string, string> = {}
      const toggles: Record<string, boolean> = {}
      const revs: Record<string, number> = {}
      for (const { items } of lists) for (const r of items) {
        revs[r.key] = r.rev
        this.confirmed.set(`setting:${r.key}`, r.value)
        if (typeof r.value === 'string') settings[r.key] = r.value
        else if (typeof r.value === 'boolean') toggles[r.key] = r.value
      }
      // The resources this client has nothing for yet are ready and empty, as `meta` is.
      // A routine's switch (`r:<id>`) comes from route 52, not the settings: a settings reload keeps it.
      for (const [key, on] of Object.entries(this.s.state.toggles)) if (key.startsWith('r:')) toggles[key] = on
      this.patch({ revs, state: { ...this.s.state, settings, toggles }, res: { ...this.s.res, ...NOTHING_TO_READ, meta: { status: 'ready' } } })
      return true
    } catch (e) {
      // Signed out (401) or not on the team (a 403 with reason not invited or removed): `meta` says so, and nothing else is read.
      this.failStatus('meta', e)
      return false
    }
  }

  private async loadMembers() {
    if (this.s.me && !this.s.me.can.viewMembers) return this.setStatus('members', { status: 'ready' })
    try {
      const page = await this.http.call({ method: 'GET', path: '/api/members', schema: 'members' })
      const items = page.items.map(this.newest)
      items.forEach(this.confirmMember)
      this.patch({ members: items, membersNext: page.nextCursor, res: { ...this.s.res, members: { status: 'ready' } } })
      // The requests' "sent by <name>" lines use the names just read.
      this.commit(this.withRequests(this.s, this.s.requests))
    } catch (e) { this.failStatus('members', e) }
  }

  /** Route 16 is for Admins and the Inhouse team: a person who can't grant isn't asked, and a 403 there reads as "not for you", not an error. */
  private async loadGrants() {
    // Admins can grant and the Inhouse team can read the grants (route 16); anyone else isn't asked.
    if (this.s.me && !this.s.me.can.grantSupport && this.s.me.role !== 'inhouse') return this.setStatus('grants', { status: 'ready' })
    try {
      const { items } = await this.http.call({ method: 'GET', path: '/api/grants', schema: 'grants' })
      this.confirmed.set('grant', items[0] ?? null)
      this.patch({ grant: items[0] ?? null, res: { ...this.s.res, grants: { status: 'ready' } } })
      this.watchExpiry()
    } catch (e) {
      // The Member's 403 is expected; a 403 that says the person left the team is not.
      if (e instanceof AgentError && e.code === 'forbidden' && !HttpAgent.gone(e)) return this.setStatus('grants', { status: 'ready' })
      this.failStatus('grants', e)
    }
  }

  private async loadAudit() {
    if (this.s.me && !this.s.me.can.viewAudit) return this.setStatus('audit', { status: 'ready' })
    try {
      const page = await this.http.call({ method: 'GET', path: '/api/audit', schema: 'audit' })
      this.patch({ audit: page.items, auditNext: page.nextCursor, res: { ...this.s.res, audit: { status: 'ready' } } })
    } catch (e) { this.failStatus('audit', e) }
  }

  /**
   * Route 43. The Inhouse team isn't asked on start: under a grant every read writes a `support.access` line, so it reads
   * memory only when asked (`retry('memory')`, when its page opens). Without a live grant it's refused (a 403 that
   * isn't "left the team"): nothing to show, not an error.
   */
  private refreshing: Promise<void> | null = null
  /** The Memory page opened: reads memory again (the boot read doesn't hold what the agent saved since). */
  refreshMemory = (): Promise<void> => (this.refreshing ??= this.loadMemory(true).finally(() => { this.refreshing = null }))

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
    // A list the Inhouse team's client didn't read is read when its page opens only under a live grant (U-06, U-12):
    // without one the read could only be refused (403), so the page shows its not-read line instead.
    if (this.s.res[list].status !== 'ready') return Promise.resolve()
    if (this.s.res[list].notRead && !(this.s.grant && isLive(this.s.grant, this.now()))) return Promise.resolve()
    const running = this.refreshingList.get(list)
    if (running) { if (again) this.refreshAgain.add(list); return running }
    const p = (async () => {
      do { this.refreshAgain.delete(list); await this.loadList(list) } while (this.refreshAgain.has(list))
    })().finally(() => { this.refreshingList.delete(list) })
    this.refreshingList.set(list, p)
    return p
  }
  private loadList(list: RefreshList): Promise<void> {
    return { library: () => this.loadLibrary(true, true), problems: () => this.loadProblems(true, true), activity: () => this.loadActivity(true, true), notifications: () => this.loadNotifications(true), requests: () => this.loadTeamRequests(true), skills: () => this.loadSkills(true, true) }[list]()
  }
  /** A run ended: what its work fills may have changed. The Inhouse team isn't read for it (it didn't ask, and a read under a grant is logged). */
  /**
   * After a run (U-15): usage and the bell always; any other list only when the run's events touched it (`touchedBy`). A
   * plain answer reads two things, not seven; a list the run didn't touch is read again when its page opens (App.tsx).
   */
  protected afterRun(touched: ReadonlySet<RefreshList>) {
    void this.refreshUsage()
    if (this.s.me?.role === 'inhouse') return
    for (const list of REFRESH_LISTS) if (list === 'notifications' || touched.has(list)) void this.refreshList(list, true)
  }

  private async loadMemory(asked = false) {
    if (this.s.me?.role === 'inhouse' && !asked) return this.setStatus('memory', NOT_READ)
    try {
      const memory = await readMemory(this.http)
      this.patch({ memory, res: { ...this.s.res, memory: { status: 'ready' } } })
    } catch (e) {
      if (e instanceof AgentError && e.code === 'forbidden' && !HttpAgent.gone(e)) return this.setStatus('memory', this.s.me?.role === 'inhouse' ? NOT_READ : { status: 'ready' })
      this.failStatus('memory', e)
    }
  }

  /**
   * Route 22, the first page. Like memory, the Inhouse team isn't asked on start: under a grant every read writes a
   * `support.access` line, so it reads chats only when asked. Without a live grant it's refused: nothing to show.
   */
  private async loadChats(asked = false) {
    if (this.s.me?.role === 'inhouse' && !asked) return this.setStatus('chat', NOT_READ)
    try {
      const page = await readChats(this.http, { limit: CHAT_PAGE })
      this.patch({ chats: this.mergeChats(page.items), chatsNext: page.nextCursor, res: { ...this.s.res, chat: { status: 'ready' } } })
    } catch (e) {
      if (e instanceof AgentError && e.code === 'forbidden' && !HttpAgent.gone(e)) return this.setStatus('chat', this.s.me?.role === 'inhouse' ? NOT_READ : { status: 'ready' })
      this.failStatus('chat', e)
    }
  }
  /** Chats as the server sent them, merged into what is held: a record never goes back to an older rev (a write's answer may be newer than a page read before it). */
  protected mergeChats(items: ChatSummary[]): ChatSummary[] {
    let list = this.s.chats
    for (const c of items) {
      const have = list.find(x => x.id === c.id)
      if (have && have.rev > c.rev) continue
      this.confirmed.set(`chat:${c.id}`, c)
      list = replaceChat(list, c)
    }
    // Nothing held is dropped for being absent from a page: a chat made a moment ago may not be on it yet.
    return [...list].sort(byRecent)
  }

  /**
   * Route 59, the first page. Like memory and chats, the Inhouse team isn't asked on start: under a grant every read writes
   * a `support.access` line, so it reads Activity only when asked. Without a live grant it's refused: nothing to show.
   */
  private async loadActivity(asked = false, refresh = false) {
    if (this.s.me?.role === 'inhouse' && !asked) return this.setStatus('activity', NOT_READ)
    try {
      const page = await readActivityPage(this.http, { limit: ACTIVITY_PAGE })
      this.patch({ activity: page.items, res: { ...this.s.res, activity: { status: 'ready' } } })
    } catch (e) {
      if (refresh) return this.afterRefreshFailed(e, 'Activity')
      if (e instanceof AgentError && e.code === 'forbidden' && !HttpAgent.gone(e)) return this.setStatus('activity', this.s.me?.role === 'inhouse' ? NOT_READ : { status: 'ready' })
      this.failStatus('activity', e)
    }
  }

  /** Route 62, every page. As Activity: the Inhouse team reads it only when asked (each read writes a `support.access` line). */
  protected async loadLibrary(asked = false, refresh = false) {
    if (this.s.me?.role === 'inhouse' && !asked) return this.setStatus('library', NOT_READ)
    try {
      let files: LibraryFile[] | null = null
      // A read a Library write overtook (it finished, or is still on its way, after the read began) may predate it: its
      // answer would undo what the write did. Read again once the writes are done, a few times at most.
      for (let tries = 0; files === null && tries < 3; tries++) {
        await this.lanes.get('library')
        const finished = this.libraryWritesDone
        const read = await readLibrary(this.http)
        if (this.libraryWritesDone === finished && this.libraryInFlight.size === 0) files = read
      }
      if (files === null) return
      // A file this client holds as deleted that the server lists live was restored elsewhere: it isn't ours to undo now.
      const live = new Set(files.map(f => f.id))
      const gone = Object.fromEntries(Object.entries(this.s.gone).filter(([id]) => !live.has(id)))
      this.patch({ files, gone, res: { ...this.s.res, library: { status: 'ready' } } })
    } catch (e) {
      if (refresh) return this.afterRefreshFailed(e, 'the Library')
      if (e instanceof AgentError && e.code === 'forbidden' && !HttpAgent.gone(e)) return this.setStatus('library', this.s.me?.role === 'inhouse' ? NOT_READ : { status: 'ready' })
      this.failStatus('library', e)
    }
  }

  /**
   * Route 52. Like Activity, the Inhouse team reads it only when asked (each read under a grant writes a support.access
   * line); without a live grant it's refused: nothing to show.
   */
  protected async loadRoutines(asked = false) {
    if (this.s.me?.role === 'inhouse' && !asked) return this.setStatus('routines', NOT_READ)
    try {
      const list = await readRoutines(this.http)
      this.commit(this.withRoutines(this.s, list.routines, list.deleted, list.enabled))
      this.setStatus('routines', { status: 'ready' })
    } catch (e) {
      if (e instanceof AgentError && e.code === 'forbidden' && !HttpAgent.gone(e)) return this.setStatus('routines', this.s.me?.role === 'inhouse' ? NOT_READ : { status: 'ready' })
      this.failStatus('routines', e)
    }
  }

  /** Route 80: the open and recently closed requests. */
  private async loadTeamRequests(asked = false) {
    try {
      const read = () => readTeamRequests(this.http)
      const list = await this.unraced('requests', read) ?? (asked ? null : await this.plainRead('requests', read))
      if (!list) return
      const { items } = list
      this.commit(this.withRequests({ ...this.s, res: { ...this.s.res, requests: { status: 'ready' } } }, items))
    } catch (e) {
      // A refresh that fails leaves what is shown (the window's list); the first read and Retry show it.
      if (!asked || this.s.res.requests.status !== 'ready') this.failStatus('requests', e)
    }
  }
  /** The team window's list and the "Requested" marks, all from the same records. */
  protected withRequests(s: Slices, requests: TeamRequestRecord[]): Slices {
    const name = (id: string) => s.members.find(m => m.id === id)?.name ?? null
    return { ...s, requests, state: { ...s.state, ...fromRequests(requests, name) } }
  }
  /**
   * Route 79: the skills the agent has, ours then the brand's own (technical: everyone reads without a grant; route 84's
   * full text is brand data). A skill's instructions already read stay while the list still names the same version. `quiet` (a
   * refresh): a failure leaves what is shown.
   */
  protected async loadSkills(_asked = false, quiet = false) {
    try {
      const list = await readSkills(this.http)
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
   * Route 57. As Activity: the Inhouse team reads it only when asked (each read under a grant writes a support.access line).
   * The cards come as the server lists them (set aside ones left out); `state.setAside` holds the records of the hidden ones.
   */
  protected async loadProblems(asked = false, refresh = false) {
    if (this.s.me?.role === 'inhouse' && !asked) return this.setStatus('problems', NOT_READ)
    try {
      // A read a card's write overlapped may predate it (the card back, its Undo lost): read again once the writes are done.
      // Every try overlapped: a refresh keeps what is shown; a first read or a Retry takes one more read as it comes, so
      // the page never stays loading.
      const today = (await this.unraced('problems', () => readToday(this.http))) ?? (refresh || this.s.res.problems.status === 'ready' ? null : await this.plainRead('problems', () => readToday(this.http)))
      if (today === null) return
      this.commit({ ...this.withToday(this.s, today.items, today.aside), todaySummary: today.summary })
      this.setStatus('problems', { status: 'ready' })
    } catch (e) {
      if (refresh) return this.afterRefreshFailed(e, 'Today')
      if (e instanceof AgentError && e.code === 'forbidden' && !HttpAgent.gone(e)) return this.setStatus('problems', this.s.me?.role === 'inhouse' ? NOT_READ : { status: 'ready' })
      this.failStatus('problems', e)
    }
  }

  /** The cards and records as given; `state.setAside` is the records of the cards left out (a snooze that has ended lists its card again, so it isn't one). */
  protected withToday(s: Slices, problems: Problem[], aside: Record<string, TodayAside>): Slices {
    const listed = new Set(problems.map(p => p.id))
    const setAside: Record<string, SetAsideRecord> = {}
    for (const [id, r] of Object.entries(aside)) if (r.reason !== null && !listed.has(id)) setAside[id] = { reason: r.reason, at: r.at, by: r.by, loggedAt: r.loggedAt }
    const asideStash = Object.fromEntries(Object.entries(s.asideStash).filter(([id]) => id in setAside))
    return { ...s, problems, aside, asideStash, state: { ...s.state, setAside } }
  }

  /** Route 60. The Inhouse team has no bell (the route is the brand team's), so it isn't asked. */
  private async loadNotifications(refresh = false) {
    if (this.s.me?.role === 'inhouse') return this.setStatus('notifications', { status: 'ready' })
    try {
      // As Today: a read that a mark-read overlapped would put the dots back.
      const notifications = (await this.unraced('notifications', () => readNotifications(this.http))) ?? (refresh || this.s.res.notifications.status === 'ready' ? null : await this.plainRead('notifications', () => readNotifications(this.http)))
      if (notifications === null) return
      this.patch({ notifications, res: { ...this.s.res, notifications: { status: 'ready' } } })
    } catch (e) {
      if (refresh) return this.afterRefreshFailed(e, 'the notifications')
      if (e instanceof AgentError && e.code === 'forbidden' && !HttpAgent.gone(e)) return this.setStatus('notifications', { status: 'ready' })
      this.failStatus('notifications', e)
    }
  }

  /** Route C: the tools, with each one's pause. */
  protected async loadTools() {
    try { this.patch({ tools: await readTools(this.http), res: { ...this.s.res, tools: { status: 'ready' } } }) } catch (e) { this.failStatus('tools', e) }
  }

  /** Route 38. */
  private async loadModels() {
    try { this.patch({ served: await readModels(this.http), res: { ...this.s.res, models: { status: 'ready' } } }) } catch (e) { this.failStatus('models', e) }
  }
  /** Route 42: this month and each month the server lists. */
  private async loadUsage() {
    try {
      const { usage, usageMonths } = await readUsageMonths(this.http)
      this.patch({ usage, usageMonths, res: { ...this.s.res, usage: { status: 'ready' } } })
    } catch (e) { this.failStatus('usage', e) }
  }
  /** This month's usage again (after a turn ends, or a cap or alert save): a failure leaves what is shown. */
  protected async refreshUsage() {
    try {
      const usage = await readUsage(this.http)
      const rest = this.s.usageMonths.filter(m => m.monthKey !== usage.monthKey && m.monthKey !== undefined)
      this.patch({ usage, usageMonths: [usage, ...rest] })
    } catch (e) { this.afterRefreshFailed(e, 'the spending') }
  }
  protected async refreshModels() {
    try { this.patch({ served: await readModels(this.http) }) } catch (e) { this.afterRefreshFailed(e, 'the models') }
  }
  /** Route 35. */
  protected async loadPause() {
    try { this.patch({ pause: await readPause(this.http) }) } catch (e) { console.warn('Inhouse: could not read whether the agent is paused.', e) }
  }

  /**
   * Reads a resource again after its read failed. The ones with nothing to read resolve at once. A retry while one for
   * the same resource is under way joins it, so two clicks make one read and a late answer can't undo an earlier one.
   */
  retry = (resource: ResourceKey): Promise<void> => {
    const load = { meta: () => this.reloadMeta(), members: () => this.loadMembers(), grants: () => this.loadGrants(), audit: () => this.loadAudit(), memory: () => this.loadMemory(true), usage: () => this.loadUsage(), models: () => this.loadModels(), chat: () => this.loadChats(true), activity: () => this.loadActivity(true), notifications: () => this.loadNotifications(), library: () => this.loadLibrary(true), routines: () => this.loadRoutines(true), skills: () => this.loadSkills(true), requests: () => this.loadTeamRequests(true), problems: () => this.loadProblems(true), tools: () => this.loadTools() }[resource as Loaded] as (() => Promise<unknown>) | undefined
    if (!load) return Promise.resolve()
    const running = this.retrying.get(resource)
    if (running) return running
    this.setStatus(resource, { status: 'loading' })
    const p = load().then(() => undefined).finally(() => { this.retrying.delete(resource) })
    this.retrying.set(resource, p)
    return p
  }
  private async reloadMeta() {
    if (await this.loadMeta()) await Promise.all([this.loadMembers(), this.loadGrants(), this.loadAudit(), this.loadMemory(), this.loadChats(), this.loadModels(), this.loadUsage(), this.loadPause(), this.loadActivity(), this.loadNotifications(), this.loadLibrary(), this.loadRoutines(), this.loadSkills(), this.loadTeamRequests(), this.loadProblems(), this.loadTools()])
  }

  /** The next page of a list. A second call while one is in flight for the same list does nothing. */
  loadMore = async (list: 'audit' | 'members'): Promise<void> => {
    const cursor = list === 'audit' ? this.s.auditNext : this.s.membersNext
    if (cursor === null || this.paging.has(list)) return
    this.paging.add(list)
    try {
      const q = `?cursor=${encodeURIComponent(cursor)}`
      if (list === 'audit') {
        const page = await this.http.call({ method: 'GET', path: `/api/audit${q}`, schema: 'audit' })
        this.patch({ audit: [...this.s.audit, ...page.items], auditNext: page.nextCursor })
      } else {
        const page = await this.http.call({ method: 'GET', path: `/api/members${q}`, schema: 'members' })
        const items = page.items.map(this.newest)
        items.forEach(this.confirmMember)
        this.patch({ members: items.reduce(replaceById, this.s.members), membersNext: page.nextCursor })
      }
    } catch (e) {
      throw this.fail(e)
    } finally { this.paging.delete(list) }
  }

  /** The member list's first page again, merged in (a write changed a record the server also stamps: the rev). */
  protected async refreshMembers() {
    try {
      const page = await this.http.call({ method: 'GET', path: '/api/members', schema: 'members' })
      this.commit(page.items.reduce((st, m) => this.takeMember(st, m), this.s))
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

  /** The grant stops being live at its end: the snapshot is told then, so a screen showing "live until" moves on. */
  protected watchExpiry() {
    clearTimeout(this.expiry)
    const g = this.s.grant
    if (!g || !isLive(g, this.now())) return
    // setTimeout caps at 2^31 ms (24.8 days); a grant is at most 72 hours.
    this.expiry = setTimeout(() => this.patch({}), g.endsAt.ms - this.now() + 50)
  }

  /** Tells the person once and returns the error to reject with. A 401, or a 403 that says the person left the team, puts the client in the signed-out state. */
  protected fail(e: unknown): AgentError {
    const err = e instanceof AgentError ? e : new AgentError('unknown', MESSAGE.unknown)
    this.notify({ type: 'error', code: err.code, text: err.message })
    if (HttpAgent.gone(err)) this.failStatus('meta', err)
    return err
  }
  /**
   * A read no write to its list overlapped: read again once the writes sending are done, a few times at most (null: none
   * was). It waits only for writes sending, never for queued ones: a queued write may wait on a write whose `after` is this
   * very read. A read given up on marks the list `dirty`: the last of those writes to finish reads it again (`write`).
   */
  private async unraced<T>(list: keyof HttpAgent['listWrites'], read: () => Promise<T>): Promise<T | null> {
    const w = this.listWrites[list]
    for (let tries = 0; tries < 3; tries++) {
      await Promise.all(w.inFlight)
      // A write still waiting in its lane will overlap any read made now.
      if (w.queued.size > w.inFlight.size) break
      const done = w.done
      const answer = await read()
      if (w.done === done && w.queued.size === 0) return answer
    }
    w.dirty = true
    return null
  }
  /** A read taken as it comes (a first read or a Retry every guarded try missed): a write it overlapped marks the list `dirty`. */
  private async plainRead<T>(list: keyof HttpAgent['listWrites'], read: () => Promise<T>): Promise<T> {
    const w = this.listWrites[list]
    const done = w.done
    const answer = await read()
    if (w.done !== done || w.queued.size > 0) w.dirty = true
    return answer
  }

  // ----- the team -----

  /** A member's record as the server sent it. The signed-in person's row carries their photo, confirmed with it. */
  protected confirmMember = (m: MemberRecord) => {
    this.confirmed.set(`member:${m.id}`, m)
    if (m.id === this.s.me?.memberId) this.confirmed.set(`photo:${m.id}`, m.photo)
  }
  private depthOf = (field: string) => this.depth.get(field) ?? 0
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

  /** A browser WebSocket to this page's origin (the test build's, under Node: `origin`). */
  private browserSocket(): SocketLike {
    const base = (this.origin || globalThis.location?.origin) ?? ''
    if (!base) throw new Error('No origin to open the chat socket to.')
    return new WebSocket(`${base.replace(/^http/, 'ws')}/api/socket?v=${SOCKET_VERSION}`) as unknown as SocketLike
  }
  /** The socket closed 4401: the session or the lease ended. Still signed in (the cookie renews) means reconnect; not means the signed-out state. */
  private async reauth(): Promise<boolean> {
    try { this.takeMe(await this.http.call({ method: 'GET', path: '/api/me', schema: 'me' })); return true } catch (e) {
      if (e instanceof AgentError && (e.code === 'unauthorized' || HttpAgent.gone(e))) { this.failStatus('meta', e); return false }
      // Offline or the server busy: the sign-in isn't known to be gone, so try the socket again.
      return true
    }
  }
  /** 4403: the support grant ended. What it showed is dropped: the chats and the memory this client holds. */
  private dropPrivileged() {
    clearTimeout(this.expiry)
    // What it dropped is not read any more (U-06): those lists say so, never a brand's "No chats yet".
    const unread = this.s.me?.role === 'inhouse' ? { res: { ...this.s.res, chat: NOT_READ, memory: NOT_READ } } : {}
    this.patch({ chats: [], chatsNext: null, memory: EMPTY_DATA.memory, grant: this.s.grant && { ...this.s.grant, live: false }, ...unread })
  }
  /**
   * Rows 65 and 66: the files leave the list (or come back) at once; the write sends each file's `rev` as it is when the
   * write leaves (one lane, so an Undo waits for its delete's answer and sends the rev that answer gave). While a later
   * write in the lane is still on its way, an answer or a refusal only folds in the revisions it carries and leaves the
   * files on the side that later write put them (no blink). A refusal puts the files back with their latest revision. A
   * `conflict` takes the revisions it carries and reads the Library again, so a file someone else deleted doesn't stay.
   * A restore skips ids this client no longer holds as deleted (an Undo joined to a delete that was refused).
   */
  /** Library writes on their way, per file id (how many name it), and how many have finished: what `loadLibrary` checks. */
  protected libraryInFlight = new Map<string, number>()
  protected libraryWritesDone = 0
  // ----- routines (routes 53 to 56) -----

  /**
   * The list as the server said it: the routines, the deleted ones, each one's switch (`r:<id>`) and `routinesDeleted`. A
   * routine with a write still on its way keeps what's on screen for it (its switch, its deleted mark): the write's own
   * answer settles it, never a read that left before it.
   */
  private withRoutines(s: Slices, live: RoutineDef[], gone: RoutineDef[], enabled: Record<string, boolean>): Slices {
    const busy = (id: string) => this.depthOf(`r:${id}`) > 0 || this.depthOf(`routine:${id}`) > 0
    const toggles = Object.fromEntries(Object.entries(s.state.toggles).filter(([key]) => !key.startsWith('r:') || busy(key.slice(2))))
    for (const [id, on] of Object.entries(enabled)) if (!busy(id)) toggles[`r:${id}`] = on
    const routinesDeleted: Record<string, true> = {}
    for (const r of gone) if (!busy(r.id)) routinesDeleted[r.id] = true
    for (const [id, v] of Object.entries(s.state.routinesDeleted)) if (busy(id) && v) routinesDeleted[id] = true
    return { ...s, routines: live, routinesGone: gone, state: { ...s.state, toggles, routinesDeleted } }
  }
}
