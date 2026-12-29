// The UI session the store saves, and reading it back (only known shapes).
import { agent, demo } from '../agent'
import type { Attachment, ChatMessage, Instant, MessagePart } from '../agent/types'
import { RELOAD_NOTE } from '../screens/chat/notes'
import { withoutPending } from './pending-files'
import { shownClock, shownDateTimeIn, shownTimeOn } from '../agent/upgrade-times'
import { instantOf } from '../lib/format'
import { STARTED_CHAT_PREFIX } from './chatIds'
import { NEW_TASK, openChatKey, without, composerKey, own } from './store-types'
import type { AttachedCard, ChatEntry, ChatAdds, ComposerDraft, LibraryView, QueuedMsg, SavedStep, UiState } from './store-types'
import { LOCAL, demoTime, initialUi, msgId } from './store-helpers'
import { forgetSignedIn } from '../shell/start-screen'
import { forgetChatSnapshot } from './chat-snapshot'
import { FIGURE_SIZES_KEY } from '../screens/chat/markdown/figure-cache'
import { CREW_KEY } from '../screens/chat/crew-key'
import { forgetUnread } from './unread'

// ---------- memory ----------
// What the person was doing survives a reload. Saved on change (debounced) and on pagehide.
// The demo keeps it until Reset demo: the chats they started, what they added to every chat, the composer drafts, the
// model pick, their thumbs, the Library view and a card of questions answered part way. Its agent holds chats in memory only, so they live here. Runs aren't
// saved: a chat that was answering gets RELOAD_NOTE when the page loads again.
// The product keeps ids, drafts and view choices only: the composer drafts, the words of the queue the server doesn't hold, the
// model pick, their thumbs, the Library view, which messages they deleted and a card of questions answered part way (its
// options by index, never the agent's words). A chat started here stays (id, title, time)
// only until the server confirms its create, and a question whose send failed or hasn't answered is kept with the queue, so a
// reload in that moment loses neither. Never a chat's messages or a run: the server has them and the page reads them
// again (its runs go on through a reload). The saved session is the signed-in member's: Sign out removes it (and stops
// every tab loaded before it from saving), and so does another member signing in.

export const SESSION_KEY = 'inhouse.ui.session.v1'
interface SavedSession {
  started: ChatEntry[]
  /** Every chat's additions, the open one's too, by chat id. */
  chats: Record<string, ChatAdds>
  todayDraft: string
  /** The card attached to Today's composer, kept with its draft. */
  todayAbout: AttachedCard | null
  /** The composers' drafts by composerKey(); 'today' holds only Today's files (its text is `todayDraft`). */
  drafts: Record<string, ComposerDraft>
  modelSel: string | null
  feedback: Record<string, 'up' | 'down'>
  libraryView: LibraryView
  /** The chats that were answering when this was saved. */
  answering: string[]
  /** Each chat's queued messages, the ones sent into its run first (a reload stops the run before it answers them). */
  queued: Record<string, QueuedMsg[]>
  /** Each card of several questions answered part way, by question id (`UiState.questionSteps`). */
  questionSteps: Record<string, SavedStep[]>
  /** The product's: the member the session belongs to. */
  member?: string
}

type Rec = Record<string, unknown>
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v)
const isStr = (v: unknown): v is string => typeof v === 'string'
const isAtt = (v: unknown): v is Attachment => isRec(v) && isStr(v.name) && isStr(v.meta) && isStr(v.icon)
const isAtts = (v: unknown): v is Attachment[] => Array.isArray(v) && v.every(isAtt)
const isAbout = (v: unknown): v is AttachedCard => isRec(v) && isStr(v.id) && isStr(v.title) && isStr(v.quote) && isStr(v.question) && (v.task === null || isStr(v.task))
/** The saved attached card, rebuilt from its five known fields; a malformed one is dropped. */
const aboutOf = (v: unknown): AttachedCard | null => (isAbout(v) ? { id: v.id, title: v.title, quote: v.quote, task: v.task, question: v.question } : null)
const isRow = (r: unknown) => isRec(r) && ['order', 'age', 'why', 'value'].every(k => isStr(r[k]))
const isTable = (t: unknown) => isRec(t) && isStr(t.title) && isStr(t.summary) && (t.icon === undefined || isStr(t.icon))
  && Array.isArray(t.rows) && t.rows.every(isRow) && Array.isArray(t.sources) && t.sources.every(isStr)
