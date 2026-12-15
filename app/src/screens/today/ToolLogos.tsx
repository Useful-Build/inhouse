// The logos of the tools behind a card, as a small overlapping stack (at most three). Decorative: the words beside it, or
// the button round it, name the tools.
import { LogoTile } from '../../ui'
import { cn } from '@/lib/utils'

export function ToolLogos({ tools, className }: { tools: readonly string[]; className?: string }) {
  if (tools.length === 0) return null
  return (
    <span aria-hidden="true" data-tool-logos className={cn('flex flex-none items-center', className)}>
      {tools.slice(0, 3).map((k, i) => <LogoTile key={k} k={k} size="sm" className={cn('ring-2 ring-card', i > 0 && '-ml-1.5')} />)}
    </span>
  )
}
