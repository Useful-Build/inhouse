// The product's agent client talks to the Worker over HTTP (transport.ts) and streams chat runs over a socket.
// Reads: one fetch per resource on start (`me` and the settings first, `meta`), each with its own `status`. Writes:
// optimistic, then saved; on failure taken back, rejected with the `AgentError` and an `error` notice. The client keeps
// each record's last `rev` and sends it as `ifRev`; a `conflict` puts `current` into the snapshot.
// It imports nothing from the mock or the sample data.
import { instantOf } from '../../lib/format'
import { NOT_FOUND, REASON } from '../../../shared/contract/error-codes'
import { AgentError, CHAT_TITLE_MAX } from '../types'
import type { ResultsAnswer } from '../../../shared/contract/results'
import type { AgentClient, AgentNotification, LinkState, Instant, LibraryFile, PauseState, RefreshList, RoutineRun, BrandSkillVisibility, SkillDef, Trace } from '../types'
import type { ChatSummary } from '../../../shared/contract/chats'
import type { SetAsideReason } from '../../../shared/contract/state'
import type { StartFixResult, TodayAsideReason, TodayFix } from '../../../shared/contract/today'
import type { RoutineRunHistory, RoutineState } from '../../../shared/contract/routines'
import { postDeleted, postOpened, postSessionReset, putPin, putTitle, readChat, readChats, saveChat } from './chats'
import { postNoticesRead } from './bell'
import { postLibraryWrite, reconcileSides } from './library'
import { postFix, putAside } from './today'
import { postSkillDelete, postSkillSharing, readSkillPage } from './skills'
import { readResults } from './results'
import { readUsage } from './usage'
import type { RoutineRunChat } from '../read-parts'
import { newRunKey, postRoutineRev, postRoutineRun, readRoutineRunChat, readRoutineRuns } from './routines'
import { setPause } from './pause'
import { postTurn, postTurnAction, readActiveRuns, readTrace } from './runs'
import { postToolDisconnect, putToolPaused } from './tools'
import { MESSAGE } from './transport'
import type { Contract } from './transport'
import { byRecent, confirmChat, replaceChat, guard, touchedBy, withPaused, byNewest, byDeleted } from './client-shared'
import type { Slices } from './client-shared'
import { HttpAgentWrites, held } from './client-writes'
export { touchedBy } from './client-shared'
export type { HttpAgentOptions } from './client-shared'

export class HttpAgent extends HttpAgentWrites implements AgentClient {

  // ---------- chats, turns and the socket ----------

  /**
   * Each chat whose own save (route 23) is on its way: its title, and the save's place in the chat's write lane. A send
   * that finds only that save in the lane carries the title instead of waiting.
   */
  private readonly saving = new Map<string, { title: string; save: Promise<void> | undefined }>()
  /** Each chat whose first message carried its title (route 29 saves the chat with it): whether that message was taken. */
  private readonly savedByTurn = new Map<string, Promise<boolean>>()

  /** Saves the chat the person started (route 23, idempotent): it shows at once, and a failed save takes it back with a notice. */
  createChat = this.needs((k, chat: Parameters<AgentClient['createChat']>[0]): Promise<void> => {
    const body = k.BODIES.createChat.safeParse(chat)
    if (!body.success) return this.refuseLocal('invalid', 'Check the name of the task.')
    const known = this.s.chats.some(c => c.id === body.data.id)
    // Its maker is in it: opened as it's made, as the server saves it.
    const at = instantOf(this.now())
    const temp: ChatSummary = { id: body.data.id, title: body.data.title, customTitle: null, pinned: false, deleted: false, at, rev: 1, running: false, openedAt: at }
    const saved = this.write({
      lane: `chat:${temp.id}`,
      apply: s => (known ? s : { ...s, chats: [temp, ...s.chats].sort(byRecent) }),
      // A first message that carried the title saved the chat already, whichever answer comes first: the chat exists and
      // its answer is running, so this save failing changes nothing and takes nothing back. The same when the server has
      // listed the chat since: only this save's answer was lost.
      send: () => saveChat(this.http, k, body.data).catch(async (e: unknown) => { if (this.confirmed.has(`chat:${temp.id}`) || await this.savedByTurn.get(temp.id)) return null; throw e }),
      done: (s, c) => (c === null ? s : this.settleChats(s, [confirmChat(this.confirmed, c)])),
      // Its row goes even while a rename waits behind it: left in, it would read as a chat the server has.
      undo: s => (known ? s : { ...s, chats: s.chats.filter(c => c.id !== temp.id) }),
    })
    const mine = { title: temp.title, save: this.lanes.get(`chat:${temp.id}`) }
    this.saving.set(temp.id, mine)
    return guard(saved.finally(() => { if (this.saving.get(temp.id) === mine) { this.saving.delete(temp.id); this.savedByTurn.delete(temp.id) } }))
  })

