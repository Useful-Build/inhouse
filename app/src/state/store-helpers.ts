// Helpers the UI store's actions share: message ids, started chats, a chat's additions and the initial UI.
import { agent, now } from '../agent'
import type { ChatMessage, Instant } from '../agent/types'
import { shortTitleOf } from './chat-title'
import { RELOAD_NOTE, STOPPED_NOTE } from '../screens/chat/notes'
import { instantOf } from '../lib/format'
import { reportError } from '../report-error'
import { STARTED_CHAT_PREFIX } from './chatIds'
import { closedPanel } from './side-panel'
import { openChatKey, own, without } from './store-types'
import type { ChatEntry, UiState, ChatAdds } from './store-types'

export { forgetTaskClock } from '../screens/chat/task-clock'

/** Unique per page load, so ids made after a reload (chats, messages) never take an older one's. */
export const chatSession = Date.now().toString(36)
let msgSeq = 0
export const msgId = () => `m-${chatSession}-${++msgSeq}`
/** What the id of a message starts with until its send answers, before the send's key: a question in the thread, or a message queued above the composer. */
export const LOCAL = 'local-'
/** A turn id the agent made (its answers carry it as their trace), as opposed to a recorded trace key on a seeded answer. */
export const TURN_ID = /^t_/
/** The turn a message's id (`<turn>.<n>`) names; none for one the agent hasn't named yet. */
export const turnOfId = (id: string): string | undefined => /^(t_[A-Za-z0-9_-]{22})\./.exec(id)?.[1]
/** Now on the client entry's clock: the demo clock in the demo, the real clock in the product (agent/index.ts). */
export const demoTime = () => new Date(now())
/** A write the agent took back: it already told the person with a notice, so the console gets the detail and a report goes to the Worker (`reportError` keeps it to a few). */
export const logFailure = (what: string) => (e: unknown) => {
  console.warn(`Inhouse: ${what}.`, e)
  reportError('failure', e, what)
}
/** The most chats one delete or restore takes (`ChatIdsInputSchema`). */
const CHAT_IDS_MAX = 50
/** `ids` in groups one delete or restore takes: Select all, or an Undo of several deletes, can hold more. */
export const batches = (ids: readonly string[]): string[][] =>
  Array.from({ length: Math.ceil(ids.length / CHAT_IDS_MAX) }, (_, i) => ids.slice(i * CHAT_IDS_MAX, (i + 1) * CHAT_IDS_MAX))
let pendingChat: string | null = null
/**
 * The id the next chat started gets, made ahead while a new chat's page is open, so the agent can start its session
 * before the first question (prestart.ts). Kept until a chat takes it.
 */
export const pendingChatId = (): string =>
  // Its time and 48 random bits: said to the server ahead, so another person must not be able to guess it.
  (pendingChat ??= `${STARTED_CHAT_PREFIX}${Date.now().toString(36)}-${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`)
/**
 * A chat started now, under the id made ahead (or a new one). Its title is the short cut of its first message, never the whole
 * message: the agent keeps that cut when the side model's title doesn't come, and `naming` hides it until the run ends.
 */
export const startedChat = (text: string): ChatEntry => {
  const id = pendingChatId()
  pendingChat = null
  return { id, title: shortTitleOf(text), at: instantOf(demoTime().getTime()), naming: true }
}
/** The started chats with `cid` no longer naming (the same array when it wasn't): its title is final. */
export const unnamed = (started: ChatEntry[], cid: string): ChatEntry[] =>
  started.some(c => c.id === cid && c.naming) ? started.map(c => (c.id === cid ? { ...c, naming: undefined } : c)) : started
/** The notes a stopped answer leaves: Retry asks its question again. */
export const isStoppedNote = (m: ChatMessage): boolean => m.role === 'event' && (m.text === STOPPED_NOTE || m.text === RELOAD_NOTE)

/**
 * The open chat's additions, filed under its id, so opening another chat and coming back keeps them. A new chat isn't kept.
 * Invariant: a chat's additions live in exactly one place, `extras`/`hidden` while it is open, else `stash[id]`. So every
 * action that changes the open chat moves them in the same `set` that changes `chatId` (see `withOpen`).
 */
