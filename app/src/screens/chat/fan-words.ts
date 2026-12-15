// The card fan's own words around its cards: the hint line under them and Shuffle's counter. Pure, so a test pins each
// rule without drawing the fan.

/** Why the ideas are held back: the agent is paused, or another notice over the composer (the connection, the spending limit). */
export type FanHeld = 'paused' | 'link' | 'notice' | null

export const HINT = {
  idle: 'Click a card to put it in the box, or drag it up.',
  filled: 'In the composer. Edit it, then send.',
  routine: 'In the composer. Send it and we set up the routine together.',
  paused: 'The ideas come back when an Admin resumes the agent.',
  link: 'The ideas come back when the connection does.',
  notice: 'The ideas come back when the agent can answer again.',
} as const

/** The card a click or a drop put in the composer: its question, and whether it is the routine (which opens as a draft). */
export type Filled = { question: string; routine: boolean } | null

/**
 * The card still in the composer once its words are `draft`. Clearing the composer takes the card out, so the hint never
 * says a card is in the box when the box is empty, and words typed after that are the person's own.
 */
export const filledAfter = (filled: Filled, draft: string): Filled => (draft.trim() === '' ? null : filled)

/** The hint line: why the ideas are held back, else what the card in the composer does, else how to use the cards. */
export function hintOf(held: FanHeld, filled: Filled): string {
  if (held !== null) return HINT[held]
  if (filled === null) return HINT.idle
  return filled.routine ? HINT.routine : HINT.filled
}

/** Shuffle's quiet counter: the set showing of how many ("2 of 3"), back to 1 after the last. Null with one set (no Shuffle). */
export const setCount = (deal: number, sets: number): string | null => (sets > 1 ? `${(deal % sets) + 1} of ${sets}` : null)
