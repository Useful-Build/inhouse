// One row of a card on Slack's page: a title, a line under it and its control.
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

export function Row({ title, sub = false, children, control }: { title?: string; /** A row under the card's first one, a little closer. */ sub?: boolean; children: ReactNode; control?: ReactNode }) {
  return (
    <div data-slack-row className={cn('flex flex-wrap items-center gap-x-7 gap-y-3 border-t border-border px-5 first:border-t-0', sub ? 'py-3.5' : 'py-4')}>
      <div className="min-w-0 grow basis-55">
        {title !== undefined && <div className="text-base font-medium wrap-anywhere">{title}</div>}
        <div className={cn('text-sm text-pretty text-muted-foreground', title !== undefined && 'mt-px')}>{children}</div>
      </div>
      {control}
    </div>
  )
}