const PART_OK: Record<MessagePart['type'], (p: Rec) => boolean> = {
  text: p => isStr(p.text),
  table: p => isTable(p.table),
  approval: p => isStr(p.problemId),
  routine: p => isRec(p.routine) && ['id', 'name', 'freq', 'day', 'note'].every(k => isStr((p.routine as Rec)[k])) && isClock((p.routine as Rec).time) && isInstant((p.routine as Rec).next),
  skill: p => isRec(p.skill) && ['name', 'desc', 'tools', 'mode'].every(k => isStr((p.skill as Rec)[k])),
  workRow: p => isStr(p.text) && isInstant(p.at),
  notInThisStage: p => isStr(p.text),
  error: p => isStr(p.text) && isStr(p.retryQuestion),
  suggestions: p => Array.isArray(p.questions) && p.questions.every(isStr),
  // No screen draws this part yet.
  ask: p => isStr(p.actionId),
  question: p => isStr(p.questionId),
  memory: p => isRec(p.rule) && isStr(p.rule.key) && Number.isInteger(p.rule.rev) && isStr(p.rule.text) && (p.rule.was === undefined || isStr(p.rule.was)),
  // A part this build doesn't know, stored or live (http/schemas.ts): never kept, as the build after a reload may know it.
  unknown: () => false,
}
const isPart = (v: unknown): v is MessagePart => isRec(v) && Object.hasOwn(PART_OK, v.type as string) && PART_OK[v.type as MessagePart['type']](v)
const isMsg = (m: unknown): m is ChatMessage => {
  if (!isRec(m) || !isStr(m.id)) return false
  if (m.role === 'user') return isStr(m.text) && (m.quote === undefined || isStr(m.quote)) && (m.atts === undefined || isAtts(m.atts)) && (m.at === undefined || isInstant(m.at))
  if (m.role === 'event') return isStr(m.text)
  if (m.role === 'agent') return isStr(m.trace) && isPart(m.part) && (m.model === undefined || isStr(m.model)) && (m.at === undefined || isInstant(m.at))
  return false
}
const isInstant = (v: unknown): v is Instant => isRec(v) && isStr(v.iso) && typeof v.ms === 'number' && Date.parse(v.iso) === v.ms
const isClock = (v: unknown) => isRec(v) && Number.isInteger(v.hour) && Number.isInteger(v.minute)
/**
 * A message saved before times were stored as instants, in today's shape: an answer's `at` was epoch ms, a routine card's time and next run and
 * a work row's time were saved as they showed ("7:00 AM", "Next run Tue, Nov 17 at 7:00 AM"), on the demo clock's day.
 * Anything else is returned as it is, for `isMsg` to judge.
 */
const upgradeMsg = (m: unknown): unknown => {
  if (!isRec(m) || m.role !== 'agent') return m
  const base = demoTime()
  let out: Rec = typeof m.at === 'number' && Number.isFinite(m.at) ? { ...m, at: instantOf(m.at) } : m
  const p = out.part
  if (isRec(p) && p.type === 'workRow' && isStr(p.time)) {
    const { time, ...rest } = p
    const at = shownTimeOn(time, base)
    if (at) out = { ...out, part: { ...rest, at } }
  }
  if (isRec(p) && p.type === 'routine' && isRec(p.routine) && isStr(p.routine.time) && isStr(p.routine.next)) {
    const time = shownClock(p.routine.time), next = shownDateTimeIn(p.routine.next, base)
    if (time && next) out = { ...out, part: { ...p, routine: { ...p.routine, time, next } } }
  }
  return out
}
const isQueued = (v: unknown): v is QueuedMsg => isRec(v) && isStr(v.id) && isStr(v.text) && (v.quote === undefined || isStr(v.quote))
  && (v.atts === undefined || isAtts(v.atts)) && (v.model === null || isStr(v.model))
