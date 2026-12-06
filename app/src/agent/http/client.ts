// The product's agent client talks to the Worker over HTTP (transport.ts) and streams chat runs over a socket.
// Reads: one fetch per resource on start (`me` and the settings first, `meta`), each with its own `status`. Writes:
// optimistic, then saved; on failure taken back, rejected with the `AgentError` and an `error` notice. The client keeps
// each record's last `rev` and sends it as `ifRev`; a `conflict` puts `current` into the snapshot.
// It imports nothing from the mock or the sample data.
import { instantOf } from '../../lib/format'
import { BRAND_PERSON_ROLES } from '../../../shared/contract/keys'
import { NOT_FOUND, REASON } from '../../../shared/contract/error-codes'
import { AgentError, CHAT_TITLE_MAX } from '../types'
import type { AgentClient, AgentNotification, LinkState, Instant, LibraryFile, PauseState, RefreshList, RoutineRun, BrandSkillVisibility, SkillDef, Trace } from '../types'
import type { ChatSummary } from '../../../shared/contract/chats'
import type { SetAsideReason } from '../../../shared/contract/state'
import type { TeamRequestRecord } from '../../../shared/contract/team-requests'
import type { RoutineRunHistory, RoutineState } from '../../../shared/contract/routines'
import { postDeleted, postSessionReset, putPin, putTitle, readChat, readChats, saveChat } from './chats'
import { postNoticesRead } from './bell'
import { postLibraryWrite } from './library'
import { putAside } from './today'
import { postSkillDelete, postSkillSharing, readSkillPage } from './skills'
import { postTeamRequest, putWithdrawn, requestKey, requestWords } from './team-requests'
import { newRunKey, postRoutineRev, postRoutineRun, readRoutineRuns } from './routines'
import { setPause } from './pause'
import { postTurn, postTurnAction, readActiveRuns, readTrace } from './runs'
import { postToolConnect, postToolDisconnect, putToolPaused } from './tools'
import { MESSAGE } from './transport'
import type { Contract } from './transport'
import { byRecent, replaceChat, guard, touchedBy, withPaused, rejected, byNewest } from './client-shared'
import type { Slices } from './client-shared'
import { HttpAgentWrites } from './client-writes'
export { touchedBy } from './client-shared'
export type { HttpAgentOptions } from './client-shared'

export class HttpAgent extends HttpAgentWrites implements AgentClient {

  // ---------- chats, turns and the socket ----------

  /** Saves the chat the person started (route 23, idempotent): it shows at once, and a failed save takes it back with a notice. */
  createChat = this.needs((k, chat: Parameters<AgentClient['createChat']>[0]): Promise<void> => {
    const body = k.BODIES.createChat.safeParse(chat)
    if (!body.success) return this.refuseLocal('invalid', 'Check the name of the chat.')
    const known = this.s.chats.some(c => c.id === body.data.id)
    const temp: ChatSummary = { id: body.data.id, title: body.data.title, customTitle: null, pinned: false, deleted: false, at: instantOf(this.now()), rev: 1, running: false }
    return this.write({
      lane: `chat:${temp.id}`,
      apply: s => (known ? s : { ...s, chats: [temp, ...s.chats].sort(byRecent) }),
      send: () => saveChat(this.http, k, body.data),
      done: (s, c) => { this.confirmed.set(`chat:${c.id}`, c); return { ...s, chats: replaceChat(s.chats, c).sort(byRecent) } },
      undo: s => (known ? s : { ...s, chats: s.chats.filter(c => c.id !== temp.id) }),
    })
  })

  /** One page of the list, straight from the server (the snapshot keeps the first page; what a page brings is merged in). */
  listChats = async (opts?: Parameters<AgentClient['listChats']>[0]) => {
    const page = await readChats(this.http, opts ?? {})
    // A listing of deleted chats is the server's page only: the main list holds deleted ones already marked, from the writes.
    if (!opts?.deleted) this.patch({ chats: this.mergeChats(page.items) })
    return page
  }
  getChat = async (id: string, cursor?: string) => {
    // A chat made a moment ago is read after its own save has answered (as a send is), so its history isn't a 404.
    await this.lanes.get(`chat:${id}`)
    const page = await readChat(this.http, id, cursor)
    this.patch({ chats: this.mergeChats([page.chat]) })
    return page
  }

