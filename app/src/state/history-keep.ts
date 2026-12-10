// Which chats' stored pages this tab keeps in memory, and how many it reads ahead at once. Chats are private to their
// owner: nothing here is written to disk (no localStorage, IndexedDB or cache storage), it lives only as long as the tab,
// and `clear` empties it when the person signs out or another person signs in. The pages themselves stay in the store's
// `history`; this decides which of them go.
//  - the last 10 chats opened here are kept, the oldest one dropped when an 11th opens;
//  - a chat read ahead (the pointer rested on its row) is kept apart from those, 5 at most, so passing over a long list
//    can't push the chats the person really opened out;
//  - at most 3 reads ahead are out at once: a fourth is simply not started (the row asks again when the pointer returns).

export const KEEP_OPENED = 10
export const KEEP_AHEAD = 5
export const READS_AHEAD_AT_ONCE = 3

export class HistoryKeep {
  /** Newest first. */
  private opened: string[] = []
  private ahead: string[] = []
  private reading = new Set<string>()

  /** The chat was asked for (opened, or shown again): it is the newest of the kept ones. */
  open(id: string): void {
    this.ahead = this.ahead.filter(x => x !== id)
    this.opened = [id, ...this.opened.filter(x => x !== id)]
  }
  /** Whether the chat was asked for (not only read ahead). */
  wasOpened(id: string): boolean { return this.opened.includes(id) }

  /** A read ahead may start: fewer than 3 are out and this chat has none. */
  mayReadAhead(id: string): boolean { return this.reading.size < READS_AHEAD_AT_ONCE && !this.reading.has(id) }
  /** A read ahead started. */
  readingAhead(id: string): void { this.reading.add(id) }
  /** A read ahead ended, its page read (`kept`) or not. A chat opened meanwhile is already one of the opened. */
  readAhead(id: string, kept: boolean): void {
    this.reading.delete(id)
    if (kept && !this.opened.includes(id)) this.ahead = [id, ...this.ahead.filter(x => x !== id)]
  }
  /** How many reads ahead are out. */
  readsOut(): number { return this.reading.size }

  /**
   * The chats to drop now: the opened ones past 10 and the read-ahead ones past 5, the newest of each list kept. A chat `busy` says is
   * never dropped (the one on screen, a read still out) and counts toward its limit, so the others make room for it.
   */
  over(busy: (id: string) => boolean): string[] {
    const out: string[] = []
    const trim = (list: string[], max: number) => {
      let room = Math.max(0, max - list.filter(busy).length)
      return list.filter(id => {
        if (busy(id)) return true
        if (room > 0) { room--; return true }
        out.push(id)
        return false
      })
    }
    this.opened = trim(this.opened, KEEP_OPENED)
    this.ahead = trim(this.ahead, KEEP_AHEAD)
    return out
  }

  /** The kept chats now, newest first (the opened, then the read ahead). */
  held(): string[] { return [...this.opened, ...this.ahead] }

  /** Everything is forgotten: the person left or changed. */
  clear(): void {
    this.opened = []
    this.ahead = []
    this.reading.clear()
  }
}
