// When the opening composer (Today and a blank New Task on a computer) is open, and how tall its box is then. Composer.tsx
// draws it; the numbers are the approved board's (ComposerFlex).
import { useEffect, useState } from 'react'

/** What can hold the composer open. */
export type OpenHolds = {
  /** The page keeps it open (a blank New Task). */
  held: boolean
  /** The text field itself has focus: the only focus that opens a resting box. */
  fieldFocused: boolean
  /** What's in the field: only words hold it open, not spaces. */
  draft: string
  /** A card is attached ("About: ..."). */
  about: boolean
  /** A file is dragged over the box. */
  dragging: boolean
  /** Whether the box was open before this state: quiet holds only keep an open box open. */
  wasOpen: boolean
  /** Focus is in the composer or one of its menus, not on the field: a quiet hold. */
  focused: boolean
  /** Something else is going on in it: a menu open, dictation, or a press that hasn't been released. A quiet hold. */
  busy: boolean
}

/**
 * Only the field (its focus and its words), an attached card, a file dragged over the box and the page's hold open it.
 * Everything else that has focus or is going on in it only keeps an already-open box open. So it closes when focus
 * leaves with the field empty and no card (Escape and a send both take focus out of it), and never while held open.
 */
export function composerOpen(h: OpenHolds): boolean {
  return h.held || h.fieldFocused || h.draft.trim() !== '' || h.about || h.dragging
    || (h.wasOpen && (h.focused || h.busy))
}

/**
 * Whether the pointer is pressed, until the click its release makes has landed. A press elsewhere takes focus from the
 * field: closing then would move what's being pressed out from under the pointer, and the box and the page have to
 * close in the same frame, or the page overshoots and drifts back.
 */
export function usePressed(on: boolean): boolean {
  const [pressed, setPressed] = useState(false)
  useEffect(() => {
    if (!on) return
    let timer: number | undefined
    // The primary button only: a right click's release can go to the system's menu and never arrive.
    const press = (e: PointerEvent) => { if (e.button === 0) { window.clearTimeout(timer); setPressed(true) } }
    const release = () => { window.clearTimeout(timer); timer = window.setTimeout(() => setPressed(false)) }
    window.addEventListener('pointerdown', press, true)
    window.addEventListener('pointerup', release, true)
    window.addEventListener('pointercancel', release, true)
    return () => {
      window.clearTimeout(timer)
      setPressed(false)
      window.removeEventListener('pointerdown', press, true)
      window.removeEventListener('pointerup', release, true)
      window.removeEventListener('pointercancel', release, true)
    }
  }, [on])
  return pressed
}

/** The pill at rest. */
export const REST_HEIGHT = 56
/** Open with nothing above the field. */
export const OPEN_HEIGHT = 110
/** The open field: two lines, 52px above the foot. It grows with its text up to the chat field's 8-line cap. */
export const OPEN_FIELD_HEIGHT = 44
/** The open box's foot under the field and buttons (the box's `pb-24`). */
export const OPEN_FOOT = 96
/** The chat field's 8-line cap (`--app-composer-input-max`: 8 x 15px at 1.45, plus its 6px padding either side). */
const FIELD_CAP = 8 * 15 * 1.45 + 2 * 6
/** The most the open field grows past its 44px before it scrolls. */
export const FIELD_GROWTH_MAX = FIELD_CAP - OPEN_FIELD_HEIGHT
/** Open: the 1px borders, the field and the buttons under it (96px), then the rows above the field and 10px over them. */
const OPEN_BASE = 2 + OPEN_FOOT + 10

/** The box's height: the pill, the open box, or the open box with `above` px of rows over the field and `extra` px of
 *  field growth (146 with a card chip, grown 1:1 by the field's extra up to the 8-line cap). */
export function composerHeight(open: boolean, above: number, extra = 0): number {
  const growth = Math.min(Math.max(extra, 0), FIELD_GROWTH_MAX)
  return open ? Math.max(OPEN_HEIGHT, OPEN_BASE + above + growth) : REST_HEIGHT
}

/**
 * The room the right group (model, dictate, send) leaves, from the box's inner right edge: the field's right edge at rest
 * (2px clear of the model, however long its name; the board's fixed 136px ran under "Fast"), and the open tools stack's
 * widest (it stops 4px short of the model, so its label truncates). The group sits 8px in at rest and 10px open; `model`
 * is the model button's width, 0 when there's none (Dictate, 36px, is then the group's left end).
 */
export function flexRoom(model: number): { fieldRest: number; toolsEnd: number } {
  return { fieldRest: (model > 0 ? 88 + model : 84) + 2, toolsEnd: (model > 0 ? 90 + model : 86) + 4 }
}

/** A textarea's content height at `height` (auto for the chat fallback, or the open field's base), and at `width` when
 *  given (the open box's final field width, so a morph still animating its sides never wraps the text at the resting
 *  width), so shrinking text or a narrower field measures fresh; its scroll position kept. Transition suppression keeps
 *  the field's height transition (the open morph) from holding the old height during the read, so empty text measures
 *  at the base height instead of the height it is still animating down from. */
export function fieldContentHeight(el: HTMLTextAreaElement, height: number | 'auto' = 'auto', width = 0): number {
  const prevHeight = el.style.height
  const prevWidth = el.style.width
  const prevTransition = el.style.transition
  const top = el.scrollTop
  el.style.transition = 'none'
  el.style.height = height === 'auto' ? 'auto' : `${height}px`
  if (width > 0) el.style.width = `${width}px`
  const measured = el.scrollHeight
  el.style.height = prevHeight
  el.style.width = prevWidth
  // Flush the restored size while transitions are still off: otherwise the next frame sees the measuring height as the
  // start and animates from it, and every key would dip the field and grow it back.
  void el.offsetHeight
  el.style.transition = prevTransition
  el.scrollTop = top
  return measured
}
