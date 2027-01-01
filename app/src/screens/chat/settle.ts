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

/** Settles whatever happens: one that can't be read is its own tile's error, which takes the tile away. */
const canDraw = async (src: string): Promise<void> => {
  const img = new Image()
  img.src = src
  await img.decode().catch(() => undefined)
}

/**
 * What to show now of `now`, for the agent's `choice` (made-images.ts `choiceOf`). `visible`: how many results show.
 * `moved`: which settle last moved a picture, by its key. `onSettle` hears of each, in the same change.
 */
export function useSettle(choice: string, now: Arrangement, visible: number, onSettle: (from: Arrangement, to: Arrangement) => void): Arrangement & { moved: Readonly<Record<string, number>>; times: number } {
  const [settled, setSettled] = useState({ choice, times: 0, moved: {} as Readonly<Record<string, number>> })
  const waiting = choice !== settled.choice
  const last = useRef(now)
  const newest = useRef({ now, visible, onSettle })
  useLayoutEffect(() => {
    newest.current = { now, visible, onSettle }
    if (!waiting) last.current = now
  })
  useEffect(() => {
    if (!waiting) return
    let over = false
    const settle = () => {
      if (over) return
      over = true
      clearTimeout(late)
      const from = last.current
      const to = newest.current.now
      const movers = to.results.slice(0, newest.current.visible).filter((p, i) => from.results[i]?.shown.key !== p.shown.key)
      setSettled(s => ({ choice, times: s.times + 1, moved: { ...s.moved, ...Object.fromEntries(movers.map(p => [p.shown.key, s.times + 1])) } }))
      newest.current.onSettle(from, to)
    }
    const late = setTimeout(settle, SETTLE_WITHIN_MS)
    void Promise.all(newest.current.now.results.flatMap(p => (p.src === undefined ? [] : [canDraw(p.src)]))).then(settle)
    return () => { over = true; clearTimeout(late) }
  }, [waiting, choice])
  return { ...(waiting ? last.current : now), moved: settled.moved, times: settled.times }
}