const isStep = (v: unknown): v is SavedStep => (Number.isInteger(v) && (v as number) >= 0) || (isRec(v) && isStr(v.text))
const isAdds = (v: unknown): v is ChatAdds => isRec(v) && Array.isArray(v.extras) && isRec(v.hidden)
/**
 * The saved Library view. 'list' stays the list; anything else is the gallery, which replaced the masonry and grid
 * views: a session saved before then ('masonry', 'grid') opens on the gallery, as does a value it can't read.
 */
export const libraryViewOf = (raw: unknown): LibraryView => (raw === 'list' ? 'list' : 'gallery')

// ---------- two tabs ----------
// Each tab saves the session as it has it, and another tab's save is under it in storage. So a save keeps what this tab
// changed since it last read or wrote the session (`base`) and the stored values of everything else: a draft typed in
// one tab survives a save from the other. A key this tab removed (a sent draft) stays removed.

/** The session as this tab last read or wrote it, the merge's base: none saved reads as `NOTHING`. Null after Reset
 *  demo, when the next save writes this tab's whole. */
let base: SavedSession | null = null
/** The product's: the member this tab's session belongs to, the saved one's and then whoever signs in. Null until known. */
let owner: string | null = null
/** Signed out here, or in another tab after this page loaded: this tab saves nothing more. */
let ended = false
/** The product: when this browser last signed out (epoch ms). A tab loaded before then saves nothing more. */
const SIGNED_OUT_KEY = 'inhouse.ui.signedOut'
/** When this page read its session: a sign-out after it ends this tab's saves. */
let loadedAt = 0
/** The product: the member the session this page read was saved for (`owner` moves on to whoever signs in). */
let loadedFor: string | null = null
const NOTHING: SavedSession = { started: [], chats: {}, todayDraft: '', todayAbout: null, drafts: {}, modelSel: null, feedback: {}, libraryView: 'gallery', answering: [], queued: {}, questionSteps: {} }
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/** A record key by key: this tab's value where it changed it since `was`, else the stored one. Keys are own keys only. */
function mergeRecord(was: Rec, mine: Rec, theirs: unknown): Rec {
  const out = new Map(Object.entries(isRec(theirs) ? theirs : {}))
  for (const k of new Set([...Object.keys(was), ...Object.keys(mine)])) {
    if (same(was[k], mine[k])) continue
    if (Object.hasOwn(mine, k)) out.set(k, mine[k])
    else out.delete(k)
  }
  return Object.fromEntries(out)
}
/** A list as a record by `key`, merged as one, in this tab's order then the stored list's others. */
function mergeList<T>(was: T[], mine: T[], theirs: unknown, key: (x: T) => string): unknown[] {
  const byKey = (list: unknown[]) => Object.fromEntries(list.map(x => [key(x as T), x]))
  const stored = Array.isArray(theirs) ? theirs.filter(x => (typeof x === 'string' || isRec(x)) && isStr(key(x as T))) : []
  const merged = mergeRecord(byKey(was), byKey(mine), byKey(stored))
  const order = [...mine.map(key), ...stored.map(x => key(x as T))]
  return [...new Set(order)].filter(k => Object.hasOwn(merged, k)).map(k => merged[k])
}

/** Each chat's waiting messages, merged by message: this tab's (but one another tab took out since), then those another tab added. */
function mergeQueued(was: SavedSession['queued'], mine: SavedSession['queued'], theirs: unknown): Rec {
  const saved = isRec(theirs) ? theirs : {}
  const has = (list: unknown[], id: unknown) => list.some(q => isRec(q) && q.id === id)
  return Object.fromEntries([...new Set([...Object.keys(saved), ...Object.keys(mine)])].flatMap(chat => {
    const before = own(was, chat) ?? [], here = own(mine, chat) ?? [], list = own(saved, chat)
    const stored = Array.isArray(list) ? list.filter(isRec) : []
    const out = [...here.filter(q => !has(before, q.id) || has(stored, q.id)), ...stored.filter(q => !has(before, q.id) && !has(here, q.id))]
    return out.length ? [[chat, out]] : []
  }))
}

