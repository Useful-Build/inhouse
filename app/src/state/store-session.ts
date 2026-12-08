// The UI session the store saves, and reading it back (only known shapes).
import { agent } from '../agent'
import type { Attachment, ChatMessage, Instant, MessagePart } from '../agent/types'
import { RELOAD_NOTE } from '../screens/chat/notes'
import { withoutPending } from './pending-files'
import { shownClock, shownDateTimeIn, shownTimeOn } from '../agent/upgrade-times'
import { instantOf } from '../lib/format'
import { STARTED_CHAT_PREFIX } from './chatIds'
import { openChatKey, without, composerKey, own } from './store-types'
import type { ChatEntry, ChatAdds, ComposerDraft, LibraryView, QueuedMsg, UiState } from './store-types'
import { demoTime, msgId } from './store-helpers'

// ---------- memory ----------
// What the person was doing survives a reload until Reset demo: the chats they started, what they added to every chat,
// the composer drafts, the model pick, their thumbs and the Library view. Saved on change (debounced) and on pagehide.
// Runs aren't saved: a chat that was answering gets RELOAD_NOTE when the page loads again.

export const SESSION_KEY = 'inhouse.ui.session.v1'
interface SavedSession {
  started: ChatEntry[]
  /** Every chat's additions, the open one's too, by chat id. */
  chats: Record<string, ChatAdds>
  todayDraft: string
  /** The composers' drafts by composerKey(); 'today' holds only Today's files (its text is `todayDraft`). */
  drafts: Record<string, ComposerDraft>
  modelSel: string | null
  feedback: Record<string, 'up' | 'down'>
  libraryView: LibraryView
  /** The chats that were answering when this was saved. */
  answering: string[]
  /** Each chat's queued messages, the ones sent into its run first (a reload stops the run before it answers them). */
  queued: Record<string, QueuedMsg[]>
}

type Rec = Record<string, unknown>
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v)
const isStr = (v: unknown): v is string => typeof v === 'string'
const isAtt = (v: unknown): v is Attachment => isRec(v) && isStr(v.name) && isStr(v.meta) && isStr(v.icon)
const isAtts = (v: unknown): v is Attachment[] => Array.isArray(v) && v.every(isAtt)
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
const isAdds = (v: unknown): v is ChatAdds => isRec(v) && Array.isArray(v.extras) && isRec(v.hidden)
const LIBRARY_VIEWS: LibraryView[] = ['masonry', 'grid', 'list']

/** The saved session, keeping only known shapes and chats that exist. Null when nothing was saved. */
export function loadSession(): SavedSession | null {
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
  const exists = (id: string) => known.has(id)
  const chats: Record<string, ChatAdds> = {}
  for (const [id, c] of Object.entries(isRec(raw.chats) ? raw.chats : {})) {
    if (!exists(id) || !isAdds(c)) continue
    const extras = c.extras.map(upgradeMsg).filter(isMsg).map(m => (m.role === 'user' && m.atts ? { ...m, atts: withoutPending(m.atts) } : m))
    // A message it can't read (or convert from before times were stored as instants) is dropped, and said so.
    if (extras.length < c.extras.length) console.warn(`Inhouse: dropped ${c.extras.length - extras.length} saved message(s) it could not read in chat ${id}.`)
    chats[id] = { extras, hidden: Object.fromEntries(Object.entries(c.hidden).filter(([, v]) => v === true)) as Record<string, true> }
  }
  const drafts: Record<string, ComposerDraft> = {}
  for (const [k, d] of Object.entries(isRec(raw.drafts) ? raw.drafts : {})) {
    if ((k === 'today' || exists(k)) && isRec(d) && isStr(d.text) && isAtts(d.atts)) drafts[k] = { text: d.text, atts: withoutPending(d.atts) }
  }
  return {
    started, chats, drafts,
    todayDraft: isStr(raw.todayDraft) ? raw.todayDraft : '',
    // The choice is the person's, kept in this browser like a draft. The product reads its models after the app starts, so with none
    // known yet the saved id can't be checked and is kept; `activeMode` falls back to the default for one the team can't use, and
    // a send names the mode it resolved, never the raw id.
    modelSel: isStr(raw.modelSel) && (data.models.length === 0 || data.models.some(m => m.id === raw.modelSel)) ? raw.modelSel : null,
    feedback: Object.fromEntries(Object.entries(isRec(raw.feedback) ? raw.feedback : {}).filter(([, v]) => v === 'up' || v === 'down')) as SavedSession['feedback'],
    libraryView: LIBRARY_VIEWS.find(v => v === raw.libraryView) ?? 'masonry',
    answering: (Array.isArray(raw.answering) ? raw.answering : []).filter((id): id is string => isStr(id) && exists(id)),
    queued: Object.fromEntries(Object.entries(isRec(raw.queued) ? raw.queued : {}).flatMap(([id, list]) => {
      const ok = exists(id) && Array.isArray(list) ? list.filter(isQueued) : []
      // A model the team can't use any more falls back to the default; the reload stopped the answer, so each waits paused.
      return ok.length ? [[id, ok.map(q => ({ id: q.id, text: q.text, quote: q.quote, atts: q.atts && withoutPending(q.atts), paused: true as const,
        model: q.model !== null && data.models.some(m => m.id === q.model) ? q.model : null }))]] : []
    })),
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
      todayDraft: saved.todayDraft, atts: today?.atts ?? [], drafts,
      modelSel: saved.modelSel, feedback: saved.feedback, libraryView: saved.libraryView, queued: saved.queued,
    },
  }
}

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
  // A message sent into a run waits in the run until its turn starts: saved at the front of its chat's queue.
  const queued: Record<string, QueuedMsg[]> = {}
  for (const id of new Set([...Object.keys(s.runs), ...Object.keys(s.queued)])) {
    const list = [...(own(s.runs, id)?.sent ?? []), ...(own(s.queued, id) ?? [])]
    if (list.length) queued[id] = list
  }
  return { started: s.started, chats, todayDraft: s.todayDraft, drafts, modelSel: s.modelSel, feedback: s.feedback, libraryView: s.libraryView, answering: Object.keys(s.runs), queued }
}
// ---------- end phase 1 memory ----------
