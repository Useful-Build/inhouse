// What a made picture's place says: why it stays empty, what Retry asks for, and its shape.
import type { ImageNotMade } from '../../../shared/contract/images'

/** Why a place stays empty. */
export const NOT_MADE_TEXT: Readonly<Record<Exclude<ImageNotMade, 'stopped'>, string>> = {
  policy: 'The model refused this one',
  rejected: "The model couldn't make this one",
  late: 'This one took too long',
  service: "This one didn't come through",
  busy: 'The model was too busy',
  setup: "Image making isn't set up yet",
  // Muse is the one model with a key of its own.
  key: "Muse's key was refused or has reached its limit. An Admin can switch Muse off in Settings > Models",
  // It was billed when the model answered: said here, as the person's Usage page shows it.
  unsaved: "Made and paid for, but couldn't be saved",
}

/** What Retry sends as the person's message, by the picture's own name; null when asking again can't help. */
export function retryWords(name: string, why: Exclude<ImageNotMade, 'stopped'>): string | null {
  if (why === 'setup' || why === 'key') return null
  return why === 'policy' || why === 'rejected' ? `Try the image "${name}" again with a different description.` : `Try the image "${name}" again.`
}

const SHAPES = [[1, 1], [4, 5], [5, 4], [3, 4], [4, 3], [2, 3], [3, 2], [9, 16], [16, 9], [21, 9], [9, 21]] as const
/** A picture's shape in words: "4:5" for a usual one (a model rounds its sides to whole blocks of pixels), else its size. */
export function shapeWords(width: number, height: number): string {
  const near = SHAPES.find(([w, h]) => Math.abs((width / height) / (w / h) - 1) < 0.03)
  return near ? near.join(':') : `${width} x ${height}`
}
