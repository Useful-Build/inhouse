// @vitest-environment jsdom
// The chart card's own chunk (chart.tsx) failing to load, as it does offline or in a tab left open across a deploy:
// the chart block shows the failed card over its source and the rest of the answer stays, rather than the chat screen
// falling to its error page.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Markdown } from './renderer'

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

vi.mock('../copy', () => ({ copyText: () => undefined }))
vi.mock('./chart', () => Promise.reject(new Error('Failed to fetch dynamically imported module')))

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

it("a chart card whose code can't load is the failed card, and the answer around it stays", async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const body = 'type: bar\ntitle: Orders\nday,Web\n2026-12-01,4'
  const text = `Before the chart.\n\n\`\`\`chart\n${body}\n\`\`\`\n\nAfter the chart.`
  await act(() => root.render(createElement(TooltipProvider, null, createElement(Markdown, { text }))))
  const card = () => host.querySelector('[data-md-chart]')
  await vi.waitFor(() => { if (card()?.getAttribute('data-state') !== 'failed') throw new Error(`still ${card()?.getAttribute('data-state')}`) }, { timeout: 5000 })
  expect(card()!.textContent).toContain("Couldn't draw this chart.")
  expect(card()!.querySelector('[role="region"][aria-label="Chart source"]')!.textContent).toBe(body)
  expect(host.textContent).toContain('Before the chart.')
  expect(host.textContent).toContain('After the chart.')
  expect(log.mock.calls.some(c => String(c[0]).includes('could not draw a chart'))).toBe(true)
  log.mockRestore()
})