  /** What a refused chat write goes back to: the chat as the server last confirmed it, unless a later write to it is on screen. */
  private chatAs = (s: Slices, c: ChatSummary): Slices => ({ ...s, chats: replaceChat(s.chats, c).sort(byRecent) })
  private chatWrite(id: string, change: (c: ChatSummary) => ChatSummary, send: (k: Contract, rev: number) => Promise<ChatSummary>, k: Contract): Promise<void> {
    const have = this.s.chats.find(c => c.id === id)
    if (!have) return this.refuseLocal(NOT_FOUND, MESSAGE[NOT_FOUND])
    return this.write({
      lane: `chat:${id}`,
      apply: s => this.chatAs(s, change(s.chats.find(c => c.id === id) ?? have)),
      // The rev as it is when the write leaves: an earlier write on this chat has answered by then.
      send: () => send(k, (this.confirmed.get(`chat:${id}`) as ChatSummary | undefined)?.rev ?? this.s.chats.find(c => c.id === id)?.rev ?? have.rev),
      done: (s, c, others) => { this.confirmed.set(`chat:${id}`, c); return others ? s : this.chatAs(s, c) },
      undo: (s, _before, others) => { const c = this.confirmed.get(`chat:${id}`) as ChatSummary | undefined; return others || !c ? s : this.chatAs(s, c) },
      onConflict: (s, current, others) => {
        const c = k.ANSWERS.chat.safeParse(current)
        if (!c.success) return s
        this.confirmed.set(`chat:${id}`, c.data)
        return others ? s : this.chatAs(s, c.data)
      },
    })
  }
  renameChat = this.needs((k, id: string, title: string | null): Promise<void> => {
    const t = title === null ? null : title.trim().slice(0, CHAT_TITLE_MAX)
    return this.chatWrite(id, c => ({ ...c, customTitle: t || null }), (kk, rev) => putTitle(this.http, kk, id, t || null, rev), k)
  })
  pinChat = this.needs((k, id: string, pinned: boolean): Promise<void> => this.chatWrite(id, c => ({ ...c, pinned }), (kk, rev) => putPin(this.http, kk, id, pinned, rev), k))

  private deleteOrRestore(k: Contract, ids: string[], deleted: boolean): Promise<void> {
    if (ids.length < 1 || ids.length > 50) return this.refuseLocal('invalid', 'Choose 1 to 50 chats.')
    const own = ids.filter(id => this.s.chats.some(c => c.id === id))
    if (own.length !== ids.length) return this.refuseLocal(NOT_FOUND, MESSAGE[NOT_FOUND])
    const mark = (s: Slices, flag: boolean): Slices => ({ ...s, chats: s.chats.map(c => (ids.includes(c.id) ? { ...c, deleted: flag } : c)) })
    return this.write({
      lane: `chats:${[...ids].sort().join(',')}`,
      field: `chats:${[...ids].sort().join(',')}`,
      apply: s => mark(s, deleted),
      send: () => postDeleted(this.http, k, ids, deleted),
      done: (s, r) => { r.items.forEach(c => this.confirmed.set(`chat:${c.id}`, c)); return { ...s, chats: r.items.reduce(replaceChat, s.chats).sort(byRecent) } },
      undo: s => ({ ...s, chats: s.chats.map(c => (ids.includes(c.id) ? ((this.confirmed.get(`chat:${c.id}`) as ChatSummary | undefined) ?? c) : c)) }),
    })
  }
  deleteChats = this.needs((k, ids: string[]) => this.deleteOrRestore(k, ids, true))
  restoreChats = this.needs((k, ids: string[]) => this.deleteOrRestore(k, ids, false))

  /** The owner's recovery for a damaged session (route 49): the history stays, the next message starts fresh. */
  resetSession = (chatId: string): Promise<void> => guard(postSessionReset(this.http, chatId).then(() => undefined, (e: unknown) => { throw this.fail(e) }))

  /**
   * A message into the chat (route 29). Never waits for the answer. The chat's own save (`createChat`) goes first when it is
   * still on its way. A refusal rejects with its code and reason and sends no notice: the chat shows the failed message
   * itself, with its own words, and a retry with the same `clientTurnKey` is the same turn.
   */
  send = async (chatId: string, input: Parameters<AgentClient['send']>[1]) => {
    const k = await this.http.contract().catch((e: unknown): never => { console.error('Inhouse: the schemas chunk did not load.', e); throw new AgentError('unavailable', MESSAGE.unavailable) })
    await this.lanes.get(`chat:${chatId}`)
    try {
      const sent = await postTurn(this.http, k, chatId, input)
      // The agent took the message, so it is not paused now: the page read the pause state when it loaded and nothing tells it
      // an Admin resumed since, so the send is the proof. (A send is the one moment the person acts on that state.)
      if (this.s.pause.paused) this.patch({ pause: { paused: false, at: null, by: null } })
      return sent
    } catch (e) {
      if (e instanceof AgentError && HttpAgent.gone(e)) this.failStatus('meta', e)
      // Refused as paused: the page may not know yet (an Admin paused after it loaded), and a known pause may carry another
      // time and person: read the real state, once, instead of guessing it.
      if (e instanceof AgentError && e.reason === REASON.paused) void this.loadPause()
      throw e
    }
  }
  /** Routes 30 and 31. */
  interrupt = (turnId: string): Promise<void> => guard(postTurnAction(this.http, turnId, 'interrupt').then(() => undefined, (e: unknown) => { throw this.fail(e) }))
  stop = (turnId: string): Promise<void> => guard(postTurnAction(this.http, turnId, 'stop').then(() => undefined, (e: unknown) => { throw this.fail(e) }))
  // Read after the first reads, so the chats the runs belong to are known when the app follows them.
  activeRuns = async (): Promise<Awaited<ReturnType<AgentClient['activeRuns']>>> => {
    await this.whenLoaded()
    // The first read was refused (signed out, not on the team, an Inhouse team account): `whenLoaded` resolves then too,
    // and the start screen is up, so nothing more is asked.
    if (this.s.res.meta.status !== 'ready') return []
    // Only a brand's people chat (U-12): the Inhouse team has no answer of its own to follow, and route 32 refuses it
    // without a support grant.
    if (!(BRAND_PERSON_ROLES as readonly string[]).includes(this.s.me?.role ?? '')) return []
    // A run of a chat the first page didn't hold is followed when that chat opens (route 24 names it in `runs`).
    return readActiveRuns(this.http)
  }

