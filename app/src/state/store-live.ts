// Live updates (S2b): the socket stays open while someone is signed in. A run of this person's that started elsewhere
// (another tab, or a chat a question's answer resumed) is followed as one found at load; after a gap (a reconnect, the
// window back, at most once per 30 s) every list is read again and so are the active runs, and `gap` runs: a run that
// started and ended inside the gap is in no list of active runs, only in its chat's stored history. The demo has no
// socket, so none of it happens there.
import { agent } from '../agent'
import { reportError } from '../report-error'
import { takeMarks } from './file-marks'
import { logFailure } from './store-helpers'
import type { SetUi } from './store-types'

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
export function startLive(set: SetUi, followRuns: FollowRuns, isOpen: (chatId: string) => boolean, gap: () => void): () => void {
  const readActive = () => { void agent.activeRuns().then(followRuns).catch(logFailure('could not follow the answers being written')) }
  agent.live({
    runStarted: r => { expectAttach(r, isOpen); void followRuns([r]).catch(logFailure('could not follow the answer being written')) },
    filesMarked: files => set(s => takeMarks(files, s)),
    caughtUp: () => { readActive(); gap() },
    trouble: (what, e) => reportError('attach', e, what),
  })
  if (typeof window !== 'undefined') window.addEventListener('focus', () => agent.catchUp())
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') agent.catchUp() })
  }
  return readActive
}

/**
 * A question's or an action's card is put on its turn by a hook. A question's card normally joins its run's stream before
 * the run ends; a hook whose first try failed, or an action's, reaches only the stored thread. So when a question or an action changes, the threads
 * read here are stale (`stale`). One whose run is being written here (`running`) waits for that run's end: its card may
 * still come with the turn, and a page read under a live turn would land beneath it.
 */
export function lateCards(running: (chatId: string) => boolean, stale: (which: (chatId: string) => boolean) => void) {
  const asked = new Set<string>()
  // `chats`: the threads the notice concerns; a notice that names none (an older server, a catch-up after a gap) may have changed any.
  agent.onChanged(['approvals'], chats => {
    stale(id => {
      if (chats !== undefined && !chats.includes(id)) return false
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
