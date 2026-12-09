// Live updates (S2b): the socket stays open while someone is signed in. A run of this person's that started elsewhere
// (another tab, or a chat a question's answer resumed) is followed as one found at load; after a gap (a reconnect, the
// window back, at most once per 30 s) every list is read again and so are the active runs, and `gap` runs: a run that
// started and ended inside the gap is in no list of active runs, only in its chat's stored history. The demo has no
// socket, so none of it happens there.
import { agent } from '../agent'
import { logFailure } from './store-helpers'

type FollowRuns = (list: readonly { runId: string; chatId: string }[]) => Promise<void>

/** Wires the store to the live notices; answers the read of the active runs that a catch-up ends with. */
export function startLive(followRuns: FollowRuns, gap: () => void): () => void {
  const readActive = () => { void agent.activeRuns().then(followRuns).catch(logFailure('could not follow the answers being written')) }
  agent.live({ runStarted: r => { void followRuns([r]).catch(logFailure('could not follow the answer being written')) }, caughtUp: () => { readActive(); gap() } })
  if (typeof window !== 'undefined') window.addEventListener('focus', () => agent.catchUp())
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') agent.catchUp() })
  }
  return readActive
}

/**
 * A question's or an action's card is put on its turn by a hook, and a hook that runs after the turn has ended reaches
 * only the stored thread: the live stream never carries the card. So when a question or an action changes, the threads
 * read here are stale (`stale`). One whose run is being written here (`running`) waits for that run's end: its card may
 * still come with the turn, and a page read under a live turn would land beneath it.
 */
export function lateCards(running: (chatId: string) => boolean, stale: (which: (chatId: string) => boolean) => void) {
  const asked = new Set<string>()
  agent.onChanged(['approvals'], () => {
    stale(id => {
      if (!running(id)) return true
      asked.add(id)
      return false
    })
  })
  return {
    /** The chat's run ended here: what the stream didn't carry is in the stored thread. */
    runEnded: (chatId: string) => { if (asked.delete(chatId)) stale(id => id === chatId) },
    /** The chat's run was dropped here (deleted, parked): nothing waits on it. */
    forget: (chatId: string) => { asked.delete(chatId) },
  }
}
