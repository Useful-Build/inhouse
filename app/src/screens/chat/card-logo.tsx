// An approval's tool mark, 16px: on its card's meta line and on a run report's drafted approval. The mark is the one the
// Tools page and the steps resolve (`toolLogo`), on its light tile like every logo; a tool that isn't connected (a catalog tool,
// a channel like Slack) still has its vendor's logo, so it shows that; a tool with none shows the neutral tool glyph, never
// initials. Decorative: the tool's name is always next to it.
import { useAgentData } from '../../state/store'
import { cn } from '@/lib/utils'
import { Icon, InhouseMark, LogoTile } from '../../ui'
import { logoKeyOf } from './ask-card'
import { KIND_ICON, toolLogo } from './step-data'

/** `md`: 32px, before a row's title (Settings' Auto-approvals). */
export function CardLogo({ accountId, size = 'meta', className }: { accountId: string; size?: 'meta' | 'md'; className?: string }) {
  const big = size === 'md'
  const data = useAgentData()
  const key = logoKeyOf(accountId)
  // `toolLogo` knows only connected tools, on purpose (a connection's key may have no file): the catalog and the channels name the vendors that do.
  const logo = toolLogo(data, key) ?? (data.tools.catalog.some(c => c.k === key) || data.tools.channels.some(c => c.key === key) ? key : null)
  // Inhouse's own action (a purchase order), which no connected tool carries out.
  if (key === 'inhouse') return <InhouseMark size={big ? 32 : 16} className={className} />
  if (logo !== null) return <LogoTile k={logo} size={size} className={className} />
  return (
    <span aria-hidden="true" className={cn('flex flex-none items-center justify-center text-muted-foreground', big ? 'size-8' : 'size-4', className)}>
      <Icon name={KIND_ICON.tool} size={big ? 20 : 14} />
    </span>
  )
}
