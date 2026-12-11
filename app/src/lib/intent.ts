// Reading ahead on intent: what a control opens starts loading when the pointer rests on it, on the press that is
// about to open it, and when the keyboard reaches it, so the click itself finds it there.
import type { PointerEvent } from 'react'

/** How long the pointer rests on a control before what it opens is read ahead: long enough that a pointer crossing the sidebar reads nothing. */
export const REST_MS = 100

// One pointer rests on one control at a time, so one timer serves them all: entering another control replaces it.
let resting: ReturnType<typeof setTimeout> | undefined

/** The handlers that run `go` on intent. A touch has no rest (its press comes at once), so only its press counts. */
export const intent = (go: () => void) => ({
  onPointerEnter: (e: PointerEvent) => {
    clearTimeout(resting)
    if (e.pointerType !== 'touch') resting = setTimeout(go, REST_MS)
  },
  onPointerLeave: () => clearTimeout(resting),
  onPointerDown: go,
  onFocus: go,
})