  attach = (runId: string, onFrame: Parameters<AgentClient['attach']>[1], fromSeq = 0, onRefused?: Parameters<AgentClient['attach']>[3]): (() => void) => {
    const touched = new Set<RefreshList>()
    return this.socket.attach(runId, f => {
      onFrame(f)
      for (const list of touchedBy(f.event)) touched.add(list)
      if (f.event.type === 'run.finished') this.afterRun(touched)
      else if (f.event.type === 'action.updated') { const u = { actionId: f.event.actionId, rev: f.event.rev }; this.actionListeners.forEach(l => l(u)) }
    }, fromSeq, onRefused)
  }
  link = (): LinkState => this.socket.link()
  onLink = (l: (s: LinkState) => void): (() => void) => this.socket.onLink(l)
  /** Sign out: the socket closes first. */
  disconnect = (): void => this.socket.close()
  getTrace = (id: string): Promise<Trace | null> => readTrace(this.http, id)

  // ----- pause and resume (routes 36 and 37) -----

  private setPaused(to: boolean): Promise<Instant | void> {
    const was = this.s.pause
    const optimistic: PauseState = { paused: to, at: to ? instantOf(this.now()) : null, by: to ? this.s.me?.memberId ?? null : null }
    return this.write({
      lane: 'pause',
      apply: s => ({ ...s, pause: optimistic }),
      send: () => setPause(this.http, to),
      done: (s, p) => ({ ...s, pause: p }),
      undo: s => ({ ...s, pause: was }),
    })
  }
  pause = async (): Promise<Instant> => {
    await this.setPaused(true)
    return this.s.pause.at ?? instantOf(this.now())
  }
  resume = (): Promise<void> => this.setPaused(false) as Promise<void>

