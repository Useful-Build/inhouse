// The words the chat shows without any run code: the notes a stopped answer leaves, the notices, the connection and file name
// texts, and `upsert`. Small on purpose: the store and the screens take this on the first load, while the reducer and the
// words about a turn's end (turn-text.ts, view.ts) load with the first send (run.ts). House voice: contractions, no dashes.
import type { ChatMessage } from '../../agent/types'
import type { ChatView } from './view'
import type { TurnFile } from '../../../shared/contract/runs'
import { NOTICE } from '../../../shared/contract/chat-codes'

// None says whether anything was changed: a turn that ended early may have made a change, or have one on its way out.
export const STOPPED_NOTE = 'You stopped your Inhouse agent.'
export const RELOAD_NOTE = 'Your Inhouse agent stopped when the page reloaded.'
export const RUN_FAILED = "Your Inhouse agent couldn't finish this answer."

/** A notice that comes with a run (the `notice` event). */
export const NOTICE_TEXT = {
  [NOTICE.mirrorError]: "This task's memory couldn't be saved, so it can't go on. Start it fresh to keep asking.",
  [NOTICE.sessionDamaged]: "This task's memory couldn't be saved, so it can't go on. Start it fresh to keep asking.",
  [NOTICE.capReached]: 'Your team has reached its spending limit.',
  [NOTICE.capShort]: "You're close to your spending limit, so this answer may be cut short.",
  [NOTICE.budgetBusy]: "You're close to your spending limit, so this answer is waiting for others to finish",
  [NOTICE.paused]: "Your Inhouse agent is paused, so it can't answer questions until an Admin resumes it.",
  [NOTICE.poolBusy]: 'Your Inhouse agent is busy, so this answer starts in a moment.',
} as const

/** Route 39 refuses a file name over 230 UTF-8 bytes (bad name). */
export const ATTACHMENT_NAME_MAX_BYTES = 230
/** The server's name rule (route 39): at most 200 characters (UTF-16 units) and 230 bytes, and a name `encodeURIComponent` can encode (no lone surrogate), since it travels in a header. */
export const attachmentNameTooLong = (name: string): boolean => {
  if (name.length > 200 || new TextEncoder().encode(name).length > ATTACHMENT_NAME_MAX_BYTES) return true
  try { encodeURIComponent(name); return false } catch { return true }
}
/** Why a name is refused: said on the file's chip and when the agent refuses a send with it (about 76 characters of Chinese, Japanese or Korean at 3 bytes each). */
export const ATTACHMENT_NAME_TOO_LONG = 'The name is too long. Keep it under 200 letters or numbers, or about 76 characters in Chinese, Japanese or Korean.'

/** What a reload took from a message that hadn't reached the agent: sent now, its words go alone. Null when it is whole. */
export const lostText = (q: { lostFiles?: true; lostQuote?: true }): string | null => (!q.lostFiles && !q.lostQuote ? null
  : `${q.lostFiles && q.lostQuote ? "Its files and quote weren't" : q.lostFiles ? "Its files weren't" : "Its quote wasn't"} kept. Only the words will be sent.`)

/** What a turn says when its model was switched off: the failed turn and the refused send (turn-text.ts). The failed line offers "Pick another model" when its text is one of these. */
export const MODEL_OFF_FAILED = "The model for this answer is switched off, so it didn't run. Pick another model and ask again."
export const MODEL_OFF_REFUSED = 'Your team turned this model off. Pick another and ask again.'
export const MODEL_OFF_TEXTS: readonly string[] = [MODEL_OFF_FAILED, MODEL_OFF_REFUSED]

/** Why Send waits without a model: none is on, or the list of them couldn't be read. */
export const NO_MODEL_YET = { none: 'No model yet', failed: "Couldn't load your models" } as const
export const NO_MODEL_TEXT = "Your team hasn't turned on a model yet, so there's nothing to answer with."

export const CONNECTION_TEXT = {
  held: 'Reconnecting. Your answer keeps going.',
  reload: 'Inhouse has been updated. Reload the page to go on.',
} as const

/**
 * Adds a message, or replaces the one with its id where it stands (a stable id never doubles a message). Two lines can come
 * after their turn's end, even after another turn's lines, and go where the stored history has them (db/chats.ts `page`,
 * projection.ts): a question's card (`<turnId>.q`) under what the turn said, a file that wasn't saved (`<turnId>.r.<name>`)
 * above its end line.
 */
