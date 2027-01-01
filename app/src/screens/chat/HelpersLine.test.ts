// @vitest-environment jsdom
// The helpers' line, rows and houses through a turn. Ways it can fail: the rows start closed, or open again after the
// person closed them; a helper's end plays no seam, or a step of its own does; a house has the wrong pose, closes its eyes
// when done, or plays its finish for a helper that ended before it was drawn; a finding is lost; a stopped helper
// reads as a failure; Try again sends, or throws away a draft; or an opened row says a step that was cut off is done.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { HelperFrame } from './view'

const ui = vi.hoisted(() => ({ phone: false, chatDraft: '', set: vi.fn() }))
vi.mock('../../state/store', () => {
  const state = () => ({ phone: ui.phone, chatDraft: ui.chatDraft, setComposerText: ui.set })
  const useUi = Object.assign((pick: (s: ReturnType<typeof state>) => unknown) => pick(state()), { getState: state })
  return { useUi, useCtx: () => ({ data: { meta: { currentUser: { id: 'm_A' } }, tools: { details: { shopify: { name: 'Shopify' }, klaviyo: { name: 'Klaviyo' } } }, resources: { tools: { status: 'ready' } } } }) }
})
const { HelpersLine, CrewStack, SettledWords } = await import('./HelpersLine')
const { frames: clock } = await import('../../state/frame-clock')
const { ViewChat, forgetViews, useKeptOpen } = await import('../../ui/agent/view-memory')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const T = 't_Aaaaaaaaaaaaaaaaaaaaaa'
type Ev = HelperFrame['ev']
const start = (helperId: string, name: string): Ev => ({ type: 'helper.started', turnId: T, helperId, name, work: 'reading' })
const step = (helper: string, n: number, label: string, tool: string): Ev => ({ type: 'step', turnId: T, stepId: `${T}.s${n}`, label, tool, helper })
const end = (helperId: string, outcome: 'done' | 'failed', extra?: { summary?: string; steps?: number; reason?: string }): Ev => ({ type: 'helper.ended', turnId: T, helperId, outcome, ...extra })
const progress = (helperId: string, steps: number): Ev => ({ type: 'helper.progress', turnId: T, helperId, steps })
const finish = (outcome: 'done' | 'stopped'): Ev => ({ type: 'turn.finished', turnId: T, outcome })

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  ui.chatDraft = ''; ui.set.mockReset(); forgetViews(); clock.arrived(Date.now(), Date.now())
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })

const framesOf = (evs: readonly Ev[]): HelperFrame[] => evs.map(ev => ({ ev, ms: Date.now() }))
/** The line as LiveSteps.tsx mounts it, its closed state kept in the chat's memory. */
function Line({ evs }: { evs: readonly Ev[] }) {
  const closed = useKeptOpen(`helpers-closed:${T}`)
  return createElement(HelpersLine, { frames: framesOf(evs), state: 'usual line', writing: false, clock: null, closed })
}
const draw = (...evs: Ev[]) => act(async () => root.render(createElement(ViewChat.Provider, { value: 'c_1' }, createElement(Line, { evs }))))
const head = () => host.querySelector<HTMLButtonElement>('[data-helpers-head]')!
const dots = () => head().querySelector('svg[data-mark]')!
const row = (i: number) => host.querySelectorAll<HTMLElement>('[data-helper]')[i]!
const face = (i: number) => row(i).querySelector('svg[data-face]')!
const look = (i: number) => face(i).getAttribute('data-state')
const said = (i: number) => row(i).querySelector('[data-helper-step]')!.textContent
const click = (el: Element) => act(async () => { (el as HTMLElement).click() })

const A = start('hA', 'Read refund reasons')
const B = start('hB', 'Pull Klaviyo flows')

