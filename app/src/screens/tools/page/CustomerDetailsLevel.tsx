// The level of a Shopify read that answers a customer's details (a name, an email): Always allow unless an Admin blocked
// it. It is the one read with a level to set; every other read always runs. The level is the brand's
// `t:customer_details` switch, which the server and the connector both hold to, so this only shows and sets it. A read
// has no Ask first: nothing is sent, so there is no card to approve.
import { useSyncExternalStore } from 'react'
import { CUSTOMER_DETAILS_SETTING, customerDetailsOn } from '../../../../shared/contract/settings-table'
import { agent } from '../../../agent'
import { tell } from '../../settings/write'
import { LevelSwitch, LevelText } from './LevelSwitch'
import type { LevelNotes } from './LevelSwitch'
import type { Level } from './levels'

const NOTES: LevelNotes = { approve: { tip: 'It only reads, so it has no Ask first', off: true } }

/** Whether an Admin left customer details on, as the app holds the setting now. */
export const useCustomerDetailsLevel = (): Extract<Level, 'allow' | 'blocked'> =>
  useSyncExternalStore(agent.subscribe, () => (customerDetailsOn(agent.getSnapshot().toggles[CUSTOMER_DETAILS_SETTING]) ? 'allow' : 'blocked'))

/** The row's end: an Admin's switch, or the level as a Member reads it. */
export function CustomerDetailsLevel({ title, edits }: { title: string; edits: boolean }) {
  const level = useCustomerDetailsLevel()
  if (!edits) return <LevelText level={level} />
  return <LevelSwitch value={level} label={`Permission for ${title}`} busy={false} notes={NOTES} onPick={l => { tell(agent.setToggle(CUSTOMER_DETAILS_SETTING, l === 'allow')) }} />
}
