// @vitest-environment jsdom
// The trace window rendered over the app's real store and demo agent. Ways it could fail:
//  - a routine run's line shows prompt text or loses its name or time, Plain view shows a model id, or the count of
//    problems leads nowhere.
//  - opened mid-run, it keeps the numbers of that moment after the run ends.
//  - a tool step with outcome 'error' still looks done (`Problems` / `Errors` 0, no `data-status="error"`, no error text).
import { act, createElement } from 'react'
import type { Trace } from '../../shared/contract/trace'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})

const { agent, demo } = await import('../agent')
const { fmtTime } = await import('../lib/format')
const { display, nowOf } = await import('../state/display')
const { useUi } = await import('../state/store')
const { TraceWindow } = await import('./TraceWindow')
const { stepLater } = await import('../screens/chat/step-data')
const { RUNNING_REREAD_MS, useTraces } = await import('../screens/chat/traces')
const { TooltipProvider } = await import('@/components/ui/tooltip')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: ReturnType<typeof createRoot> | null = null
let host: HTMLDivElement

const openTrace = async (id: string) => {
  useUi.setState({ traceId: id })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(createElement(TooltipProvider, null, createElement(TraceWindow))))
  // Flush traces.ts cache load (getTrace promise + listener re-render).
  await act(async () => { await new Promise(r => setTimeout(r, 0)) })
}

afterEach(() => { act(() => root?.unmount()); root = null; host?.remove(); document.body.innerHTML = '' })
beforeEach(() => { store.clear(); demo!.reset(); useUi.setState({ traceId: null }) })

const statValue = (label: string) => {
  const el = [...document.body.querySelectorAll('div')].find(d => d.textContent?.trim() === label && d.nextElementSibling)
  return el?.nextElementSibling?.textContent?.trim()
}

describe('TraceWindow approval step', () => {
  test('says approval was asked for, which stays true once the card is answered', async () => {
    await openTrace('vip-tags')
    const step = [...document.body.querySelectorAll('[data-testid="trace-row"]')].find(r => r.textContent?.includes('Asked for your approval'))
    expect(step?.textContent).toContain('Asked for approval')
    expect(document.body.textContent).not.toMatch(/waits for/i)
  })
})

describe('TraceWindow failed tool step', () => {
  test('shows a tool step with outcome error as failed in Plain and Technical views', async () => {
    await openTrace('stock-over-limit')
    const rows = [...document.body.querySelectorAll('[data-testid="trace-row"]')]
    expect(rows.length).toBeGreaterThan(1)
    const failedRow = rows.find(r => r.textContent?.includes('Shopify · remove 900 units from item 8044'))!
    expect(failedRow).toBeTruthy()
    expect(failedRow.querySelector('[data-status="error"]')).not.toBeNull()
    expect(failedRow.textContent).toContain('Failed after 700ms')
    expect(statValue('Problems')).toBe('1')

    // Expand in Plain view: fixed plain words, never the tool's own text, and no CodeBlock.
    await act(async () => { (failedRow as HTMLElement).click() })
    expect(document.body.querySelector('[data-slot="code-block"]')).toBeNull()
    expect(document.body.textContent).toContain('This step ran into a problem')
    expect(document.body.textContent).not.toContain('Over the limit, nothing was asked or sent')

    // Switch to Technical view: shows Errors 1, destructive CodeBlock, failed badge and Error text.
    const tech = [...document.body.querySelectorAll('[role="radio"]')].find(r => r.textContent?.trim() === 'Technical') as HTMLElement
    await act(async () => { tech.click() })
    expect(statValue('Errors')).toBe('1')
    const techRow = [...document.body.querySelectorAll('[data-testid="trace-row"]')].find(r => r.textContent?.includes('Shopify · remove 900 units from item 8044'))!
    expect(techRow.querySelector('[data-status="error"]')).not.toBeNull()
    const block = document.body.querySelector('[data-slot="code-block"]')
    expect(block?.getAttribute('data-variant')).toBe('destructive')
    expect(block?.textContent).toContain('failed')
    expect(block?.textContent).toContain('Error:\nOver the limit, nothing was asked or sent')
  })

  test('a stored trace step reads in the new plain words', async () => {
    await openTrace('ticket-refund')
    // The alias for an old label loads after the chat's code; the window draws again when it's in.
    await act(async () => { await stepLater.load() })
    const rows = [...document.body.querySelectorAll('[data-testid="trace-row"]')]
    expect(rows.some(r => r.textContent?.includes('Working through your data'))).toBe(true)
    expect(rows.some(r => r.textContent?.includes('Running a script'))).toBe(false)
  })
})