export const stashed = (s: UiState): UiState['stash'] => {
  const id = openChatKey(s, agent.read())
  return id === null ? s.stash : { ...s.stash, [id]: { extras: s.extras, hidden: s.hidden } }
}
/** Opening chat `id`: the old open chat's additions go to the stash, and `id`'s come out of it. */
export const withOpen = (s: UiState, id: string): Pick<UiState, 'stash' | 'extras' | 'hidden' | 'chatId' | 'fresh'> => {
  const all = stashed(s)
  const back = own(all, id)
  return { stash: without(all, id), chatId: id, fresh: false, extras: back?.extras ?? [], hidden: back?.hidden ?? {} }
}
/** Chat `id`'s additions wherever they are: `extras`/`hidden` while it is open, else its stash entry. */
export const chatAddsOf = (s: UiState, id: string): ChatAdds => (openChatKey(s, agent.read()) === id ? { extras: s.extras, hidden: s.hidden } : own(s.stash, id) ?? { extras: [], hidden: {} })
/** Files chat `id`'s additions where they live (`chatAddsOf`). */
export const withAdds = (s: UiState, id: string, adds: ChatAdds): Partial<UiState> => (openChatKey(s, agent.read()) === id ? { ...adds } : { stash: { ...s.stash, [id]: adds } })
/**
 * A chat's additions beside a thread that now starts at `first`, the oldest row of its newest stored page. A tab that
 * saw older turns live but not that row missed what came between (the chat went on elsewhere by more than a page): those
 * turns' rows have no right place in the thread, so they go, and the page's cursor (`more`) brings them back in order.
 */
export const addsAfterGap = (s: UiState, id: string, first: { id: string; at: Instant } | undefined, more: boolean): Partial<UiState> => {
  const { extras, hidden } = chatAddsOf(s, id)
  if (first === undefined || !more || extras.some(m => m.id === first.id)) return {}
  const turns = own(s.views, id)?.turns ?? {}
  const kept = extras.filter(m => {
    const t = own(turns, m.id.split('.')[0]!)
    return t === undefined || t.state === 'queued' || t.state === 'live' || t.at.ms >= first.at.ms
  })
  return kept.length === extras.length ? {} : withAdds(s, id, { extras: kept, hidden })
}
export const hideIds = (h: Record<string, true>, ids: string[]) => ({ ...h, ...Object.fromEntries(ids.map(k => [k, true as const])) })
export const unhideIds = (h: Record<string, true>, ids: string[]) => { const n = { ...h }; ids.forEach(k => { delete n[k] }); return n }

export const initialUi = (): Omit<UiState, 'scenario' | 'ambient' | 'animateMark' | 'viewAs' | 'palette' | 'sideCollapsed'> => ({
  demoOpen: false, page: 'today', appKey: 'shopify', connectKey: '', connectEntry: '', toolTab: null, skillKey: '', routineOpen: null, setTab: 'you-general', setGroup: null, inviting: null, memoryOf: 'team', openId: null, queue: [], pop: null,
  traceId: null, toasts: [], phone: false, sideOpen: false,
  editing: null, todayDraft: '', todayAbout: null, chatDraft: '', atts: [], draftLostFiles: false, modelSel: null, toolOff: {},
  chatId: null, chatList: false, fresh: false, extras: [], hidden: {}, stash: {}, started: [], replyTo: null,
  runs: {}, views: {}, history: {}, queued: {}, editMsg: null, libraryView: 'gallery',
  actFilter: 'all', usageTab: 'person', usageMonth: 0, resultsPeriod: null,
  drafts: {}, composerFocus: 0, attachFirst: false, modelMenuAsk: 0, removingTool: null,
  feedback: {}, questionSteps: {},
  setMenu: false, settingsSideOpen: false,
  sidePanel: closedPanel(), panelFull: false,
})

/**
 * A chat's newest history page, read again after a gap, into what was held: its messages take their place at the end
 * (each once, by id), and the older ones held stay in front with their cursor. When nothing held is on the new page,
 * more than a page was written meanwhile (turns between the two would be missing) or the held ones are gone: the
 * thread starts over from the new page. A page that holds some of what is held but not the newest of it was read
 * before that message was stored (two gaps close together put two reads out, and the first may answer last): the
 * history only grows at its end, so what is held is the newer, and stays.
 */
export function newestPageInto(held: { messages: ChatMessage[]; next: string | null }, page: ChatMessage[], next: string | null): { messages: ChatMessage[]; next: string | null } {
  const ids = new Set(page.map(m => m.id))
  const older = held.messages.filter(m => !ids.has(m.id))
  if (older.length === 0 || older.length === held.messages.length) return { messages: page, next }
  if (!ids.has(held.messages[held.messages.length - 1]!.id)) return held
  return { messages: [...older, ...page], next: held.next }
}

/** The histories with each ready one `which` picks marked stale: read again, behind what is shown, when its chat is open. */
export function staleHistories<H extends { state: string }>(history: Record<string, H>, which: (chatId: string) => boolean): Record<string, H> {
  const ids = new Set(Object.keys(history).filter(which))
  return Object.fromEntries(Object.entries(history).map(([id, h]) => [id, h.state === 'ready' && ids.has(id) ? { ...h, stale: true as const } : h]))
}