describe('the line', () => {
  test('is the usual one until a helper starts, then the helpers\', open', async () => {
    await draw()
    expect(host.textContent).toBe('usual line')
    await draw(A, B)
    expect(head().getAttribute('aria-expanded')).toBe('true')
    expect(head().textContent).toContain('2 helpers are looking into it')
    expect(host.querySelectorAll('[data-helper]')).toHaveLength(2)
  })

  test('closed by the person, it stays closed when drawn again', async () => {
    await draw(A)
    await click(head())
    expect(host.querySelector('[data-helpers]')).toBeNull()
    act(() => root.unmount())
    root = createRoot(host)
    await draw(A)
    expect(head().getAttribute('aria-expanded')).toBe('false')
    await click(head())
    act(() => root.unmount())
    root = createRoot(host)
    await draw(A)
    expect(head().getAttribute('aria-expanded')).toBe('true')
  })

  test("a helper's end plays one seam; its steps play none", async () => {
    await draw(A, B)
    const first = dots()
    await draw(A, B, step('hA', 1, 'Looking at your Shopify', 'mcp__apps__shopify_orders_search'))
    expect(dots(), 'the dots never stop for a step').toBe(first)
    expect(first.hasAttribute('data-seam')).toBe(false)
    await draw(A, B, end('hA', 'done'))
    const second = dots()
    expect(second).not.toBe(first)
    expect(second.hasAttribute('data-seam')).toBe(true)
    expect(head().textContent).toContain('1 of 2 helpers has reported back')
    await draw(A, B, end('hA', 'done'), end('hB', 'failed'))
    expect(dots()).not.toBe(second)
    expect(dots().getAttribute('data-mark')).toBe('thinking')
    expect(head().textContent).toContain('Putting it together')
  })
})

describe('a row', () => {
  const shop = step('hA', 1, 'Reading a file', 'mcp__apps__shopify_orders_search')
  const file = step('hA', 2, 'Reading a file', 'Read')

  test('thinks before its first step, works, then plays its finish once with its eyes open and the light on', async () => {
    await draw(A)
    expect(look(0)).toBe('thinking')
    expect(said(0)).toBe('Thinking')
    await draw(A, shop, file)
    expect(look(0)).toBe('working')
    await draw(A, shop, end('hA', 'done', { summary: 'Most refunds are about sizing.', steps: 4 }))
    expect(look(0)).toBe('done')
    expect(face(0).querySelectorAll('.hf-eye'), 'the same two eyes as at work').toHaveLength(2)
    expect(face(0).querySelectorAll('.hf-lit')).toHaveLength(1)
    expect(face(0).hasAttribute('data-still'), 'it ended in view, so it plays').toBe(false)
    expect(said(0)).toBe('Done, 4 steps')
  })

  test('opens to what the helper found, also with no step to list', async () => {
    await draw(A, end('hA', 'done', { summary: 'Most refunds are about sizing.' }))
    expect(row(0).querySelector('[data-helper-finding]')).toBeNull()
    await click(row(0).querySelector('button')!)
    expect(row(0).querySelector('[data-helper-finding]')!.textContent).toBe('Most refunds are about sizing.')
  })

  test('that ended before it was drawn only holds its pose, and says Done with no finding', async () => {
    await draw(A, shop, end('hA', 'done'), B)
    expect(look(0)).toBe('done')
    expect(face(0).hasAttribute('data-still')).toBe(true)
    expect(said(0)).toBe('Done')
  })

  test("that didn't finish offers Try again, which fills the composer and keeps a draft", async () => {
    await draw(A, B, end('hA', 'failed'))
    expect(look(0)).toBe('stopped')
    expect(said(0)).toBe("Didn't finish")
    const retry = [...row(0).querySelectorAll('button')].find(b => b.textContent?.includes('Try again'))!
    await click(retry)
    expect(ui.set).toHaveBeenLastCalledWith('Try Read refund reasons again', { focus: true })
    ui.chatDraft = 'Also check last week'
    await click(retry)
    expect(ui.set).toHaveBeenLastCalledWith('Also check last week\nTry Read refund reasons again', { focus: true })
    expect([...row(1).querySelectorAll('button')].some(b => b.textContent?.includes('Try again'))).toBe(false)
  })

  test('shows done-so-far step counts while working and renders a failure reason strictly as plain text', async () => {
    await draw(A, progress('hA', 19))
    expect(said(0)).toBe('19 steps')
    const raw = 'Stripe stopped answering [docs](https://example.test) <b>err</b>'
    await draw(A, progress('hA', 19), end('hA', 'failed', { steps: 19, reason: raw }))
    expect(said(0)).toBe(raw)
    await click(row(0).querySelector('button')!)
    expect(row(0).querySelector('[data-helper-finding]')!.textContent, 'how far it got').toBe('Stopped after 19 steps')
    const lineEl = row(0).querySelector('[data-helper-step]')!
    expect(lineEl.querySelector('a')).toBeNull()
    expect(lineEl.querySelector('b')).toBeNull()
  })

  test('the turn stopped is a quiet Stopped, with no Try again', async () => {
    await draw(A, finish('stopped'))
    expect(look(0)).toBe('stopped')
    expect(said(0)).toBe('Stopped')
    expect(row(0).querySelector('button')).toBeNull()
  })

  test('opens to its steps: finished ones in the past, the one it was on as it was', async () => {
    const two = [A, step('hA', 1, 'Looking at your Shopify', 'mcp__apps__shopify_orders_search'), step('hA', 2, 'Working it out', 'Bash')]
    const steps = () => [...row(0).querySelectorAll('[data-helper-step-state]')].map(e => [e.getAttribute('data-helper-step-state'), e.lastElementChild!.textContent])
    await draw(A)
    expect(row(0).querySelector('button'), 'nothing to open yet').toBeNull()
    await draw(...two)
    await click(row(0).querySelector('button')!)
    expect(steps()).toEqual([['done', 'Looked at your Shopify'], ['working', 'Working it out']])
    await draw(...two, end('hA', 'failed'))
    expect(steps()).toEqual([['done', 'Looked at your Shopify'], ['failed', 'Working it out']])
    await draw(...two, end('hA', 'done'))
    expect(steps()).toEqual([['done', 'Looked at your Shopify'], ['done', 'Worked it out']])
  })
})

