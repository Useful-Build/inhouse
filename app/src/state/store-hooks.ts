// Hooks that read the agent's state and data, re-rendering on change.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { agent } from '../agent'
import type { AgentData, AgentState, LibraryFile, LiveRead } from '../agent/types'
import { holdable, oneAtATime } from '../agent/http/live'
import { stageIndex } from '../agent/types'
import { PRODUCT_STAGE } from './derive'
import type { Ctx } from './derive'

/** The files in the Library, re-rendering when one is deleted or restored. */
export const useLibraryFiles = (): LibraryFile[] => useSyncExternalStore(agent.subscribe, agent.listFiles)

/** The deleted files, re-rendering when one is deleted, restored or read. */
export const useDeletedFiles = (): LibraryFile[] => useSyncExternalStore(agent.subscribe, agent.listDeletedFiles)

/** Agent domain state, re-rendering on change. */
export const useAgentState = (): AgentState => useSyncExternalStore(agent.subscribe, agent.getSnapshot)

/** Read-only domain data (problems, tools, usage, people, chat strings): everything that is not state. */
export const useAgentData = (): AgentData => useSyncExternalStore(agent.subscribe, agent.read)

/** The stage index the view is pinned to. */
const PRODUCT_S = stageIndex(PRODUCT_STAGE)
/**
 * Stage index, agent state and data: the input every selector in derive.ts takes. The demo's scenario switch isn't in it:
 * a scenario shows through the data the client reads (the mock serves another snapshot per scenario).
 */
export function useCtx(): Ctx {
  const agentState = useAgentState()
  const data = useAgentData()
  return useMemo(() => ctxOf(agentState, data), [agentState, data])
}
/** The same input read now, outside React (an action in the store). */
export const ctxNow = (): Ctx => ctxOf(agent.getSnapshot(), agent.read())
// There are no stages, in the product and in the demo too: the view is
// pinned to the Act view, and the technical `stage` setting stays, unread.
const ctxOf = (agentState: AgentState, data: AgentData): Ctx => ({ S: PRODUCT_S, agent: agentState, data, noStages: true })

/**
 * A count that moves each time one of `lists` went stale on the server (a live notice, or a catch-up after a gap): an
 * effect that reads a page's own copy keeps it in its deps. While `hold` is true nothing moves, and one move follows
 * when it ends (live.ts `holdable`). Never moves in the demo.
 */
export function useChanged(lists: readonly LiveRead[], hold = false): number {
  const [n, setN] = useState(0)
  const [gate] = useState(() => holdable(() => setN(x => x + 1)))
  const key = lists.join(' ')
  useEffect(() => agent.onChanged(key.split(' ') as LiveRead[], gate.changed), [key, gate])
  useEffect(() => { gate.hold(hold) }, [gate, hold])
  return n
}

/**
 * A page's own read of a list the client doesn't hold: when the page opens (`on`), whenever one of `lists` goes stale,
 * and when `key` changes. One read at a time, so an older answer never lands on a newer one (live.ts `oneAtATime`);
 * `read` settles its own failure. `hold`: no read for a change while an editor or a save is open (one follows it).
 * Returns the read, for a Retry.
 */
export function useLiveRead(lists: readonly LiveRead[], read: () => Promise<unknown>, o: { on?: boolean; hold?: boolean; key?: unknown } = {}): () => void {
  const { on = true, hold = false, key } = o
  const latest = useRef(read)
  useEffect(() => { latest.current = read }, [read])
  const [run] = useState(() => oneAtATime(() => latest.current()))
  const changed = useChanged(lists, hold)
  useEffect(() => { if (on) run() }, [on, run, changed, key])
  return run
}
