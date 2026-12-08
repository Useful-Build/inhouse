// Hooks that read the agent's state and data, re-rendering on change.
import { useMemo, useSyncExternalStore } from 'react'
import { agent } from '../agent'
import type { AgentData, AgentState, LibraryFile } from '../agent/types'
import { stageIndex } from '../agent/types'
import { PRODUCT_STAGE } from './derive'
import type { Ctx } from './derive'

/** The files in the Library, re-rendering when one is deleted or restored. */
export const useLibraryFiles = (): LibraryFile[] => useSyncExternalStore(agent.subscribe, agent.listFiles)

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