describe("the steps row's characters", () => {
  const stack = () => [...host.querySelectorAll('[data-crew] svg')].map(e => [e.getAttribute('data-state'), e.hasAttribute('data-still')])
  const show = (props: Partial<Parameters<typeof CrewStack>[0]>) => act(async () => root.render(createElement(CrewStack, { frames: [], counted: undefined, stopped: false, ...props })))

  test('are the ones the rows had, still', async () => {
    await show({ frames: framesOf([A, B, step('hB', 1, 'x', 'mcp__apps__klaviyo_flows_search'), end('hB', 'failed'), end('hA', 'done')]) })
    expect(stack()).toEqual([['done', true], ['stopped', true]])
  })

  test('from history, the ones its summary names, in start order', async () => {
    await show({ counted: { count: 3, failed: 1, crew: [{ tool: 'mcp__apps__shopify_orders_search', end: 'done' }, { tool: 'mcp__apps__klaviyo_flows_search', end: 'failed' }, { end: 'stopped' }] } })
    expect(stack()).toEqual([['done', true], ['stopped', true], ['stopped', true]])
  })

  test('from history, one per helper its summary counts', async () => {
    await show({ counted: { count: 3, failed: 1 } })
    expect(stack().map(s => s[0])).toEqual(['done', 'done', 'stopped'])
    await show({ counted: { count: 2, failed: 0 }, stopped: true })
    expect(stack().map(s => s[0])).toEqual(['stopped', 'stopped'])
  })

  test('leave their rows and line up from where each stood, and stay put with less motion', async () => {
    const moved: [string, string][] = []
    const at: Record<string, number> = { hA: 200, hB: 234 }
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    SVGElement.prototype.animate = function (this: SVGElement, keys: Keyframe[]) { moved.push([this.dataset.face!, String(keys[0]!.transform)]); return {} as Animation } as never
    vi.spyOn(SVGElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: SVGElement) { return { left: 0, top: this.closest('[data-crew]') ? 100 : at[this.dataset.face!] ?? 0 } as DOMRect })
    const both = [A, B, end('hA', 'done'), end('hB', 'done')]
    const fold = () => act(async () => root.render(createElement(CrewStack, { frames: framesOf(both), counted: undefined, stopped: false })))
    try {
      await draw(...both)
      await fold()
      expect(moved).toEqual([['hA', 'translate(0px, 100px)'], ['hB', 'translate(0px, 134px)']])
      moved.length = 0
      vi.stubGlobal('matchMedia', () => ({ matches: true }))
      await draw(...both)
      await fold()
      expect(moved).toEqual([])
    } finally {
      vi.restoreAllMocks(); vi.unstubAllGlobals()
      delete (SVGElement.prototype as Partial<SVGElement>).animate
    }
  })

  test("stand beside the words, which show the turn's time and say when one couldn't finish", async () => {
    await act(async () => root.render(createElement(SettledWords, { frames: [], counted: { count: 3, failed: 1 }, stopped: false, worked: 'Worked for 13s', workedMs: 13_000 })))
    const label = host.querySelector('[data-steps-label]')!
    expect(label.textContent).toBe("3 helpers looked into it · 1 couldn't finish")
    expect(label.nextElementSibling!.textContent).toBe('13s')
  })
})
