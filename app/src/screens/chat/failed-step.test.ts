// @vitest-environment jsdom
// A step whose call failed or was refused is never said as done, and the tab that watched it says what a reopened task
// says. Ways it can fail, written down first:
//  1. the live view loses the failure (`step.failed`), also for a step of a turn that is no longer live;
//  2. the steps list words the live step in the past, or draws it otherwise than the reopened one;
//  3. a helper row does, live or reopened;
//  4. the Activity sheet says it was done or looked at;
//  5. a change that went out still says it was only got ready, or one whose end nobody knows says it was made or remembered.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { stepOf } from '../../../shared/step-label'
import { ASK_READ_LABEL } from '../../../shared/step-words'
import type { ChatEvent } from '../../../shared/contract/runs'
import type { AgentData, Trace, TraceStep } from '../../agent/types'

const DATA = vi.hoisted(() => ({ tools: { details: {} }, resources: { tools: { status: 'ready' } } }))
vi.mock('../../agent', () => ({ agent: {} }))
vi.mock('../../state/store', () => {
  const ui = { phone: false, scenario: 'Normal' }
  const useUi = Object.assign((pick: (s: typeof ui) => unknown) => pick(ui), { getState: () => ui })
  return { useUi, useCtx: () => ({ data: DATA }) }
})
const { StepsList } = await import('./StepsLists')
const { HelperRows } = await import('./HelperRows')
const { helpersOf, helpersOfTrace } = await import('./helpers')
const { stepLater, stepsShown } = await import('./step-data')
const { emptyView, reduce } = await import('./view')
const { plainSteps } = await import('../activity/plain-steps')
await stepLater.load()

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const data = DATA as unknown as AgentData
const T = 't_SSSSSSSSSSSSSSSSSSSSSS'
const AT = { iso: '2026-12-13T10:00:00.000Z', ms: Date.UTC(2026, 11, 13, 10) }
const ORDERS = 'mcp__apps__shopify_orders_list'
const HISTORY = 'mcp__inhouse__history_search'
const words = (tool: string) => stepOf(tool).label

const step = (n: number, tool: string, helper?: string): ChatEvent =>
  ({ type: 'step', turnId: T, stepId: `${T}.s${n}`, label: words(tool), tool, ...(helper === undefined ? {} : { helper }) })
const failed = (n: number): ChatEvent => ({ type: 'step.failed', turnId: T, stepId: `${T}.s${n}` })
const live = (...events: ChatEvent[]) => events.reduce((v, e) => reduce(v, e, AT), emptyView())
const started: ChatEvent[] = [{ type: 'turn.queued', turnId: T, messageId: `${T}.u`, text: 'q', attachments: [], priority: 'next', by: 'm_Aaaaaaaaaaaaaaaaaaaaaa' }, { type: 'turn.started', turnId: T, model: 'm' }]
const finished: ChatEvent = { type: 'turn.finished', turnId: T, outcome: 'done' }

const traceStep = (label: string, tool: string, more: Partial<TraceStep> = {}): TraceStep =>
  ({ label, kind: 'tool', startMs: 0, endMs: 0, depth: 1, detail: tool, ...more })
const trace = (...steps: TraceStep[]): Trace => ({ id: T, title: 'q', durationMs: 900, cost: { minor: 0, currency: 'USD' }, tokens: '1k', outcome: 'done', steps })

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove() })
const render = (el: ReturnType<typeof createElement>) => act(async () => root.render(el))

/** Each step row's words, and whether it is drawn red. */
const rows = () => [...host.querySelectorAll('[data-slot=trace-title]')].map(e => ({ text: e.textContent, red: e.classList.contains('text-destructive') }))

describe('the live view keeps a failed step', () => {
  test('marks the step it names, live or after its turn ended (failure 1)', () => {
    const v = live(...started, step(0, ORDERS), step(1, HISTORY), failed(0))
    expect(v.liveSteps.map(s => s.failed)).toEqual([true, undefined])
    // The status line keeps the newest step's words.
    expect(v.thinking).toBe(words(HISTORY))
    const after = live(...started, step(0, ORDERS), finished, failed(0))
    expect(after.turnSteps[T]!.map(s => s.failed)).toEqual([true])
  })
})

describe('the steps list (failure 2)', () => {
  test('a failed step reads the same live and reopened, in red and not as done', async () => {
    const list = async (seen: ReturnType<typeof live> | null, saved: Trace) => {
      const turnSteps = seen?.turnSteps[T]
      const { tree } = stepsShown(data, seen ? null : saved, turnSteps)
      await render(createElement(StepsList, { tree, live: turnSteps, notes: [], cards: [], frames: [], trace: seen ? null : saved, traceId: T, meta: '' }))
      return rows()
    }
    const watched = await list(live(...started, step(0, ORDERS), step(1, HISTORY), failed(0), finished), trace())
    const reopened = await list(null, trace(traceStep(words(ORDERS), ORDERS, { outcome: 'error' }), traceStep(words(HISTORY), HISTORY, { outcome: 'ok' })))
    expect(watched).toEqual(reopened)
    expect(watched).toEqual([{ text: words(ORDERS), red: true }, { text: expect.not.stringMatching(words(HISTORY)), red: false }])
  })
})

