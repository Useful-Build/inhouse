// What a spec uploaded to the Library, deleted after its test. `test` is the caller's: the specs that use this differ in
// whether theirs carries the CSP guard.
import { expect } from '@playwright/test'
import type { Page, TestType } from '@playwright/test'
import { originFor } from './clients/real.js'

/** Answers `keepUpload(page)`, which waits for an upload's answer so its file can be deleted after the test. */
export function trackUploads(test: TestType<{ page: Page }, object>) {
  const uploaded: { id: string; rev: number }[] = []
  test.afterEach(async ({ page }) => {
    const items = uploaded.splice(0).map(u => ({ id: u.id, ifRev: u.rev }))
    if (items.length === 0) return
    const origin = originFor('dana')
    const r = await page.request.post(`${origin}/api/library/delete`, { headers: { Origin: origin }, data: { items } })
    expect(r.status(), await r.text()).toBe(200)
  })
  return (page: Page) => page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/library/uploads')
    .then(async r => { const { id, rev } = await r.json() as { id: string; rev: number }; uploaded.push({ id, rev }) })
}
