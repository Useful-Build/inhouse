// @vitest-environment jsdom
// "Save PNG" pressed before the drawings' code has loaded, in a chat's card and in a chart file's window. It could save a
// picture of the card's words with no chart in it, and say nothing.
import { act, createElement } from 'react'
import type { ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { LibraryFile } from '../../../agent'

const made = vi.hoisted(() => ({ saved: [] as string[], load: [] as (() => void)[] }))
vi.mock('@/lib/save-file', async real => ({ ...await real<object>(), saveBlob: (name: string) => { made.saved.push(name) } }))
// The browser can always make the picture: what stops it is the chart not being there.
vi.mock('./chart-export', async real => ({ ...await real<object>(), chartPng: async () => new Blob() }))
// The drawings' code arrives when the test says so.
vi.mock('../../../charts', async real => { await new Promise<void>(load => { made.load.push(load) }); return real() })

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const BLOCK = 'type: bar\ntitle: Every day beat last week\nday,Revenue\nSat,7900\nSun,8250\n'
const FILE = { id: 'f_chart', name: 'Revenue by day', type: 'MD', kind: 'documents', chart: true, place: 'routines', from: 'From a routine', link: { to: 'routines' }, by: 'Inhouse agent', madeByAgent: true,
  size: '277 B', at: { ms: 1, iso: '2026-01-01T00:00:00.000Z' }, rev: 1, text: `\`\`\`chart\n${BLOCK}\`\`\`\n` } as LibraryFile

test('saves nothing and says so until the chart is in the card, then saves it', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 640 })
  // Each card's own code is here from the start; only the drawings are late.
  const { ChartFromSource } = await import('./chart')
  const { Viewer } = await import('../../library/Viewer')
  await import('../../library/ChartFile')
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const settle = () => act(async () => { for (let i = 0; i < 30; i++) await Promise.resolve() })
  const show = async (what: ReactNode) => { await act(async () => root.render(createElement(TooltipProvider, null, what))); await settle() }
  const state = () => document.querySelector('[data-md-chart]')!.getAttribute('data-state')
  const press = async (words: string) => {
    await act(async () => { [...document.querySelectorAll('button')].find(b => b.textContent?.endsWith(words))!.click() })
    await settle()
  }
  const chat = createElement(ChartFromSource, { source: BLOCK, word: 'chart', Source: ({ text }) => text })
  const viewer = createElement(Viewer, { file: FILE, place: { id: 'routines', name: 'Routines', icon: 'event_repeat' }, onClose: () => {}, onLeave: () => {}, onDownload: () => {} })

  for (const [what, words] of [[chat, 'Save PNG'], [viewer, 'Save as PNG']] as const) {
    await show(what)
    expect(state()).toBe('drawing')
    await press(words)
    expect(made.saved).toEqual([])
    expect(document.querySelector('[role="alert"]')!.textContent).toContain("Couldn't save this chart as a PNG.")
  }

  made.load.forEach(load => load())
  // React draws as each `act` ends, so each look has its own.
  await vi.waitFor(async () => { await settle(); if (!document.querySelector('[data-chart] svg')) throw new Error('not drawn yet') }, { timeout: 5000 })
  expect(state()).toBe('ready')
  await press('Save as PNG')
  expect(document.querySelector('[role="alert"]')).toBeNull()
  await show(chat)
  await press('Save PNG')
  expect(made.saved).toEqual(['Every day beat last week.png', 'Every day beat last week.png'])
  act(() => root.unmount())
})
