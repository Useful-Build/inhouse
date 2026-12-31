// What a new discount code may have at most, under the limits of Shopify's own row for it: its uses and how long it lasts
// (`t:discount_uses`, `t:discount_days`, brand settings, audited). The server refuses a code past either before anyone is
// asked. An Admin sets them; a Member reads them.
import { useSyncExternalStore } from 'react'
import { DISCOUNT_DAYS, DISCOUNT_DAYS_SETTING, DISCOUNT_USES, DISCOUNT_USES_SETTING, discountChoices } from '../../../../shared/contract/settings-table'
import { agent } from '../../../agent'
import { useUi } from '../../../state/store'
import { Select } from '../../../ui/select-field'
import { tell } from '../../settings/write'

export function DiscountLimits({ mayChange }: { mayChange: boolean }) {
  const showToast = useUi(s => s.showToast)
  const { settings } = useSyncExternalStore(agent.subscribe, agent.getSnapshot)
  const now = discountChoices(settings)
  const rows = [
    { key: DISCOUNT_USES_SETTING, label: 'Most uses of one code', help: 'A code always has a limit on uses. One with more than this is refused.', value: now.uses, options: DISCOUNT_USES, done: (v: string) => `A new code can be used at most ${v} times.` },
    { key: DISCOUNT_DAYS_SETTING, label: 'Longest a code may last', help: 'A code always has an end date. One that ends later than this is refused.', value: now.days, options: DISCOUNT_DAYS, done: (v: string) => `A new code can last at most ${v}.` },
  ]
  return (
    <>
      {rows.map(r => (
        <div key={r.key} data-discount-limit={r.key} className="mt-4 flex flex-wrap items-center justify-between gap-x-7 gap-y-2 border-t border-border pt-4">
          <div className="min-w-0 flex-1 basis-55">
            <h4 className="m-0 text-base font-medium">{r.label}</h4>
            <p className="m-0 mt-px text-sm text-pretty text-muted-foreground">{r.help}</p>
          </div>
          {mayChange
            ? <Select size="sm" label={r.label} minWidth={112} value={r.value} options={[...r.options]} onChange={v => tell(agent.setSetting(r.key, v).then(() => showToast(r.done(v), { icon: 'check' })))} />
            : <span className="flex-none text-base">{r.value}</span>}
        </div>
      ))}
    </>
  )
}