  /** A new chat's page is open (`prepare` on the chat socket): sent at once on an open socket, else held for its open (stream/socket.ts). */
  prepareChat = (chatId: string, model: string): boolean => this.socket.prepare(chatId, model)

  /** One page of the list, straight from the server (the snapshot keeps the first page; what a page brings is merged in). */
  listChats = async (opts?: Parameters<AgentClient['listChats']>[0]) => {
    const page = await readChats(this.http, opts ?? {})
    // A listing of deleted chats is the server's page only: the main list holds deleted ones already marked, from the writes.
    if (!opts?.deleted) this.patch({ chats: this.mergeChats(page.items, { pinned: page.pinned }) })
    return page
  }
  /**
   * One chat's own answer, merged in when it lands. An answer from before the chat was deleted elsewhere can land after a
   * list read has dropped it: that one is left out, or the deleted chat would come back. A newer rev was restored since.
   * Any other about a chat no longer listed (gone, or held as deleted) may be older or newer than a list read since: the
   * list is asked again.
   */
  private async landChat<T>(id: string, answer: Promise<T>, chatOf: (a: T) => ChatSummary): Promise<T> {
    const holds = () => this.s.chats.some(c => c.id === id)
    const held = holds()
    const { landed } = this.listWrites.chat
    const a = await answer
    const chat = chatOf(a)
    const dropped = held && !holds() && chat.rev <= ((this.confirmed.get(`chat:${id}`) as ChatSummary | undefined)?.rev ?? 0)
    const unsure = !dropped && !this.s.chats.some(c => c.id === id && !c.deleted) && this.listWrites.chat.landed !== landed
    if (!dropped) this.patch({ chats: this.mergeChats([chat]) })
    if (unsure) void this.refreshList('chat', true)
    return a
  }
  getChat = async (id: string, cursor?: string) => {
    // A chat made a moment ago is read after its own save has answered (as a send is), so its history isn't a 404.
    await this.lanes.get(`chat:${id}`)
    return this.landChat(id, readChat(this.http, id, cursor), page => page.chat)
  }
  /**
   * Route 177: the person opened the chat now. Not for a chat made here whose save hasn't answered yet: that save (route
   * 23) marks it opened as it makes it, and a save that fails takes the chat back.
   */
  openedChat = async (id: string): Promise<void> => {
    if (!this.confirmed.has(`chat:${id}`)) return
    await this.lanes.get(`chat:${id}`)
    await this.landChat(id, postOpened(this.http, id), chat => chat)
  }

