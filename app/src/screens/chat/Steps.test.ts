// @vitest-environment jsdom
// A stored answer's steps row is final in the chat's first frame: drawn from the steps summary route 24 sends with the page
// (its label and whether it shows), with no trace read. The trace is read when the row is hovered, pressed or opened, and
// the list opens only once it is here. A read that fails leaves the row, with an inline error and Retry.
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { StepsSummary, Trace } from '../../agent/types'

const fake = vi.hoisted(() => ({ getTrace: vi.fn(), toasts: [] as string[] }))
vi.mock('../../agent', () => ({ agent: { getTrace: fake.getTrace } }))
vi.mock('../../state/store', () => {
  const ui = { phone: false, scenario: 'Normal', showToast: (text: string) => { fake.toasts.push(text) } }
  const useUi = Object.assign((pick: (s: typeof ui) => unknown) => pick(ui), { getState: () => ui })
  return { useUi, useCtx: () => ({ data: { tools: { details: {} } } }) }
})
// The lists' chunk, here at once: what is under test is when the row opens, not the chunk's load.
vi.mock('./lists-chunk', async orig => {
  const lists = { StepsList: () => createElement('div', { 'data-list': '' }), SourcesList: () => null }
  return { ...await orig<object>(), listsChunk: { get: () => lists, load: () => Promise.resolve(lists) } }
})
const { StepsLine } = await import('./Steps')
const { workedMsOf } = await import('./bubbles')
const { traceOf } = await import('./traces')
const { ViewChat } = await import('../../ui/agent/view-memory')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const ID = 't_SSSSSSSSSSSSSSSSSSSSSS'
const trace: Trace = {
  id: ID, title: 'q', durationMs: 12_400, cost: { minor: 0, currency: 'USD' }, tokens: '1k',
  steps: [
    { label: 'Inhouse agent', kind: 'root', startMs: 0, endMs: 12_400, depth: 0, detail: '1 question' },
    { label: 'Shopify · orders', kind: 'tool', startMs: 100, endMs: 100, depth: 1, detail: '' },
    { label: 'claude-sonnet-5-6', kind: 'model', startMs: 0, endMs: 12_000, depth: 1, detail: '1 in · 1 out' },
  ],
}
const summary = { count: 2, durationMs: 12_400 }

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  fake.getTrace.mockReset(); fake.toasts = []
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })

/** The row as the thread draws a stored answer: the summary, and the trace only if it has been read. */
const show = (s: StepsSummary | undefined, id = ID) => act(async () => root.render(createElement(StepsLine, {
  trace: traceOf(id, false), traceId: id, summary: s, workedMs: workedMsOf([id], x => (s !== undefined && x === id ? s : undefined)), keep: `steps:${id}`,
})))
const label = () => host.querySelector('[data-steps-label]')?.textContent