  /** Route 81: "Connect <tool>", named by the catalogue when it has the tool. Route 83 takes the caller's own open one back. */
  requestTool = (key: string, on: boolean): Promise<void> =>
    on ? this.fileRequest('tool', key, `Connect ${this.read().tools.catalog.find(c => c.k === key)?.name ?? key}`) : this.takeBack('tool', key)
  /** Route 81: a skill the team should add (a `job` about that skill). */
  requestSkill = (name: string): Promise<void> => this.fileRequest('job', name, `Add the skill "${name}"`)
  /** The skill pages being read (route 84), by the version asked for (name, id, rev): a second ask for one in flight shares the first's read (U-07). */
  private readonly skillReads = new Map<string, Promise<void>>()
  /**
   * Route 84: a skill's instructions and reference files, the tools it reads and when it changed, onto its entry in the list.
   * One read loop per ask: it never calls back into `loadSkill`, so it can't wait on itself. Each pass reads the page of the
   * version the list names now; an answer for any other version (the list moved while it was out, or the list is behind
   * the server) is dropped and the loop goes round again, up to `SKILL_READS_MAX` times, then it fails plainly. While it runs
   * it answers for every version it has asked for, so an ask for the newer one joins it.
   */
  loadSkill = (name: string): Promise<void> => {
    const first = this.s.skills.find(x => x.n === name)
    if (!first || first.body !== undefined) return Promise.resolve()
    const open = this.skillReads.get(HttpAgent.readKey(first))
    if (open) return open
    const read: Promise<void> = this.readSkillLoop(name, first, () => read).finally(() => {
      for (const [k, v] of this.skillReads) if (v === read) this.skillReads.delete(k)
    })
    this.skillReads.set(HttpAgent.readKey(first), read)
    return read
  }
  private async readSkillLoop(name: string, first: SkillDef, self: () => Promise<void>): Promise<void> {
    let asked: SkillDef | undefined = first
    for (let pass = 0; pass < HttpAgent.SKILL_READS_MAX; pass++) {
      if (!asked || asked.body !== undefined) return
      // Joined by an ask for the version this pass reads (it is not the one the loop started on).
      if (pass > 0) this.skillReads.set(HttpAgent.readKey(asked), self())
      const page = await readSkillPage(this.http, name)
      const now = this.s.skills.find(x => x.n === name)
      // Deleted while this was out: nothing for the answer to go onto.
      if (!now) return
      if (now.id === asked.id && now.rev === asked.rev) {
        // The answer is for another skill than the one listed (the list is behind a delete and make-again) or an older
        // version of it: not this entry's. Read the list again, then go round.
        if (page.id !== now.id || (page.rev !== undefined && now.rev !== undefined && page.rev < now.rev)) await this.loadSkills(false, true)
        else {
          // A brand skill's page also carries the rev and sharing of the version it read: the sharing click sends that rev (route 87).
          const read = page.id !== undefined && page.rev !== undefined && page.visibility !== undefined ? { rev: page.rev, visibility: page.visibility } : {}
          this.patch({ skills: this.s.skills.map(x => (x.n === name ? { ...x, ...read, body: page.body, references: page.references, tools: page.tools, updatedAt: page.updatedAt, ...(page.version !== undefined ? { version: page.version } : {}) } : x)) })
          return
        }
      }
      // The entry moved on while this was out (a list refresh named another id or a newer rev, the skill was deleted and made
      // again under the name) or the list was re-read: ask for the version that is listed now.
      asked = this.s.skills.find(x => x.n === name)
    }
    throw new AgentError('conflict', 'That skill changed while it was opening. Open it again.')
  }
  /** Route 85: a brand skill, at its rev. Off the list at once; back (as the server has it) on a refusal. */
  deleteSkill = this.needs((k, name: string): Promise<void> => {
    const s = this.s.skills.find(x => x.n === name)
    if (!s || !s.mine || s.id === undefined || s.rev === undefined) return this.refuseLocal('forbidden', "Only your team's own skills can be deleted.")
    const { id, rev } = s
    const remove = (st: Slices): Slices => ({ ...st, skills: st.skills.filter(x => x.id !== id) })
    return this.write<SkillDef>({
      lane: 'skills',
      apply: remove,
      send: () => postSkillDelete(this.http, k, id, rev),
      done: remove,
      undo: (now, before) => {
        if (now.skills.some(x => x.n === name)) return now
        const skills = [...now.skills]
        skills.splice(before.skills.indexOf(s), 0, s)
        return { ...now, skills }
      },
      onConflict: (st, current) => {
        if (current === null) return remove(st)
        const skill = k.ANSWERS.skill.safeParse(current)
        return skill.success && skill.data.id === id
          ? { ...st, skills: st.skills.map(x => x.id === id ? skill.data : x) }
          : st
      },
    })
  })
  /**
   * Route 87: a brand skill shared with the team or taken back, at the rev of the version read. Shown at once;
   * back as the server has it on a refusal. The answer is the skill as it is now (a new rev).
   */
  setSkillSharing = this.needs((k, name: string, visibility: BrandSkillVisibility, reviewed?: { id: string; rev: number }): Promise<void> => {
    const s = this.s.skills.find(x => x.n === name)
    if (!s || !s.mine || s.id === undefined || s.rev === undefined) return this.refuseLocal('forbidden', "Only your team's own skills can be shared.")
    // `reviewed` is the version the person looked at when they chose (the dialog's): if the skill has moved since, it is not
    // the one they agreed to share.
    if (reviewed && (reviewed.id !== s.id || reviewed.rev !== s.rev)) return this.refuseLocal('conflict', 'This skill changed while you were deciding. Check it, then share it again.')
    // Sharing gives the team the instructions of the version the person has read: with none on screen (a refresh named a newer
    // version, and its page isn't read yet) there is no version to share. Taking it back shares nothing, so it needs no page.
    if (visibility === 'team' && s.body === undefined) return this.refuseLocal('conflict', 'This skill changed. Wait for it to open again, then share it.')
    const { id, rev } = s
    // The answer is the skill as it is now, one rev on. A write's answer that arrives late (the entry is already at a newer
    // rev: a refresh or a page read came first) says nothing new and is ignored. Otherwise the instructions held go with it
    // only when they are this version's: the rev the write was sent at, or the answer's own. Any other (an in-between rev) is
    // dropped, and its page read again.
    const change = (st: Slices, now: SkillDef): Slices => ({
      ...st,
      skills: st.skills.map(x => {
        if (x.id !== id) return x
        if (x.rev !== undefined && now.rev !== undefined && x.rev > now.rev) return x
        const mine = x.rev === rev || x.rev === now.rev
        return mine ? { ...x, ...now, body: x.body, references: x.references, tools: x.tools, updatedAt: x.updatedAt } : { ...x, ...now, body: undefined, references: undefined, tools: undefined, updatedAt: now.updatedAt }
      }),
    })
    return this.write<SkillDef>({
      lane: 'skills',
      apply: st => ({ ...st, skills: st.skills.map(x => (x.id === id ? { ...x, visibility } : x)) }),
      send: () => postSkillSharing(this.http, k, id, visibility, rev).catch((e: unknown) => { throw HttpAgent.sharingRefusal(e, s.madeByMe === true) }),
      done: change,
      // Only the version this write changed goes back: a read that landed meanwhile (a newer rev) holds the server's answer.
      undo: (now, before) => ({ ...now, skills: now.skills.map(x => (x.id === id && x.rev === rev ? { ...x, visibility: before.skills.find(y => y.id === id)?.visibility ?? x.visibility } : x)) }),
      // A stale rev: the skill as the server has it now, without the instructions read at the old rev, so the page reads
      // them again (route 84) and the next Share sends the rev of the version the person sees.
      onConflict: (st, current) => {
        if (current === null) return { ...st, skills: st.skills.filter(x => x.id !== id) }
        const skill = k.ANSWERS.skill.safeParse(current)
        // A delayed 409 older than what is shown (a newer read landed) leaves the newer skill alone.
        const older = (x: SkillDef) => skill.success && skill.data.rev !== undefined && x.rev !== undefined && skill.data.rev < x.rev
        return skill.success && skill.data.id === id ? { ...st, skills: st.skills.map(x => (x.id === id && !older(x) ? skill.data : x)) } : st
      },
    })
  })
  /** Route D. The tool's hub account id comes from the Tools read; a key the read doesn't list is refused. */
  setToolPaused = (key: string, paused: boolean): Promise<void> => {
    const id = this.s.tools?.details[key]?.accountId
    if (!id) return guard(Promise.reject(new AgentError(NOT_FOUND, MESSAGE[NOT_FOUND])))
    const was = this.s.tools?.details[key]?.paused ?? false
    return this.write({
      lane: `tool:${id}`,
      apply: s => ({ ...s, tools: withPaused(s.tools, key, paused) }),
      send: async () => putToolPaused(this.http, await this.http.contract(), id, paused),
      done: (s, r) => ({ ...s, tools: withPaused(s.tools, key, r.paused) }),
      undo: s => ({ ...s, tools: withPaused(s.tools, key, was) }),
    })
  }
  /** The hub account id a tool key names: a connected or being-connected tool's detail, or a catalog tool's. */
  private accountIdOf(key: string): string | undefined {
    return this.s.tools?.details[key]?.accountId ?? this.s.tools?.catalog.find(c => c.k === key)?.accountId
  }
  /** Route A: the address the browser goes to to sign in to the tool. The page navigates there. */
  connectTool = async (key: string): Promise<{ authorizeUrl: string }> => {
    const id = this.accountIdOf(key)
    if (!id) throw this.fail(new AgentError(NOT_FOUND, MESSAGE[NOT_FOUND]))
    try { return await postToolConnect(this.http, id) } catch (e) { throw this.fail(e) }
  }
  /** Route E, then the tools are read again (the tool leaves the connected list). `revoked: false`: the team removes the app at the tool too. */
  disconnectTool = async (key: string): Promise<{ revoked: boolean }> => {
    const id = this.accountIdOf(key)
    if (!id) throw this.fail(new AgentError(NOT_FOUND, MESSAGE[NOT_FOUND]))
    let r: { revoked: boolean }
    try { r = await postToolDisconnect(this.http, id) } catch (e) { throw this.fail(e) }
    await this.loadTools()
    return r
  }
  /** Route 81: what the team window sent (its type rides on the request as `kind`; its title and details become the words). */
  sendTeamRequest = (req: Parameters<AgentClient['sendTeamRequest']>[0]): Promise<void> =>
    req.kind ? this.fileRequest(req.kind, undefined, requestWords(req.title, req.text)) : rejected()
  /**
   * Route 83: the caller's own request that the window's row names. The server's answer moves it to Closed, Withdrawn.
   * A conflict shows it as the server has it.
   */
  withdrawTeamRequest = this.needs((k, ref: { title: string; at: Instant }): Promise<void> => {
    const key = `${ref.at.ms}|${ref.title}`
    const mine = this.s.requests.find(r => r.mine && requestKey(r) === key)
    if (!mine) return this.refuseLocal('not_found', "That request isn't there, or it isn't yours.")
    if (mine.status !== 'open') return this.refuseLocal('conflict', "That request is already closed.")
    const put = (s: Slices, r: TeamRequestRecord): Slices => this.withRequests(s, [r, ...s.requests.filter(x => x.id !== r.id)])
    return this.write<TeamRequestRecord>({
      lane: 'requests',
      apply: s => s,
      send: () => putWithdrawn(this.http, k, mine.id, mine.rev),
      done: put,
      undo: s => s,
      onConflict: (s, current) => {
        const request = k.ANSWERS.teamRequest.safeParse(current)
        return request.success && request.data.id === mine.id ? put(s, request.data) : s
      },
    })
  })
  private fileRequest = this.needs((k, kind: TeamRequestRecord['kind'], subject: string | undefined, text: string): Promise<void> =>
    this.write({
      lane: 'requests',
      apply: s => (subject && kind === 'tool' ? { ...s, state: { ...s.state, requestedTools: { ...s.state.requestedTools, [subject]: true } } } : subject && kind === 'job' ? { ...s, state: { ...s.state, requestedSkills: { ...s.state.requestedSkills, [subject]: true } } } : s),
      send: () => postTeamRequest(this.http, k, { kind, ...(subject ? { subject } : {}), text }).then(
        r => {
          // The server answers the person's own open request when it already says this subject: other words back means this wasn't sent.
          if (r.text !== text.trim()) throw new AgentError('conflict', `You already have an open request about this: "${r.text}". Your Inhouse team has it. Wait for an answer, or take it back before sending another.`, { current: r })
          return r
        },
        (e: unknown) => { throw HttpAgent.requestRefusal(e) },
      ),
      done: (s, r) => this.withRequests(s, [r, ...s.requests.filter(x => x.id !== r.id)]),
      undo: (s, before) => ({ ...s, state: { ...s.state, requestedTools: before.state.requestedTools, requestedSkills: before.state.requestedSkills } }),
      // The person's own open request, as the server has it, joins the list: its Requested mark stays and Request isn't offered again.
      onConflict: (s, current) => {
        const request = k.ANSWERS.teamRequest.safeParse(current)
        return request.success ? this.withRequests(s, [request.data, ...s.requests.filter(x => x.id !== request.data.id)]) : s
      },
    }))
  /** Route 83: the caller's own open request of this kind about `subject`, looked up when the write goes out (a request filed a moment ago is in the list by then). */
  private takeBack = this.needs((k, kind: TeamRequestRecord['kind'], subject: string): Promise<void> =>
    this.write<TeamRequestRecord | null>({
      lane: 'requests',
      // The mark comes off only when the caller has an open request of their own to take back: someone else's stays.
      apply: s => (kind === 'tool' && s.requests.some(r => r.mine && r.status === 'open' && r.kind === kind && r.subject === subject)
        ? { ...s, state: { ...s.state, requestedTools: Object.fromEntries(Object.entries(s.state.requestedTools).filter(([n]) => n !== subject)) } }
        : s),
      send: async () => {
        const mine = this.s.requests.find(r => r.mine && r.status === 'open' && r.kind === kind && r.subject === subject)
        return mine ? putWithdrawn(this.http, k, mine.id, mine.rev) : null
      },
      done: (s, r) => (r ? this.withRequests(s, [r, ...s.requests.filter(x => x.id !== r.id)]) : s),
      undo: (s, before) => ({ ...s, state: { ...s.state, requestedTools: before.state.requestedTools } }),
    }))
  listNotifications = () => this.s.notifications
  /**
   * Route 61: the notices opened, or every one listed. They show read at once; a refusal puts the dot back only on the very
   * items this write marked (a newer read replaced the others, and its answer stands), and the server skips any id this
   * person can't see.
   */
  markNoticesRead = this.needs((k, ids: string[]): Promise<void> => {
    const marked = new Set(ids)
    const unread = new Set(this.s.notifications.filter(n => n.unread && marked.has(n.id)).map(n => n.id))
    if (unread.size === 0) return Promise.resolve()
    // The items `apply` makes: a refusal puts the dot back only on these very objects. A read that landed meanwhile replaced
    // them, so its answer (read or unread) stands.
    const marked_ = new Set<AgentNotification>()
    return this.write({
      lane: 'notices',
      apply: s => ({ ...s, notifications: s.notifications.map(n => { if (!unread.has(n.id) || !n.unread) return n; const m = { ...n, unread: false }; marked_.add(m); return m }) }),
      send: () => postNoticesRead(this.http, k, [...unread]),
      done: s => s,
      undo: s => ({ ...s, notifications: s.notifications.map(n => (marked_.has(n) ? { ...n, unread: true } : n)) }),
    })
  })

