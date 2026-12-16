// When the opening composer (Today and a blank New Task on a computer) is open, and how tall its box is then. Composer.tsx
// draws it; the numbers are the approved board's (ComposerFlex).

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
  /** Something else is going on in it: a menu open, dictation, or a row above the field. A quiet hold. */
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

/** The pill at rest. */
export const REST_HEIGHT = 56
/** Open with nothing above the field. */
export const OPEN_HEIGHT = 110
/** Open: the 1px borders, the field and the buttons under it (96px), then the rows above the field and 10px over them. */
const OPEN_BASE = 2 + 96 + 10

/** The box's height: the pill, the open box, or the open box with `above` px of rows over the field (146 with a card chip). */
export function composerHeight(open: boolean, above: number): number {
  return open ? Math.max(OPEN_HEIGHT, OPEN_BASE + above) : REST_HEIGHT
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
