// The places an answer keeps for the pictures an image model makes in it (a new one, an edit or a cut-out),
// from what the server says of each call (`images`) and the files that came. Pure, and the same live and after a reload.
import type { CallImages, ImageNotMade } from '../../../shared/contract/images'
import type { TurnFile } from '../../../shared/contract/runs'

/** One picture's place: waited for, there, or not coming (with the reason). Its shape is known from the start. */
export type Place = { key: string; width: number; height: number } & (
  | { state: 'waiting' }
  | { state: 'ready'; file: TurnFile & { image: NonNullable<TurnFile['image']> } }
  | { state: 'failed'; name: string; why: Exclude<ImageNotMade, 'stopped'> }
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
    if (miss !== undefined) return miss.why === 'stopped' ? [] : [{ ...shape, state: 'failed', name: miss.name, why: miss.why }]
    return c.live ? [{ ...shape, state: 'waiting' }] : []
  }).flat())
  return [...places, ...[...made].map(([key, file]): Place => ({ ...ownShape(file, { key, width: 1, height: 1 }), state: 'ready', file }))]
}

const ownShape = (f: { image: { width?: number; height?: number } }, or: { key: string; width: number; height: number }) =>
  f.image.width !== undefined && f.image.height !== undefined ? { ...or, width: f.image.width, height: f.image.height } : or

/**
 * What of an answer's files and image calls the chat draws under it. Pictures the agent made as material for a file of the
 * same answer (`forFile`: a page, a PDF, a deck) hold no place and aren't drawn, while the answer runs and once it has saved
 * a file that isn't a made picture: that file is the result, and its pictures stay in the Library. An answer that ends
 * with no such file draws them after all, so nothing that was made and paid for is hidden.
 */
export function inlineOf<F extends TurnFile>(files: readonly F[], calls: readonly AnswerCall[]): { files: readonly F[]; calls: readonly AnswerCall[] } {
  const filed = files.some(f => f.image === undefined)
  const quiet = new Set(calls.filter(c => c.forFile === true && (c.live || filed)).map(c => c.call))
  if (quiet.size === 0) return { files, calls }
  return { files: files.filter(f => f.image === undefined || !quiet.has(f.image.call)), calls: calls.filter(c => !quiet.has(c.call)) }
}

/** "2 of 4 ready", while some are there and others still come; null otherwise. */
export function readyWords(places: readonly Place[]): string | null {
  const ready = places.filter(p => p.state === 'ready').length
  return ready > 0 && places.some(p => p.state === 'waiting') ? `${ready} of ${places.length} ready` : null
}
