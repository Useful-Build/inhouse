// Whether the agent can make images now, as Settings and the Images skill's page say it.
import type { AgentData, AgentState } from '../agent/types'
import type { ImageRefusal } from '../../shared/contract/images'
import { imagesOn } from '../../shared/contract/settings-table'

/**
 * `off`: an Admin switched it off. `no-provider`: switched on, but nothing is set up to make them. A refusal: set up, but
 * the provider turned down the last picture tried, and will the next until that's put right.
 */
export type ImageMaking = 'on' | 'off' | 'no-provider' | ImageRefusal

export function imageMaking({ agent, data }: { agent: Pick<AgentState, 'toggles'>; data: Pick<AgentData, 'imagesReady' | 'imageRefusal'> }): ImageMaking {
  if (!imagesOn(agent.toggles['t:images'])) return 'off'
  return data.imagesReady === false ? 'no-provider' : data.imageRefusal ?? 'on'
}

/** What both places say of a refusal. */
export const IMAGE_REFUSED: Record<ImageRefusal, string> = {
  credits: 'On, but not working: the image provider says there are no credits left',
  login: "On, but not working: the image provider didn't accept the login",
  access: "On, but not working: the image provider doesn't allow it for this workspace",
}
