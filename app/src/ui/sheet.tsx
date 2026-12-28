// The app's sheet. The base sheet (components/ui/sheet.tsx) is base-owned and hard-codes z-50 for its content and
// scrim, outside the token scale, so this wrapper puts both on the sheet layer through the seams the base file
// already offers (its className and its overlayProps), and the base file stays untouched. A sheet opened from a
// window or a page therefore stacks by the one order in index.css, under a viewer enlarged from it.
import type { ComponentProps } from 'react'
import { Sheet, SheetContent as BaseSheetContent, SheetTitle } from '@/components/ui/sheet'
import { cn } from '@/lib/utils'

export { Sheet, SheetTitle }

/** Grounded right edge look on desktop (`side="right"`): full height, no radius, left hairline only, no shadow. */
const FLUSH_RIGHT = 'rounded-none border-0 border-l shadow-none sm:max-w-none'

/**
 * A sheet on the sheet layer: `z-sheet` over a `z-sheet-scrim`, whatever else the caller passes to either. On desktop
 * (`side="right"`), it sits flush against the window's right edge at full height with a left hairline and no shadow.
 */
export function SheetContent({ className, overlayProps, side = 'right', ...props }: ComponentProps<typeof BaseSheetContent>) {
  return <BaseSheetContent side={side} className={cn('z-sheet', side === 'right' && FLUSH_RIGHT, className)}
    overlayProps={{ ...overlayProps, className: cn('z-sheet-scrim', overlayProps?.className) }} {...props} />
}
