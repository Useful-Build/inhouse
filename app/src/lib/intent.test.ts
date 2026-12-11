// Reading ahead on intent. Ways it could break, written first:
//  - a pointer crossing a control on its way elsewhere reads it ahead (no rest), or one resting on it never does;
//  - a touch reads ahead on its way past (a touch has no rest, only its press);
//  - a press or keyboard focus waits for the rest instead of reading at once;
//  - a pointer that moved on still reads the control it left.
import type { PointerEvent } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { intent, REST_MS } from './intent'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

const enter = (pointerType: string) => ({ pointerType }) as PointerEvent

test('a resting mouse or pen reads ahead after the rest, not before', () => {
  for (const kind of ['mouse', 'pen']) {
    const go = vi.fn()
    intent(go).onPointerEnter(enter(kind))
    vi.advanceTimersByTime(REST_MS - 1)
    expect(go, kind).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(go, kind).toHaveBeenCalledOnce()
  }
})

test('a pointer that leaves before the rest, or moves on to another control, reads only where it rests', () => {
  const a = vi.fn(), b = vi.fn()
  const onA = intent(a), onB = intent(b)
  onA.onPointerEnter(enter('mouse'))
  onA.onPointerLeave()
  vi.advanceTimersByTime(REST_MS * 2)
  expect(a).not.toHaveBeenCalled()
  onA.onPointerEnter(enter('mouse'))
  vi.advanceTimersByTime(REST_MS / 2)
  onB.onPointerEnter(enter('mouse'))
  vi.advanceTimersByTime(REST_MS)
  expect(a).not.toHaveBeenCalled()
  expect(b).toHaveBeenCalledOnce()
})

test('a touch reads ahead only on its press; a press and keyboard focus read at once', () => {
  const go = vi.fn()
  const on = intent(go)
  on.onPointerEnter(enter('touch'))
  vi.advanceTimersByTime(REST_MS * 2)
  expect(go).not.toHaveBeenCalled()
  on.onPointerDown()
  expect(go).toHaveBeenCalledTimes(1)
  on.onFocus()
  expect(go).toHaveBeenCalledTimes(2)
})
