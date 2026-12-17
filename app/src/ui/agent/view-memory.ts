// Where the reader was in each chat, kept for this tab: a chat they come back to shows the row they were reading at the
// same distance from the view's top, with what they had opened (an answer's steps or sources, a long message's Show
// more) still open. By row, not by scroll position: the rows above can be another height by then (a figure drawn, a
// list opened). Only a reader who had scrolled away is put back: one at the end, or where the chat opens (its newest
// question), gets the chat's own opening. Both name rows by key, so the keys the chat's rows were given (row-keys.ts) are
// kept here with them: a row that came back under another key would be found by neither. In memory only, so a reload opens
// every chat as it opens; dropped with the kept chats (store-history.ts `dropKeptChats`), when the person signs out or
// another signs in.
import { createContext, useContext, useState } from 'react'
import { KEEP_OPENED } from '../../state/history-keep'

/** The row the reader was on (its message id) and how far its top was below the view's top. */
export interface ViewPlace { row: string; offset: number }
interface ChatView { place: ViewPlace | null; open: Set<string>; rowKeys: Map<string, string> }

/** Chats remembered, newest last: as many as the app keeps read, the one left longest ago going first. */
const views = new Map<string, ChatView>()

/** Chat `chat`'s memory, made if it has none, and moved to the newest. */
function viewOf(chat: string): ChatView {
  const v = views.get(chat) ?? { place: null, open: new Set<string>(), rowKeys: new Map<string, string>() }
  views.delete(chat)
  views.set(chat, v)
  if (views.size > KEEP_OPENED) views.delete(views.keys().next().value!)
  return v
}

/** Where the reader left chat `chat`, or null: they hadn't scrolled away (or it isn't remembered). */
export const placeOf = (chat: string): ViewPlace | null => views.get(chat)?.place ?? null
/** The reader's place in chat `chat` now: null at the end or where the chat opens. */
export const keepPlace = (chat: string, place: ViewPlace | null): void => {
  if (place === null && !views.has(chat)) return
  viewOf(chat).place = place
}
/** Chat `chat`'s row keys by message id, for `threadRowKeys` to read and add to as the chat draws. */
export const rowKeysIn = (chat: string): Map<string, string> => viewOf(chat).rowKeys
/** Forgets every chat's place, what was open in it and its row keys. */
export const forgetViews = (): void => { views.clear() }

/** The chat a thread shows, for what in it remembers being open. Null where nothing is remembered (no open chat). */
export const ViewChat = createContext<string | null>(null)

/**
 * Whether the control `key` (unique in its chat: `steps:<row>`, `sources:<part>`, `long:<message>`) was open when the
 * reader left the chat, read once as it mounts, and `keep` to note each open or close. `now` reads the memory as it is
 * at the call, for a control that mounts again while its owner stays (the owner's `was` is the mount's).
 */
export function useKeptOpen(key: string): { was: boolean; now: () => boolean; keep: (open: boolean) => void } {
  const chat = useContext(ViewChat)
  const now = () => chat !== null && (views.get(chat)?.open.has(key) ?? false)
  const [was] = useState(now)
  const keep = (open: boolean) => {
    if (chat === null) return
    if (open) viewOf(chat).open.add(key)
    else views.get(chat)?.open.delete(key)
  }
  return { was, now, keep }
}
