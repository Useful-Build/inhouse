// What the signed-in person may do in a brand's app (U-12), so a control shows only where the server would accept it.
// A chat, the bell, an upload to the Library and a request to the Inhouse team are each allowed to exactly a brand's
// people (member and admin) by their access rows (23, 29, 60, 63, 81 and 100; build-support/can-roles.test.ts pins the
// rows to `BRAND_PERSON_ROLES`), so they follow the role: the Inhouse team's sign-in has none of them. (`me.can` keys are tied to rows through `canFor`, which can't judge a `personal` row without its record, and
// changing that is server/auth's: this keeps the UI's rule beside the rows' own allow lists instead.)
import { useSyncExternalStore } from 'react'
import { agent } from '../agent'
import { BRAND_PERSON_ROLES } from '../../shared/contract/keys'

export type UiCan = 'chat' | 'notifications' | 'upload' | 'teamRequest'

/**
 * Hidden only for a known other role (the Inhouse team): while `me()` isn't in (the demo's Loading scenario reads none)
 * the controls stay, as `newChat` does, and the server still refuses what a role may not do.
 */
export const canNow = (_key: UiCan): boolean => {
  const role = agent.me()?.role
  return role === undefined || (BRAND_PERSON_ROLES as readonly string[]).includes(role)
}
export const useCan = (key: UiCan): boolean => useSyncExternalStore(agent.subscribe, () => canNow(key), () => canNow(key))
