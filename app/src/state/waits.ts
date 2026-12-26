// What Approvals still asks, by one rule for its list, its count and the sidebar's badge. An action waits on this viewer when
// they can answer it, or say how it went when it needs a check; a card they can only take back waits on someone else.
import { NEEDS_CHECK } from '../../shared/contract/action-states'
import type { ActionCard } from '../agent/types'

export const waitsOnViewer = (a: ActionCard): boolean =>
  (a.state === 'waiting' && (a.can.allowOnce || a.can.alwaysAllow || a.can.approve || a.can.deny)) || (a.state === NEEDS_CHECK && a.can.resolve)

/** Whether it's still an open ask, of anyone: waiting, needing a check, in a hold it can be taken back from, or a bulk change whose rest this viewer can stop. */
export const isOpenAsk = (a: ActionCard): boolean => a.state === 'waiting' || a.state === NEEDS_CHECK || a.can.undo || a.can.stopRest === true
