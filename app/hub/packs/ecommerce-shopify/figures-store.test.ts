import { describe, expect, it } from 'vitest'
import { checkDataset, type Dataset } from '../../../test/upstreams/shopify/dataset'
import { figuresDataset } from '../../../test/upstreams/shopify/datasets/figures/dataset'
import { call, fakeClient } from './test-kit'

// Today build 2, PR 3: the figures store the e2e spec reads (test/upstreams/shopify/datasets/figures/). Failure modes:
// - the dataset doesn't check, or the hub's three figure tools can't read it (a field the documents select is missing);
// - two builds a day apart disagree on a day of the window, so the spec's sums (from the summary's `asOf`) aren't the
//   hub's (from when it started);
// - the refunds-refused shop still answers refunds, or refuses sales or waiting too.

const NOW = Date.parse('2026-12-05T15:00:00Z')
const DAY = 86_400_000
const range = { tz: 'America/New_York', from: '2026-11-21', to: '2026-12-05' }
const read = (name: string, input: unknown, d: Dataset) => call(name, input, fakeClient(d), NOW)

describe('the figures store', () => {
  it('checks, and the three figure tools read it', async () => {
    const d = checkDataset(figuresDataset(NOW))
    const sales = await read('figures_sales_page', range, d)
    expect(sales.ok, JSON.stringify(sales)).toBe(true)
    const days = (sales as { ok: true; value: { days: { date: string; minor: number; orders: number }[]; currency: string } }).value
    expect(days.currency).toBe('USD')
    expect(days.days.map(x => x.date)).toEqual(Array.from({ length: 14 }, (_, i) => new Date(Date.parse('2026-11-21T00:00:00Z') + i * DAY).toISOString().slice(0, 10)))
    expect((await read('figures_refunds_page', range, d)).ok).toBe(true)
    expect(await read('figures_waiting_page', {}, d)).toEqual({ ok: true, value: { count: 3, oldest: { iso: '2026-09-20T09:30:00.000Z', ms: Date.parse('2026-09-20T09:30:00Z') }, nextCursor: null } })
  })

  it('a build a day later agrees on every day of the window', () => {
    const a = figuresDataset(NOW)
    const b = figuresDataset(NOW + DAY + 7 * 3_600_000)
    const inWindow = (d: Dataset) => d.orders.filter(o => o.processedAt >= '2026-11-20' && o.processedAt < '2026-12-06')
    expect(inWindow(b)).toEqual(inWindow(a))
  })

  it('the refunds-refused shop refuses refunds only', async () => {
    const d = figuresDataset(NOW, false)
    expect((await read('figures_refunds_page', range, d)).ok).toBe(false)
    expect((await read('figures_sales_page', range, d)).ok).toBe(true)
    expect((await read('figures_waiting_page', {}, d)).ok).toBe(true)
  })
})
