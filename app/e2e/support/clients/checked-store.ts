// The test brand as one whose store was checked: the store reads as connected (it connects none, and a checked brand
// without it is the paused scene) and the store check has a last run (the checklist holds Today until it was checked once).
// Everything else on both routes is the server's. A page that calls this unroutes itself before its context closes.
import type { Page } from '@playwright/test'

const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })

export async function checkedStore(page: Page): Promise<void> {
  await page.route(url => url.pathname === '/api/tools', async route => {
    if (route.request().method() !== 'GET') { await route.fallback(); return }
    const res = await route.fetch()
    const json = await res.json() as { connected: string[]; details: Record<string, unknown> }
    const shopify = json.details.shopify ?? { name: 'Shopify', desc: '', ex: [], read: '', draft: '', run: '', conn: '', site: '', since: instant(Date.now() - 30 * 86_400_000) }
    await route.fulfill({ response: res, json: { ...json, connected: [...new Set([...json.connected, 'shopify'])], details: { ...json.details, shopify } } })
  })
  await page.route(url => url.pathname === '/api/routines', async route => {
    const res = await route.fetch()
    const json = await res.json() as { routines: { id: string }[] }
    const last = { at: instant(Date.now() - 3_600_000), result: 'Checked the store' }
    await route.fulfill({ response: res, json: { ...json, routines: json.routines.map(r => (r.id === 'routine-morning-check' ? { ...r, last } : r)) } })
  })
}
