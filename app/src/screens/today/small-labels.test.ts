// @vitest-environment jsdom
// Small labels (DESIGN.md §6): never all capitals and never letter-spaced, on Today and in a task.
import { act, createElement, type ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, test } from 'vitest'
import type { Display } from '../../lib/format'
import { Confirmation } from '../../ui/agent/confirmation'
import { BAND_LOOK, STATE_LOOK } from './bands'
import { Checking } from './scenes/Checking'
import { Clear } from './scenes/Clear'
import { KeepList, StopCard } from './scenes/Stop'

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: ReturnType<typeof createRoot> | null = null
let host: HTMLDivElement
afterEach(() => { act(() => root?.unmount()); root = null; host?.remove() })
const show = async (el: ReactElement) => {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root!.render(el))
}
const labelled = (text: string): Element => {
  const found = [...host.querySelectorAll('*')].find(e => e.children.length === 0 && e.textContent === text)
  expect(found, text).toBeDefined()
  expect(found!.className).not.toMatch(/uppercase|mono-label|tracking-(band|label|caps)/)
  return found!
}

const D: Display = { timeZone: 'America/New_York', locale: 'en-US' }

describe("Today's small labels", () => {
  test('bands and stamps are written as people write them, and this week is blue', () => {
    expect(Object.values(BAND_LOOK).map(b => b.label)).toEqual(['Now', 'Today', 'This Week'])
    expect(BAND_LOOK.week.chip).toContain('bg-brand-tint')
    expect(Object.values(STATE_LOOK).map(s => s.stamp)).toEqual(['Done', 'Back Tomorrow', 'Not a problem', 'Closed', 'Asked Inhouse'])
  })

  test('a clear day', async () => {
    await show(createElement(Clear, {
      groups: null, title: '', took: null, notices: [], off: [], onFix: () => {}, next: null, nextWhen: null,
      summary: null, leads: [], onAsk: () => {}, now: 0, d: D,
    }))
    labelled('Next Check')
  })

  test('a check running', async () => {
    await show(createElement(Checking, { tools: [], found: null, title: 'The check', until: null }))
    labelled('Checking Now')
  })

  test('a stopped check, and the list beside it, named as written', async () => {
    await show(createElement('div', null,
      createElement(StopCard, { scene: 'failed', tag: 'Check Stopped', area: 'Morning check', title: 't', sub: 's', rows: [], main: null, second: null }),
      createElement(KeepList, { title: 'Still open from 11:30 AM', when: null, note: 'n', children: null })))
    labelled('Check Stopped')
    labelled('Still open from 11:30 AM')
    expect(host.querySelector('[data-keep]')!.getAttribute('aria-label')).toBe('Still open from 11:30 AM')
  })

  test("a task draft's note", async () => {
    await show(createElement(Confirmation, { icon: 'mail', kicker: 'k', title: 't', openLabel: 'Open', onOpen: () => {}, body: 'words' }))
    labelled('Your Note')
  })
})