export function upsert(messages: ChatMessage[], m: ChatMessage, order?: readonly ChatMessage[]): ChatMessage[] {
  const i = messages.findIndex(x => x.id === m.id)
  if (i >= 0) return messages.toSpliced(i, 1, m)
  const [turn, row] = m.id.split('.')
  // The turn's lines that stay under this one: its notes (r, l) and its end line (x, f).
  const under = row === 'q' ? 'rlxf' : row === 'r' ? 'xf' : ''
  const last = (stays: boolean) => messages.findLastIndex(x => x.id.startsWith(`${turn}.`) && under.includes(x.id.split('.')[1]!) === stays)
  // Under the last line above it, or right above the end line of a turn that has no other.
  let at = under ? last(false) + 1 || last(true) : -1
  // A card of a turn with no line at all keeps the place it has in the run's own order (view.ts).
  if (at < 0 && row === 'q' && order !== undefined) {
    const before = order.slice(0, order.findIndex(x => x.id === m.id)).findLast(x => messages.some(y => y.id === x.id))
    at = before === undefined ? 0 : messages.findIndex(y => y.id === before.id) + 1
  }
  return messages.toSpliced(at < 0 ? messages.length : at, 0, m)
}

/**
 * What a chat shows: its stored history in the order the agent stored it (by position), then the sample turns (a chat has
 * one or the other), then what happened in this tab that the history doesn't hold yet. A message is keyed by its stable id
 * (`<turnId>.u`, `<turnId>.<n>`), so one the history and the live stream both carry shows once, at its stored place; a reloaded
 * chat can therefore order its messages differently from the live stream that showed them first, and the stored order is the
 * one that stays. A message the history doesn't hold keeps its place before the next one it does hold: a page read again
 * may start after the oldest turns this tab saw, so what is missing from it isn't always newer.
 */
export function mergeHistory(history: readonly ChatMessage[] | undefined, seed: readonly ChatMessage[], extras: readonly ChatMessage[]): ChatMessage[] {
  if (!history?.length) return seed.length ? [...seed, ...extras] : [...extras]
  const stored = new Set(history.map(m => m.id))
  const before = new Map<string, ChatMessage[]>()
  let waiting: ChatMessage[] = []
  for (const m of extras) {
    if (!stored.has(m.id)) waiting.push(m)
    else if (waiting.length) { before.set(m.id, waiting); waiting = [] }
  }
  return [...history.flatMap(m => [...(before.get(m.id) ?? []), m]), ...seed, ...waiting]
}

/**
 * Where chat `id`'s messages come from, which decides whether opening it reads its stored history and what shows until then:
 *  - `fresh`: the tab holds all it has (a new chat, a sample chat's turns, an unlisted chat in the demo). Nothing to read;
 *    with no messages it is the new-task screen.
 *  - `stored`: the list holds it and it has no sample turns (a chat started here joins the list when it is started). Its
 *    history is read; until it is in, the thread's skeleton.
 *  - `stored-pending`: named by the address and not in the list: the list hasn't answered yet, the chat is older than the
 *    list's first page, it was started before a reload and its save wasn't confirmed, or it is gone. A stored chat until
 *    the server says otherwise, so it is read at once (with the list, not after it) and the new-task screen never shows
 *    for it. A read that answers "not found" marks it gone (`ChatHistory.gone`), and the app moves on from the link (App.tsx).
 * `list.status` is null where there is no server list (the demo, whose agent holds every chat): an unlisted chat there is
 * unknown, never read.
 */
export type ChatSource = 'fresh' | 'stored' | 'stored-pending'
export function chatSource(id: string | null, list: { chats: readonly { id: string; turns: readonly unknown[] }[]; status: 'loading' | 'ready' | 'error' | null }): ChatSource {
  if (id === null) return 'fresh'
  const listed = list.chats.find(c => c.id === id)
  if (listed !== undefined) return listed.turns.length === 0 ? 'stored' : 'fresh'
  return list.status === null ? 'fresh' : 'stored-pending'
}

/** Each saved file once, where it first comes (a turn on two history pages, or a followed run's replay of a stored turn). */
export function eachFileOnce(files: readonly TurnFile[]): TurnFile[] {
  const seen = new Set<string>()
  const out: TurnFile[] = []
  for (const f of files) {
    if (seen.has(f.fileId)) continue
    seen.add(f.fileId)
    out.push(f)
  }
  return out
}

/** A send the server refuses outright, with no reason to say (no Try again: it would be refused again). */
export const SEND_FORBIDDEN = "You can't send messages in this brand."

/** A chat with nothing in it yet. */
export const emptyView = (): ChatView => ({ messages: [], queued: [], turns: {}, live: null, starting: null, waiting: false, thinking: null, writing: false, liveSteps: [], turnSteps: {}, helperFrames: {}, notice: null, budgetWait: false, damaged: false, openRuns: [], files: [], previews: {}, job: null, pendingEnd: null })
