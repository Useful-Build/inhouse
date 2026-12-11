// How many chats were pinned when this browser last read the chat list, and whose list it was: a count and a member id,
// never a title or text. While the list loads, the sidebar holds a Pinned group of that many quiet rows, so the list
// landing moves nothing. Another member's count holds none (the member is known once `meta` is read); Sign out removes it.
export const PINNED_HINT_KEY = 'inhouse.ui.pinnedHint'

/** Rows to hold: the saved count when it is `member`'s, or `member` isn't known yet (the shell's frame). */
export function reservedPins(member: string | null): number {
  try {
    const { member: who, count } = JSON.parse(localStorage.getItem(PINNED_HINT_KEY) ?? '{}') as { member?: string; count?: number }
    return Number.isInteger(count) && (member === null || member === who) ? Math.min(count!, 20) : 0
  } catch (err) { console.warn('Inhouse: pinned count unreadable.', err); return 0 }
}

export function notePins(member: string, count: number): void {
  try { localStorage.setItem(PINNED_HINT_KEY, JSON.stringify({ member, count })) }
  catch (err) { console.warn('Inhouse: pinned count not saved.', err) }
}
