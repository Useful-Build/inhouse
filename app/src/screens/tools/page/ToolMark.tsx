// The mark of a tool connected by address: the vendor logo when its exact address is a known one, else its first letters on the
// same tile a logo sits on (an unknown address has no file, and a missing file would draw as a broken image). Decorative: the name is always beside it.
import { cn } from '@/lib/utils'
import { LogoTile } from '../../../ui'
import { initialsOf } from './initials'

const SIZE = { sm: 'size-5.5 rounded-sm text-2xs', lg: 'size-11.5 rounded-xl text-md', xl: 'size-16 rounded-2xl text-xl' } as const

/** `logo`: the vendor logo its exact address earns (the server checked its file exists); without it, the initials. */
export function ToolMark({ name, logo, size = 'lg', className }: { name: string; logo?: string | undefined; size?: keyof typeof SIZE; className?: string }) {
  if (logo !== undefined) return <LogoTile k={logo} size={size} className={className} />
  return (
    <span aria-hidden="true" className={cn('flex flex-none items-center justify-center border border-border bg-logo-tile font-strong text-logo-tile-foreground', SIZE[size], className)}>
      {initialsOf(name)}
    </span>
  )
}
