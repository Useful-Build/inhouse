// Helpers the UI store's actions share: message ids, started chats, a chat's additions and the initial UI.
import { agent, now } from '../agent'
import type { ChatMessage } from '../agent/types'
import { RELOAD_NOTE, STOPPED_NOTE } from '../screens/chat/notes'
import { instantOf } from '../lib/format'
import { STARTED_CHAT_PREFIX } from './chatIds'
import { closedPanel } from './side-panel'
import { openChatKey, own, without } from './store-types'
import type { ChatEntry, UiState, ChatAdds } from './store-types'

export const TOO_LATE = 'Too late to undo. It already went out.'
/** Unique per page load, so ids made after a reload (chats, messages) never take an older one's. */
export const chatSession = Date.now().toString(36)
let msgSeq = 0
export const msgId = () => `m-${chatSession}-${++msgSeq}`
/** A turn id the agent made (its answers carry it as their trace), as opposed to a recorded trace key on a seeded answer. */
export const TURN_ID = /^t_/
let chatSeq = 0
/** Now on the client entry's clock: the demo clock in the demo, the real clock in the product (agent/index.ts). */
export const demoTime = () => new Date(now())
/** A write the agent took back: it already told the person with a notice, so the console gets the detail. */
export const logFailure = (what: string) => (e: unknown) => { console.warn(`Inhouse: ${what}.`, e) }
/** A started chat's title: the question when it's short, else its first words cut at a word break. */
const TITLE_MAX = 40
const shortTitle = (text: string): string => {
  const t = text.trim().replace(/\s+/g, ' ')
  if (t.length <= TITLE_MAX) return t || 'New chat'
  let out = ''
  for (const w of t.split(' ')) { const next = out ? `${out} ${w}` : w; if (next.length > TITLE_MAX - 1) break; out = next }
  // A first word longer than the cap is cut; a title never ends on a little word or a stop.
  if (!out) out = t.slice(0, TITLE_MAX - 1)
  out = out.replace(/(\s+(a|an|the|and|or|of|for|to|in|on|by|with|from|at|my|our|is|are))+$/i, '').replace(/[\s,.;:!?-]+$/, '')
  return out + '…'
}
/** A chat started now, titled from its first words. */
export const startedChat = (text: string): ChatEntry =>
  ({ id: `${STARTED_CHAT_PREFIX}${chatSession}-${++chatSeq}`, title: shortTitle(text), at: instantOf(demoTime().getTime()) })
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
export const hideIds = (h: Record<string, true>, ids: string[]) => ({ ...h, ...Object.fromEntries(ids.map(k => [k, true as const])) })
export const unhideIds = (h: Record<string, true>, ids: string[]) => { const n = { ...h }; ids.forEach(k => { delete n[k] }); return n }

export const initialUi = (): Omit<UiState, 'stage' | 'scenario' | 'ambient' | 'animateMark' | 'viewAs' | 'palette' | 'sideCollapsed'> => ({
  demoOpen: false, page: 'today', appKey: 'shopify', connectKey: '', skillKey: '', setTab: 'you-general', openId: null, queue: [], pop: null,
  traceId: null, toasts: [], phone: false, sideOpen: false,
  editing: null, todayDraft: '', chatDraft: '', atts: [], modelSel: null, toolOff: {},
  chatId: null, chatList: false, fresh: false, extras: [], hidden: {}, stash: {}, started: [], replyTo: null,
  runs: {}, views: {}, history: {}, queued: {}, editMsg: null, libraryView: 'masonry',
  actFilter: 'all', usageTab: 'person', usageMonth: 0, skillTab: 'all',
  drafts: {}, composerFocus: 0, modelMenuAsk: 0,
  feedback: {},
  setMenu: false,
  sidePanel: closedPanel(),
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
