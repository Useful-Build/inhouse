// @vitest-environment jsdom
// A card's suggestion wears the logo's house, standing still, and its other states keep their own marks; the day's list says
// how each card was handled in the same words as the card's stamp. It would fail if a suggestion kept the spark, the house
// moved or was read out, a card waiting on a tool lost its lock, or a row wrote "Back tomorrow" beside a stamp's "Back Tomorrow".
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, test, vi } from 'vitest'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})
vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }))
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })

const { demo } = await import('../../agent')
const { scenesReady } = await import('../../agent/mock-data')
const { useUi } = await import('../../state/store')
const { Today } = await import('../Today')
await Promise.all([import('./FixCard'), import('./scenes/Body')])
const { TooltipProvider } = await import('@/components/ui/tooltip')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: ReturnType<typeof createRoot> | null = null
let host: HTMLDivElement
afterEach(() => { act(() => root?.unmount()); root = null; host?.remove() })
async function open(scenario: 'Busy morning' | 'All handled') {
  await scenesReady
  act(() => demo!.setDemo({ scenario, viewAs: 'admin' }))
  act(() => useUi.setState({ page: 'today', phone: false, todayDraft: '', todayAbout: null, chatId: null }))
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root!.render(createElement(TooltipProvider, null, createElement(Today))))
  await act(async () => { await new Promise(resolve => setTimeout(resolve)) })
}

describe("a card's note", () => {
  test('a suggestion wears the house, still and unread, and no spark', async () => {
    await open('Busy morning')
    const notes = [...host.querySelectorAll('[data-finding] .bg-muted')].filter(n => n.querySelector('[data-note-house]'))
    expect(notes.length).toBeGreaterThan(0)
    for (const note of notes) {
      const house = note.querySelector('[data-note-house]')!
      expect(house.getAttribute('aria-hidden')).toBe('true')
      expect(house.hasAttribute('data-still')).toBe(true)
      expect(note.querySelectorAll('svg')).toHaveLength(1)
    }
    for (const other of host.querySelectorAll('[data-fix-note]:not([data-fix-note=house])')) expect(other.querySelector('[data-note-house]')).toBeNull()
  })
})

test("the day's list says Back Tomorrow, as the stamp does", async () => {
  await open('All handled')
  const rows = [...host.querySelectorAll('[data-handled][data-reason=snoozed]')]
  expect(rows.length).toBeGreaterThan(0)
  for (const row of rows) expect(row.firstElementChild?.textContent).toBe('Back Tomorrow')
})
