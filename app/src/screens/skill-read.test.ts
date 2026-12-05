// @vitest-environment jsdom
// A skill page's read of its instructions. Ways it could show the wrong thing, written first:
//  - skill A's read fails, the person goes to skill B (its read still out), and B shows "Couldn't load the instructions";
//  - back on A the old failure shows at once instead of the read asking again;
//  - Retry doesn't ask again, or a late failure of A's read lands on B.
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { AgentError } from '../agent'
import { useSkillRead } from './skill-read'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

type Held = { resolve: () => void; reject: (e: unknown) => void }
let root: Root
let host: HTMLElement
let held: Map<string, Held[]>
const load = vi.fn((name: string) => new Promise<void>((resolve, reject) => { held.set(name, [...(held.get(name) ?? []), { resolve, reject }]) }))
let shown: { failed: string | null; retry: () => void }

function Probe({ want }: { want: string | null }) {
  shown = useSkillRead(want, load)
  return createElement('p', null, shown.failed ?? 'ok')
}
const show = (want: string | null) => act(async () => { root.render(createElement(Probe, { want })) })
const settle = (name: string, i: number, how: 'resolve' | 'reject') =>
  act(async () => { how === 'resolve' ? held.get(name)![i]!.resolve() : held.get(name)![i]!.reject(new AgentError('unavailable', 'down')) })

beforeEach(() => {
  held = new Map(); load.mockClear()
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks() })

describe('useSkillRead', () => {
  test("A's read fails, then B (its read held): B shows no failure; A's failure is A's", async () => {
    await show('a')
    await settle('a', 0, 'reject')
    expect(shown.failed).toBe('unavailable')
    await show('b')
    expect(load).toHaveBeenLastCalledWith('b')
    expect(shown.failed).toBeNull()
    expect(host.textContent).toBe('ok')
    // B's read is still out; once it fails it is B's failure, and A shows none.
    await settle('b', 0, 'reject')
    expect(shown.failed).toBe('unavailable')
    await show('a')
    expect(shown.failed).toBeNull()
    expect(load).toHaveBeenCalledTimes(3)
  })

  test("a late failure of A's read, after the person moved to B, is not B's", async () => {
    await show('a')
    await show('b')
    await settle('a', 0, 'reject')
    expect(shown.failed).toBeNull()
    await settle('b', 0, 'resolve')
    expect(shown.failed).toBeNull()
  })

  test('Retry clears the failure and asks again', async () => {
    await show('a')
    await settle('a', 0, 'reject')
    expect(shown.failed).toBe('unavailable')
    await act(async () => { shown.retry() })
    expect(shown.failed).toBeNull()
    expect(load).toHaveBeenCalledTimes(2)
    await settle('a', 1, 'resolve')
    expect(shown.failed).toBeNull()
  })

  test('nothing to read (the instructions are here): no read, no failure', async () => {
    await show(null)
    expect(load).not.toHaveBeenCalled()
    expect(shown.failed).toBeNull()
  })
})
