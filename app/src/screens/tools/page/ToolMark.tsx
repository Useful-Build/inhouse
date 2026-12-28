// The mark of a tool connected by address: the vendor logo when its exact address is a known one; else the tool's own icon
// (the hub fetched it, our origin serves it) on the same tile a logo sits on; else its first letters on that tile. The
// letters also show while the icon loads and stay if it fails, so a broken image is never drawn. Decorative: the name is
// always beside it.
import { useState, type ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { LogoTile } from '../../../ui'
import { initialsOf } from './initials'

const SIZE = { sm: 'size-5.5 rounded-sm text-2xs', pick: 'size-5.5 rounded-sm text-2xs', stack: 'size-6 rounded-sm text-2xs', lg: 'size-11.5 rounded-xl text-md', xl: 'size-16 rounded-plugin-card text-plugin-mark' } as const
/** A fetched icon's glyph, the size a logo's glyph is on the same tile (ui LogoTile); a round tile's 2px smaller. */
const GLYPH = { sm: 'size-3.5', pick: 'size-3.25', stack: 'size-4', lg: 'size-5.75', xl: 'size-7.5' } as const
const ROUND_GLYPH = { sm: 'size-3', pick: 'size-3', stack: 'size-3.5', lg: 'size-5', xl: 'size-7' } as const

type Props = { name: string; logo?: string | undefined; icon?: string | undefined; size?: keyof typeof SIZE; round?: boolean; className?: string }

/**
 * `logo`: the vendor logo its exact address earns (the server checked its file exists), which wins. `icon`: where the
 * tool's own icon loads from (icon-src.ts `iconOf`). Without either, the initials.
 * `round`: a tile in the composer's overlapping stack, where the next tile covers this one's right edge, so the initials
 * drop to one letter and none of it is hidden.
 */
export function ToolMark({ name, logo, icon, size = 'lg', round, className }: Props) {
  if (logo !== undefined) return <LogoTile k={logo} size={size} round={round} className={className} />
  // Keyed by its address: a new icon starts loading afresh, never showing the last one's failure.
  if (icon !== undefined) return <FetchedIcon key={icon} name={name} src={icon} size={size} round={round} className={className} />
  return <Tile name={name} size={size} round={round} className={className} />
}

function Tile({ name, size, round, className, children }: Omit<Props, 'logo' | 'icon' | 'size'> & { size: keyof typeof SIZE; children?: ReactNode }) {
  return (
    <span aria-hidden="true" data-tool-initials className={cn('relative flex flex-none items-center justify-center border border-border bg-logo-tile font-strong text-logo-tile-foreground', SIZE[size], round && 'rounded-full', className)}>
      {children ?? initialsOf(name).slice(0, round ? 1 : 2)}
    </span>
  )
}

function FetchedIcon({ name, src, size, round, className }: Omit<Props, 'logo' | 'icon' | 'size'> & { src: string; size: keyof typeof SIZE }) {
  const [state, setState] = useState<'loading' | 'loaded' | 'failed'>('loading')
  if (state === 'failed') return <Tile name={name} size={size} round={round} className={className} />
  return (
    <Tile name={name} size={size} round={round} className={className}>
      {state === 'loading' && initialsOf(name).slice(0, round ? 1 : 2)}
      <img
        src={src} alt="" draggable={false} decoding="async"
        onLoad={() => setState('loaded')} onError={() => setState('failed')}
        className={cn('object-contain', (round ? ROUND_GLYPH : GLYPH)[size], state === 'loading' && 'absolute invisible')}
      />
    </Tile>
  )
}