/** What a save writes: `mine` over the stored session (`theirs`, unread JSON) for what this tab changed since `was`. */
export function mergeSession(was: SavedSession, mine: SavedSession, theirs: unknown): unknown {
  if (!isRec(theirs)) return mine
  const value = <K extends keyof SavedSession>(k: K) => (same(was[k], mine[k]) ? theirs[k] : mine[k])
  return {
    ...mine,
    started: mergeList(was.started, mine.started, theirs.started, c => c.id),
    chats: mergeRecord(was.chats, mine.chats, theirs.chats),
    todayDraft: value('todayDraft'),
    todayAbout: value('todayAbout'),
    drafts: mergeRecord(was.drafts, mine.drafts, theirs.drafts),
    modelSel: value('modelSel'),
    feedback: mergeRecord(was.feedback, mine.feedback, theirs.feedback),
    libraryView: value('libraryView'),
    answering: mergeList(was.answering, mine.answering, theirs.answering, id => id),
    queued: mergeQueued(was.queued, mine.queued, theirs.queued),
    questionSteps: mergeRecord(was.questionSteps, mine.questionSteps, theirs.questionSteps),
  }
}

/**
 * The product's session as saved: no chat content, whatever another tab's save it was merged over held. A chat keeps
 * only which messages the person deleted; a started chat only its id, title and time until its create is confirmed
 * (`made`); a queued message only the person's words and model, and whether it had a quote or files (never which); a draft only its words;
 * the card attached on Today only its id, task and question.
 */
function withoutContent<T extends SavedSession | Rec>(v: T): T {
  const chats = Object.entries(isRec(v.chats) ? v.chats : {}).flatMap(([id, c]) => {
    const hidden = Object.fromEntries(Object.entries(isRec(c) && isRec(c.hidden) ? c.hidden : {}).filter(([, x]) => x === true))
    return Object.keys(hidden).length ? [[id, { extras: [], hidden }]] : []
  })
  const started = (Array.isArray(v.started) ? v.started : []).flatMap(c => (isRec(c) && c.made !== true ? [{ id: c.id, title: c.title, at: c.at }] : []))
  const queued = Object.entries(isRec(v.queued) ? v.queued : {}).map(([id, list]) =>
    [id, (Array.isArray(list) ? list : []).flatMap(q => (isRec(q) ? [{ id: q.id, text: q.text, model: q.model,
      ...(q.lostFiles === true || (Array.isArray(q.atts) && q.atts.length > 0) ? { lostFiles: true } : {}), ...(q.lostQuote === true || q.quote ? { lostQuote: true } : {}) }] : []))])
  const drafts = Object.entries(isRec(v.drafts) ? v.drafts : {}).flatMap(([k, d]) => (isRec(d) && isStr(d.text) && d.text ? [[k, { text: d.text, atts: [] }]] : []))
  // The attached card keeps which card and the question only: its title and facts come back from the live card.
  const about = isRec(v.todayAbout) ? { id: v.todayAbout.id, title: '', quote: '', task: v.todayAbout.task, question: v.todayAbout.question } : null
  return { ...v, started, answering: [], chats: Object.fromEntries(chats), drafts: Object.fromEntries(drafts), queued: Object.fromEntries(queued), todayAbout: about }
}
/** The member a stored session (unread JSON) belongs to. */
const memberOf = (stored: unknown) => (isRec(stored) ? stored.member : undefined)

