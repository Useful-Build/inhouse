// The app's page isolates itself (Document-Isolation-Policy, public/_headers) so dictation's model can use threads. The
// frames, workers and downloads in it have their own specs, which run under the same header. This holds the two things
// they can't: the page really is isolated, and a worker file cached before the header existed still loads.
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, fxFor, test } from './support/fx.js'

test('the page is isolated', async ({ page }) => {
  await page.goto('/?demo#/today')
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true)
})

test('a spreadsheet still draws with the worker file a returning person has cached from before', async ({ page, baseURL }) => {
  // The site as it was before the header, then as it is now, at one address, so the browser's own cache carries over.
  // (A route can't stand in: Playwright turns the cache off for it, and never sees a worker's own script.)
  let before = true
  let workers = 0
  const site = createServer((req, res) => {
    if (/\/assets\/xlsx\.worker/.test(req.url!)) workers++
    page.request.get(new URL(req.url!, baseURL).href).then(async from => {
      const headers = from.headers()
      // The body comes unpacked and whole.
      for (const name of ['content-encoding', 'content-length', 'transfer-encoding', 'connection', 'keep-alive']) delete headers[name]
      if (before) {
        delete headers['document-isolation-policy']
        if (headers['content-security-policy']) headers['content-security-policy'] = headers['content-security-policy'].replace(" 'wasm-unsafe-eval'", '')
      }
      res.writeHead(from.status(), headers).end(await from.body())
    }).catch((e: unknown) => { console.error(e); res.destroy() })
  })
  await new Promise<void>(ready => { site.listen(0, '127.0.0.1', ready) })
  try {
    await fxFor(page, undefined).seed({ demo: { ambient: 'Always' } })
    /** Has the agent save a workbook, which opens beside the chat, read by its worker. */
    const openWorkbook = async () => {
      await page.goto(`http://127.0.0.1:${(site.address() as AddressInfo).port}/?demo#/chats/stuck`)
      await page.getByRole('textbox', { name: 'Message Inhouse' }).fill('Save the numbers in every format')
      await page.locator('[data-composer]').getByRole('button', { name: 'Send' }).click()
      await expect(page.getByRole('region', { name: 'File: weekly-numbers.xlsx' }).getByRole('columnheader').first()).toHaveText('Day')
    }
    await openWorkbook()
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(false)
    expect(workers).toBe(1)
    before = false
    await page.goto('about:blank')
    await openWorkbook()
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(true)
    expect(workers, 'the second visit used the cached file').toBe(1)
  } finally {
    site.closeAllConnections()
    site.close()
  }
})
