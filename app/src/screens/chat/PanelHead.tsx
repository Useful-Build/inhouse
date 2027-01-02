// The top of an approval's panel on Approvals, as its card's own: the tool's mark and name, what the yes covers, then the title.
import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import type { ActionCard } from '../../agent/types'
import { SheetTitle } from '@/ui/sheet'
import { cn } from '@/lib/utils'
import { IconButton } from '../../ui'
import { metaOf } from './ask-card'
import type { Whose } from './ask-card'
import { CardLogo } from './card-logo'
import { StepsLogos } from './FixSteps'

/** An approval's mark, tool and kicker, for its panel's head. */
export function panelMeta(card: ActionCard, whose: Whose): { logo: ReactNode; tool: string; kicker: string; warn: boolean } {
  return { logo: card.steps ? <StepsLogos steps={card.steps.items} /> : <CardLogo accountId={card.tool.accountId} />, ...metaOf(card, whose) }
}

/** How long a panel's answers are out of reach as it opens: the second press of a double one on Approve was meant for the card. */
const FRESH_MS = 500
/** Whether this panel only just opened (`on`: the ones of Approvals on a computer, which an Approve may open). */
export function useJustOpened(on: boolean): boolean {
  const [fresh, setFresh] = useState(on)
  useEffect(() => {
    const t = setTimeout(() => setFresh(false), FRESH_MS)
    return () => clearTimeout(t)
  }, [])
  return fresh
}

export function PanelHead({ logo, tool, kicker, warn = false, title, onClose, children }: { logo: ReactNode; tool: string; kicker: string; warn?: boolean; title: string; onClose: () => void; children?: ReactNode }) {
  return (
    <div className="flex-none px-6.5 pt-5.5" data-panel-head>
      <div className="flex min-h-5 items-center gap-1.5 text-approval-meta text-muted-foreground">
        {logo}
        <span className="mr-1 font-medium whitespace-nowrap text-foreground-2">{tool}</span>
        <span className={cn('min-w-0 flex-1', warn && 'font-medium text-warning-text')}>{kicker}</span>
        <IconButton icon="close" label="Close" tip={false} onClick={onClose} className="-my-2 -mr-1.5" />
      </div>
      <SheetTitle className="mt-4 text-2xl leading-tight font-semibold tracking-approval-title text-pretty wrap-anywhere">{title}</SheetTitle>
      {children}
    </div>
  )
}