describe('StepsLine from a stored summary', () => {
  test('shows its final label in the first render, with no trace read', async () => {
    await show(summary)
    expect(label()).toBe('Worked for 12s')
    expect(fake.getTrace).not.toHaveBeenCalled()
  })

  test('a turn whose summary counts no steps has no row (nothing to pop in later)', async () => {
    await show({ count: 0, durationMs: 900 })
    expect(host.querySelector('[data-steps]')).toBeNull()
    expect(fake.getTrace).not.toHaveBeenCalled()
  })

  test('opening it reads the trace once, then opens the list with the same label', async () => {
    let answer!: (t: Trace) => void
    fake.getTrace.mockReturnValue(new Promise<Trace>(r => { answer = r }))
    await show(summary, 't_OOOOOOOOOOOOOOOOOOOOOO')
    const trigger = host.querySelector<HTMLButtonElement>('[data-steps] button')!
    await act(async () => { trigger.click() })
    expect(fake.getTrace).toHaveBeenCalledTimes(1)
    expect(fake.getTrace).toHaveBeenCalledWith('t_OOOOOOOOOOOOOOOOOOOOOO')
    // Not open while the trace is on its way: the list never shows without its steps.
    expect(host.querySelector('[data-list]')).toBeNull()
    await act(async () => { answer({ ...trace, id: 't_OOOOOOOOOOOOOOOOOOOOOO' }) })
    await show(summary, 't_OOOOOOOOOOOOOOOOOOOOOO')
    expect(host.querySelector('[data-list]')).not.toBeNull()
    expect(label()).toBe('Worked for 12s')
  })

  // The row stays after the thread re-renders on the failure, and says so beside it (not in a toast); Retry asks again.
  test('a trace that fails to read says so and opens nothing; the next click asks again', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const id = 't_FFFFFFFFFFFFFFFFFFFFFF'
    fake.getTrace.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ ...trace, id })
    await show(summary, id)
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-steps] button')!.click() })
    // The thread re-renders once the read has failed (useTraces): the trace now reads as null.
    await show(summary, id)
    expect(traceOf(id, false)).toBeNull()
    expect(label(), 'the row stays, its label as it was').toBe('Worked for 12s')
    expect(host.querySelector('[data-steps-failed]')?.textContent).toBe("Couldn't load the steps.Retry")
    expect(fake.toasts, 'said beside the row, not in a toast').toEqual([])
    expect(host.querySelector('[data-list]')).toBeNull()
    const retry = [...host.querySelectorAll<HTMLButtonElement>('[data-steps-failed] button')].find(b => b.textContent === 'Retry')!
    await act(async () => { retry.click() })
    await show(summary, id)
    expect(fake.getTrace).toHaveBeenCalledTimes(2)
    expect(host.querySelector('[data-list]')).not.toBeNull()
    expect(host.querySelector('[data-steps-failed]')).toBeNull()
    expect(label()).toBe('Worked for 12s')
  })

  test('hovering or pressing the row reads its trace ahead, once, so the open needs no second read', async () => {
    const id = 't_HHHHHHHHHHHHHHHHHHHHHH'
    fake.getTrace.mockResolvedValue({ ...trace, id })
    await show(summary, id)
    const trigger = host.querySelector<HTMLButtonElement>('[data-steps] button')!
    await act(async () => { trigger.dispatchEvent(new MouseEvent('pointerover', { bubbles: true })) })
    await act(async () => { trigger.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })) })
    expect(fake.getTrace).toHaveBeenCalledTimes(1)
    expect(fake.getTrace).toHaveBeenCalledWith(id)
    await show(summary, id)
    expect(label(), 'the trace arriving changes nothing on screen').toBe('Worked for 12s')
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-steps] button')!.click() })
    expect(host.querySelector('[data-list]')).not.toBeNull()
    expect(fake.getTrace).toHaveBeenCalledTimes(1)
  })
})

// A plain answer the view saw end `done` (no step came live): the turn ran the model, so its row is drawn the moment it
// ends, before its trace is read, and the trace only fills in the time. One that popped in a read later pushed the answer down.
describe('StepsLine for a turn this view saw end with no live steps', () => {
  /** The row as the thread draws it at the turn's end: no summary, no live steps, its trace asked for (traceOf). */
  const ended = (id: string, on = true) => act(async () => root.render(createElement(StepsLine, {
    trace: traceOf(id), traceId: id, live: [], ended: on, workedMs: workedMsOf([id], x => traceOf(x)), keep: `steps:${id}`,
  })))

  test('shows "Worked" at once, and its trace arriving fills in the time in the same row', async () => {
    const id = 't_EEEEEEEEEEEEEEEEEEEEEE'
    let answer!: (t: Trace) => void
    fake.getTrace.mockReturnValue(new Promise<Trace>(r => { answer = r }))
    await ended(id)
    const row = host.querySelector('[data-steps]')
    expect(label(), 'drawn before the trace is read').toBe('Worked')
    await act(async () => { answer({ ...trace, id }) })
    await ended(id)
    expect(label()).toBe('Worked for 12s')
    expect(host.querySelector('[data-steps]'), 'the same row, never drawn again').toBe(row)
  })

  test('keeps its row when the read fails, with Retry once opened', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const id = 't_EFEFEFEFEFEFEFEFEFEFEF'
    fake.getTrace.mockRejectedValue(new Error('offline'))
    await ended(id)
    await ended(id)
    expect(traceOf(id, false)).toBeNull()
    expect(label()).toBe('Worked')
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-steps] button')!.click() })
    await ended(id)
    expect(host.querySelector('[data-steps-failed]')?.textContent).toBe("Couldn't load the steps.Retry")
  })

  test('a turn it saw end otherwise (stopped, failed) still waits for its trace', async () => {
    const id = 't_ESESESESESESESESESESES'
    fake.getTrace.mockReturnValue(new Promise<Trace>(() => {}))
    await ended(id, false)
    expect(host.querySelector('[data-steps]')).toBeNull()
  })
})