  listFiles = () => this.s.files
  /** A conflict asked for a fresh read: it starts once that write has finished. */
  private libraryRelist = false

  private libraryWrite(k: Contract, asked: string[], to: 'delete' | 'restore'): Promise<void> {
    if (asked.length < 1 || asked.length > 100 || new Set(asked).size !== asked.length) return this.refuseLocal('invalid', 'Choose 1 to 100 files.')
    const ids = to === 'restore' ? asked.filter(id => this.s.gone[id]) : asked
    if (ids.length === 0) return Promise.resolve()
    if (to === 'delete' && ids.some(id => !this.s.files.some(f => f.id === id))) return this.refuseLocal(NOT_FOUND, MESSAGE[NOT_FOUND])
    const there = (s: Slices, id: string) => s.gone[id] ?? s.files.find(f => f.id === id)
    const rowsOf = (s: Slices) => ids.flatMap(id => { const f = there(s, id); return f ? [f] : [] })
    /** The files `rows` put live or gone, whatever side they were on. */
    const place = (s: Slices, rows: readonly LibraryFile[], side: 'live' | 'gone'): Slices => {
      const ours = new Set(rows.map(f => f.id))
      const gone = Object.fromEntries(Object.entries(s.gone).filter(([id]) => !ours.has(id)))
      const files = s.files.filter(f => !ours.has(f.id))
      if (side === 'gone') for (const f of rows) gone[f.id] = f
      return { ...s, gone, files: side === 'live' ? [...files, ...rows].sort(byNewest) : files }
    }
    /** The same files with the revisions `rows` carry, each left on the side it is on. */
    const fold = (s: Slices, rows: readonly LibraryFile[]): Slices => {
      const by = new Map(rows.map(f => [f.id, f]))
      const gone = { ...s.gone }
      for (const id of Object.keys(gone)) { const f = by.get(id); if (f) gone[id] = f }
      return { ...s, gone, files: s.files.map(f => by.get(f.id) ?? f) }
    }
    const after: 'live' | 'gone' = to === 'delete' ? 'gone' : 'live'
    const before: 'live' | 'gone' = to === 'delete' ? 'live' : 'gone'
    const flight = this.libraryInFlight
    for (const id of ids) flight.set(id, (flight.get(id) ?? 0) + 1)
    /** This write's files that a later queued write also names: that write decides their side. */
    const named = () => new Set(ids.filter(id => (flight.get(id) ?? 0) > 1))
    const settle = (s: Slices, rows: readonly LibraryFile[], side: 'live' | 'gone'): Slices => {
      const later = named()
      return place(fold(s, rows.filter(f => later.has(f.id))), rows.filter(f => !later.has(f.id)), side)
    }
    const run = this.write({
      // One lane for every Library write: they leave in order.
      lane: 'library',
      apply: s => place(s, rowsOf(s), after),
      send: () => postLibraryWrite(this.http, k, to, ids.map(id => ({ id, ifRev: there(this.s, id)?.rev ?? 1 }))),
      done: (s, r) => settle(s, r.items, after),
      undo: s => settle(s, rowsOf(s), before),
      onConflict: (s, current) => {
        const c = k.ANSWERS.libraryFiles.safeParse(current)
        this.libraryRelist = true
        return c.success ? fold(s, c.data.items) : s
      },
    })
    const finish = () => {
      for (const id of ids) { const n = (flight.get(id) ?? 1) - 1; if (n > 0) flight.set(id, n); else flight.delete(id) }
      this.libraryWritesDone++
      if (this.libraryRelist) { this.libraryRelist = false; void this.loadLibrary(true) }
    }
    void run.then(finish, finish)
    return run
  }
  deleteFiles = this.needs((k, ids: string[]) => this.libraryWrite(k, ids, 'delete'))
  restoreFiles = this.needs((k, ids: string[]) => this.libraryWrite(k, ids, 'restore'))

