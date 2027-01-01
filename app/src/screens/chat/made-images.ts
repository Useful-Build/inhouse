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
 * Nor has one deleted from the Library (its answer says so under what's left, AnswerFiles.tsx), or one that didn't come at first and is in the task now: a later call fetched it, under the name its place had.
 * `saved`: the task's files, where that call may be another answer's.
 */
export function placesOf(files: readonly TurnFile[], calls: readonly AnswerCall[], saved: readonly TurnFile[] = files): Place[] {
  const made = new Map<string, Extract<Place, { state: 'ready' }>['file']>()
  for (const f of files) if (f.image !== undefined) made.set(`${f.image.call}.${f.image.n}`, { ...f, image: f.image })
  const places = calls.flatMap(c => Array.from({ length: c.count }, (_, i): Place[] => {
    const key = `${c.call}.${i + 1}`
    const shape = { key, width: c.width, height: c.height }
    const file = made.get(key)
    if (file !== undefined) { made.delete(key); return file.deleted ? [] : [{ ...ownShape(file, shape), state: 'ready', file }] }
    const miss = c.notMade.find(m => m.n === i + 1)
    if (miss !== undefined) return miss.why === 'stopped' || saved.some(f => f.image !== undefined && withoutEnding(f.name) === miss.name) ? [] : [{ ...shape, state: 'failed', name: miss.name, why: miss.why }]
    return c.live ? [{ ...shape, state: 'waiting' }] : []
  }).flat())
  return [...places, ...[...made].filter(([, f]) => !f.deleted).map(([key, file]): Place => ({ ...ownShape(file, { key, width: 1, height: 1 }), state: 'ready', file }))]
}

/** A place's name has no ending: its picture's file gets one from its bytes. */
const withoutEnding = (name: string): string => name.replace(/\.\w+$/, '')

const ownShape = (f: { image: { width?: number; height?: number } }, or: { key: string; width: number; height: number }) =>
  f.image.width !== undefined && f.image.height !== undefined ? { ...or, width: f.image.width, height: f.image.height } : or

/**
 * One turn's image calls the chat draws nothing of: those whose pictures the agent made as material for a file of the same
 * answer (`forFile`: a page, a PDF, a deck). They hold no place and aren't drawn while a file of the turn may still come
 * (`open`), and for good once it has saved a file that isn't a made picture: that file is the result, and its pictures
 * stay in the Library. A turn that ends with no such file draws them after all, so nothing that was made is hidden.
 */
export function quietCalls(files: readonly TurnFile[], calls: readonly AnswerCall[], open: boolean): string[] {
  const filed = files.some(f => f.image === undefined)
  return calls.filter(c => c.forFile === true && (open || filed)).map(c => c.call)
}

/** What the chat still says of a quiet call: only that image making isn't set up or a model's key was refused, which the person has to hear whatever the pictures were for. */
export function quietCall(c: AnswerCall): AnswerCall[] {
  const notMade = c.notMade.filter(m => m.why === 'setup' || m.why === 'key')
  return notMade.length === 0 ? [] : [{ ...c, live: false, notMade }]
}

/** "2 of 4 ready", while some are there and others still come; null otherwise. */
export function readyWords(places: readonly Place[]): string | null {
  const ready = places.filter(p => p.state === 'ready').length
  return ready > 0 && places.some(p => p.state === 'waiting') ? `${ready} of ${places.length} ready` : null
}
