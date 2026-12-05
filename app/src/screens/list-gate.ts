// One list's state for a page (U-03, U-06), with its Retry and, for the Inhouse team under a live support grant, its Load.
import { agent } from '../agent'
import type { AgentData, ResourceKey } from '../agent/types'
import { listState } from '../state/derive'
import type { ListState } from '../state/derive'
import type { AgentErrorCode } from '../agent/types'

export interface Gate { state: ListState; error?: AgentErrorCode; onRetry: () => void; onLoad?: () => void }

export function gateOf(data: AgentData, key: ResourceKey): Gate {
  const read = () => { agent.retry(key).catch((e: unknown) => console.warn('Inhouse: could not read the list again.', e)) }
  const error = Object.hasOwn(data.resources, key) ? data.resources[key].error : undefined
  return { state: listState(data, key), ...(error ? { error } : {}), onRetry: read, ...(data.people.supportGrant?.live ? { onLoad: read } : {}) }
}
