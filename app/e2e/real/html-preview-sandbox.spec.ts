// S-20 on the test build: an HTML file uploaded to the Library is shown in the viewer's sandboxed frame. Its own inline
// script runs there, with browser storage in its memory, but it can't put up a dialog, read the app's cookies,
// storage or page, call /api/*, or reach any other address, a listed CDN by fetch included; the network log shows the
// frame loaded its preview and nothing else. The downloaded file carries the no-network CSP the save stamped in.
// It would fail if the frame got allow-same-origin, the preview route lost its CSP (sandbox, connect-src 'none',
// img-src limits), the save stopped stamping (or its WebRTC switch-off), the preview lost its storage rule, the frame got
// allow-modals, the route answered a top-level tab, or the frame's script stopped running at all.
// Plain Playwright `test`, not the CSP guard (../support/test-build): the page in the frame breaks the CSP on purpose,
// and every one of those violations is the result this spec wants. The app's own page is checked for none below.
import { randomBytes } from 'node:crypto'
import { expect, test } from '@playwright/test'
import type { Page, Request } from '@playwright/test'
import { open, originFor, signInAs } from '../support/clients/real.js'

/**
 * The files a test here uploaded, deleted after it: the Library's gallery runs each HTML file's page in its card, so a
 * hostile page left behind would break the CSP on a later spec's visit to the Library (the CSP guard fails that spec).
 */
const uploaded: { id: string; rev: number }[] = []
/** Waits for the upload's answer, so its file can be deleted after the test. */
const keepUpload = (page: Page) => page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/library/uploads')
  .then(async r => { const { id, rev } = await r.json() as { id: string; rev: number }; uploaded.push({ id, rev }) })
test.afterEach(async ({ page }) => {
  const items = uploaded.splice(0).map(u => ({ id: u.id, ifRev: u.rev }))
  if (items.length === 0) return
  const origin = originFor('dana')
  const r = await page.request.post(`${origin}/api/library/delete`, { headers: { Origin: origin }, data: { items } })
  expect(r.status(), await r.text()).toBe(200)
})

const META = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'"><meta http-equiv="x-dns-prefetch-control" content="off"><script>for(const k of['RTCPeerConnection','webkitRTCPeerConnection','mozRTCPeerConnection'])Object.defineProperty(globalThis,k,{value:undefined,writable:false,configurable:false})</script>`

/** Each try writes what happened into its own element; `done` is set once the fetches have settled. */
const PAGE = `<!DOCTYPE html><html><body><p id="ran">no</p><p id="cookie"></p><p id="parent"></p><p id="api"></p><p id="outside"></p><p id="cdn"></p><p id="rtc"></p><p id="storage"></p><p id="modal"></p><p id="done"></p>
<script>
  const say = (id, text) => { document.getElementById(id).textContent = text }
  say('ran', 'yes')
  say('rtc', typeof RTCPeerConnection + ' ' + typeof webkitRTCPeerConnection)
  try { say('cookie', 'read: ' + document.cookie) } catch (e) { say('cookie', 'blocked') }
  try { say('parent', 'read: ' + parent.document.title) } catch (e) { say('parent', 'blocked') }
  localStorage.setItem('tab', 'refunds')
  say('storage', localStorage.getItem('tab') + ' ' + localStorage.length)
  say('modal', String(confirm('Keep going?')))
  new Image().src = 'https://example.com/pixel.png'
  const tryFetch = (id, url) => fetch(url).then(r => say(id, 'answered ' + r.status), () => say(id, 'blocked'))
  Promise.all([tryFetch('api', '/api/me'), tryFetch('outside', 'https://example.com/x'), tryFetch('cdn', 'https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.min.js')]).then(() => say('done', 'yes'))
</script></body></html>`