/** Saves `mine` merged over what another tab saved meanwhile (`mergeSession`). Throws when storage refuses. */
export function writeSession(mine: SavedSession): void {
  if (ended) return
  if (demo === null) {
    // Saved for a known member only: until one is, no page shows, so nothing the person did needs keeping.
    if (owner === null) return
    // Signed out in another tab after this page loaded: this tab's copy is that person's, and it is never saved again.
    if (Number(localStorage.getItem(SIGNED_OUT_KEY)) > loadedAt) { ended = true; return }
  }
  let stored: unknown = null
  try { stored = JSON.parse(localStorage.getItem(SESSION_KEY) ?? 'null') } catch { stored = null }
  // The product merges only over its own member's session: one with no member is an older build's, and its content stays out.
  if (demo === null && memberOf(stored) !== owner) stored = null
  const out = base === null ? mine : mergeSession(base, mine, stored) as Rec
  localStorage.setItem(SESSION_KEY, JSON.stringify(demo === null ? { ...withoutContent(out), member: owner } : out))
  base = mine
}

/** Reset demo, or another member: the saved session goes, and the next save writes this tab's whole. */
export function forgetSession(): void {
  base = null
  localStorage.removeItem(SESSION_KEY)
  // The helpers' kept colours name the tools the person connected.
  sessionStorage.removeItem(CREW_KEY)
}

/**
 * Sign out: the saved session goes, and this tab saves nothing more (a copy of the page the browser restores is signed
 * out too). The time it signed out ends the saves of every other tab loaded before it, at their next save.
 */
export function endSession(): void {
  ended = true
  // The next load shows the plain loading screen, not the shell's frame for someone who signed out.
  forgetSignedIn()
  // Nor does it paint the last member's chat titles.
  forgetChatSnapshot()
  // Before the session goes, so another tab's save can't write it back in between.
  localStorage.setItem(SIGNED_OUT_KEY, String(Date.now()))
  forgetSession()
  // The diagram sizes kept across tabs (hashes and two numbers each) go with the person.
  localStorage.removeItem(FIGURE_SIZES_KEY)
  // The tasks not read yet stop being marked, and no task is saved as opened.
  forgetUnread()
}

/**
 * The product: the member signed in, once known. True when the session in memory was another member's: the saved one is
 * removed (unless another tab already saved the new member's), and the caller empties the person's fields. The first
 * member known owns a session that had none.
 */
export function claimSession(member: string): boolean {
  const other = owner !== null && owner !== member
  if (other) {
    let stored: unknown = null
    try { stored = JSON.parse(localStorage.getItem(SESSION_KEY) ?? 'null') } catch { stored = null }
    if (memberOf(stored) !== member) localStorage.removeItem(SESSION_KEY)
    base = NOTHING
  }
  // Another member's kept helper colours go: a sign-out in another tab can't reach this tab's storage.
  if (!sessionStorage.getItem(CREW_KEY)?.includes(`"${member}"`)) sessionStorage.removeItem(CREW_KEY)
  owner = member
  return other
}

/**
 * The product: the session follows who is signed in. Once the agent knows the member, a session that was another
 * member's is removed and `onOther` empties what it put in this tab (no page shows before then, so none of it was seen).
 * A member who changes after this page knew one (signed in as someone else in another tab) reloads it instead: the
 * page showed the one before, and what it holds in memory (cards, steps, live runs) is theirs. It saves nothing more.
 */
export function followMember(onOther: () => void, reload: () => void = () => location.reload()): void {
  let known: string | undefined, reloading = false
  const check = () => {
    const member = agent.read().resources.meta.status === 'ready' ? agent.me()?.memberId : undefined
    if (member === undefined || reloading) return
    // Before the `ended` check: a sign-out in another tab ends this tab's saves, and the sign-in after it must still reload.
    if (known !== undefined && known !== member) { reloading = ended = true; reload(); return }
    if (ended) return
    known = member
    if (claimSession(member)) onOther()
  }
  agent.subscribe(check)
  // The agent may know the member already: no change would come to say so, and this page would save nothing.
  check()
}

/**
 * The product: runs `then` once, when the first chat list is read (or failed) and the member is known, with the chat ids
 * the agent holds then; never when the member signed in isn't the one the session was saved for (their chats are theirs).
 */