  /** Chats as the server last confirmed them, once no other write to one is on its way (that one's change is on screen). */
  private settleChats = (s: Slices, kept: readonly ChatSummary[]): Slices => ({ ...s, chats: kept.filter(c => this.writesTo(c.id) < 2).reduce(replaceChat, s.chats).sort(byRecent) })
  /** The same after a refusal. One the server never confirmed goes: its start failed. */
  private unsettleChats = (s: Slices, ids: readonly string[]): Slices => {
    const back = ids.filter(id => this.writesTo(id) < 2)
    const kept = back.flatMap(id => (this.confirmed.get(`chat:${id}`) as ChatSummary | undefined) ?? [])
    return this.settleChats({ ...s, chats: s.chats.filter(c => !back.includes(c.id)) }, kept)
  }
  private chatAs = (s: Slices, c: ChatSummary): Slices => ({ ...s, chats: replaceChat(s.chats, c).sort(byRecent) })
  private chatWrite(id: string, change: (c: ChatSummary) => ChatSummary, send: (k: Contract, rev: number) => Promise<ChatSummary>, k: Contract): Promise<void> {
    const have = this.s.chats.find(c => c.id === id)
    if (!have) return this.refuseLocal(NOT_FOUND, MESSAGE[NOT_FOUND])
    return this.write({
      lane: `chat:${id}`,
      apply: s => this.chatAs(s, change(s.chats.find(c => c.id === id) ?? have)),
      // The rev as it is when the write leaves: an earlier write on this chat has answered by then.
      send: () => send(k, (this.confirmed.get(`chat:${id}`) as ChatSummary | undefined)?.rev ?? this.s.chats.find(c => c.id === id)?.rev ?? have.rev),
      done: (s, c) => this.settleChats(s, [confirmChat(this.confirmed, c)]),
      undo: s => this.unsettleChats(s, [id]),
      onConflict: (s, current) => {
        const c = k.ANSWERS.chat.safeParse(current)
        if (!c.success) return s
        return this.settleChats(s, [confirmChat(this.confirmed, c.data)])
      },
    })
  }
  renameChat = this.needs((k, id: string, title: string | null): Promise<void> => {
    const t = title === null ? null : title.trim().slice(0, CHAT_TITLE_MAX)
    return this.chatWrite(id, c => ({ ...c, customTitle: t || null }), (kk, rev) => putTitle(this.http, kk, id, t || null, rev), k)
  })
  pinChat = this.needs((k, id: string, pinned: boolean): Promise<void> => this.chatWrite(id, c => ({ ...c, pinned }), (kk, rev) => putPin(this.http, kk, id, pinned, rev), k))

  private deleteOrRestore(k: Contract, ids: string[], deleted: boolean): Promise<void> {
    if (ids.length < 1 || ids.length > 50) return this.refuseLocal('invalid', 'Choose 1 to 50 tasks.')
    const own = ids.filter(id => this.s.chats.some(c => c.id === id))
    if (own.length !== ids.length) return this.refuseLocal(NOT_FOUND, MESSAGE[NOT_FOUND])
    const mark = (s: Slices, flag: boolean): Slices => ({ ...s, chats: s.chats.map(c => (ids.includes(c.id) ? { ...c, deleted: flag } : c)) })
    return this.write({
      lane: `chats:${[...ids].sort().join(',')}`,
      field: `chats:${[...ids].sort().join(',')}`,
      apply: s => mark(s, deleted),
      send: () => postDeleted(this.http, k, ids, deleted),
      done: (s, r) => this.settleChats(s, r.items.map(c => confirmChat(this.confirmed, c))),
      undo: s => this.unsettleChats(s, ids),
    })
  }
  deleteChats = this.needs((k, ids: string[]) => this.deleteOrRestore(k, ids, true))
  restoreChats = this.needs((k, ids: string[]) => this.deleteOrRestore(k, ids, false))

  /** The owner's recovery for a damaged session (route 49): the history stays, the next message starts fresh. */
  resetSession = (chatId: string): Promise<void> => guard(postSessionReset(this.http, chatId).then(() => undefined, (e: unknown) => { throw this.fail(e) }))

