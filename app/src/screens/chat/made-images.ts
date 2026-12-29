// The places an answer keeps for the pictures an image model makes in it (a new one, an edit or a cut-out),
// from what the server says of each call (`images`) and the files that came. Pure, and the same live and after a reload.
import type { CallImages, ImageNotMade } from '../../../shared/contract/images'
import type { TurnFile } from '../../../shared/contract/runs'

/** One picture's place: waited for, there, or not coming (with the reason). Its shape is known from the start. */
export type Place = { key: string; width: number; height: number } & (
  | { state: 'waiting' }
  | { state: 'ready'; file: TurnFile & { image: NonNullable<TurnFile['image']> } }
  | { state: 'failed'; why: Exclude<ImageNotMade, 'stopped'> }
)

/** A turn's image call; `live` while its turn runs, so a picture that isn't there yet is still waited for. */
export type AnswerCall = CallImages & { live: boolean }

/**
 * The places in order: each call's as it was made, then those of calls only their files tell of (a turn whose trace is
 * gone). A picture that never came and has no reason, or that the person's Stop ended, has no place once the turn is over.
 */
export function placesOf(files: readonly TurnFile[], calls: readonly AnswerCall[]): Place[] {
  const made = new Map<string, Extract<Place, { state: 'ready' }>['file']>()
  for (const f of files) if (f.image !== undefined) made.set(`${f.image.call}.${f.image.n}`, { ...f, image: f.image })
  const places = calls.flatMap(c => Array.from({ length: c.count }, (_, i): Place[] => {
    const key = `${c.call}.${i + 1}`
    const shape = { key, width: c.width, height: c.height }
    const file = made.get(key)
    if (file !== undefined) { made.delete(key); return [{ ...ownShape(file, shape), state: 'ready', file }] }
    const miss = c.notMade.find(m => m.n === i + 1)
    if (miss !== undefined) return miss.why === 'stopped' ? [] : [{ ...shape, state: 'failed', why: miss.why }]
    return c.live ? [{ ...shape, state: 'waiting' }] : []
  }).flat())
  return [...places, ...[...made].map(([key, file]): Place => ({ ...ownShape(file, { key, width: 1, height: 1 }), state: 'ready', file }))]
}

const ownShape = (f: { image: { width?: number; height?: number } }, or: { key: string; width: number; height: number }) =>
  f.image.width !== undefined && f.image.height !== undefined ? { ...or, width: f.image.width, height: f.image.height } : or

/** "2 of 4 ready", while some are there and others still come; null otherwise. */
export function readyWords(places: readonly Place[]): string | null {
  const ready = places.filter(p => p.state === 'ready').length
  return ready > 0 && places.some(p => p.state === 'waiting') ? `${ready} of ${places.length} ready` : null
}

/** Why a place stays empty. */
export const NOT_MADE_TEXT: Readonly<Record<Exclude<ImageNotMade, 'stopped'>, string>> = {
  policy: 'The model refused this one',
  rejected: "The model couldn't make this one",
  late: 'This one took too long',
  service: "This one didn't come through",
  busy: 'The model was too busy',
  setup: "Image making isn't set up yet",
  unsaved: "This one couldn't be saved",
}

/** What Retry sends as the person's message; null when asking again can't help. */
export function retryWords(n: number, why: Exclude<ImageNotMade, 'stopped'>): string | null {
  if (why === 'setup') return null
  return why === 'policy' || why === 'rejected' ? `Try image ${n} again with a different description.` : `Try image ${n} again.`
}

const SHAPES = [[1, 1], [4, 5], [5, 4], [3, 4], [4, 3], [2, 3], [3, 2], [9, 16], [16, 9], [21, 9], [9, 21]] as const
/** A picture's shape in words: "4:5" for a usual one (a model rounds its sides to whole blocks of pixels), else its size. */
export function shapeWords(width: number, height: number): string {
  const near = SHAPES.find(([w, h]) => Math.abs((width / height) / (w / h) - 1) < 0.03)
  return near ? near.join(':') : `${width} x ${height}`
}