export function afterChatsRead(then: (listed: Set<string>) => void): void {
  let done = false
  const check = () => {
    const res = agent.read().resources
    // A failed `/api/me` never reaches 'ready': recovery waits for the next load, never runs for an unknown account.
    if (done || res.chat.status === 'loading' || res.meta.status !== 'ready') return
    done = true
    off()
    if (agent.me()?.memberId === loadedFor) then(new Set(agent.allChatIds()))
  }
  const off = agent.subscribe(check)
  // The caller starts recovery while the store is being created, before `get()` exists. When the lists were already read,
  // no later change would come, so check once as soon as the store exists.
  queueMicrotask(check)
}

const OWN_FIELDS = ['started', 'drafts', 'todayDraft', 'todayAbout', 'chatDraft', 'atts', 'replyTo', 'modelSel', 'feedback', 'libraryView', 'queued', 'stash', 'extras', 'hidden', 'questionSteps'] as const
/** The person's own fields as a store starts with none saved: what another member's session put there goes. */
export function ownFieldsEmpty(): Partial<UiState> {
  const fresh = initialUi()
  return Object.fromEntries(OWN_FIELDS.map(k => [k, fresh[k]]))
}

/** The saved session, keeping only known shapes and chats that exist. Null when nothing was saved. */
export function loadSession(): SavedSession | null {
  let loaded = readSession()
  // The product: a session saved with no member is from before sessions had one, and may hold chat text. It goes.
  if (demo === null && loaded !== null && loaded.member === undefined) {
    localStorage.removeItem(SESSION_KEY)
    loaded = null
  }
  owner = loaded?.member ?? null
  loadedFor = owner
  loadedAt = Date.now()
  base = loaded ?? NOTHING
  return loaded
}

