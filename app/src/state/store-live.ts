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
