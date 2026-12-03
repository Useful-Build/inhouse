// What the signed-in person may do (U-12), so a control shows only where the server would accept it. False until `me()`
// is in. `upload` and `teamRequest` are `me().can` keys, each tied to its access row (server/access-matrix.ts `canRows`).
// `chat` and `notifications` are the server's `personal` rows 29 and 60, which `canFor` can't judge without the record:
// both allow exactly a brand's people (member and admin), so they follow the role (build-support/can-roles.test.ts pins
// the rows' allow lists to that).
import { useSyncExternalStore } from 'react'
import { agent } from '../agent'
import type { CanKey } from '../../shared/contract/me'
import { BRAND_PERSON_ROLES } from '../../shared/contract/keys'

export type UiCan = CanKey | 'chat' | 'notifications'

export const canNow = (key: UiCan): boolean => {
  const me = agent.me()
  if (!me) return false
  if (key === 'chat' || key === 'notifications') return (BRAND_PERSON_ROLES as readonly string[]).includes(me.role)
  return me.can[key] === true
}
export const useCan = (key: UiCan): boolean => useSyncExternalStore(agent.subscribe, () => canNow(key), () => canNow(key))
