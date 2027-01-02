// Today's two timers: what moves with the clock while the page stays open.
import { useEffect, useRef, useState } from 'react'
import { calendarOf, type Display } from '../../lib/format'
import { nowOf } from '../../state/display'

/**
 * Redraws at the top of each hour of the brand's clock, and when the page is shown again (a sleeping computer holds
 * timers back): the greeting and the date only turn on an hour.
 */
export function useHourTurns(d: Display) {
  const [, setTurns] = useState(0)
  useEffect(() => {
    let id: number | undefined
    const arm = () => {
      window.clearTimeout(id)
      const now = nowOf()
      id = window.setTimeout(turn, (60 - calendarOf(now, d).minute) * 60_000 - (now % 60_000))
    }
    const turn = () => { setTurns(n => n + 1); arm() }
    const shown = () => { if (document.visibilityState === 'visible') turn() }
    arm()
    document.addEventListener('visibilitychange', shown)
    return () => { window.clearTimeout(id); document.removeEventListener('visibilitychange', shown) }
  }, [d])
}

/** How soon after a check is due Today looks for it, how often, and how many times. */
const DUE_WAIT_MS = 15_000
const DUE_POLL_MS = 30_000
const DUE_TRIES = 20
/** When the server calls a check missed (its `ON_TIME_MS`), with three minutes for this computer's clock running ahead. */
export const MISSED_AFTER_MS = 13 * 60_000
/** The longest `setTimeout` takes (24.8 days): a longer one fires at once. A monthly check can be further off. */
const MAX_DELAY_MS = 2 ** 31 - 1

/** Runs `run` at `when`, in as many timers as that takes. `keep` gets each one, to clear. */
function runAt(when: number, run: () => void, keep: (id: number) => void) {
  keep(window.setTimeout(() => { if (Date.now() < when) runAt(when, run, keep); else run() }, Math.min(Math.max(0, when - Date.now()), MAX_DELAY_MS)))
}

/**
 * A page left open past the next check's time reads again until that check shows (as running, or as the new last one),
 * so the cards never stay those of the check before. A check that never starts has its own status card, and nothing
 * tells the page when that appears: it reads once more then. That read is kept when `due` moves to the following check,
 * which the first read past this one's time already does. `lately` is a time that passed before the page was opened and
 * may still turn out missed: the server only ever sends the following one.
 */
export function useReadWhenDue(due: number | null, lately: number | null, read: () => void) {
  const missed = useRef(new Map<number, number>())
  useEffect(() => {
    const timers = missed.current
    return () => { timers.forEach(clearTimeout); timers.clear() }
  }, [])
  useEffect(() => {
    // A hidden page needs no read of its own: every list is read again when it's shown.
    const look = () => { if (document.visibilityState === 'visible') read() }
    for (const at of [due, lately]) {
      if (at !== null && !missed.current.has(at)) runAt(at + MISSED_AFTER_MS, look, id => missed.current.set(at, id))
    }
  }, [due, lately, read])
  useEffect(() => {
    if (due === null) return
    let tries = 0
    let id: number | undefined
    const keep = (next: number) => { id = next }
    runAt(due + DUE_WAIT_MS, function again() {
      if (document.visibilityState === 'visible') read()
      tries += 1
      if (tries < DUE_TRIES) runAt(Date.now() + DUE_POLL_MS, again, keep)
    }, keep)
    return () => window.clearTimeout(id)
  }, [due, read])
}
