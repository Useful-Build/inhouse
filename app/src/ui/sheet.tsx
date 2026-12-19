// The app's sheet. The base sheet (components/ui/sheet.tsx) is base-owned and hard-codes z-50 for its content and
// scrim, outside the token scale, so this wrapper puts both on the sheet layer through the seams the base file
// already offers (its className and its overlayProps), and the base file stays untouched. A sheet opened from a
// window or a page therefore stacks by the one order in index.css, under a viewer enlarged from it.
import type { ComponentProps } from 'react'
import { Sheet, SheetContent as BaseSheetContent, SheetTitle } from '@/components/ui/sheet'
import { cn } from '@/lib/utils'

export { Sheet, SheetTitle }

/** A sheet on the sheet layer: `z-sheet` over a `z-sheet-scrim`, whatever else the caller passes to either. */
export function SheetContent({ className, overlayProps, ...props }: ComponentProps<typeof BaseSheetContent>) {
  return <BaseSheetContent className={cn('z-sheet', className)}
    overlayProps={{ ...overlayProps, className: cn('z-sheet-scrim', overlayProps?.className) }} {...props} />
}