function readSession(): SavedSession | null {
  let raw: unknown
  try { raw = JSON.parse(localStorage.getItem(SESSION_KEY) ?? 'null') }
  catch (e) { console.warn('Inhouse: could not read the saved session, starting fresh.', e); return null }
  if (!isRec(raw)) return null
  const started = (Array.isArray(raw.started) ? raw.started : [])
    .flatMap((c): ChatEntry[] => {
      if (!isRec(c) || !isStr(c.id) || !isStr(c.title) || !c.id.startsWith(STARTED_CHAT_PREFIX)) return []
      // Saved before times were stored as instants: the time it showed ("8:00 AM"), started on the demo clock's day.
      const at = isInstant(c.at) ? c.at : isStr(c.at) ? shownTimeOn(c.at, demoTime()) : null
      return at ? [{ id: c.id, title: c.title, at }] : []
    })
  const data = agent.read()
  // Every chat the agent has in any scenario, not only the one showing: a reload on First day or Loading (no chats)
  // keeps what the person added to the sample chats for when they switch back.
  const known = new Set([...started.map(c => c.id), ...agent.allChatIds()])
  // The product reads its chats after the app starts: with none known yet a saved chat id can't be checked and is kept,
  // as the model pick is (a draft for a chat that's gone never shows). Its saves hold no chat content to read back.
  const product = demo === null
  const exists = (id: string) => product || known.has(id)
  // Built from entries, so an id like "__proto__" (unchecked in the product) is an own key and never the prototype.
  const chats: Record<string, ChatAdds> = Object.fromEntries(Object.entries(isRec(raw.chats) ? raw.chats : {}).flatMap(([id, c]) => {
    if (!exists(id) || !isAdds(c)) return []
    const extras = c.extras.map(upgradeMsg).filter(isMsg).map(m => (m.role === 'user' && m.atts ? { ...m, atts: withoutPending(m.atts) } : m))
    // A message it can't read (or convert from before times were stored as instants) is dropped, and said so.
    if (extras.length < c.extras.length) console.warn(`Inhouse: dropped ${c.extras.length - extras.length} saved message(s) it could not read in chat ${id}.`)
    return [[id, { extras, hidden: Object.fromEntries(Object.entries(c.hidden).filter(([, v]) => v === true)) as Record<string, true> }]]
  }))
  const drafts: Record<string, ComposerDraft> = Object.fromEntries(Object.entries(isRec(raw.drafts) ? raw.drafts : {}).flatMap(([k, d]) =>
    ((k === 'today' || k === NEW_TASK || exists(k)) && isRec(d) && isStr(d.text) && isAtts(d.atts) ? [[k, { text: d.text, atts: withoutPending(d.atts) }]] : [])))
  return {
    started, chats, drafts,
    todayDraft: isStr(raw.todayDraft) ? raw.todayDraft : '',
    todayAbout: aboutOf(raw.todayAbout),
    // The choice is the person's, kept in this browser like a draft. The product reads its models after the app starts, so with none
    // known yet the saved id can't be checked and is kept; `activeMode` falls back to the default for one the team can't use, and
    // a send names the mode it resolved, never the raw id.
    modelSel: isStr(raw.modelSel) && (data.models.length === 0 || data.models.some(m => m.id === raw.modelSel)) ? raw.modelSel : null,
    feedback: Object.fromEntries(Object.entries(isRec(raw.feedback) ? raw.feedback : {}).filter(([, v]) => v === 'up' || v === 'down')) as SavedSession['feedback'],
    libraryView: libraryViewOf(raw.libraryView),
    answering: (Array.isArray(raw.answering) ? raw.answering : []).filter((id): id is string => isStr(id) && exists(id)),
    queued: Object.fromEntries(Object.entries(isRec(raw.queued) ? raw.queued : {}).flatMap(([id, list]) => {
      const ok = exists(id) && Array.isArray(list) ? list.filter(isQueued) : []
      // A model the team can't use any more falls back to the default (kept while the models aren't read yet, as above); the reload
      // stopped the answer, so each waits paused.
      return ok.length ? [[id, ok.map(q => ({ id: q.id, text: q.text, quote: q.quote, atts: q.atts && withoutPending(q.atts), paused: true as const,
        ...(q.lostFiles === true ? { lostFiles: true as const } : {}), ...(q.lostQuote === true ? { lostQuote: true as const } : {}),
        model: q.model !== null && (data.models.length === 0 || data.models.some(m => m.id === q.model)) ? q.model : null }))]] : []
    })),
    questionSteps: Object.fromEntries(Object.entries(isRec(raw.questionSteps) ? raw.questionSteps : {})
      .flatMap(([id, list]) => (Array.isArray(list) && list.length > 0 && list.every(isStep) ? [[id, list]] : []))),
    ...(product && isStr(raw.member) ? { member: raw.member } : {}),
  }
}

/** The store's starting state from a saved session. The first chat to open (no id yet means the newest) gets its additions in `extras`. */
export function restoreSession(saved: SavedSession | null): { ui: Partial<UiState>; started?: ChatEntry[]; noted?: boolean } {
  if (!saved) return { ui: {} }
  const chats = { ...saved.chats }
  for (const id of saved.answering) {
    const c = chats[id] ?? { extras: [], hidden: {} }
    chats[id] = { ...c, extras: [...c.extras, { id: msgId(), role: 'event', text: RELOAD_NOTE }] }
  }
  const open = openChatKey({ fresh: false, chatId: null }, agent.read())
  const here = open === null ? undefined : chats[open]
  const stash = open === null ? chats : without(chats, open)
  const { today, ...drafts } = saved.drafts
  return {
    started: saved.started,
    noted: saved.answering.length > 0,
    ui: {
      // The open chat by its id, so a scenario switch never moves the open chat under its saved additions.
      chatId: open, started: saved.started, stash, extras: here?.extras ?? [], hidden: here?.hidden ?? {},
      todayDraft: saved.todayDraft, todayAbout: saved.todayAbout, atts: today?.atts ?? [], drafts,
      modelSel: saved.modelSel, feedback: saved.feedback, libraryView: saved.libraryView, queued: saved.queued,
      questionSteps: saved.questionSteps,
    },
  }
}

