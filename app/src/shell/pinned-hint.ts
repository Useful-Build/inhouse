// How many chats were pinned when this browser last read the chat list, and whose list it was: a count and a member id,
// never a title or any text. While the list loads, the sidebar reserves a Pinned group of that many rows, so the list
// landing moves nothing. Another member's count reserves nothing (the member is known once `meta` is read), and Sign out
// removes it with the signed-in hint. A storage that refuses reads as no pins.
const KEY = 'inhouse.ui.pinnedHint'

/** Rows to reserve for the Pinned group: the saved count, when it is `member`'s (or `member` isn't known yet: the frame). */
export function reservedPins(member: string | null, storage: Pick<Storage, 'getItem'> = localStorage): number {
  try {
    const raw: unknown = JSON.parse(storage.getItem(KEY) ?? 'null')
    if (typeof raw !== 'object' || raw === null) return 0
    const { member: who, count } = raw as { member?: unknown; count?: unknown }
    if (typeof who !== 'string' || !Number.isInteger(count) || (count as number) < 1) return 0
    return member === null || member === who ? Math.min(count as number, 20) : 0
  } catch (err) { console.warn('Inhouse: could not read the pinned count, reserving no rows.', err); return 0 }
}

/** Keeps the count in step with the list as read. */
export function notePins(member: string, count: number, storage: Pick<Storage, 'setItem' | 'removeItem'> = localStorage): void {
  try {
    if (count > 0) storage.setItem(KEY, JSON.stringify({ member, count }))
    else storage.removeItem(KEY)
  } catch (err) { console.warn('Inhouse: could not save the pinned count.', err) }
}

export const PINNED_HINT_KEY = KEY
