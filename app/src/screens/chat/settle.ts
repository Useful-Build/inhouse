// The one change of an answer's pictures when the agent chooses its results (OutputMedia.tsx): the grid keeps what it
// shows until the results can be drawn, then takes their order at once. Nothing slides: a result that wasn't already in
// its spot fades up. What's there on the first draw (a reload, another tab) never moves.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Shown } from './made-images'

/** One picture as drawn, with its address once it's there. */
export interface Picture { shown: Shown; src?: string }
export interface Arrangement { results: readonly Picture[]; drafts: readonly Picture[] }

/** Past this the grid settles without the results that aren't in yet. */
export const SETTLE_WITHIN_MS = 2000

const NOTHING: Arrangement = { results: [], drafts: [] }

/** What the mouse or a finger last pressed. */
let pressed: EventTarget | null = null
if (typeof document !== 'undefined') document.addEventListener('pointerdown', e => { pressed = e.target }, true)

/**
 * Called before a settle, for after it: whoever was on something in the grid that's gone, or folded away now, is put on the
 * same control of the same picture, or on the first result when that one doesn't show. Not when they got there by pressing
 * it with the mouse, where focus doesn't show: moving it would open a tooltip out of nowhere. Focus that a script or a
 * screen reader set counts as the keyboard's, whatever was clicked before it.
 */
function keepFocus(): () => void {
  const was = document.activeElement
  // Read now: once the grid changes, the focus may already be gone from it.
  const byMouse = was !== null && pressed instanceof Node && was.contains(pressed) && !was.matches(':focus-visible')
  const under = was?.closest('.pictures')?.parentElement
  const tile = was?.closest<HTMLElement>('.picture-tile')
  const control = tile ? [...tile.querySelectorAll('button')].findIndex(b => b === was) : -1
  const shows = (e: Element | null | undefined) => (e?.getClientRects().length ?? 0) > 0
  return () => {
    if (!under || byMouse || shows(was)) return
    const same = [...under.querySelectorAll<HTMLElement>('[data-picture-file]')].find(t => t.dataset.pictureFile === tile?.dataset.pictureFile)?.querySelectorAll('button')[control]
    const to = shows(same) ? same : under.querySelector<HTMLElement>('.picture-open')
    to?.focus({ preventScroll: true })
  }
}

/**
 * What to show now of `now`, for the agent's `choice` (made-images.ts `choiceOf`). `before`: the choice there was before
 * anything was drawn, so one made since waits too, with nothing to keep showing. `visible`: how many results show.
 * `moved`: which settle last moved a picture, by its key. `onSettle` hears of each, in the same change.
 */
export function useSettle(choice: string, before: string, now: Arrangement, visible: number, onSettle: (from: Arrangement, to: Arrangement) => void): Arrangement & { moved: Readonly<Record<string, number>> } {
  const [settled, setSettled] = useState({ choice: before, times: 0, moved: {} as Readonly<Record<string, number>> })
  const waiting = choice !== settled.choice
  const last = useRef(waiting ? NOTHING : now)
  // A saved file may not be stored by the browser, so a loaded result is there for its tile only while something holds it.
  const held = useRef(new Map<string, HTMLImageElement>())
  const refocus = useRef<() => void>(undefined)
  const newest = useRef({ now, visible, onSettle })
  useLayoutEffect(() => {
    newest.current = { now, visible, onSettle }
    if (!waiting) last.current = now
  })
  useLayoutEffect(() => {
    refocus.current?.()
    refocus.current = undefined
  }, [settled.times])
  useEffect(() => {
    if (!waiting) {
      held.current.clear()
      return
    }
    let over = false
    // Settles whatever happens: one that can't be read is its own tile's error, which takes the tile away.
    const canDraw = async (src: string): Promise<void> => {
      const img = held.current.get(src) ?? Object.assign(new Image(), { src })
      held.current.set(src, img)
      await img.decode().catch(() => undefined)
    }
    const settle = () => {
      if (over) return
      over = true
      clearTimeout(late)
      const from = last.current
      const to = newest.current.now
      const movers = to.results.slice(0, newest.current.visible).filter((p, i) => from.results[i]?.shown.key !== p.shown.key)
      refocus.current = keepFocus()
      setSettled(s => ({ choice, times: s.times + 1, moved: { ...s.moved, ...Object.fromEntries(movers.map(p => [p.shown.key, s.times + 1])) } }))
      newest.current.onSettle(from, to)
    }
    const late = setTimeout(settle, SETTLE_WITHIN_MS)
    void Promise.all(newest.current.now.results.flatMap(p => (p.src === undefined ? [] : [canDraw(p.src)]))).then(settle)
    return () => { over = true; clearTimeout(late) }
  }, [waiting, choice])
  return { ...(waiting ? last.current : now), moved: settled.moved }
}
