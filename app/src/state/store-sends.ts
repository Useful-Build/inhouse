// What the store remembers of the messages sent from this tab: the order a chat's sends go in, and the ids each was shown under.
import { agent } from '../agent'
import { logFailure } from './store-helpers'
import { own } from './store-types'
import type { SetUi } from './store-types'

export function sendOrder() {
  /** The sends of each chat still on their way (a file uploading, the agent not answering yet), as one promise: done once all are. */
  const tails = new Map<string, Promise<void>>()
  /** How many sends are on their way for a run, by its token. */
  const onWay = new Map<number, number>()
  return {
    /** Runs a send of chat `cid`, handing it the chat's earlier ones still on their way: what it waits for to go after them. */
    next(cid: string, send: (before: Promise<void> | undefined) => Promise<void>): Promise<void> {
      const before = tails.get(cid)
      const sent = send(before)
      // Over either way: the next send goes though this one failed, and `sent` still tells its caller.
      const over = () => undefined
      const tail = Promise.all([before, sent.then(over, over)]).then(over)
      tails.set(cid, tail)
      void tail.then(() => { if (tails.get(cid) === tail) tails.delete(cid) })
      return sent
    },
    /** Whether a send of chat `cid` is still on its way. */
    pending: (cid: string): boolean => tails.has(cid),
    /** A send leaves for the run `token`; the function it answers says that it landed or failed. */
    leaves(token: number): () => void {
      onWay.set(token, (onWay.get(token) ?? 0) + 1)
      return () => { const left = onWay.get(token)! - 1; if (left > 0) onWay.set(token, left); else onWay.delete(token) }
    },
    /** Whether one send alone is on its way for the run `token`. */
    onlyOne: (token: number): boolean => onWay.get(token) === 1,
  }
}

export function shownIds() {
  /** A message's id when it was first shown here (`local-…`) to the stable one the run gave it: Undo of a Regenerate looks it up. */
  const renamed = new Map<string, string>()
  /** The other way: a stable id to the `local-…` one it replaced (`rowKeyOf`). */
  const first = new Map<string, string>()
  /** Questions Undo of a Regenerate took back, by the id they were first shown under: what their turn still sends isn't shown. */
  const takenBack = new Set<string>()
  const firstShown = (id: string) => first.get(id) ?? id
  return {
    rename(local: string, stable: string) { renamed.set(local, stable); first.set(stable, firstShown(local)) },
    /** The id message `id` has now. */
    now: (id: string) => renamed.get(id) ?? id,
    firstShown,
    takeBack: (id: string) => { takenBack.add(firstShown(id)) },
    /** Whether a message (`<turnId>.…`, or a question's own `local-…`) is of a question that was taken back. */
    isTakenBack: (id: string) => takenBack.has(id) || takenBack.has(firstShown(`${id.split('.')[0]}.u`)),
  }
}

/** The messages the agent is taking out of its own queue. Each keeps its row until it is out, its buttons off: a second press would ask it twice. */
export function takingOut(set: SetUi) {
  /** By turn id: whether the agent took it out, once it answers. */
  const out = new Map<string, Promise<boolean>>()
  const mark = (cid: string, id: string, sending: true | undefined) => set(s => {
    const r = own(s.runs, cid)
    return r ? { runs: { ...s.runs, [cid]: { ...r, sent: r.sent.map(q => (q.id === id ? { ...q, sending } : q)) } } } : {}
  })
  return {
    of: (id: string): Promise<boolean> | undefined => out.get(id),
    start(cid: string, id: string): void {
      out.set(id, agent.stop(id).then(() => true, e => {
        // Its row works again (the agent's notice told the person).
        out.delete(id)
        mark(cid, id, undefined)
        logFailure('could not take the message out of the queue')(e)
        return false
      }))
      mark(cid, id, true)
    },
  }
}
