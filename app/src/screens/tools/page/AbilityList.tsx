// The list of what the agent can do with a tool: one card, a row for each ability (its mark, name, line and a badge or a
// control). A tool connected by address and Shopify share it, so every tool page reads the same.
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Icon } from '../../../ui'

export interface AbilityItem {
  key: string
  icon: string
  title: string
  text: ReactNode
  /** `on` tints the mark; `muted` is for an ability that can't run now. */
  tone: 'on' | 'muted'
  /** The state at the row's end; a check goes before it for an ability that is on. Null when `trailing` says it. */
  badge: { label: string; check: boolean } | null
  /** A control at the row's end in place of the badge. */
  trailing?: ReactNode
  /** The row's switch position, for a row that has a switch. */
  mode?: string
  /** A line under the description, such as a warning. */
  note?: ReactNode
}

const NAME = 'text-md font-strong'
const DESC = 'text-sm text-pretty text-muted-foreground'

export function AbilityList({ items, clamp = true }: { items: readonly AbilityItem[]; clamp?: boolean }) {
  return (
    <div className="rounded-2xl border border-border bg-card px-5">
      {items.map((r, i) => (
        <div key={r.key} data-ability={r.key} data-switch={r.mode} className={cn('flex flex-wrap items-center gap-3.5 py-4', i > 0 && 'border-t border-divider')}>
          <span className={cn('flex size-8.5 flex-none items-center justify-center rounded-lg', r.tone === 'on' ? 'bg-secondary text-foreground' : 'bg-fill text-muted-foreground')}>
            <Icon name={r.icon} size={18} />
          </span>
          <div className="min-w-0 flex-1 basis-40">
            <div className={cn(NAME, 'wrap-anywhere')}>{r.title}</div>
            <div className={cn(DESC, clamp && 'line-clamp-2', 'wrap-anywhere')}>{r.text}</div>
            {r.note}
          </div>
          {r.trailing}
          {r.badge !== null && <Badge variant="outline" size="lg" className="gap-1">{r.badge.check && <Icon name="check" size={13} />}{r.badge.label}</Badge>}
        </div>
      ))}
    </div>
  )
}