// A question answered resumes its turn: no row while it runs, then the same row with a new trace, not read yet. Ways it can
// fail: the steps the reader had open are shut when the reply lands; a row they closed, or one of a turn that ended while
// they were in another chat, opens by itself and moves the thread.
describe('StepsLine drawn again with a new trace', () => {
  const draw = (id: string, fresh: boolean) => act(async () => root.render(createElement(ViewChat.Provider, { value: 'c_again' },
    createElement(StepsLine, { trace: traceOf(id), traceId: id, live: [], ended: true, fresh, workedMs: workedMsOf([id], x => traceOf(x)), keep: 'steps:row' }))))
  const press = () => act(async () => { host.querySelector<HTMLButtonElement>('[data-steps] button')!.click() })
  const list = () => host.querySelector('[data-list]')
  /** The row of the turn before the answer, opened, then gone while the turn runs on. */
  const openThenGone = async (id: string) => {
    fake.getTrace.mockImplementation(async (x: string) => ({ ...trace, id: x }))
    await draw(id, true)
    if (list() === null) await press()
    expect(list()).not.toBeNull()
  }
  const gone = () => { act(() => root.unmount()); root = createRoot(host) }

  test('one left open opens again once its trace is read, never before', async () => {
    await openThenGone('t_AGAINAAAAAAAAAAAAAAAAA')
    gone()
    const id = 't_AGAINBBBBBBBBBBBBBBBBB'
    let answer!: (t: Trace) => void
    fake.getTrace.mockReturnValue(new Promise<Trace>(r => { answer = r }))
    await draw(id, true)
    expect(list(), 'no list without its steps').toBeNull()
    await act(async () => { answer({ ...trace, id }) })
    await draw(id, true)
    expect(list()).not.toBeNull()
  })

  test('one the reader closed stays closed', async () => {
    await openThenGone('t_AGAINCCCCCCCCCCCCCCCCC')
    await press()
    gone()
    await draw('t_AGAINDDDDDDDDDDDDDDDDD', true)
    expect(list()).toBeNull()
  })

  test('one whose turn ended while the reader was away stays closed', async () => {
    await openThenGone('t_AGAINEEEEEEEEEEEEEEEEE')
    gone()
    await draw('t_AGAINFFFFFFFFFFFFFFFFF', false)
    expect(list()).toBeNull()
  })

  test('a read that fails says so beside the row', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await openThenGone('t_AGAINGGGGGGGGGGGGGGGGG')
    gone()
    fake.getTrace.mockImplementation(async () => { throw new Error('offline') })
    const id = 't_AGAINHHHHHHHHHHHHHHHHH'
    await draw(id, true)
    await draw(id, true)
    expect(list()).toBeNull()
    expect(host.querySelector('[data-steps-failed]')?.textContent).toBe("Couldn't load the steps.Retry")
  })
})

// The dots before the words: how the turn ended, moving once and only for a turn that ended in front of the reader. Ways it
// can fail: a stored row plays its check as the chat opens, a row drawn again plays it again, or a stopped turn gets a check.
describe("StepsLine's dots", () => {
  const dots = () => host.querySelector('[data-steps-label]')!.parentElement!.querySelector('svg[data-mark]')!
  const draw = (props: { cut?: boolean; fresh?: boolean }, at = root) => act(async () => at.render(createElement(ViewChat.Provider, { value: 'c_dots' },
    createElement(StepsLine, { trace, traceId: ID, live: [], ended: true, workedMs: 12_400, keep: `steps:${ID}`, ...props }))))

  test('a turn from history shows the check, already drawn', async () => {
    await show(summary)
    expect(dots().getAttribute('data-mark')).toBe('done')
    expect(dots().hasAttribute('data-still')).toBe(true)
  })

  test('a turn that ends in view moves once: its row drawn again is still', async () => {
    await draw({ fresh: true })
    expect(dots().hasAttribute('data-still')).toBe(false)
    await draw({ fresh: true })
    expect(dots().hasAttribute('data-still'), 'a redraw never cuts the move short').toBe(false)
    act(() => root.unmount())
    root = createRoot(host)
    await draw({ fresh: true })
    expect(dots().hasAttribute('data-still')).toBe(true)
  })

  test('a turn cut short ends on the stopped dots, not a check', async () => {
    await draw({ cut: true })
    expect(dots().getAttribute('data-mark')).toBe('stopped')
  })

  test.each([['stopped', 'stopped'], ['interrupted', 'stopped'], ['cancelled', 'stopped'], ['failed', 'stopped'], ['done', 'done']] as const)('a reopened turn that ended %s shows the %s dots, still', async (outcome, mark) => {
    await show({ ...summary, outcome })
    expect(dots().getAttribute('data-mark')).toBe(mark)
    expect(dots().hasAttribute('data-still')).toBe(true)
  })
})
