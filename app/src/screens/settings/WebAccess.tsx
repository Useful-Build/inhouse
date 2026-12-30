// Which websites Inhouse may open: any, the listed ones or none, as one choice. The list sits under the choice that uses it.
import { cn } from '@/lib/utils'
import { Fold } from '../../ui/fold'
import { RadioGroup, RadioOption } from '../../ui/radio'
import { WEB_REACH } from './content'
import type { Row, WebReach } from './content'
import { CARD, saveRow } from './SettingRow'
import { WebsiteList } from './WebsiteList'

export function WebAccess({ row, saved }: { row: Row; saved: string }) {
  const option = (k: WebReach, className?: string) => <RadioOption value={k} title={WEB_REACH[k].label} text={WEB_REACH[k].text} className={className} />
  return (
    <RadioGroup value={row.value} onValueChange={v => saveRow(row, v)} aria-label={row.title} className={cn(CARD, 'gap-0')}>
      {option('open')}
      {option('list', 'border-t border-divider')}
      <Fold open={row.value === 'list'}><div className="pr-5 pb-4 pl-13.5"><WebsiteList saved={saved} editable /></div></Fold>
      {option('none', 'border-t border-divider')}
    </RadioGroup>
  )
}