  /**
   * Route 58: a snooze or a dismissal (the card leaves at once), or an Undo (`null`: it comes back). `declined` is not handled here, so it
   * is refused. The write carries the record's rev; a refusal puts the card back and a conflict takes the server's
   * record and reads Today again.
   */
  setAside = this.needs((k, id: string, reason: SetAsideReason | null): Promise<void> => {
    if (reason === 'declined') return this.refuse()
    if (reason !== null && !this.s.problems.some(p => p.id === id)) return this.refuseLocal(NOT_FOUND, MESSAGE[NOT_FOUND])
    const me = this.s.me?.memberId ?? ''
    const hide = (s: Slices, why: 'snoozed' | 'dismissed'): Slices => {
      const index = s.problems.findIndex(p => p.id === id)
      if (index < 0) return s
      const at = instantOf(this.now())
      const have = s.aside[id]
      const aside = { ...s.aside, [id]: { reason: why, at, by: me, loggedAt: at, rev: have?.rev ?? 0 } }
      const next = this.withToday(s, s.problems.filter(p => p.id !== id), aside)
      return { ...next, asideStash: { ...next.asideStash, [id]: { problem: s.problems[index], index } } }
    }
    const show = (s: Slices): Slices => {
      const held = s.asideStash[id]
      const have = s.aside[id]
      const problems = held ? [...s.problems.slice(0, held.index), held.problem, ...s.problems.slice(held.index)] : s.problems
      return this.withToday(s, problems, have ? { ...s.aside, [id]: { ...have, reason: null } } : s.aside)
    }
    const held = this.s.asideStash[id] !== undefined
    return this.write({
      lane: `today:${id}`,
      apply: s => (reason === null ? show(s) : hide(s, reason)),
      // The rev as it is when the write leaves (an earlier write on this card may have moved it).
      send: () => putAside(this.http, k, id, reason, this.s.aside[id]?.rev ?? 0),
      // A later write on this card is queued and its change is on screen: take in only the rev the server gave.
      done: (s, record, others) => this.withToday(s, s.problems, { ...s.aside, [id]: others ? { ...(s.aside[id] ?? record), rev: record.rev } : record }),
      undo: (s, before, others) => (others ? s : this.withToday(s, before.problems, before.aside)),
      onConflict: (s, current) => {
        const record = k.ANSWERS.todayAside.safeParse(current)
        void this.loadProblems(true)
        return record.success ? this.withToday(s, s.problems, { ...s.aside, [id]: record.data }) : s
      },
      // An Undo of a card this client doesn't hold (set aside before a reload) brings it back by reading Today again.
      after: reason === null && !held ? () => this.loadProblems(true) : undefined,
    })
  })

