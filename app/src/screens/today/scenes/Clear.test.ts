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
    const row = { key: 'late-orders' as const, label: 'Paid orders waiting to ship', state: 'clear' as const, note: null, leftOut: false }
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

  test('a check that passed says its limit, so "None" beside orders still to ship is no contradiction', async () => {
    const row = (o: object) => ({ key: 'late-orders' as const, label: 'Paid orders waiting to ship', state: 'clear' as const, note: null, leftOut: false, thresholdNote: 'Over 3 days', ...o })
    const rows = [row({}), row({ key: 'low-stock' as const, state: 'notRead' as const }), row({ key: 'oversold' as const, note: '3, none over 3 days' })]
    host = document.createElement('div'); document.body.append(host); root = createRoot(host)
    await act(async () => root!.render(createElement(Clear, {
      groups: [{ tool: 'shopify', name: 'Shopify', rows, read: 2, summary: '2 checks passed, 1 not read' }], title: 'The 6:00 AM check', took: null, notices: [], off: [], onFix: () => {},
      next: null, nextWhen: null, summary: null, leads: [], onAsk: () => {}, now: NOW, d: D,
    })))
    const parts = (key: string) => [...host.querySelectorAll(`[data-receipt="${key}"] span`)].filter(s => s.childElementCount === 0).map(s => s.textContent)
    expect(parts('late-orders')).toEqual(['Paid orders waiting to ship', 'Over 3 days', 'None'])
    // Not read: nothing was held to a limit. A row with its own figure says the limit in it.
    expect(parts('low-stock')).toEqual(['Paid orders waiting to ship', 'Not read'])
    expect(parts('oversold')).toEqual(['Paid orders waiting to ship', '3, none over 3 days'])
  })

  test('the figures: a label short enough for its tile, and every tile starts at the top, so one small line moves no other tile', async () => {
    host = document.createElement('div'); document.body.append(host); root = createRoot(host)
    const usd = (minor: number) => ({ minor, currency: 'USD' })
    const paid = NOW - 24 * 3_600_000
    await act(async () => root!.render(createElement(Clear, {
      groups: [], title: 'The 6:00 AM check', took: null, notices: [], off: [], onFix: () => {}, next: null, nextWhen: null, leads: [], onAsk: () => {}, now: NOW, d: D,
      summary: { tool: 'shopify', asOf: { iso: new Date(NOW).toISOString(), ms: NOW }, sales: { total: usd(120_00), previous: null },
        waiting: { count: 1, oldestPaidAt: { iso: new Date(paid).toISOString(), ms: paid } }, refunds: { total: usd(0), shareOfSales: null } },
    })))
    const tiles = [...host.querySelectorAll('[data-figure]')]
    expect(tiles.map(t => t.textContent)).toEqual(['Sales$120', 'To ship1 orderOldest paid yesterday', 'Refunds$0'])
    // A stretched button centres its content; a column that starts at the top doesn't.
    for (const t of tiles) expect([...t.classList]).toEqual(expect.arrayContaining(['flex', 'flex-col', 'justify-start']))
  })
})
