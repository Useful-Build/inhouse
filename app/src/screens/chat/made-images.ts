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
 * are its drafts at most (view.ts `drawnOf`). A turn that ends with no such file draws them after all, so nothing that was made is hidden.
 */
export function quietCalls(files: readonly TurnFile[], calls: readonly AnswerCall[], open: boolean): string[] {
  const filed = files.some(f => f.image === undefined)
  return calls.filter(c => c.forFile === true && (open || filed)).map(c => c.call)
}

/** Asking again can't help with this one: image making isn't set up, or a model's key was refused. */
const needsAdmin = (why: ImageNotMade): boolean => why === 'setup' || why === 'key'

/** What the chat still says of a quiet call: only that image making isn't set up or a model's key was refused, which the person has to hear whatever the pictures were for. */
export function quietCall(c: AnswerCall): AnswerCall[] {
  const notMade = c.notMade.filter(m => needsAdmin(m.why))
  return notMade.length === 0 ? [] : [{ ...c, live: false, notMade }]
}

/** A picture or another file that no image call has a place for. */
export type Saved<F extends SavedFile = SavedFile> = { key: string; state: 'saved'; file: F }
/** What `arranged` reads of a file: an answer's own, or one shown on its own. */
export type SavedFile = Pick<TurnFile, 'fileId' | 'name' | 'contentType'> & Partial<TurnFile>
export type Shown = Place | Saved

/**
 * An answer's places and its other files as they're shown: the results the agent chose in its order, then what it never
 * chose, in the order it was made; and the drafts, which go behind their own row with the places that failed (one that says
 * image making isn't set up stays out: the person has to read it). With nothing chosen that's everything, as it came, and
 * the same goes for a turn that saved only drafts. A chosen picture counts as one after it's deleted, so no draft takes its place.
 */
export function arranged<F extends SavedFile>(files: readonly F[], places: readonly Place[]): { results: (Place | Saved<F>)[]; drafts: (Place | Saved<F>)[] } {
  const turns = [...new Set(files.map(f => f.turnId))]
  const delivers = new Set(files.filter(f => f.pick !== 0).map(f => f.turnId))
  const placed = new Set(places.flatMap(p => (p.state === 'ready' ? [p.file.fileId] : [])))
  const all: (Place | Saved<F>)[] = [...places, ...files.filter(f => !f.deleted && !placed.has(f.fileId)).map((file): Saved<F> => ({ key: file.fileId, state: 'saved', file }))]
  const fileOf = (s: Shown) => (s.state === 'ready' || s.state === 'saved' ? s.file : undefined)
  const pick = (s: Shown) => fileOf(s)?.pick
  const isDraft = (s: Shown) => pick(s) === 0 && delivers.has(fileOf(s)?.turnId)
  const turn = (s: Shown) => turns.indexOf(fileOf(s)?.turnId)
  const chosen = all.filter(s => (pick(s) ?? 0) > 0).sort((a, b) => turn(a) - turn(b) || pick(a)! - pick(b)!)
  const aside = all.some(isDraft) ? (s: Shown) => isDraft(s) || (s.state === 'failed' && !needsAdmin(s.why)) : () => false
  return { results: [...chosen, ...all.filter(s => !((pick(s) ?? 0) > 0) && !aside(s))], drafts: all.filter(aside) }
}

/** The agent's choice as one word, the same for as long as it stands (a deleted result is still part of it); empty before there is one. */
export const choiceOf = (files: readonly SavedFile[]): string =>
  files.filter(f => (f.pick ?? 0) > 0).map(f => `${f.turnId} ${String(f.pick).padStart(4, '0')} ${f.fileId}`).sort().join()

/** "2 of 4 ready" for the calls that still have pictures to come, while some of theirs are there; null otherwise. */
export function readyWords(places: readonly Place[]): string | null {
  const callOf = (p: Place) => p.key.slice(0, p.key.lastIndexOf('.'))
  const running = new Set(places.filter(p => p.state === 'waiting').map(callOf))
  const theirs = places.filter(p => running.has(callOf(p)))
  const ready = theirs.filter(p => p.state === 'ready').length
  return ready > 0 ? `${ready} of ${theirs.length} ready` : null
}
