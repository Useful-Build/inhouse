// The sidebar's chat list as the last load saw it, kept in this browser so a reload paints Recent tasks at once instead of
// waiting a round trip to the Worker. Ids, titles, times and pins only: never a message. It belongs to the member whose
// list it was (their id from the last `/api/me`); the live read replaces it the moment it lands, and nothing here is
// ever merged into live data. Sign out and every 401 remove it, so a shared machine doesn't keep another person's titles.
// A version this build doesn't know, or any shape it can't read, is dropped: not painted, and removed.
import { instantOf } from '../lib/format'
import type { ChatEntry } from './store-types'

export const CHAT_SNAPSHOT_KEY = 'inhouse.ui.chatSnapshot'
/** Bump when the shape changes: an older one is dropped, not converted (it is only a first paint). */
const VERSION = 1
/** The chat list's first page: the most the sidebar shows before See all. */
export const SNAPSHOT_MAX = 50
/** The furthest a JavaScript date reaches either side of 1970: a time past it can't be shown, so the list isn't read. */
const DATE_MAX_MS = 8.64e15

type SnapshotStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
interface Saved { v: typeof VERSION; member: string; chats: Array<{ id: string; title: string; at: number; pinned: boolean }> }

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function parse(raw: string | null): Saved | null {
  if (raw === null) return null
  let json: unknown
  try { json = JSON.parse(raw) } catch { return null }
  if (!isRec(json) || json.v !== VERSION || typeof json.member !== 'string' || !json.member || !Array.isArray(json.chats)) return null
  const chats: Saved['chats'] = []
  for (const c of json.chats.slice(0, SNAPSHOT_MAX)) {
    if (!isRec(c) || typeof c.id !== 'string' || typeof c.title !== 'string' || typeof c.at !== 'number' || !(Math.abs(c.at) <= DATE_MAX_MS) || typeof c.pinned !== 'boolean') return null
    chats.push({ id: c.id, title: c.title, at: c.at, pinned: c.pinned })
  }
  return { v: VERSION, member: json.member, chats }
}

/** The saved list, or null; a stored one it can't read is removed, so it isn't read again on every load. */
function readSaved(storage: SnapshotStorage): Saved | null {
  const raw = touch('read', null, () => storage.getItem(CHAT_SNAPSHOT_KEY))
  const saved = parse(raw)
  if (raw !== null && saved === null) forgetChatSnapshot(storage)
  return saved
}

function touch<T>(what: string, fallback: T, op: () => T): T {
  try { return op() }
  catch (err) { console.warn(`Inhouse: could not ${what} the saved chat list.`, err); return fallback }
}

/**
 * The saved rows to paint while the chat list is read, for the member the app knows is signed in (`/api/me` has
 * answered). Only that member's own list ever shows: never another's, and nothing before the member is known.
 */
export function paintedChats(member: string, storage: SnapshotStorage = localStorage): ChatEntry[] {
  const saved = readSaved(storage)
  if (!saved || saved.member !== member) return []
  // `naming: false` as the live list's rows have it, so a row the live list lands unchanged keeps its render.
  return saved.chats.map(c => ({ id: c.id, title: c.title, at: instantOf(c.at), pinned: c.pinned, naming: false }))
}

/** Keeps the list just read for `member`, newest first and pins as the sidebar shows them. */
export function saveChatSnapshot(member: string, chats: readonly ChatEntry[], storage: SnapshotStorage = localStorage): void {
  const saved: Saved = { v: VERSION, member, chats: chats.slice(0, SNAPSHOT_MAX).map(c => ({ id: c.id, title: c.title, at: c.at.ms, pinned: !!c.pinned })) }
  touch('save', undefined, () => storage.setItem(CHAT_SNAPSHOT_KEY, JSON.stringify(saved)))
}

/** Sign out, a 401, or a different member signing in: nothing of the list stays. */
export function forgetChatSnapshot(storage: SnapshotStorage = localStorage): void {
  touch('remove', undefined, () => storage.removeItem(CHAT_SNAPSHOT_KEY))
}

/** A list saved for someone other than `member` (a person signed in after another on this browser) goes. */
export function dropOtherMembersSnapshot(member: string, storage: SnapshotStorage = localStorage): void {
  const saved = readSaved(storage)
  if (saved && saved.member !== member) forgetChatSnapshot(storage)
}