  /** Route 86: a routine's own recent runs. A read: it changes nothing on screen, so a failure is the caller's to show. */
  routineRunHistory = (id: string): Promise<RoutineRunHistory> => guard(readRoutineRuns(this.http, id))

  /** Route 54: one Run now; the run heads `routineRuns`. A retry of this call is a new run (a new key). */
  runRoutine = (id: string): Promise<RoutineRun> => guard((async () => {
    if (!this.routineOf(id)) throw this.fail(new AgentError(NOT_FOUND, MESSAGE[NOT_FOUND]))
    try {
      const run = await postRoutineRun(this.http, await this.http.contract(), id, newRunKey())
      this.commit({ ...this.s, state: { ...this.s.state, routineRuns: [run, ...this.s.state.routineRuns] } })
      return run
    } catch (e) {
      throw this.fail(e instanceof AgentError ? HttpAgent.runRefusal(e) : e)
    }
  })())

  /**
   * Routes 55 and 56: delete and Undo, optimistic (`routinesDeleted`), against the routine's rev. Whether it may be deleted
   * or restored is read from the screen's state (an Undo pressed while the delete is still on its way is a restore), and
   * the write queues behind the delete in the routine's lane, sending the rev the delete's answer left.
   */
  private routineRev(k: Contract, id: string, what: 'delete' | 'restore'): Promise<void> {
    const found = this.routineOf(id)
    const shownDeleted = this.s.state.routinesDeleted[id] === true
    if (!found || shownDeleted !== (what === 'restore')) return this.refuseLocal(NOT_FOUND, MESSAGE[NOT_FOUND])
    const mark = (s: Slices, deleted: boolean): Slices => {
      const routinesDeleted = { ...s.state.routinesDeleted }
      if (deleted) routinesDeleted[id] = true; else delete routinesDeleted[id]
      return { ...s, state: { ...s.state, routinesDeleted } }
    }
    /** Where the server has it, from the lists only its answers move (never the screen's optimistic mark). */
    const deletedOnServer = (s: Slices) => s.routinesGone.some(x => x.id === id)
    /**
     * `next` with the screen's mark: as the server has it, unless a later write in this routine's lane is queued, whose
     * mark is on screen (`shown`) and stays until that write settles it.
     */
    const settle = (next: Slices, others: boolean, shown: Slices) => mark(next, others ? shown.state.routinesDeleted[id] === true : deletedOnServer(next))
    return this.write<RoutineState | null>({
      lane: `routine:${id}`,
      apply: s => mark(s, what === 'delete'),
      // Nothing to send when the write ahead of this one in the lane was refused and left the routine where this one
      // would put it (an Undo queued behind a delete that failed): no request, no notice.
      send: async () => (deletedOnServer(this.s) === (what === 'delete') ? null : postRoutineRev(this.http, k, id, what, this.routineOf(id)?.r.rev ?? found.r.rev).catch((e: unknown) => { throw HttpAgent.revRefusal(e) })),
      done: (s, st, others) => settle(st === null ? s : this.withRoutine(s, st.routine, what === 'delete'), others, s),
      undo: (s, _before, others) => settle(s, others, s),
      // A restored routine goes back to its place in the server's order (newest first), which only the list knows.
      after: what === 'restore' ? () => this.loadRoutines(true) : undefined,
      onConflict: (s, current, others) => {
        const st = k.ANSWERS.routineState.safeParse(current)
        // Refused: it's still where it was before this write (deleted for a restore, live for a delete).
        return st.success ? settle(this.withRoutine(s, st.data.routine, what === 'restore'), others, s) : s
      },
    })
  }
  deleteRoutine = this.needs((k, id: string) => this.routineRev(k, id, 'delete'))
  restoreRoutine = this.needs((k, id: string) => this.routineRev(k, id, 'restore'))
}

