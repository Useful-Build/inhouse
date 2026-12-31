// The largest price drop, under the limits of Shopify's price changes: the most one price may go down in one change
// (`t:price_drop`, a brand setting, audited). The server refuses a larger one before anyone is asked. An Admin sets it; a
// Member reads it.
import { useSyncExternalStore } from 'react'
import { PRICE_DROP_SETTING, PRICE_DROPS, priceDropLimit } from '../../../../shared/contract/settings-table'
import { agent } from '../../../agent'
import { useUi } from '../../../state/store'
import { Select } from '../../../ui/select-field'
import { tell } from '../../settings/write'

const LABEL = 'Largest price drop'

export function PriceDrop({ mayChange }: { mayChange: boolean }) {
  const showToast = useUi(s => s.showToast)
  const { settings } = useSyncExternalStore(agent.subscribe, agent.getSnapshot)
  const now = `${priceDropLimit(settings[PRICE_DROP_SETTING])}%`
  const save = (next: string) => tell(agent.setSetting(PRICE_DROP_SETTING, next).then(() => showToast(`No price may drop by more than ${next} in one change.`, { icon: 'check' })))
  return (
    <div data-price-drop={now} className="mt-4 flex flex-wrap items-center justify-between gap-x-7 gap-y-2 border-t border-border pt-4">
      <div className="min-w-0 flex-1 basis-55">
        <h4 className="m-0 text-base font-medium">{LABEL}</h4>
        <p className="m-0 mt-px text-sm text-pretty text-muted-foreground">A change that lowers any price by more than this is refused.</p>
      </div>
      {mayChange ? <Select size="sm" label={LABEL} minWidth={96} value={now} options={[...PRICE_DROPS]} onChange={save} /> : <span className="flex-none text-base">{now}</span>}
    </div>
  )
}
