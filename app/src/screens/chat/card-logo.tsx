// An approval's tool mark, 16px: on its card's meta line and on a run report's drafted approval. The mark is the one the
// Tools page and the steps resolve (`toolLogo`), on its light tile like every logo; a tool that isn't connected (a catalog tool,
// a channel like Slack) still has its vendor's logo, so it shows that; a tool with none shows the neutral tool glyph, never
// initials. Decorative: the tool's name is always next to it.
import { useAgentData } from '../../state/store'
import { cn } from '@/lib/utils'
import { Icon, InhouseMark, LogoTile } from '../../ui'
import { logoKeyOf } from './ask-card'
import { KIND_ICON, toolLogo } from './step-data'

export function CardLogo({ accountId, className }: { accountId: string; className?: string }) {
  const data = useAgentData()
  const key = logoKeyOf(accountId)
  // `toolLogo` knows only connected tools, on purpose (a connection's key may have no file): the catalog and the channels name the vendors that do.
  const logo = toolLogo(data, key) ?? (data.tools.catalog.some(c => c.k === key) || data.tools.channels.some(c => c.key === key) ? key : null)
  // Inhouse's own action (a purchase order), which no connected tool carries out.
  if (key === 'inhouse') return <span className={cn('flex size-4 flex-none items-center justify-center', className)}><InhouseMark size={13} className="text-current" /></span>
  if (logo !== null) return <LogoTile k={logo} size="meta" className={className} />
  return (
    <span aria-hidden="true" className={cn('flex size-4 flex-none items-center justify-center text-muted-foreground', className)}>
      <Icon name={KIND_ICON.tool} size={14} />
    </span>
  )
}
