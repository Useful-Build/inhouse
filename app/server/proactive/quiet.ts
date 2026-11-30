// Quiet hours (Stage 1 M5-S, N55). The brand's local window `[quiet_from, quiet_to)` in its zone (`g:tz`), compared on
// wall time with the routines' Intl helper (routines/slots.ts `intlZone`), so DST needs no arithmetic here:
//  - a window with `from > to` wraps midnight (20:00 to 07:00 is quiet at 23:00 and at 06:59, not at 07:00);
//  - equal values mean no quiet hours;
//  - a spring-forward gap is quiet: a boundary inside the skipped hour takes effect at the first instant after it;
//  - a fall-back hour is quiet twice: each instant whose wall time is in the window is quiet, whichever pass it is.
// A zone the runtime doesn't know answers `tz_invalid`, never a guess: the caller stops background work (N55). Pure; the
// gate (gate.ts `gateOf`) and every package that obeys quiet hours (E1, E2, G1a, N) ask this module, nothing else.
import { intlZone } from '../routines/slots.ts'

/** `HH:MM` to minutes past local midnight. Throws on anything else (the row's CHECK and the contract both hold the shape). */
export function minutesOf(hhmm: string): number {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm)
  if (!m) throw new Error(`quiet hours: ${JSON.stringify(hhmm)} is not HH:MM`)
  return Number(m[1]) * 60 + Number(m[2])
}

/** Whether a local wall time is in `[from, to)`, wrapping midnight when `from > to`; equal values are no window. */
export function inWindow(time: string, from: string, to: string): boolean {
  const t = minutesOf(time)
  const f = minutesOf(from)
  const e = minutesOf(to)
  if (f === e) return false
  return f < e ? t >= f && t < e : t >= f || t < e
}

export type QuietAnswer = { quiet: boolean; local: string } | { tzInvalid: string }

/** Whether `nowMs` is in quiet hours in `zone`. `local` is the wall time it read (`HH:MM`). */
export function quietAt(q: { nowMs: number; zone: string; from: string; to: string }): QuietAnswer {
  let local: string
  try {
    local = intlZone(q.zone)(q.nowMs).time
  } catch (e) {
    if (e instanceof RangeError) return { tzInvalid: q.zone }
    throw e
  }
  return { quiet: inWindow(local, q.from, q.to), local }
}
