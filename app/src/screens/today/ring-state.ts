// The ring's state (Today on a computer): which card is in front, how far the ring has turned in all (`pos`, unbounded,
// so a card that wraps round keeps going the same way), a drag in progress and whether the front card is flipped. Today
// holds it, so the header's band dots and the ring turn the same ring.
import { useRef, useState, type MouseEvent, type PointerEvent } from 'react'
import { DRAG_DEG_PER_PX, DRAG_SLOP, offsetOf, snapOf, wrap } from './ring'

interface RingState { focus: string | null; pos: number; flipped: boolean; drag: number; dragging: boolean }
const START: RingState = { focus: null, pos: 0, flipped: false, drag: 0, dragging: false }

export type Ring = ReturnType<typeof useRing>

/** The ring over `ids` (the live cards, in the ring's order). A front card that leaves hands the front to the card after it. */
export function useRing(ids: readonly string[]) {
  const [s, set] = useState<RingState>(START)
  const n = ids.length
  // The front card: the one in focus, else the first (on open, or when the focused card has gone elsewhere).
  const at = s.focus === null ? -1 : ids.indexOf(s.focus)
  const front = Math.max(0, at)
  const frontId = ids[front] ?? null
  // One card has nowhere to turn to: a turn or a drag would only swing it off centre and back.
  const turn = (d: number) => {
    if (n < 2) return
    set(x => ({ ...x, focus: ids[wrap(front + d, n)]!, pos: x.pos + d, flipped: false }))
  }
  const goTo = (id: string) => {
    const i = ids.indexOf(id)
    if (i < 0 || i === front) return
    set(x => ({ ...x, focus: id, pos: x.pos + offsetOf(i, front, n), flipped: false }))
  }
  return {
    ids, front, frontId, pos: s.pos, drag: s.drag, dragging: s.dragging, flipped: s.flipped,
    turn, goTo,
    flip: () => set(x => ({ ...x, flipped: !x.flipped })),
    /** The front card is set aside: the card after it comes to the front (the one before, when it was the last). */
    remove: (): string | null => {
      if (!frontId) return null
      const rest = ids.filter(id => id !== frontId)
      set(x => ({ ...x, focus: rest[Math.min(front, rest.length - 1)] ?? null, flipped: false }))
      return frontId
    },
    /** A card is back (an Undo): it comes to the front where it stood. */
    bringBack: (id: string) => set(x => ({ ...x, focus: id, flipped: false })),
    /** A drag in progress, in degrees. */
    dragTo: (deg: number) => { if (n > 1) set(x => ({ ...x, drag: deg, dragging: true })) },
    /** The drag ends: the ring snaps to the nearest card. */
    release: () => set(x => {
      const shift = snapOf(x.drag)
      return { ...x, drag: 0, dragging: false, pos: x.pos + shift, focus: n ? ids[wrap(front + shift, n)]! : null }
    }),
  }
}

/** The stage's pointer handlers: a press that moves past the slop drags the ring, and its release snaps it. */
export function useRingDrag(ring: Pick<Ring, 'flipped' | 'dragTo' | 'release'>) {
  // Where a press started, and whether it moved far enough to be a drag: the click that ends a drag is swallowed.
  const press = useRef<{ x: number; moved: boolean } | null>(null)
  const dragged = useRef(false)
  const end = () => {
    const p = press.current
    press.current = null
    if (!p?.moved) return
    dragged.current = true
    ring.release()
  }
  return {
    onPointerDown: (e: PointerEvent) => {
      dragged.current = false
      if (!ring.flipped && e.button === 0) press.current = { x: e.clientX, moved: false }
    },
    onPointerMove: (e: PointerEvent) => {
      const p = press.current
      if (!p) return
      const dx = e.clientX - p.x
      if (!p.moved && Math.abs(dx) <= DRAG_SLOP) return
      // Past the slop the stage keeps the pointer, so a drag that leaves it still ends with a release here.
      if (!p.moved) e.currentTarget.setPointerCapture(e.pointerId)
      p.moved = true
      // The stage scales with the frame: turn by the pointer's drag in the stage's own pixels, so a card-wide drag
      // on screen still turns one card at any scale.
      const stage = e.currentTarget
      const onScreen = stage.getBoundingClientRect().width
      const scale = onScreen > 0 ? stage.clientWidth / onScreen : 1
      ring.dragTo(dx * scale * DRAG_DEG_PER_PX)
    },
    onPointerUp: end,
    onPointerLeave: end,
    // The browser took the pointer (a scroll, a native drag): the ring settles as on a release.
    onPointerCancel: end,
    /** The pointer's click that ends a drag (on a side card the drag ended over) isn't a click. A key's click (detail 0) is. */
    onClickCapture: (e: MouseEvent) => {
      if (!dragged.current || e.detail === 0) return
      dragged.current = false
      e.stopPropagation()
      e.preventDefault()
    },
  }
}