describe('a helper row (failure 3)', () => {
  test('a failed step reads the same live and reopened, in red and not as done', async () => {
    const open = async (helpers: ReturnType<typeof helpersOf>) => {
      await render(createElement(HelperRows, { helpers }))
      await act(async () => host.querySelector<HTMLButtonElement>('button[aria-expanded=false]')!.click())
      return [...host.querySelectorAll('[data-helper-steps] li')].map(li => ({ state: li.getAttribute('data-helper-step-state'), text: li.textContent, red: li.classList.contains('text-destructive') }))
    }
    const events: ChatEvent[] = [
      ...started, { type: 'helper.started', turnId: T, helperId: 'toolu_A', name: 'Read orders', work: 'reading' },
      step(0, ORDERS, 'toolu_A'), step(1, HISTORY, 'toolu_A'), failed(0),
      { type: 'helper.ended', turnId: T, helperId: 'toolu_A', outcome: 'done' }, finished,
    ]
    const watched = await open(helpersOf(live(...events).helperFrames[T]!))
    act(() => root.unmount())
    root = createRoot(host)
    const reopened = await open(helpersOfTrace(trace(
      traceStep('Bringing in helpers', 'Agent', { helper: { id: 'toolu_A', name: 'Read orders', work: 'reading', ended: { ms: 900, outcome: 'done' } } }),
      traceStep(words(ORDERS), ORDERS, { by: 'toolu_A', outcome: 'error' }),
      traceStep(words(HISTORY), HISTORY, { by: 'toolu_A', outcome: 'ok' }),
    )))
    expect(watched).toEqual(reopened)
    expect(watched[0]).toEqual({ state: 'error', text: expect.stringContaining(words(ORDERS)), red: true })
    expect(watched[1]).toMatchObject({ state: 'done', red: false })
  })
  test('a read refused before it raised a card never says it asked', async () => {
    const asks = { type: 'step', turnId: T, stepId: `${T}.s0`, label: ASK_READ_LABEL, tool: 'mcp__actions__nobody_things_list', helper: 'toolu_A' } as const
    const v = live(...started, { type: 'helper.started', turnId: T, helperId: 'toolu_A', name: 'Read messages', work: 'reading' }, asks, failed(0),
      { type: 'helper.ended', turnId: T, helperId: 'toolu_A', outcome: 'done' }, finished)
    await render(createElement(HelperRows, { helpers: helpersOf(v.helperFrames[T]!) }))
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-expanded=false]')!.click())
    expect(host.querySelector('[data-helper-steps] li .ellipsis')!.textContent).toBe('Reading from one of your tools')
  })
})

describe('the Activity sheet (failure 4)', () => {
  test('says what a failed step was doing, never that it was done or looked at', () => {
    const lines = plainSteps(data, trace(
      traceStep(words(ORDERS), ORDERS, { outcome: 'error' }),
      traceStep('Shopify · stock', 'x', { outcome: 'error' }),
      traceStep(words(HISTORY), HISTORY, { outcome: 'ok' }),
    ))
    expect(lines.slice(0, 2)).toEqual([{ text: `${words(ORDERS)}.`, failed: true }, { text: 'Stock in Shopify.', failed: true }])
    expect(lines[2]).toMatchObject({ failed: false })
    expect(lines[2]!.text).not.toBe(`${words(HISTORY)}.`)
  })
})

describe('a change says how it ended', () => {
  const CHANGE = 'mcp__actions__shopify_order_tag_add'
  const SAVE = 'mcp__inhouse__memory_save'
  const FORGET = 'mcp__inhouse__memory_forget'
  const list = async (saved: Trace | null, turnSteps?: ReturnType<typeof live>['liveSteps']) => {
    const steps = turnSteps?.map(s => ({ ...s, after: 0 }))
    const { tree } = stepsShown(data, saved, steps)
    await render(createElement(StepsList, { tree, live: steps, notes: [], cards: [], frames: [], trace: saved, traceId: T, meta: '' }))
    return rows()
  }

  test('one that went out was made, watched and reopened alike; one that waits was only got ready', async () => {
    const v = live(...started, step(0, CHANGE), step(1, CHANGE), { type: 'step.ran', turnId: T, stepId: `${T}.s0` }, finished)
    const saved = trace(traceStep(words(CHANGE), CHANGE, { outcome: 'ok', ran: true }), traceStep(words(CHANGE), CHANGE, { outcome: 'ok' }))
    const want = [{ text: 'Made a change in Shopify', red: false }, { text: 'Got a change ready in Shopify', red: false }]
    expect(await list(null, v.turnSteps[T])).toEqual(want)
    expect(await list(saved)).toEqual(want)
    expect(plainSteps(data, saved).map(s => s.text)).toEqual(['Made a change in Shopify.', 'Got a change ready in Shopify.'])
  })
  test('an older one with no outcome claims none, by its old label too; a memory step that worked keeps its words', async () => {
    const saved = trace(
      traceStep('Saving to memory', SAVE), traceStep(words(FORGET), FORGET), traceStep('Asking to change Shopify', CHANGE),
      traceStep(words(SAVE), SAVE, { outcome: 'ok' }),
    )
    const want = ['Worked on saving a memory', 'Worked on forgetting a memory', 'Worked on a change in Shopify', 'Saved a memory']
    expect((await list(saved)).map(r => r.text)).toEqual(want)
    expect(plainSteps(data, saved).map(s => s.text)).toEqual(want.map(w => `${w}.`))
  })
  test('a call a hook refused keeps the running words in red when the task is reopened', async () => {
    const saved = trace(traceStep(words('WebFetch'), 'WebFetch', { refused: true }))
    expect(await list(saved)).toEqual([{ text: words('WebFetch'), red: true }])
    expect(plainSteps(data, saved)).toEqual([{ text: `${words('WebFetch')}.`, failed: true }])
  })
})
