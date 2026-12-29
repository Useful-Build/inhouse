// @vitest-environment jsdom
// The status line's dots and words through a turn. Ways it can fail: the first state plays a seam from nothing, a change of
// state doesn't, a second read folds the dots though their move stays, the old words stay in the page for a test or a
// reader to find, a step's move follows its words instead of its tool, rows the person closed open again after a notice
// or a wait takes the line, or the clock skips a second that passes while the line is being drawn.
import { act, createElement, useLayoutEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { StatusLook } from './status'
import type { LiveStep } from './view'

vi.mock('../../state/store', () => {
  const ui = { phone: false, scenario: 'Normal' }
  const useUi = Object.assign((pick: (s: typeof ui) => unknown) => pick(ui), { getState: () => ui })
  return { useUi, useCtx: () => ({ data: { tools: { details: { shopify: { name: 'Shopify' } } } } }) }
})
vi.mock('../../state/derive', async orig => ({ ...await orig<object>(), readingTools: () => ['shopify'] }))
const { StatusLine } = await import('./LiveSteps')
const { ViewChat, forgetViews } = await import('../../ui/agent/view-memory')
const { frames: clock } = await import('../../state/frame-clock')
// Loaded before the tests: code that first loads while one runs can arrive after it has looked.
await import('./HelpersLine')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove() })

type Line = Exclude<StatusLook, { kind: 'words' }>
const say = (line: Line, steps?: LiveStep[]) => act(async () => root.render(createElement(StatusLine, { line, start: null, steps })))
const step = (label: string, tool: string) => say({ kind: 'step', text: label }, [{ id: label, label, tool }])
const dots = () => { const all = host.querySelectorAll('svg[data-mark]'); expect(all).toHaveLength(1); return all[0] }
const move = () => dots().getAttribute('data-mark')

describe('StatusLine', () => {
  test("each state has its move, and a step its tool's, whatever its words say", async () => {
    for (const kind of ['starting', 'thinking', 'writing', 'held', 'waiting'] as const) {
      await say({ kind, text: kind })
      expect(move()).toBe(kind)
    }
    await step('Searching the web', 'mcp__apps__shopify_orders_list')
    expect(move()).toBe('reading')
    await step('Reading a file', 'mcp__actions__shopify_order_tag_add')
    expect(move()).toBe('writing')
    // A job's own line: no tool is behind it.
    await say({ kind: 'step', text: 'Carrying on' })
    expect(move()).toBe('thinking')
  })

  test('the first state has no seam; a change of move plays one from its first frame; the same move carries on', async () => {
    await say({ kind: 'starting', text: 'Starting' })
    expect(dots().hasAttribute('data-seam')).toBe(false)
    await step('Reading a file', 'Read')
    const reading = dots()
    expect(reading.hasAttribute('data-seam')).toBe(true)
    await step('Reading a web page', 'WebFetch')
    expect(dots(), 'another read: the dots never stop').toBe(reading)
    await say({ kind: 'thinking', text: 'Thinking' })
    expect(dots(), 'drawn anew, so the seam starts over').not.toBe(reading)
  })

  test('new words roll in, and the old ones are only drawn by CSS', async () => {
    const title = () => host.querySelector('[data-slot=trace-title]')!
    await say({ kind: 'starting', text: 'Starting' })
    expect(title().hasAttribute('data-rolled')).toBe(false)
    expect(host.querySelector('.words-out')).toBeNull()
    await say({ kind: 'thinking', text: 'Thinking' })
    expect(title().hasAttribute('data-rolled')).toBe(true)
    expect(host.querySelector('.words-out')!.getAttribute('data-was')).toBe('Starting')
    expect(host.textContent).toBe('Thinking')
  })

  test('the clock shows its first second when that second passes between the draw and its timer', async () => {
    vi.useFakeTimers()
    try {
      const start = Date.now()
      vi.setSystemTime(start + 990)
      const line = { kind: 'thinking', text: 'Thinking' } as const
      const Late = () => {
        // Runs before the line's own effect, as a busy page does: the second passes in between.
        useLayoutEffect(() => { vi.setSystemTime(start + 1010) }, [])
        return createElement(StatusLine, { line, start })
      }
      act(() => root.render(createElement(Late)))
      expect(host.querySelector('[data-elapsed]')?.textContent).toBe('· 1s')
      act(() => { vi.advanceTimersByTime(990) })
      expect(host.querySelector('[data-elapsed]')?.textContent).toBe('· 2s')
    } finally {
      vi.useRealTimers()
    }
  })

  test('helper rows the person closed stay closed after a held notice takes the line and the run steps on', async () => {
    forgetViews()
    clock.arrived(Date.now(), Date.now())
    const T = 't_Aaaaaaaaaaaaaaaaaaaaaa'
    const frames = [{ ev: { type: 'helper.started', turnId: T, helperId: 'hA', name: 'Read refund reasons', work: 'reading' }, ms: Date.now() }] as const
    const draw = (line: Line) => act(async () => root.render(createElement(ViewChat.Provider, { value: 'c_1' }, createElement(StatusLine, { line, start: null, frames: [...frames], turnId: T }))))
    const head = () => host.querySelector<HTMLButtonElement>('[data-helpers-head]')!
    // The helpers chunk loads lazily: act waits on its module, then the render it unblocks.
    const settle = () => act(async () => { await import('./HelpersLine') })
    await draw({ kind: 'thinking', text: 'Thinking' })
    await settle()
    expect(head().getAttribute('aria-expanded')).toBe('true')
    await act(async () => { head().click() })
    expect(head().getAttribute('aria-expanded')).toBe('false')
    await draw({ kind: 'held', text: 'Held' })
    expect(host.querySelector('[data-helpers-head]')).toBeNull()
    await draw({ kind: 'thinking', text: 'Thinking' })
    await settle()
    expect(head().getAttribute('aria-expanded')).toBe('false')
  })
})