  /**
   * A message into the chat (route 29). Never waits for the answer. While the chat's own save (`createChat`) is still on
   * its way, the message doesn't wait for it either: it carries the chat's title, and route 29 saves the chat with it when
   * the message gets there first (each save leaves the other's row as it is). Any other write to the chat still on its
   * way (a rename, a pin, a delete, even one queued behind that save) goes first.
   * A refusal rejects with its code and reason and sends no notice: the chat shows the failed message itself, with its
   * own words, and a retry with the same `clientTurnKey` is the same turn.
   */
  send = async (chatId: string, input: Parameters<AgentClient['send']>[1]) => {
    const k = await this.http.contract().catch((e: unknown): never => { console.error('Inhouse: the schemas chunk did not load.', e); throw new AgentError('unavailable', MESSAGE.unavailable) })
    const pending = this.lanes.get(`chat:${chatId}`)
    const save = this.saving.get(chatId)
    const title = save !== undefined && pending === save.save ? save.title : undefined
    if (title === undefined) await pending
    try {
      const posting = postTurn(this.http, k, chatId, input, title)
      if (title !== undefined) this.savedByTurn.set(chatId, posting.then(() => true, () => false))
      const sent = await posting
      // The agent took the message, so it is not paused now: the page read the pause state when it loaded and nothing tells it
      // an Admin resumed since, so the send is the proof. (A send is the one moment the person acts on that state.)
      if (this.s.pause.paused) this.patch({ pause: { paused: false, at: null, by: null } })
      return sent
    } catch (e) {
      if (e instanceof AgentError && HttpAgent.gone(e)) this.failStatus('meta', e)
      // Refused as paused: the page may not know yet (an Admin paused after it loaded), and a known pause may carry another
      // time and person: read the real state, once, instead of guessing it.
      if (e instanceof AgentError && e.reason === REASON.paused) void this.loadPause()
      this.modelRefused(e)
      throw e
    }
  }
  /** Refused for its model: the list this tab holds is older than the team's choice, or than the app, so it's read again and a retry starts on a mode that runs. */
  private modelRefused(e: unknown): void {
    if (e instanceof AgentError && e.reason === REASON.modelOff) void this.refreshModels()
  }
  /** Routes 30 and 31. */
  interrupt = (turnId: string): Promise<void> => guard(postTurnAction(this.http, turnId, 'interrupt').then(() => undefined, (e: unknown) => { throw this.fail(e) }))
  stop = (turnId: string): Promise<void> => guard(postTurnAction(this.http, turnId, 'stop').then(() => undefined, (e: unknown) => { throw this.fail(e) }))
  // Read after the first reads, so the chats the runs belong to are known when the app follows them.
  activeRuns = async (): Promise<Awaited<ReturnType<AgentClient['activeRuns']>>> => {
    await this.whenLoaded()
    // The first read was refused (signed out, not on the team): `whenLoaded` resolves then too,
    // and the start screen is up, so nothing more is asked.
    if (this.s.res.meta.status !== 'ready') return []
    // A run of a chat the first page didn't hold is followed when that chat opens (route 24 names it in `runs`).
    return readActiveRuns(this.http)
  }

