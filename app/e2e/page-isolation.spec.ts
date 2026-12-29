// The app's page isolates itself (Document-Isolation-Policy, public/_headers) so dictation's model can use threads. The
// frames, workers and downloads in it have their own specs, which run under the same header. This holds the two things
// they can't: the page really is isolated, and a worker file cached before the header existed still loads.
import { expect, fxFor, test } from './support/fx.js'

test('the page is isolated', async ({ page }) => {
  await page.goto('/?demo#/today')
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true)
})

test('a spreadsheet still draws with a worker file a returning person has cached from before', async ({ page }) => {
  let served = 0
  await page.route(/\/assets\/xlsx\.worker/, async route => {
    const response = await route.fetch()
    const headers = response.headers()
    delete headers['document-isolation-policy']
    headers['content-security-policy'] = headers['content-security-policy']!.replace(" 'wasm-unsafe-eval'", '')
    served++
    await route.fulfill({ response, headers })
  })
  await fxFor(page, undefined).seed({})
  await page.goto('/?demo#/library')
  await expect(page.locator('[data-file]').filter({ hasText: 'monday-reorder-list.xlsx' }).locator('[data-sheet="drawn"] th').first()).toHaveText('Product')
  expect(served).toBeGreaterThan(0)
})
