// What covers a picture while it's made: light through the two windows of the Inhouse mark, on a wall, with a branch's
// shadow moving over it (engine.ts). Under it is the same light held still, drawn with the page: all there is in a small
// tile, with less motion asked for and where there's no graphics chip, and what shows until the first frame is drawn.
import { useEffect, useRef } from 'react'
import type { RefObject } from 'react'
import { ARRIVE_MS, lightTile, type LightTile } from './engine'

/** A little longer than the still light takes to fade (picture-grid.css). */
const FADED_MS = 820

/** The still light. The windows' shape and lean are the shader's (shader.ts), in hundredths of the tile's short side. */
export function StillLight() {
  return (
    <span aria-hidden="true" data-light className="window-light"><Windows /></span>
  )
}

/** `n`: the tile's place in the grid, for a fall of light of its own. `arriving`: `picture` can be drawn, so the light opens onto it. */
export function WindowLight({ n, picture, arriving, onArrived }: {
  n: number; picture: RefObject<HTMLImageElement | null>; arriving: boolean; onArrived: () => void
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const tile = useRef<LightTile | null>(null)
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const made = lightTile(canvas.current!, n)
    tile.current = made
    return () => { made?.stop(); tile.current = null }
  }, [n])
  useEffect(() => {
    if (!arriving) return
    let id: ReturnType<typeof setTimeout> | undefined, gone = false
    // A clock from when the light begins to open, and not its own end, for a page that's hidden and draws no frame.
    const wait = (opens: boolean) => { if (!gone) id = setTimeout(onArrived, opens ? ARRIVE_MS + 100 : FADED_MS) }
    if (picture.current && tile.current) void tile.current.arrive(picture.current).then(wait)
    else wait(false)
    return () => { gone = true; clearTimeout(id) }
  }, [arriving, picture, onArrived])
  return (
    <span aria-hidden="true" data-light className="window-light"><Windows /><canvas ref={canvas} /></span>
  )
}

function Windows() {
  return (
    <svg viewBox="-50 -50 100 100">
      <path transform="matrix(1.041 -.0998 -.3579 .995 -2.59 -1.19)" d="M-38 37.2V-20a17.2 17.2 0 0 1 34.4 0V37.2zM3.6 37.2V-20a17.2 17.2 0 0 1 34.4 0V37.2z" />
    </svg>
  )
}