  attach = (runId: string, onFrame: Parameters<AgentClient['attach']>[1], fromSeq = 0, onRefused?: Parameters<AgentClient['attach']>[3], onLive?: Parameters<AgentClient['attach']>[4]): (() => void) => {
    const touched = new Set<RefreshList>()
    return this.socket.attach(runId, f => {
      onFrame(f)
      for (const list of touchedBy(f.event)) touched.add(list)
      if (f.event.type === 'run.finished') this.afterRun(touched)
      else if (f.event.type === 'action.updated') { const u = { actionId: f.event.actionId, rev: f.event.rev }; this.actionListeners.forEach(l => l(u)) }
      else if (f.event.type === 'question.updated') { const u = { questionId: f.event.questionId, state: f.event.state }; this.questionListeners.forEach(l => l(u)) }
      // The routines list is read as soon as its card shows, so the card's switch has the routine's live state.
      else if (f.event.type === 'part' && f.event.part.type === 'routine') void this.refreshList('routines', true)
    }, fromSeq, onRefused, onLive)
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
        // As for the sharing below: a refusal older than what a read has shown since says nothing new.
        return skill.success && skill.data.id === id
          ? { ...st, skills: st.skills.map(x => x.id === id && !(x.rev !== undefined && skill.data.rev !== undefined && x.rev > skill.data.rev) ? skill.data : x) }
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
    const lane = `tool:${id}`
    // What a refusal goes back to: with an earlier press still on its way, what shows isn't the server's word.
    if (this.depthOf(lane) === 0) this.confirmed.set(lane, this.s.tools?.details[key]?.paused ?? false)
    return this.write({
      lane,
      apply: s => ({ ...s, tools: withPaused(s.tools, key, paused) }),
      send: async () => putToolPaused(this.http, await this.http.contract(), id, paused),
      done: (s, r, others) => { this.confirmed.set(lane, r.paused); return others ? s : { ...s, tools: withPaused(s.tools, key, r.paused) } },
      undo: s => ({ ...s, tools: withPaused(s.tools, key, this.confirmed.get(lane) === true) }),
    })
  }
  /** The hub account id a tool key names: a connected or being-connected tool's detail, or a catalog tool's. */
  private accountIdOf(key: string): string | undefined {
    return this.s.tools?.details[key]?.accountId ?? this.s.tools?.catalog.find(c => c.k === key)?.accountId
  }
  /**
   * No built-in tool signs in from the page since open-tools T3b: Shopify is the deployment's config, and Slack signs in
   * as a connection by address (its own page). So a connect here is always not found.
   */
  signsInBuiltIns = (): boolean => false
  connectTool = async (_key: string): Promise<{ authorizeUrl: string }> => {
    throw this.fail(new AgentError(NOT_FOUND, MESSAGE[NOT_FOUND]))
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

  /**
   * The Library's page is on screen until the returned function runs. Its files are read as it opens (what was read before
   * stays on screen meanwhile) and again when they change; with the page closed nothing reads them, as a brand's Library
   * can be many pages. A read still out when the page closes finishes, so the next visit has it.
   */
  showLibrary = (): (() => void) => {
    this.libraryShown = true
    void this.whenLoaded()
    void this.libraryVisit()
    return () => { this.libraryShown = false; this.visit = null }
  }
  private visit: Promise<void> | null = null
  /** Whichever asks first starts the visit's read: the app as the page opens, or the page's own code when it's already here. */
  libraryVisit = (): Promise<void> => (this.visit ??= this.s.res.library.status === 'ready' ? this.refresh('library') : this.retry('library'))
  listFiles = () => this.s.files
  private deletedFor: Slices['gone'] | null = null
  private deleted: LibraryFile[] = []
  /** Rebuilt only when `gone` is replaced (every change to it replaces it), so React sees the same array until then. */
  listDeletedFiles = () => {
    if (this.deletedFor !== this.s.gone) { this.deletedFor = this.s.gone; this.deleted = Object.values(this.s.gone).sort(byDeleted) }
    return this.deleted
  }
  /** Route 62 with `deleted=1`: what the server holds as deleted replaces `gone` (so a restore sends each file's own rev), except files the live list has at a newer revision. */
  loadDeletedFiles = async (): Promise<void> => {
    try {
      const rows = await this.readLibrarySide(true)
      if (rows !== null) this.patch(reconcileSides(this.s.files, Object.fromEntries(rows.map(f => [f.id, f]))))
    } catch (e) { throw this.fail(e) }
  }
  /** A conflict asked for a fresh read: it starts once that write has finished. */
  private libraryRelist = false

  /**
   * Rows 65 and 66: the files leave the list (or come back) at once; the write sends each file's `rev` as it is when the
   * write leaves (one lane, so an Undo waits for its delete's answer and sends the rev that answer gave). While a later
   * write in the lane is still on its way, an answer or a refusal only folds in the revisions it carries and leaves the
   * files on the side that later write put them (no blink). A refusal puts the files back with their latest revision. A
   * `conflict` takes the revisions it carries and reads the Library again, so a file someone else deleted doesn't stay.
   * A restore skips ids this client no longer holds as deleted (an Undo joined to a delete that was refused).
   */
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
    const queued = flight.size > 0
    for (const id of ids) flight.set(id, (flight.get(id) ?? 0) + 1)
    /** This write's files that a later queued write also names: that write decides their side. */
    const named = () => new Set(ids.filter(id => (flight.get(id) ?? 0) > 1))
    const settle = (s: Slices, rows: readonly LibraryFile[], side: 'live' | 'gone'): Slices => {
      const later = named()
      return place(fold(s, rows.filter(f => later.has(f.id))), rows.filter(f => !later.has(f.id)), side)
    }
    // A delete shows its time at once; the server's answer brings its own.
    const deletedAt = instantOf(this.now())
    const run = this.write({
      // One lane for every Library write: they leave in order.
      lane: 'library',
      apply: s => place(s, to === 'delete' ? rowsOf(s).map(f => ({ ...f, deletedAt })) : rowsOf(s), after),
      send: () => postLibraryWrite(this.http, k, to, ids.map(id => ({ id, ifRev: there(this.s, id)?.rev ?? 1 }))),
      done: (s, r) => settle(s, r.items, after),
      // Behind another write that was refused too, the files never moved: only the server says which side they are on.
      undo: s => { this.libraryRelist ||= queued; return settle(s, rowsOf(s), before) },
      onConflict: (s, current) => {
        const c = k.ANSWERS.libraryFiles.safeParse(current)
        this.libraryRelist = true
        return c.success ? fold(s, c.data.items) : s
      },
    })
    const finish = () => {
      for (const id of ids) { const n = (flight.get(id) ?? 1) - 1; if (n > 0) flight.set(id, n); else flight.delete(id) }
      this.libraryWritesDone++
      if (this.libraryRelist) { this.libraryRelist = false; void this.refreshList('library', true) }
    }
    void run.then(finish, finish)
    return run
  }
  deleteFiles = this.needs((k, ids: string[]) => this.libraryWrite(k, ids, 'delete'))
  restoreFiles = this.needs((k, ids: string[]) => this.libraryWrite(k, ids, 'restore'))

