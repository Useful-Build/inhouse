import { describe, expect, it } from 'vitest'
import { checkDataset, type Dataset } from '../../../test/upstreams/shopify/dataset'
import { FIGURES_HOST, FIGURES_NO_REFUNDS_HOST, figuresDataset } from '../../../test/upstreams/shopify/datasets/figures/dataset'
import { figuresUpstreams } from '../../../test/upstreams/shopify/datasets/figures/upstreams'
import { call, fakeClient } from './test-kit'

// Today build 2, PR 3: the figures store the e2e spec reads (test/upstreams/shopify/datasets/figures/). Failure modes:
// - the dataset doesn't check, or the hub's three figure tools can't read it (a field the documents select is missing);
// - two builds a day apart disagree on a day of the window, so the spec's sums (from the summary's `asOf`) aren't the
//   hub's (from when it started);
// - the refunds-refused shop still answers refunds, or refuses sales or waiting too;
// - a shop's store is built when the module loads, where workerd's clock is 0, so it holds 1970's orders (Fable's
//   must-fix on #946);
// - a refund falls on its order's day, so a refund bucketed by the order's day would pass the e2e.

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

  it('each shop builds its store on its first request, with the clock then, and keeps it', async () => {
    let reads = 0
    const shops = figuresUpstreams(() => (reads++, NOW))
    expect(reads, 'nothing built at load').toBe(0)
    const ask = (host: string) => shops[host]!(new Request(`https://${host}/admin/api/graphql.json`, { method: 'POST', body: '{}' }))
    await ask(FIGURES_HOST)
    await ask(FIGURES_HOST)
    expect(reads).toBe(1)
    await ask(FIGURES_NO_REFUNDS_HOST)
    expect(reads).toBe(2)
  })

  it('every refund is made two days after its order, so its day is never the order\'s', () => {
    const refunded = figuresDataset(NOW).orders.filter(o => o.refunds.length > 0)
    expect(refunded.length).toBeGreaterThan(10)
    for (const o of refunded) expect(Date.parse(o.refunds[0]!.createdAt!) - Date.parse(o.processedAt)).toBe(2 * DAY + 2 * 3_600_000)
  })

  it('the refunds-refused shop refuses refunds only', async () => {
    const d = figuresDataset(NOW, false)
    expect((await read('figures_refunds_page', range, d)).ok).toBe(false)
    expect((await read('figures_sales_page', range, d)).ok).toBe(true)
    expect((await read('figures_waiting_page', {}, d)).ok).toBe(true)
  })
})
