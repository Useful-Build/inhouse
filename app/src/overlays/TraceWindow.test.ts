// @vitest-environment jsdom
// The trace window rendered over the app's real store and demo agent. Ways it could fail:
//  - a tool step with outcome 'error' still looks done (`Problems` / `Errors` 0, no `data-status="error"`, no error text).
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})

const { demo } = await import('../agent')
const { useUi } = await import('../state/store')
const { TraceWindow } = await import('./TraceWindow')
const { stepLater } = await import('../screens/chat/step-data')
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
