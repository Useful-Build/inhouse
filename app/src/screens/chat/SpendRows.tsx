// A spend's rows on its card and in its panel (spend-words.ts): what will be made, the model and the balance, or, in
// amber, that there is no price. Plain text only: the values are the tool's.
import type { ActionCard } from '../../agent/types'
import { cn } from '@/lib/utils'
import { Icon } from '../../ui'
import { spendRows } from './spend-words'

export function SpendRows({ card }: { card: Pick<ActionCard, 'state' | 'spend' | 'tool'> }) {
  const rows = spendRows(card)
  if (rows.length === 0) return null
  return (
    <ul className="m-0 mt-2 list-none p-0" data-card-spend>
      {rows.map(r => (
        <li key={r.label} className="flex flex-wrap gap-x-3 gap-y-0.5 border-b border-divider py-2 text-approval-row text-foreground-2 last:border-b-0" data-spend-row={r.label}>
          <span className="w-28 shrink-0 text-approval-meta text-muted-foreground">{r.label}</span>
          <span className={cn('min-w-0 grow basis-48 leading-body wrap-anywhere', r.warn && 'flex items-center gap-1.5 font-medium text-warning-text')}>
            {r.warn && <Icon name="error" size={16} className="flex-none" />}{r.value}
          </span>
        </li>
      ))}
    </ul>
  )
}
