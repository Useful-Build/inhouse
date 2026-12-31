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
/** When the server calls a check missed (its `ON_TIME_MS`), with a minute for this computer's clock running ahead. */
const MISSED_AFTER_MS = 11 * 60_000

/**
 * A page left open past the next check's time reads again until that check shows (as running, or as the new last one),
 * so the cards never stay those of the check before. A check that never starts has its own status card, and nothing
 * tells the page when that appears: it reads once more then. That read is kept when `due` moves to the following check,
 * which the first read past this one's time already does.
 */
export function useReadWhenDue(due: number | null, read: () => void) {
  const missed = useRef(new Map<number, number>())
  useEffect(() => {
    const timers = missed.current
    return () => { timers.forEach(clearTimeout); timers.clear() }
  }, [])
  useEffect(() => {
    if (due === null) return
    const look = () => { if (document.visibilityState === 'visible') read() }
    // A hidden page needs no read of its own: every list is read again when it's shown.
    if (!missed.current.has(due)) missed.current.set(due, window.setTimeout(look, Math.max(0, due + MISSED_AFTER_MS - Date.now())))
    let tries = 0
    let id = window.setTimeout(function again() {
      look()
      tries += 1
      if (tries < DUE_TRIES) id = window.setTimeout(again, DUE_POLL_MS)
    }, Math.max(0, due - Date.now()) + DUE_WAIT_MS)
    return () => window.clearTimeout(id)
  }, [due, read])
}