  /**
   * Route 58: a snooze, a dismissal or a done (the card leaves at once), or an Undo (`null`: it comes back). `declined` is not handled here, so it
   * is refused. The write carries the record's rev; a refusal puts the card back and a conflict takes the server's
   * record and reads Today again.
   */
  setAside = this.needs((k, id: string, reason: SetAsideReason | null, asked: boolean = false, why?: string, ruleId?: string): Promise<void> => {
    if (reason === 'declined') return this.refuse()
    // A card on Today, or one of today's handled cards (read after a reload: All handled's rows) whose reason changes.
    const handledItem = (s: Slices) => s.todayScene.handled.find(h => h.item.id === id)?.item
    if (reason !== null && !this.s.problems.some(p => p.id === id) && !handledItem(this.s)) return this.refuseLocal(NOT_FOUND, MESSAGE[NOT_FOUND])
    const me = this.s.me?.memberId ?? ''
    const hide = (s: Slices, how: TodayAsideReason): Slices => {
      const index = s.problems.findIndex(p => p.id === id)
      const at = instantOf(this.now())
      const have = s.aside[id]
      const aside = { ...s.aside, [id]: { reason: how, ...(how === 'done' ? { asked } : {}), at, by: me, loggedAt: at, rev: have?.rev ?? 0 } }
      // Already handled: only its record changes (the handled list carries it).
      if (index < 0) return handledItem(s) ? this.withToday(s, s.problems, aside) : s
      const next = this.withToday(s, s.problems.filter(p => p.id !== id), aside)
      // A status card (`p_check_…`, TodayItemIdSchema) is never handled: the server's handled list holds the run's own items only.
      const handled = id.startsWith('p_check_') ? next.todayScene.handled : [...next.todayScene.handled, { item: s.problems[index], aside: aside[id] }]
      // Setting a card aside ends its fix: an Undo brings the card back with none.
      const open = { ...s.todayFixes.open }
      delete open[id]
      return { ...next, todayFixes: { ...s.todayFixes, open }, asideStash: { ...next.asideStash, [id]: { problem: s.problems[index], index } }, todayScene: { ...next.todayScene, handled } }
    }
    const show = (s: Slices): Slices => {
      // Set aside in this visit: back where it was. Set aside before a reload: today's handled list holds the card, so it
      // comes back at once (the read after confirms it), never leaving a gap where the page shows neither.
      const fromHandled = handledItem(s)
      const held = s.asideStash[id] ?? (fromHandled && !s.problems.some(p => p.id === id) ? { problem: fromHandled, index: s.problems.length } : undefined)
      const have = s.aside[id]
      const problems = held ? [...s.problems.slice(0, held.index), held.problem, ...s.problems.slice(held.index)] : s.problems
      return this.withToday(s, problems, have ? { ...s.aside, [id]: { ...have, reason: null } } : s.aside)
    }
    const held = this.s.asideStash[id] !== undefined
    return this.write({
      lane: `today:${id}`,
      apply: s => (reason === null ? show(s) : hide(s, reason)),
      // The rev as it is when the write leaves (an earlier write on this card may have moved it).
      send: () => putAside(this.http, k, id, reason, this.s.aside[id]?.rev ?? 0, asked, why, ruleId),
      // A later write on this card is queued and its change is on screen: take in only the rev the server gave.
      done: (s, record, others) => this.withToday(s, s.problems, { ...s.aside, [id]: others ? { ...(s.aside[id] ?? record), rev: record.rev } : record }),
      undo: (s, before, others) => (others ? s : { ...this.withToday(s, before.problems, before.aside), todayScene: before.todayScene, todayFixes: before.todayFixes }),
      onConflict: (s, current) => {
        const record = k.ANSWERS.todayAside.safeParse(current)
        void this.loadProblems()
        return record.success ? this.withToday(s, s.problems, { ...s.aside, [id]: record.data }) : s
      },
      // An Undo of a card this client doesn't hold (set aside before a reload) brings it back by reading Today again.
      after: reason === null && !held ? () => this.loadProblems() : undefined,
    })
  })

