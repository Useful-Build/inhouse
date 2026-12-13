"use client"

import * as React from "react"
import { cn } from "@/lib/utils"
import { Tooltip as TooltipPrimitive } from "radix-ui"

// Mount one provider near the app root. A short delay, so passing over icons doesn't flash labels.
function TooltipProvider({
  delayDuration = 500,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  return (
    <TooltipPrimitive.Provider
      data-slot="tooltip-provider"
      delayDuration={delayDuration}
      {...props}
    />
  )
}

/** How long a tooltip stays up. Long enough to read a label; past it, it only covers the page. */
export const TOOLTIP_SHOWN_MS = 3000

// Radix keeps a tooltip open for as long as the pointer rests on its trigger or the trigger has focus. Here it closes
// itself after TOOLTIP_SHOWN_MS, controlled or not (a controlled owner gets onOpenChange(false)). It shows again only on a
// new hover or focus: Radix opens on the pointer's first move over the trigger, and a resting pointer doesn't count.
// The close goes through Radix: an open tooltip closes when another announces itself (its `tooltip.open` event), and
// only a close Radix makes restarts the provider's open delay. Set from outside, the next label would show at once.
const RADIX_TOOLTIP_OPEN = "tooltip.open"

function Tooltip({
  open: openProp,
  defaultOpen = false,
  onOpenChange,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Root>) {
  const [own, setOwn] = React.useState(defaultOpen)
  const open = openProp ?? own
  const shown = React.useRef(false)
  const change = (next: boolean) => {
    shown.current = next
    if (openProp === undefined) setOwn(next)
    onOpenChange?.(next)
  }
  const expire = React.useEffectEvent(() => {
    document.dispatchEvent(new CustomEvent(RADIX_TOOLTIP_OPEN))
    // Radix closes only a tooltip whose content is drawn; one that isn't is closed here.
    if (shown.current) change(false)
  })
  React.useEffect(() => {
    if (!open) return
    shown.current = true
    const timer = window.setTimeout(expire, TOOLTIP_SHOWN_MS)
    return () => window.clearTimeout(timer)
  }, [open])
  return <TooltipPrimitive.Root data-slot="tooltip" open={open} onOpenChange={change} {...props} />
}

function TooltipTrigger({
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Trigger>) {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />
}

function TooltipContent({
  className,
  sideOffset = 4,
  children,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Content>) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        data-slot="tooltip-content"
        sideOffset={sideOffset}
        className={cn(
          "z-100 w-fit origin-(--radix-tooltip-content-transform-origin) animate-in rounded-md bg-primary px-2 py-1 text-xs font-medium text-balance text-primary-foreground fade-in-0 zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95",
          className
        )}
        {...props}
      >
        {children}
        <TooltipPrimitive.Arrow className="z-100 size-2.5 translate-y-[calc(-50%_-_2px)] rotate-45 rounded-[2px] bg-primary fill-primary" />
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  )
}

export { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider }
