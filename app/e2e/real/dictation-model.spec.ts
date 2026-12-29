// Dictation's real engine on the product build: the page is isolated (so the model gets threads), and its worker, its
// WebAssembly, its microphone worklet and the browser's file storage all work under the app's own CSP (the guard in
// test-build/ fails on any violation). It would fail if the engine's files were missing from the build or the headers
// stopped it from starting.
// The second test downloads the real 284 MB from the model's publisher, through this machine and at the app's own
// address, and transcribes a spoken clip. It runs on request only, never in ci:
//   gh workflow run targeted --ref <branch> -f project=real-desktop -f specs=e2e/real/dictation-model.spec.ts
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Readable } from 'node:stream'
import type { ReadableStream } from 'node:stream/web'
import { fileURLToPath } from 'node:url'
import { DICTATION_MODEL_FILES, DICTATION_MODEL_SOURCE, isModelFile } from '../../shared/dictation/model.ts'
import { open, signInAs } from '../support/clients/real.js'
import { composer, field, mic, panel, timer } from '../support/dictation.js'
import { expect, test } from '../support/test-build/index.js'

/** "Refund order one zero four four two please.", a synthetic voice reading an invented order, once. */
const CLIP = fileURLToPath(new URL('../fixtures/dictation-refund-order.wav', import.meta.url))
test.use({
  permissions: ['microphone'],
  launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${CLIP}%noloop`] },
})

test('the page is isolated, and a model that is not there yet says so', async ({ page, context }) => {
  await signInAs(context, 'dana')
  await open(page, 'dana', '#/today')
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true)
  // This build's storage has no model, so the worker's first download is refused.
  await mic(page).click()
  await expect(panel(page)).toHaveAttribute('data-step', 'ask')
  await composer(page).getByRole('button', { name: 'Download and start' }).click()
  await expect(panel(page)).toContainText('The download stopped')
  await composer(page).getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(panel(page)).toHaveCount(0)
  await expect(mic(page)).toHaveAccessibleName('Dictate')
})

test.describe('the model itself', () => {
  test.skip(process.env.GITHUB_WORKFLOW !== 'targeted', 'downloads 284 MB from the publisher: run it on request with targeted.yml')
  let server: Server
  test.beforeAll(async () => {
    server = createServer((req, res) => {
      const name = req.url!.slice(1)
      if (!isModelFile(name)) { res.writeHead(404).end(); return }
      const file = DICTATION_MODEL_FILES[name]
      const range = req.headers.range
      fetch(DICTATION_MODEL_SOURCE + file.source, { headers: { 'accept-encoding': 'identity', ...(range ? { range } : {}) } }).then(from => {
        res.writeHead(from.status, { 'content-length': from.headers.get('content-length') ?? '', etag: `"${file.sha256}"` })
        Readable.fromWeb(from.body as ReadableStream).pipe(res)
      }).catch((e: unknown) => { console.error(e); res.destroy() })
    })
    await new Promise<void>(up => { server.listen(0, '127.0.0.1', up) })
  })
  test.afterAll(() => { server.closeAllConnections(); server.close() })

  test('one press downloads it, checks it, loads it on threads and writes down what was said', async ({ page, context }) => {
    test.setTimeout(300_000)
    const { port } = server.address() as AddressInfo
    await context.route('**/api/dictation/model/*', route => route.continue({ url: `http://127.0.0.1:${port}/${route.request().url().split('/').at(-1)}` }))
    await signInAs(context, 'dana')
    await open(page, 'dana', '#/today')
    await mic(page).click()
    await composer(page).getByRole('button', { name: 'Download and start' }).click()
    // It starts by itself, and the clip plays from the moment the microphone opens.
    await expect(timer(page)).toBeVisible({ timeout: 240_000 })
    await expect(timer(page)).toHaveText('0:05', { timeout: 10_000 })
    const pressed = Date.now()
    await page.keyboard.press('Enter')
    await expect(field(page)).toHaveValue(/refund order 10442/i, { timeout: 20_000 })
    console.log(`dictation: ${Date.now() - pressed} ms from Finish to text, for about 5 s of sound, on this runner`)

    // A later visit has it already: no question, no download, and the model loads while they talk.
    await context.unrouteAll()
    await field(page).fill('')
    await page.reload()
    await mic(page).click()
    await expect(timer(page)).toHaveText('0:05', { timeout: 10_000 })
    await page.keyboard.press('Enter')
    await expect(field(page)).toHaveValue(/refund order 10442/i, { timeout: 20_000 })

    // Cancelled while the text is on its way: the draft stays, and nothing goes wrong behind it.
    const errors: Error[] = []
    page.on('pageerror', e => { errors.push(e) })
    await field(page).fill('Draft I keep')
    await mic(page).click()
    await expect(timer(page)).toHaveText('0:03', { timeout: 10_000 })
    await page.keyboard.press('Enter')
    await expect(composer(page)).toHaveAttribute('data-dictation', 'finishing')
    await page.keyboard.press('Escape')
    await expect(composer(page)).not.toHaveAttribute('data-dictation')
    await expect(field(page)).toHaveValue('Draft I keep')
    expect(errors).toEqual([])
  })
})
