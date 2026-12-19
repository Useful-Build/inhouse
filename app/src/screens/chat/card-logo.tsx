// An approval's tool mark, 16px: on its card's meta line and on a run report's drafted approval. The mark is the one the
// Tools page and the steps resolve (`toolLogo`), on its light tile like every logo; a tool with none shows the neutral tool
// glyph, never initials. Decorative: the tool's name is always next to it.
import { useAgentData } from '../../state/store'
import { cn } from '@/lib/utils'
import { Icon, LogoTile } from '../../ui'
import { logoKeyOf } from './ask-card'
import { KIND_ICON, toolLogo } from './step-data'

export function CardLogo({ accountId, className }: { accountId: string; className?: string }) {
  const logo = toolLogo(useAgentData(), logoKeyOf(accountId))
  if (logo !== null) return <LogoTile k={logo} size="meta" className={className} />
  return (
    <span aria-hidden="true" className={cn('flex size-4 flex-none items-center justify-center text-muted-foreground', className)}>
      <Icon name={KIND_ICON.tool} size={14} />
    </span>
  )
}
