// Today's figures in the product (Today build 2, PR 3, after Today build 1): the summary the server stored after a check
// (`today_summaries`, served on route 57 as `summary`) shows on a quiet Today, each figure beside its question, and with
// none stored the clear day stands alone. The summary row is written to the local D1, so the server's read,
// its 7-day rule, the client's tolerant schema and the page are all the real ones; e2e/api/today.spec.ts proves the row
// is the store's own sums. Three routes are adjusted with `page.route` so the page is a quiet day whatever ran before on
// this build: route 57's cards are emptied (its `summary` is the server's, untouched), the store check gets a last run
// (the checklist holds Today until the store was checked once) and the store reads as connected. Ways it can fail, written first:
//  1. the client drops route 57's `summary` (Today shows no figures though the server sent them);
//  2. a figure shows another's number, or the summary's time isn't the "As of" line;
//  3. with no summary stored, Today shows an empty figures box or zeros.
import type { Page } from '@playwright/test'
import { open, signInAs } from '../support/clients/real.js'
import { expect, test } from '../support/test-build/index.js'
import { writeSql } from '../api/db.ts'
import { needsLocalD1 } from '../api/watch-kit.ts'

const MORNING_CHECK = 'routine-morning-check'
const HOUR = 3_600_000
const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })

/** Route 57 with no cards (its summary as the server sent it), the store check with a last run, the store connected. */
async function quietDay(page: Page): Promise<void> {
  // The store counts as connected (the test brand connects none): a checked brand without it is the paused scene.
  await page.route(url => url.pathname === '/api/tools', async route => {
    if (route.request().method() !== 'GET') { await route.fallback(); return }
    const res = await route.fetch()
    const json = await res.json() as { connected: string[]; details: Record<string, unknown> }
    const shopify = json.details.shopify ?? { name: 'Shopify', desc: '', ex: [], read: '', draft: '', run: '', conn: '', site: '', since: instant(Date.now() - 30 * 86_400_000) }
    await route.fulfill({ response: res, json: { ...json, connected: [...new Set([...json.connected, 'shopify'])], details: { ...json.details, shopify } } })
  })
  await page.route(url => url.pathname === '/api/today', async route => {
    const res = await route.fetch()
    const json = await res.json() as Record<string, unknown>
    await route.fulfill({ response: res, json: { ...json, items: [], aside: {}, newAt: {} } })
  })
  await page.route(url => url.pathname === '/api/routines', async route => {
    const res = await route.fetch()
    const json = await res.json() as { routines: { id: string }[] }
    const last = { at: instant(Date.now() - HOUR), result: 'Checked the store' }
    await route.fulfill({ response: res, json: { ...json, routines: json.routines.map(r => (r.id === MORNING_CHECK ? { ...r, last } : r)) } })
  })
}

test.describe('Today shows the figures the server stored', () => {
  test.beforeEach(() => {
    needsLocalD1()
    writeSql('DELETE FROM today_summaries')
  })
  test.afterEach(async ({ context }) => {
    // A live notice (S2b) from any write may have the page read Today or Routines again through the handlers above:
    // unrouted first, so a read still out when the context closes is dropped instead of failing on a disposed response.
    for (const p of context.pages()) await p.unrouteAll({ behavior: 'ignoreErrors' })
    writeSql('DELETE FROM today_summaries')
  })

  test('a stored summary shows on a quiet Today: sales with the week before, the waiting orders, refunds and their share', async ({ page, context }) => {
    const asOf = Date.now() - 2 * HOUR
    const oldest = Date.now() - 3 * 86_400_000
    const summary = {
      tool: 'shopify', asOf: instant(asOf),
      sales: { total: { minor: 123_456, currency: 'USD' }, previous: { minor: 100_000, currency: 'USD' } },
      waiting: { count: 7, oldestPaidAt: instant(oldest) },
      refunds: { total: { minor: 2_500, currency: 'USD' }, shareOfSales: 0.025 },
    }
    const localDate = new Date(asOf).toISOString().slice(0, 10)
    writeSql('INSERT INTO today_summaries (local_date, as_of_ms, summary_json) VALUES (?, ?, ?)', localDate, asOf, JSON.stringify(summary))
    await signInAs(context, 'dana')
    await quietDay(page)
    await open(page, 'dana', '#/today')

    const figures = page.locator('[data-figures]')
    await expect(figures).toBeVisible()
    // Each value exactly as Today build 1 formats money: cents only when the amount has them ($1,234.56, but $25).
    const value = (key: string) => figures.locator(`[data-figure="${key}"] [data-figure-value]`)
    await expect(figures.locator('[data-figure="sales"]')).toContainText('Sales')
    await expect(value('sales')).toHaveText('$1,234.56')
    await expect(figures.locator('[data-figure="sales"]')).toContainText(/23\.5%\s*on last week/)
    await expect(figures.locator('[data-figure="waiting"]')).toContainText('Waiting to ship')
    await expect(value('waiting')).toHaveText('7 orders')
    await expect(figures.locator('[data-figure="refunds"]')).toContainText('Refunds')
    await expect(value('refunds')).toHaveText('$25')
    await expect(figures.locator('[data-figure="refunds"]')).toContainText('2.5% of sales')
    await expect(figures.locator('[data-as-of]')).toContainText('As of')
    await expect(page.getByText('Try asking')).toHaveCount(0)
  })

  test('with no summary stored, the clear day stands alone, never with an empty figures box', async ({ page, context }) => {
    await signInAs(context, 'dana')
    await quietDay(page)
    await open(page, 'dana', '#/today')
    await expect(page.locator('[data-scene=clear] [data-scene-card=clear]')).toBeVisible()
    await expect(page.locator('[data-figures]')).toHaveCount(0)
  })
})
