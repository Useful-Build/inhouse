// Live updates (S2b): the socket stays open while someone is signed in. A run of this person's that started elsewhere
// (another tab, or a chat a question's answer resumed) is followed as one found at load; after a gap (a reconnect, the
// window back, at most once per 30 s) every list is read again and so are the active runs. The demo has no socket, so
// none of it happens there.
import { agent } from '../agent'
import { reportError } from '../report-error'
import { logFailure } from './store-helpers'

type FollowRuns = (list: readonly { runId: string; chatId: string }[]) => Promise<void>

/** How long a run started for the open chat may go unfollowed before it is reported. */
export const ATTACH_WITHIN_MS = 10_000

const waiting = new Map<string, ReturnType<typeof setTimeout>>()
// Runs the store already follows. The sending tab's own HTTP answer can beat the socket's `run.started` notice, so a run
// may be followed before it is expected; without this its timer would never clear.
const followed = new Set<string>()
const FOLLOWED_KEPT = 50

/**
 * A run started for a chat. When that chat is open ten seconds on and nothing has followed the run (`attachSeen`), the
 * person is looking at a chat whose answer never arrives, with no error anywhere: that is reported. Checked when the time
 * is up, so a chat the person has left meanwhile is fine.
 */
export function expectAttach(run: { runId: string; chatId: string }, isOpen: (chatId: string) => boolean): void {
  if (followed.has(run.runId)) return
  // A notice seen twice for one run waits once.
  clearTimeout(waiting.get(run.runId))
  waiting.set(run.runId, setTimeout(() => {
    waiting.delete(run.runId)
    // The run id keeps one miss from hiding the next in the report's dedup key.
    if (isOpen(run.chatId)) reportError('no-attach', new Error(`A run started for the open chat and was not followed (${run.runId}).`), 'run started, not followed in 10 s')
  }, ATTACH_WITHIN_MS))
}

/** The store followed run `runId`. */
export function attachSeen(runId: string): void {
  followed.add(runId)
  if (followed.size > FOLLOWED_KEPT) followed.delete(followed.values().next().value as string)
  clearTimeout(waiting.get(runId))
  waiting.delete(runId)
}

/** Wires the store to the live notices; answers the read of the active runs that a catch-up ends with. */
export function startLive(followRuns: FollowRuns, isOpen: (chatId: string) => boolean): () => void {
  const readActive = () => { void agent.activeRuns().then(followRuns).catch(logFailure('could not follow the answers being written')) }
  agent.live({
    runStarted: r => { expectAttach(r, isOpen); void followRuns([r]).catch(logFailure('could not follow the answer being written')) },
    caughtUp: readActive,
    trouble: (what, e) => reportError('attach', e, what),
  })
  if (typeof window !== 'undefined') window.addEventListener('focus', () => agent.catchUp())
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') agent.catchUp() })
  }
  return readActive
}
