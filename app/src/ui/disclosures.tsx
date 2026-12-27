// Sections that open one by one (U-09, a skill's reference files). Every section starts closed and any number can be open.
// A section's content is built only while it is open (the markdown renderer is the heavy part), so a closed section holds
// none of its text in the page. On the Radix accordion: each trigger is a button with `aria-expanded` and `aria-controls`,
// Enter and Space toggle it and Up and Down move between triggers.
import type { ReactNode } from 'react'
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion'
import { Icon } from './index'

export type Disclosure = {
  id: string
  title: string
  /** The title's id, when content elsewhere names the section (`aria-labelledby`). */
  titleId?: string
  /** Small mono text beside the title (a file's path). */
  hint?: string
  /** What the section holds, built each time it opens. */
  content: () => ReactNode
}

// A section's row: the card's side padding, a 44px tap height, no underline on hover and the base focus outline in place of
// the stock ring. The chevron is level with the first line.
const TRIGGER = 'min-h-14 items-center gap-3 px-5 py-3 text-base font-strong hover:no-underline sm:px-10 [&>.ms]:translate-y-0 ' +
  'focus-visible:ring-0 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring'

/** A list of sections, all closed. `label` names the group for a screen reader. */
export function Disclosures({ label, items }: { label: string; items: Disclosure[] }) {
  return (
    <Accordion type="multiple" role="group" aria-label={label}>
      {items.map(item => (
        <AccordionItem key={item.id} value={item.id} className="border-divider">
          <AccordionTrigger className={TRIGGER}>
            <Icon name="description" size={20} className="flex-none text-foreground-3" />
            <span className="flex min-w-0 flex-1 flex-col gap-0.5 sm:flex-row sm:items-baseline sm:gap-3">
              <span id={item.titleId} className="min-w-0 text-pretty">{item.title}</span>
              {item.hint && <span className="min-w-0 font-mono text-xs font-normal break-all text-muted-foreground">{item.hint}</span>}
            </span>
          </AccordionTrigger>
          <AccordionContent className="px-5 pt-2 pb-9 sm:px-10 sm:pb-11">{item.content()}</AccordionContent>
        </AccordionItem>
      ))}
    </Accordion>
  )
}
