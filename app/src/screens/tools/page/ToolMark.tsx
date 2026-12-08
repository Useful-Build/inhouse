// The mark of a tool connected by address: its first letters on the same tile a logo sits on. A built-in tool has a logo file by its
// key; a connection has none, and a missing file would draw as a broken image. Decorative: the name is always beside it.
import { cn } from '@/lib/utils'
import { initialsOf } from './view'

const SIZE = { sm: 'size-5.5 rounded-sm text-2xs', lg: 'size-11.5 rounded-xl text-md', xl: 'size-16 rounded-2xl text-xl' } as const

export function ToolMark({ name, size = 'lg', className }: { name: string; size?: keyof typeof SIZE; className?: string }) {
  return (
    <span aria-hidden="true" className={cn('flex flex-none items-center justify-center border border-border bg-logo-tile font-strong text-logo-tile-foreground', SIZE[size], className)}>
      {initialsOf(name)}
    </span>
  )
}