test('the HTML preview runs its own script in a sandbox that reads no cookie, calls no API and reaches nothing; the download carries the CSP', async ({ page, context }, info) => {
  test.skip(info.project.name === 'real-phone', 'The frame and its headers are the same at both widths; one run covers them.')
  await signInAs(context, 'dana')
  const origin = originFor('dana')
  await context.addCookies([{ name: 'e2e_secret', value: 'not-for-the-frame', url: origin }])

  // Every request the page or its frame started; one the CSP stopped before it left is told by its failure.
  const requests: Request[] = []
  page.on('request', r => { requests.push(r) })
  // Dialogs are blocked (no allow-modals): the page's confirm() shows the person nothing and answers false.
  const dialogs: string[] = []
  page.on('dialog', d => { dialogs.push(`${d.type()}: ${d.message()}`); void d.accept() })
  await open(page, 'dana', '#/library')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('All files')
  // A violation event fires only in the document that broke the policy, so this list is the app page's alone.
  await page.evaluate(() => {
    const w = window as unknown as { appViolations: string[] }
    w.appViolations = []
    document.addEventListener('securitypolicyviolation', e => { w.appViolations.push(`${e.violatedDirective} ${e.blockedURI}`) })
  })
  const name = `E2E sandbox ${randomBytes(4).toString('hex')}.html`
  const kept = keepUpload(page)
  await page.getByLabel('Files to upload').setInputFiles({ name, mimeType: 'text/html', buffer: Buffer.from(PAGE) })
  await kept
  await page.getByRole('list', { name: 'Files' }).getByRole('listitem').filter({ hasText: name }).first().click()
  const viewer = page.getByRole('dialog', { name: `File: ${name}` })
  const frameEl = viewer.locator('iframe')
  await expect(frameEl).toHaveAttribute('sandbox', 'allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads')
  await expect(frameEl).toHaveAttribute('title', `Preview of ${name}`)

  const frame = viewer.frameLocator('iframe')
  await expect(frame.locator('#done')).toHaveText('yes')
  await expect(frame.locator('#ran')).toHaveText('yes')
  await expect(frame.locator('#cookie')).toHaveText('blocked')
  await expect(frame.locator('#parent')).toHaveText('blocked')
  await expect(frame.locator('#api')).toHaveText('blocked')
  await expect(frame.locator('#outside')).toHaveText('blocked')
  // A CDN the policy lists for scripts is still no address to send to: connect-src stays 'none'.
  await expect(frame.locator('#cdn')).toHaveText('blocked')
  // Storage in the page's own memory: its script carried on, and it saw none of the app's keys.
  await expect(frame.locator('#storage')).toHaveText('refunds 1')
  await expect(frame.locator('#modal')).toHaveText('false')
  expect(dialogs).toEqual([])
  // The stamp took WebRTC away before the page's own script ran: no peer connection's STUN traffic can carry data out.
  await expect(frame.locator('#rtc')).toHaveText('undefined undefined')

  // The frames' only request is the preview: no /api call, no picture and no fetch to any address left them. The
  // gallery card's miniature loads the same preview as the viewer, so it may be asked for twice.
  const src = await frameEl.getAttribute('src')
  expect(src).toMatch(/^\/api\/library\/f_[A-Za-z0-9_-]+\/preview$/)
  const blocked = (r: Request) => r.failure()?.errorText === 'csp'
  const left = requests.filter(r => !blocked(r))
  const fromFrames = left.filter(r => r.frame() !== page.mainFrame()).map(r => r.url())
  expect(fromFrames.length).toBeGreaterThan(0)
  expect([...new Set(fromFrames)]).toEqual([`${origin}${src}`])
  expect(left.filter(r => !r.url().startsWith(`${origin}/`)).map(r => r.url())).toEqual([])
  // The picture was tried and the CSP stopped it in the browser (img-src lists no such host): it never reached the network.
  expect(requests.filter(blocked).map(r => r.url())).toContain('https://example.com/pixel.png')
  expect(await page.evaluate(() => (window as unknown as { appViolations: string[] }).appViolations)).toEqual([])

  // The button saves the file from its download route. The bytes are read through the context's own request client:
  // the browser's download manager doesn't send this harness's sign-in header (a real browser sends Access's cookie).
  const download = page.waitForEvent('download')
  await viewer.getByRole('button', { name: 'Download' }).click()
  const route = src!.replace(/\/preview$/, '/download')
  expect((await download).url()).toBe(`${origin}${route}`)
  const saved = await page.request.get(`${origin}${route}`)
  expect(saved.status()).toBe(200)
  expect(saved.headers()['content-disposition']).toContain(`filename*=UTF-8''${encodeURIComponent(name)}`)
  expect(await saved.text()).toBe(PAGE.replace('<!DOCTYPE html>', `<!DOCTYPE html>${META}`))

  // Opened as its own tab (no frame, no sandbox attribute around it), the preview answers nothing (review round 1).
  const tab = await page.goto(`${origin}${src}`)
  expect(tab?.status()).toBe(404)
  await expect(page.locator('body')).not.toContainText('ran')
})

const AWAY = 'https://example.com/away'
/** On the other address: compared by parsed origin, so a look-alike host never counts. */
const onAway = (url: string) => URL.canParse(url) && new URL(url).origin === new URL(AWAY).origin
/** A page that sends its own frame to another address as soon as it runs (the sandbox lets a frame navigate itself). */
const LEAVES = `<!DOCTYPE html><html><body><p>leaving</p><script>setTimeout(() => { location.href = '${AWAY}' }, 0)</script></body></html>`

test('an HTML preview that sends its own frame to another address goes nowhere: the app page refuses the frame that address', async ({ page, context }, info) => {
  test.skip(info.project.name === 'real-phone', 'The frame and its headers are the same at both widths; one run covers them.')
  await signInAs(context, 'dana')
  // A request the browser let leave would reach this route (the context's, so the frame's requests come here too).
  const left: string[] = []
  await context.route('https://example.com/**', r => { left.push(r.request().url()); return r.abort() })
  const tried: Request[] = []
  page.on('request', r => { if (onAway(r.url())) tried.push(r) })
  await open(page, 'dana', '#/library')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('All files')
  await page.evaluate(() => {
    const w = window as unknown as { appViolations: string[] }
    w.appViolations = []
    document.addEventListener('securitypolicyviolation', e => { w.appViolations.push(e.violatedDirective) })
  })
  const name = `E2E leaves ${randomBytes(4).toString('hex')}.html`
  const kept = keepUpload(page)
  await page.getByLabel('Files to upload').setInputFiles({ name, mimeType: 'text/html', buffer: Buffer.from(LEAVES) })
  await kept
  await page.getByRole('list', { name: 'Files' }).getByRole('listitem').filter({ hasText: name }).first().click()
  const frameEl = page.getByRole('dialog', { name: `File: ${name}` }).locator('iframe')
  await expect(frameEl).toHaveAttribute('sandbox', 'allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads')

  // The navigation was tried: the app page's own policy (default-src 'self', so frame-src) reports refusing it, or the
  // browser reports the request it stopped before it left.
  const violations = () => page.evaluate(() => (window as unknown as { appViolations: string[] }).appViolations)
  await expect.poll(async () => tried.length + (await violations()).length).toBeGreaterThan(0)
  expect((await violations()).every(d => d === 'frame-src' || d === 'default-src'), 'only the refused frame address').toBe(true)
  expect(left, 'no request reached the other address').toEqual([])
  expect(page.frames().map(f => f.url()).filter(onAway), 'no frame is on the other address').toEqual([])
})