const SESSION_FIELDS = ['started', 'stash', 'extras', 'hidden', 'todayDraft', 'todayAbout', 'chatDraft', 'drafts', 'atts', 'modelSel', 'feedback', 'libraryView', 'chatId', 'fresh', 'page', 'chatList', 'queued', 'questionSteps'] as const
/** Only which chats are answering and what was sent into them is saved, so a thinking step (a new `runs` object) doesn't schedule a save. */
const answeringKey = (s: UiState) => Object.entries(s.runs).map(([id, r]) => `${id}:${r.sent.map(x => x.id).join(',')}`).join('\n')
/** What the message in the thread doesn't say of each question whose send hasn't answered, by its id: the model it was asked on, and what a reload took from it. */
export const unsentSends = new Map<string, Pick<QueuedMsg, 'model' | 'lostFiles' | 'lostQuote'>>()
/** The questions of these messages the agent doesn't have, as far as this tab knows: their send hasn't answered, or it failed.
 *  Not one that is hidden: the person edited it into another question, or deleted it. */
const unsentOf = ({ extras, hidden }: ChatAdds): QueuedMsg[] => extras.flatMap(m => (m.role === 'user' && m.id.startsWith(LOCAL) && !hidden[m.id]
  ? [{ id: m.id, text: m.text, quote: m.quote, atts: m.atts, ...(unsentSends.get(m.id) ?? { model: null }) }] : []))
const unsentKey = (s: ChatAdds) => unsentOf(s).map(m => m.id).join()
/** The product saves no message: the open chat's live parts schedule no save, only a question's send answering does. */
const PRODUCT_FIELDS = SESSION_FIELDS.filter(k => k !== 'extras')
/** Whether a store change changes what is saved, so a save is scheduled. */
export const sessionChanged = (s: UiState, prev: UiState): boolean => (demo === null
  ? PRODUCT_FIELDS.some(k => s[k] !== prev[k]) || (s.extras !== prev.extras && unsentKey(s) !== unsentKey(prev))
  : SESSION_FIELDS.some(k => s[k] !== prev[k])) || answeringKey(s) !== answeringKey(prev)

/** What to save: every chat's additions (the open one's from `extras`) and the open composer's draft filed under its key. */
export function sessionOf(s: UiState): SavedSession {
  const chats: Record<string, ChatAdds> = { ...s.stash }
  const open = openChatKey(s, agent.read())
  if (open !== null) chats[open] = { extras: s.extras, hidden: s.hidden }
  for (const [id, c] of Object.entries(chats)) if (!c.extras.length && !Object.keys(c.hidden).length) delete chats[id]
  const drafts = { ...s.drafts }
  const key = composerKey(s)
  if (key === 'today') { if (s.atts.length) drafts.today = { text: '', atts: s.atts } }
  else if (key !== null && (s.chatDraft || s.atts.length)) drafts[key] = { text: s.chatDraft, atts: s.atts }
  const product = demo === null
  // The demo: a message sent into a run waits in the run until its turn starts, saved at the front of its chat's queue.
  // The product's server holds those (its runs go on through a reload): what it doesn't hold yet is saved. That is the
  // queue, and before it each question in the thread whose send hasn't answered or failed: a reload brings it back
  // paused, under the id that names its send.
  const queued: Record<string, QueuedMsg[]> = {}
  for (const id of new Set([...Object.keys(s.runs), ...Object.keys(s.queued), ...(product ? Object.keys(chats) : [])])) {
    const list = [...(product ? unsentOf(own(chats, id) ?? { extras: [], hidden: {} }) : own(s.runs, id)?.sent ?? []), ...(own(s.queued, id) ?? [])]
    if (list.length) queued[id] = list
  }
  const session = { started: s.started, chats, todayDraft: s.todayDraft, todayAbout: s.todayAbout, drafts, modelSel: s.modelSel, feedback: s.feedback, libraryView: s.libraryView, answering: Object.keys(s.runs), queued, questionSteps: s.questionSteps }
  return product ? withoutContent(session) : session
}
