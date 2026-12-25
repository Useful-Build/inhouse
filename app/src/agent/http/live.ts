// Live reads: what a `changed` notice on the chat socket makes stale in this tab, and who is told. The server names lists
// (`LIVE_LISTS`), never rows; the lists the client keeps in its snapshot are read again by the client itself, and a page
// that keeps its own copy of a list (the permissions, the limits, the Slack channels, a routine's last runs) listens here
// and reads again. Plain code with no client in it, so its rules are tested alone (live.property.test.ts).
import { LIVE_LISTS, PERSON_LISTS } from '../../../shared/contract/keys'
import type { LiveRead } from '../types'

/**
 * What a notice's names make stale, each once, in the list's own order; a name this build doesn't know is dropped (a
 * newer server's). The audit log is never named: most changes to what the team shares add a line to it, so any shared
 * list makes it stale too (a person's own lists, their chats and settings, don't).
 */
export function staleAfter(names: readonly string[]): LiveRead[] {
  const lists = LIVE_LISTS.filter(l => names.includes(l))
  return lists.some(l => !PERSON_LISTS.includes(l)) ? [...lists, 'audit'] : lists
}

/** The pages listening for stale lists. */
export class ChangeListeners {
  private byList = new Map<LiveRead, Set<(chats?: readonly string[]) => void>>()

  /** Calls `listener` when any of `lists` is stale. Returns the stop. */
  on(lists: readonly LiveRead[], listener: (chats?: readonly string[]) => void): () => void {
    for (const l of lists) {
      const set = this.byList.get(l) ?? new Set()
      set.add(listener)
      this.byList.set(l, set)
    }
    return () => { for (const l of lists) this.byList.get(l)?.delete(listener) }
  }

  /** Tells each listener of a stale list once, however many of its lists are stale, with the chats the notice named (none: absent). */
  tell(stale: readonly LiveRead[], chats?: readonly string[]): void {
    const told = new Set<(chats?: readonly string[]) => void>()
    for (const l of stale) for (const listener of this.byList.get(l) ?? []) told.add(listener)
    for (const listener of told) listener(chats)
  }
}

/**
 * One read at a time: a call while a read is out asks for one more after it, however many calls came meanwhile. So the
 * answer shown last always left after the last change, and an older, slower answer never lands on a newer one. `read`
 * settles its own failure (it resolves either way).
 */
export function oneAtATime(read: () => Promise<unknown>): () => void {
  let running = false
  let again = false
  const done = () => {
    running = false
    if (again) go()
  }
  const go = () => {
    running = true
    again = false
    void read().then(done, done)
  }
  return () => {
    if (running) again = true
    else go()
  }
}

/**
 * A change listener that can wait: while held (an editor is open on a row, a save is out) a change is remembered, not
 * acted on, and one `fire` follows when the hold ends. A read under an open editor would hand its save a revision the
 * person never saw.
 */
export function holdable(fire: () => void): { changed(): void; hold(on: boolean): void } {
  let held = false
  let missed = false
  return {
    changed() {
      if (held) missed = true
      else fire()
    },
    hold(on) {
      held = on
      if (!on && missed) {
        missed = false
        fire()
      }
    },
  }
}
