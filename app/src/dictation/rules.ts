// Dictation's decisions, with no browser in them.
import { insertAtCursor } from '../lib/dictation'

export const CAP_MS = 60_000
export const LAST_MS = 50_000
export const NO_SOUND_MS = 4_000
/** A recording that started by itself turns the microphone off again when nobody speaks by here. */
export const NOBODY_MS = 8_000
export const ALMOST_MS = 600
/** Enter does nothing for this long after the text lands, so a quick second Enter can't send words nobody has read yet. */
export const NO_SEND_MS = 400

/**
 * How long the text may take after Finish. A slow laptop on one thread writes about as fast as people talk, so twice
 * the sound still waiting is generous there, and 15 s covers loading the model.
 */
export const finishTimeout = (secondsWaiting: number): number => Math.max(15_000, 2_000 * secondsWaiting)
/** How loud a voice is, on the trace's scale. */
export const VOICE = 0.3

const KEYS = 'Enter to finish, Esc to cancel'
export const READY_WAITING = 'Dictation is ready. Press the mic to talk'

/** What the hint says while someone records. `cued`: "Start talking" already stands beside the trace. */
export function hintFor(o: { ms: number; heard: boolean; byItself: boolean; cued: boolean }): string {
  if (o.heard) return KEYS
  if (o.ms > NO_SOUND_MS) return 'No sound yet. Is your microphone on?'
  if (o.cued) return KEYS
  return `${o.byItself ? 'Start talking' : 'Listening'}. ${KEYS}`
}

/** What the timer says: the time so far, then a countdown for the last 10 seconds. */
export function timerFor(ms: number): string {
  if (ms >= LAST_MS) return `${Math.max(1, Math.ceil((CAP_MS - ms) / 1000))}s left`
  const seconds = Math.floor(ms / 1000)
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

/** "about 10 seconds left", in steps coarse enough not to flicker. `rate` is bytes a second. */
export function timeLeft(bytes: number, rate: number): string {
  if (rate <= 0) return 'a few minutes left'
  const seconds = bytes / rate
  if (seconds < 6) return 'a few seconds left'
  if (seconds < 55) return `about ${Math.ceil(seconds / 5) * 5} seconds left`
  const minutes = Math.round(seconds / 60)
  return minutes <= 1 ? 'about a minute left' : `about ${minutes} minutes left`
}

/** After setup, dictation starts by itself only when the person is plainly still waiting for it. A microphone never opens for someone who moved on. */
export const startsByItself = (o: { panelOpen: boolean; typed: boolean; inFront: boolean; microphone: PermissionState | 'unknown' }): boolean =>
  o.panelOpen && !o.typed && o.inFront && o.microphone === 'granted'

const ALWAYS_CAPITAL = new Set(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'january', 'february', 'april', 'june', 'july', 'august', 'september', 'october', 'november', 'december'])

/**
 * Where dictated text lands in a draft. The engine answers whole sentences, so inside one its capital and its full stop
 * don't belong: the first letter goes small unless the word is a name (`names`, in small letters), "I", or has other
 * capitals or digits, and the last full stop goes when more of the draft follows. `text` is what was put in.
 */
export function fitText(draft: string, said: string, start: number, end: number, names: ReadonlySet<string>): { value: string; caret: number; text: string } {
  const before = draft.slice(0, start).trimEnd()
  let text = said
  const first = /^[A-Za-z']+/.exec(text)?.[0] ?? ''
  const plain = /^[A-Z][a-z]*(?:'[a-z]+)?$/.test(first) && !/^I(?:'|$)/.test(first)
  const name = first.toLowerCase().replace(/'s$/, '')
  // "A" can start a sentence or a name like "A-12": what follows the word has to end it.
  const ends = /^(?:[\s.,;:!?]|$)/.test(text.slice(first.length))
  if (before !== '' && !/[.!?:\n]$/.test(before) && !draft.slice(0, start).endsWith('\n') && plain && ends && !ALWAYS_CAPITAL.has(name) && !names.has(name)) {
    text = text[0]!.toLowerCase() + text.slice(1)
  }
  if (draft.slice(end).trim() !== '' && !text.endsWith('..')) text = text.replace(/\.$/, '')
  return { ...insertAtCursor(draft, text, start, end), text }
}

const DISC = 56
/** The filling mic's water, as a clip over its 56px disc: `level` of the way up, with two slow waves on top as strong as `swell`. */
export function waterLine(level: number, swell: number, seconds: number): string {
  const top = level < 0.004 ? DISC + 1 : DISC * (1 - level)
  const high = level < 0.004 ? 0 : 1.9 * swell * Math.min(1, level * 8)
  const points = ['0px 57px']
  for (let x = 0; x <= DISC; x += 4) points.push(`${x}px ${(top + high * (Math.sin(x / 8.5 + seconds * 2.6) + 0.5 * Math.sin(x / 5 - seconds * 1.7))).toFixed(2)}px`)
  points.push('56px 57px')
  return `polygon(${points.join(',')})`
}