  /**
   * Route 179. The card shows the fix at once, this person's or the teammate's who was first (the conflict's record), and
   * Today is read again for the rest. A refusal rejects as it came, for the card to say.
   */
  startFix = (id: string, model: string): Promise<StartFixResult> => held(async () => {
    const k = this.k ?? await this.http.contract()
    const show = (fix: TodayFix) => {
      const { todayFixes } = this.s
      this.patch({ todayFixes: { ...todayFixes, open: { ...todayFixes.open, [id]: fix } } })
      void this.refreshList('problems', true)
    }
    try {
      const started = await this.plain(() => postFix(this.http, k, id, model))
      show({ state: 'working', by: this.s.me?.memberId ?? '', startedAt: instantOf(this.now()), taskId: started.taskId })
      return started
    } catch (e) {
      const theirs = e instanceof AgentError && e.code === 'conflict' ? k.ANSWERS.todayFix.safeParse(e.current) : null
      if (theirs?.success) show(theirs.data)
      else if (e instanceof AgentError && e.code === NOT_FOUND) void this.refreshList('problems', true)
      this.modelRefused(e)
      throw e
    }
  })

  /** Route 42, an earlier month: read when the Usage page's picker first asks for it. */
  loadUsageMonth = (month: string): Promise<void> => {
    if (this.s.usageMonths.some(m => m.monthKey === month)) return Promise.resolve()
    const running = this.monthReads.get(month)
    if (running) return running
    const p = this.readUsageMonth(month).finally(() => { this.monthReads.delete(month) })
    this.monthReads.set(month, p)
    return p
  }
  /** The earlier months on their way, by month: one left and picked again joins its read. */
  private monthReads = new Map<string, Promise<void>>()
  private async readUsageMonth(month: string): Promise<void> {
    try {
      const read = await readUsage(this.http, month)
      this.patch({ usageMonths: [...this.s.usageMonths.filter(m => m.monthKey !== month), read] })
    } catch (e) {
      // The page says so in place, so no notice.
      if (e instanceof AgentError && HttpAgent.gone(e)) this.failStatus('meta', e)
      throw e
    }
  }

  /** Route 86: a routine's own recent runs. A read: it changes nothing on screen, so a failure is the caller's to show. */
  /** Route 190. */
  results = (period: string): Promise<ResultsAnswer> => guard(readResults(this.http, period))
  routineRunHistory = (id: string): Promise<RoutineRunHistory> => guard(readRoutineRuns(this.http, id))
  /** Route 175: one run's chat, read-only. A read, like route 86. */
  routineRunChat = (id: string, chatId: string, cursor?: string): Promise<RoutineRunChat> => guard(readRoutineRunChat(this.http, id, chatId, cursor))

  /** Route 54: one Run now; the run heads `routineRuns`. A retry of this call is a new run (a new key). */
  runRoutine = (id: string): Promise<RoutineRun> => guard(held(async () => {
    if (!this.routineOf(id)) throw this.fail(new AgentError(NOT_FOUND, MESSAGE[NOT_FOUND]))
    try {
      const run = await postRoutineRun(this.http, await this.http.contract(), id, newRunKey())
      this.commit({ ...this.s, state: { ...this.s.state, routineRuns: [run, ...this.s.state.routineRuns] } })
      return run
    } catch (e) {
      throw this.fail(e instanceof AgentError ? HttpAgent.runRefusal(e) : e)
    }
  }))

