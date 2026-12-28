// Help and guides, opened from the account menu. One guide open at a time, on the Radix accordion.
import type { ReactNode } from 'react'
import { SUPPORT_LINE } from '../../shared/support-contact'
import { useAgentData, useUi } from '../state/store'
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion'
import { IconTile, Window, WindowHeader } from '../ui'

// Inhouse's look on the stock accordion: a divider between guides, the tile and title centred with base text, the
// chevron level with them, no underline on hover and the base focus outline in place of the stock ring.
const GUIDE_TRIGGER = 'min-h-14 items-center gap-3 py-2 text-base font-strong hover:no-underline [&>.ms]:translate-y-0 ' +
  'focus-visible:ring-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring'

/** One guide in Help: an `Accordion` item with its icon tile and title, and the text that opens under it. */
function Guide({ title, icon, children }: { title: string; icon: string; children: ReactNode }) {
  return (
    <AccordionItem value={title} className="border-divider">
      <AccordionTrigger className={GUIDE_TRIGGER}>
        <IconTile icon={icon} />
        <span className="min-w-0 flex-1">{title}</span>
      </AccordionTrigger>
      <AccordionContent className="ml-11.5 text-base leading-prose text-pretty text-foreground-3">{children}</AccordionContent>
    </AccordionItem>
  )
}

export function HelpWindow() {
  const open = useUi(s => s.pop === 'help')
  const { help } = useAgentData()
  if (!open) return null
  const close = () => useUi.getState().patch({ pop: null })

  return (
    <Window onClose={close} label="Help and guides" size="md">
      <WindowHeader title="Help and guides" onClose={close} />
      <div className="flex-1 overflow-auto px-5.5 pt-1 pb-5.5">
        <Accordion type="single" collapsible className="rounded-2xl border border-border bg-card px-4">
          {help.map(g => <Guide key={g.title} title={g.title} icon={g.icon}>{g.text}</Guide>)}
        </Accordion>
        <p data-support-line className="mt-4 text-sm text-pretty text-muted-foreground">{"Can't find it? "}{SUPPORT_LINE}</p>
      </div>
    </Window>
  )
}
