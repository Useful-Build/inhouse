// Whether the agent can make images now, as Settings and the Images skill's page say it.
import type { AgentData, AgentState } from '../agent/types'
import { imagesOn } from '../../shared/contract/settings-table'

/** `off`: an Admin switched it off. `no-provider`: switched on, but nothing is set up to make them. */
export type ImageMaking = 'on' | 'off' | 'no-provider'

export function imageMaking({ agent, data }: { agent: Pick<AgentState, 'toggles'>; data: Pick<AgentData, 'imagesReady'> }): ImageMaking {
  if (!imagesOn(agent.toggles['t:images'])) return 'off'
  return data.imagesReady === false ? 'no-provider' : 'on'
}
