// Dictation in the composer (the part that loads with the page): where the text goes and the recording timer. The recorder
// and the failure words load on the first press of the mic (./dictation-recorder).
import { DICTATION_MAX_SECONDS } from '../../shared/dictation/wav'
import type { Recording } from './dictation-recorder'

export { DICTATION_MAX_SECONDS }

/** Where dictated text lands: at `start` to `end` of `value` (a selection is replaced), with a space kept between it and the words around it (none before punctuation). */
export function insertAtCursor(value: string, text: string, start: number, end: number): { value: string; caret: number } {
  const s = Math.min(Math.max(0, start), value.length)
  const e = Math.min(Math.max(s, end), value.length)
  const before = value.slice(0, s)
  const after = value.slice(e)
  const lead = before !== '' && !/\s$/.test(before) ? ' ' : ''
  const trail = after !== '' && !/^[\s.,;:!?)]/.test(after) ? ' ' : ''
  return { value: `${before}${lead}${text}${trail}${after}`, caret: before.length + lead.length + text.length }
}

/** m:ss for the recording timer. */
export const clock = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`

/**
 * Opening the microphone takes a moment (a permission prompt can stay open for minutes), so a second press, or leaving the
 * page, in that time must not leave a second or an orphaned recording running. `start` answers the recording, or null when
 * one is already being opened or the page is gone by the time it opened (that recording is cancelled, so the microphone is
 * released). A failure to open rejects and lets the next press try again.
 */
export function makeStarter(open: () => Promise<Recording>, alive: () => boolean) {
  let starting = false
  return {
    async start(): Promise<Recording | null> {
      if (starting) return null
      starting = true
      try {
        const r = await open()
        if (!alive()) { r.cancel(); return null }
        return r
      } finally {
        starting = false
      }
    },
  }
}
