// The app's tooltips. Every tooltip goes through this trigger (screens never import components/ui/tooltip), so the
// two rules below hold everywhere:
//  - Focus opens a tooltip only when the focus is visible (keyboard). A window that opens and puts focus on its Close,
//    a menu that gives focus back to its button, or a row a list focuses after a delete shows nothing.
//  - A tooltip never opens at the spot just clicked. A click often mounts a new trigger under the resting pointer (Send
//    turns into Stop, an answered card folds and the thread moves up under it); Radix opens on the pointer's next tiny
//    move. It opens once the pointer has moved away from where it was pressed.
import { useEffect, type ComponentProps } from 'react'
import { Tooltip, TooltipContent, TooltipTrigger as BaseTrigger } from '@/components/ui/tooltip'

/** How far, in px, the pointer moves from where it was last pressed before a tooltip opens under it. */
export const PRESS_SLOP_PX = 8

// Where the pointer was last pressed, until it moves away from there. Capture phase, on the document: it runs before
// the trigger's own handler and whatever a control does with the event (stopping it included). Watched once the first
// trigger mounts, so importing or server-rendering one touches no document.
let pressed: { x: number; y: number } | null = null
let watching = false
const nearPress = (e: { clientX: number; clientY: number }) =>
  pressed !== null && Math.hypot(e.clientX - pressed.x, e.clientY - pressed.y) <= PRESS_SLOP_PX
function watchPresses() {
  if (watching) return
  watching = true
  document.addEventListener('pointerdown', e => { pressed = { x: e.clientX, y: e.clientY } }, true)
  document.addEventListener('pointermove', e => { if (!nearPress(e)) pressed = null }, true)
}

/** Radix's trigger with the app's two rules (above). Radix skips its own open when a handler here prevents the default. */
function TooltipTrigger({ onFocus, onPointerMove, ...rest }: ComponentProps<typeof BaseTrigger>) {
  useEffect(watchPresses, [])
  return (
    <BaseTrigger {...rest}
      onFocus={e => { onFocus?.(e); if (!e.currentTarget.matches(':focus-visible')) e.preventDefault() }}
      onPointerMove={e => { onPointerMove?.(e); if (nearPress(e)) e.preventDefault() }} />
  )
}

export { Tooltip, TooltipContent, TooltipTrigger }