  /**
   * Routes 55 and 56: delete and Undo, optimistic (`routinesDeleted`), against the routine's rev. Whether it may be deleted
   * or restored is read from the screen's state (an Undo pressed while the delete is still on its way is a restore), and
   * the write queues behind the delete in the routine's lane, sending the rev the delete's answer left.
   */
  private routineRev(k: Contract, id: string, what: 'delete' | 'restore'): Promise<void> {
    const found = this.routineOf(id)
    const shownDeleted = this.s.state.routinesDeleted[id] === true
    if (!found || this.s.state.routinesPurged[id] || shownDeleted !== (what === 'restore')) return this.refuseLocal(NOT_FOUND, MESSAGE[NOT_FOUND])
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
    let notFound = false
    return this.write<RoutineState | null>({
      lane: `routine:${id}`,
      apply: s => mark(s, what === 'delete'),
      // Nothing to send when the write ahead of this one in the lane was refused and left the routine where this one
      // would put it (an Undo queued behind a delete that failed): no request, no notice.
      send: async () => (deletedOnServer(this.s) === (what === 'delete') ? null : postRoutineRev(this.http, k, id, what, this.routineOf(id)?.r.rev ?? found.r.rev).catch((e: unknown) => {
        if (e instanceof AgentError && e.code === NOT_FOUND) {
          notFound = true
          this.listWrites.routines.dirty = true
        }
        throw HttpAgent.revRefusal(e)
      })),
      done: (s, st, others) => settle(st === null ? s : this.withRoutine(s, st.routine, what === 'delete'), others, s),
      undo: (s, _before, others) => {
        // A 404 means the routine is already on the side this write asked for (someone else restored or deleted it):
        // move it there in the server lists so a queued write behind this one doesn't skip sending.
        const r = notFound ? (what === 'restore' ? s.routinesGone : s.routines).find(x => x.id === id) : undefined
        return settle(r ? this.withRoutine(s, r, what === 'delete') : s, others, s)
      },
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

  /**
   * Route 194: a deleted routine removed for good, optimistic (`routinesPurged`), against its rev. In the routine's lane, so
   * one pressed while the delete is still on its way sends the rev the delete's answer left.
   */
  purgeRoutine = this.needs((k, id: string): Promise<void> => {
    const found = this.routineOf(id)
    if (!found || !this.s.state.routinesDeleted[id] || this.s.state.routinesPurged[id]) return this.refuseLocal(NOT_FOUND, MESSAGE[NOT_FOUND])
    /** Not removed after all: listed as deleted again, if the server still has it so (the delete ahead of this may have failed). */
    const back = (s: Slices): Slices => {
      const routinesPurged = { ...s.state.routinesPurged }
      const routinesDeleted = { ...s.state.routinesDeleted }
      delete routinesPurged[id]
      if (!s.routinesGone.some(x => x.id === id)) delete routinesDeleted[id]
      return { ...s, state: { ...s.state, routinesPurged, routinesDeleted } }
    }
    return this.write({
      lane: `routine:${id}`,
      apply: s => ({ ...s, state: { ...s.state, routinesPurged: { ...s.state.routinesPurged, [id]: true as const } } }),
      send: () => postRoutineRev(this.http, k, id, 'purge', this.routineOf(id)?.r.rev ?? found.r.rev).catch((e: unknown) => {
        // Someone restored or removed it first: the list says which.
        if (e instanceof AgentError && e.code === NOT_FOUND) this.listWrites.routines.dirty = true
        throw e
      }),
      done: s => ({ ...s, routinesGone: s.routinesGone.filter(x => x.id !== id) }),
      undo: back,
      onConflict: (s, current) => {
        const st = k.ANSWERS.routineState.safeParse(current)
        return st.success ? this.withRoutine(s, st.data.routine, true) : s
      },
    })
  })
}

