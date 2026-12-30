// A part of a page that comes and goes with a choice above it: it opens and closes in place instead of jumping.
import type { ReactNode } from 'react'
import { Collapsible, CollapsibleContent } from '@/components/ui/collapsible'

/** `children` leave the page once it has closed. */
export function Fold({ open, children }: { open: boolean; children: ReactNode }) {
  return (
    <Collapsible open={open}>
      <CollapsibleContent className="overflow-hidden data-[state=closed]:animate-collapsible-up data-[state=open]:animate-collapsible-down motion-reduce:animate-none">{children}</CollapsibleContent>
    </Collapsible>
  )
}