describe('TraceWindow step with nothing recorded', () => {
  test('says so in Technical view, with no lone dash and nothing to copy', async () => {
    const bare: Trace = { id: 'r_bare', title: 'Store check', durationMs: 1000, cost: { minor: 1, currency: 'USD' }, tokens: '10', steps: [{ label: 'Inhouse agent', kind: 'root', startMs: 0, endMs: 1000, depth: 0, detail: '' }] }
    const read = vi.spyOn(agent, 'getTrace').mockResolvedValue(bare)
    await openTrace(bare.id)
    await act(async () => { ([...document.body.querySelectorAll('[role="radio"]')].find(r => r.textContent?.trim() === 'Technical') as HTMLElement).click() })
    await act(async () => { document.body.querySelector<HTMLElement>('[data-testid="trace-row"]')!.click() })
    const block = document.body.querySelector('[data-slot="code-block"]')!
    expect(block.textContent).toContain('Nothing else was recorded for this step.')
    expect(block.textContent).not.toContain('—')
    expect(block.querySelector('button')).toBeNull()
    read.mockRestore()
  })
})

describe('TraceWindow for a routine run', () => {
  const run: Trace = {
    id: 'r_run', title: 'Store check', ranAtMs: nowOf(), durationMs: 2000, cost: { minor: 4, currency: 'USD' }, tokens: '1.2k',
    steps: [
      { label: 'Inhouse agent', kind: 'root', startMs: 0, endMs: 2000, depth: 0, detail: '1 question' },
      { label: 'claude-sonnet-5-6', kind: 'model', startMs: 0, endMs: 900, depth: 1, detail: '10 in · 5 out' },
      { label: 'Shopify · orders', kind: 'tool', startMs: 900, endMs: 900, depth: 1, detail: 'mcp__apps__shopify_orders_list', outcome: 'error' },
    ],
  }
  const view = async (name: string) => {
    const tab = [...document.body.querySelectorAll('button, [role="radio"]')].find(b => b.textContent === name) as HTMLElement
    await act(async () => { tab.click() })
  }

  test('says the routine and its time, names the model in Plain view and leads from the count to the failed step', async () => {
    const read = vi.spyOn(agent, 'getTrace').mockResolvedValue(run)
    const brought = vi.fn()
    Element.prototype.scrollIntoView = brought
    await openTrace(run.id)
    expect(document.body.textContent).toContain(`Store check, ${fmtTime(run.ranAtMs!, display())}`)
    expect(document.body.textContent).toContain('Sonnet 5.6')
    expect(document.body.textContent).not.toContain('claude-sonnet-5-6')

    const count = document.body.querySelector<HTMLButtonElement>('button[aria-label^="Problems: 1"]')!
    await act(async () => { count.click() })
    expect(document.body.textContent).toContain('This step ran into a problem')
    expect(brought.mock.contexts.at(-1)).toBe(document.activeElement)

    await view('Technical')
    expect(document.body.textContent).toContain('claude-sonnet-5-6')
    read.mockRestore()
  })

  test('Waits counts each card and question a person was asked, though none of them is a step', async () => {
    const asked: Trace = { ...run, id: 'r_asked', asks: [900, 1500] }
    const read = vi.spyOn(agent, 'getTrace').mockResolvedValue(asked)
    await openTrace(asked.id)
    expect(statValue('Waits')).toBe('2')
    read.mockRestore()
  })

  test('opened mid-run, it shows the final numbers once the run ends, with no reload, through a read that failed', async () => {
    const mid: Trace = { ...run, id: 'r_mid_run', durationMs: 36_700, running: true }
    const read = vi.spyOn(agent, 'getTrace').mockResolvedValueOnce(mid).mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ ...run, id: mid.id, durationMs: 59_300 })
    vi.spyOn(console, 'warn').mockImplementationOnce(() => undefined)
    vi.useFakeTimers()
    try {
      useUi.setState({ traceId: mid.id })
      host = document.createElement('div')
      document.body.append(host)
      root = createRoot(host)
      await act(async () => root!.render(createElement(TooltipProvider, null, createElement(TraceWindow))))
      expect(statValue('Time taken')).toBe('36.7s')
      await act(async () => { await vi.advanceTimersByTimeAsync(RUNNING_REREAD_MS) })
      expect(statValue('Time taken')).toBe('36.7s')
      // After the read that failed, the next one waits twice as long.
      await act(async () => { await vi.advanceTimersByTimeAsync(2 * RUNNING_REREAD_MS) })
      expect(statValue('Time taken')).toBe('59.3s')
      // Final: never read again.
      await act(async () => { await vi.advanceTimersByTimeAsync(10 * RUNNING_REREAD_MS) })
      expect(read).toHaveBeenCalledTimes(3)
    } finally { vi.useRealTimers(); read.mockRestore() }
  })

  test('closed mid-run, it stops reading, though a page that reads traces is still on screen', async () => {
    const mid: Trace = { ...run, id: 'r_closed_mid_run', running: true }
    const read = vi.spyOn(agent, 'getTrace').mockResolvedValue(mid)
    const Page = () => { useTraces(); return createElement(TraceWindow) }
    vi.useFakeTimers()
    try {
      useUi.setState({ traceId: mid.id })
      host = document.createElement('div')
      document.body.append(host)
      root = createRoot(host)
      await act(async () => root!.render(createElement(TooltipProvider, null, createElement(Page))))
      await act(async () => { await vi.advanceTimersByTimeAsync(RUNNING_REREAD_MS) })
      expect(read).toHaveBeenCalledTimes(2)
      await act(async () => { useUi.setState({ traceId: null }) })
      await act(async () => { await vi.advanceTimersByTimeAsync(10 * RUNNING_REREAD_MS) })
      expect(read).toHaveBeenCalledTimes(2)
    } finally { vi.useRealTimers(); read.mockRestore() }
  })

  test('each press of the count opens the next failed step and moves focus to its row, then starts over', async () => {
    const twice: Trace = { ...run, id: 'r_two_failures', steps: [...run.steps, { ...run.steps[2]!, label: 'Stripe · payments', detail: 'mcp__apps__stripe_charges_list' }] }
    const read = vi.spyOn(agent, 'getTrace').mockResolvedValue(twice)
    Element.prototype.scrollIntoView = vi.fn()
    await openTrace(twice.id)
    const count = document.body.querySelector<HTMLButtonElement>('button[aria-label^="Problems: 2"]')!
    const opened = async () => {
      await act(async () => { count.click() })
      const row = document.activeElement as HTMLElement
      expect(row.getAttribute('aria-expanded')).toBe('true')
      expect(document.body.querySelectorAll('[data-testid="trace-row"][aria-expanded="true"]')).toHaveLength(1)
      return row.dataset.step
    }
    expect(await opened()).toBe('r_two_failures-2')
    expect(await opened()).toBe('r_two_failures-3')
    expect(await opened()).toBe('r_two_failures-2')
    read.mockRestore()
  })
})

test('closing it, or Escape, leaves the review it was opened from open; the next Escape closes that', async () => {
  useUi.setState({ openId: 'ticket-refund' })
  await openTrace('ticket-refund')
  await act(async () => { document.body.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click() })
  expect([useUi.getState().traceId, useUi.getState().openId]).toEqual([null, 'ticket-refund'])
  // App's Escape calls the same action.
  useUi.setState({ traceId: 'ticket-refund' })
  useUi.getState().closeOverlays()
  expect([useUi.getState().traceId, useUi.getState().openId]).toEqual([null, 'ticket-refund'])
  useUi.getState().closeOverlays()
  expect(useUi.getState().openId).toBeNull()
})
