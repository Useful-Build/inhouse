// @vitest-environment jsdom
// The clear day's "Worth a look": a lead says its fact and question as New Task does, and tapping it asks that
// question, never the raw one from the check.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, test } from 'vitest'
import { leadCard } from '../../../../shared/picks'
import type { Display } from '../../../lib/format'
import { Clear } from './Clear'

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: ReturnType<typeof createRoot> | null = null
let host: HTMLDivElement
afterEach(() => { act(() => root?.unmount()); root = null; host?.remove() })

const D: Display = { timeZone: 'America/New_York', locale: 'en-US' }
const NOW = Date.parse('2026-12-15T15:00:00Z')

describe('the clear day', () => {
  test('a sales-change lead reads and asks plainly, as New Task words it', async () => {
    const lead = leadCard({ kind: 'sales-change', tool: 'shopify', fact: '$18,420 this week against $16,390 last week.', value: '12.4%' })
    const asked: string[] = []
    host = document.createElement('div'); document.body.append(host); root = createRoot(host)
    await act(async () => root!.render(createElement(Clear, {
      groups: [], title: 'The 6:00 AM check', took: null, notices: [], off: [], onFix: () => {}, next: null, nextWhen: null,
      summary: null, leads: [lead], onAsk: q => { asked.push(q) }, now: NOW, d: D,
    })))
    expect(host.textContent).toContain('Sales rose 12%: $18,420 against $16,390')
    await act(async () => host.querySelector<HTMLButtonElement>('[data-worth-a-look] button')!.click())
    expect(asked).toEqual(['Why did sales rise 12% this week?'])
  })

  test('a tool switched off for the check is a row of the receipt that says so, with nothing to open', async () => {
    const row = { key: 'late-orders' as const, label: 'Paid orders waiting to ship', state: 'clear' as const, note: null }
    host = document.createElement('div'); document.body.append(host); root = createRoot(host)
    await act(async () => root!.render(createElement(Clear, {
      groups: [{ tool: 'shopify', name: 'Shopify', rows: [row], read: 1, summary: '1 check passed' }], title: 'The 6:00 AM check', took: null, notices: [],
      off: [{ tool: 'stripe', name: 'Stripe' }], onFix: () => {}, next: null, nextWhen: null, summary: null, leads: [], onAsk: () => {}, now: NOW, d: D,
    })))
    const off = host.querySelector('[data-receipt-off="stripe"]')!
    expect(off.textContent).toBe('StripeOff for this check')
    expect(off.querySelector('button')).toBeNull()
    // It isn't one of the tools the check ran across, and no notice says it was skipped.
    expect(host.textContent).toContain('I ran 1 check across 1 tool.')
    expect(host.querySelector('[data-receipt-tool="stripe"]')).toBeNull()
  })
})
