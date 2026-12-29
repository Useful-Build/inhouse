// @vitest-environment jsdom
// The helpers' line, rows and characters through a turn. Ways it can fail: the rows start closed, or open again after the
// person closed them; a helper's end plays no seam, or a step of its own does; a character follows a step's words, changes
// with a later tool, or plays its ending for a helper that ended before it was drawn; a finding is lost; a stopped helper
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
const { HelpersLine, CrewStack } = await import('./HelpersLine')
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
const look = (i: number) => [face(i).getAttribute('data-face'), face(i).getAttribute('data-state')]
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
    expect(head().textContent).toContain('Inhouse asked 2 helpers to look into this')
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
    expect(head().textContent).toContain('1 of 2 helpers have reported back')
    await draw(A, B, end('hA', 'done'), end('hB', 'failed'))
    expect(dots()).not.toBe(second)
    expect(dots().getAttribute('data-mark')).toBe('thinking')
    expect(head().textContent).toContain('Everyone reported back. Putting it together')
  })
})

describe('a row', () => {
  const shop = step('hA', 1, 'Reading a file', 'mcp__apps__shopify_orders_search')
  const file = step('hA', 2, 'Reading a file', 'Read')

  test('thinks before its first step, then works as the character its first tool picks, and ends once', async () => {
    await draw(A)
    expect(look(0)).toEqual(['home', 'thinking'])
    expect(said(0)).toBe('Thinking')
    await draw(A, step('hA', 0, 'Picking the right tool', 'ToolSearch'))
    expect(look(0), 'picking a tool names none').toEqual(['home', 'working'])
    await draw(A, shop, file)
    expect(look(0), 'the first tool, whatever came after').toEqual(['store', 'working'])
    await draw(A, shop, end('hA', 'done', { summary: 'Most refunds are about sizing.' }))
    expect(look(0)).toEqual(['store', 'done'])
    expect(face(0).hasAttribute('data-still'), 'it ended in view, so it plays').toBe(false)
    expect(said(0)).toBe('Most refunds are about sizing.')
  })

  test('that ended before it was drawn only holds its pose, and says Done with no finding', async () => {
    await draw(A, shop, end('hA', 'done'), B)
    expect(look(0)).toEqual(['store', 'done'])
    expect(face(0).hasAttribute('data-still')).toBe(true)
    expect(said(0)).toBe('Done')
  })

  test("that didn't finish offers Try again, which fills the composer and keeps a draft", async () => {
    await draw(A, B, end('hA', 'failed'))
    expect(look(0)).toEqual(['home', 'stopped'])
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
    expect(said(0)).toBe(`Stopped after 19 steps: ${raw}`)
    const lineEl = row(0).querySelector('[data-helper-step]')!
    expect(lineEl.querySelector('a')).toBeNull()
    expect(lineEl.querySelector('b')).toBeNull()
  })

  test('the turn stopped is a quiet Stopped, with no Try again', async () => {
    await draw(A, finish('stopped'))
    expect(look(0)).toEqual(['home', 'stopped'])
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
  const stack = () => [...host.querySelectorAll('[data-crew] svg')].map(e => [e.getAttribute('data-face'), e.getAttribute('data-state'), e.hasAttribute('data-still')])
  const show = (props: Partial<Parameters<typeof CrewStack>[0]>) => act(async () => root.render(createElement(CrewStack, { frames: [], counted: undefined, stopped: false, ...props })))

  test('are the ones the rows had, still', async () => {
    await show({ frames: framesOf([A, B, step('hB', 1, 'x', 'mcp__apps__klaviyo_flows_search'), end('hB', 'failed'), end('hA', 'done')]) })
    expect(stack()).toEqual([['home', 'done', true], ['talk', 'stopped', true]])
  })

  test('from history, the ones its summary names, in start order', async () => {
    await show({ counted: { count: 3, failed: 1, crew: [{ tool: 'mcp__apps__shopify_orders_search', end: 'done' }, { tool: 'mcp__apps__klaviyo_flows_search', end: 'failed' }, { end: 'stopped' }] } })
    expect(stack()).toEqual([['store', 'done', true], ['talk', 'stopped', true], ['home', 'stopped', true]])
  })

  test('from history, one per helper its summary counts', async () => {
    await show({ counted: { count: 3, failed: 1 } })
    expect(stack().map(s => s[1])).toEqual(['done', 'done', 'stopped'])
    await show({ counted: { count: 2, failed: 0 }, stopped: true })
    expect(stack().map(s => s[1])).toEqual(['stopped', 'stopped'])
  })
})
