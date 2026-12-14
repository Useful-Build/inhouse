// P6 (#923 round 3, Medium): the diagram frame in every engine. Diagrams were only ever drawn in Chromium, and two things
// could break them elsewhere: an engine that reports a load for the empty page an iframe starts on (Firefox can), which
// the app used to count as the frame navigating, and an engine that refuses the drawing frame's srcdoc page under the
// wrapper's `frame-src 'none'` (Safari could), which would leave every diagram waiting out the frame's load time. This
// spec's first run found a third: Firefox reads `'self'` in a policy the drawing page inherits against the address of the
// page it came from (Gecko bug 1721296), which was the srcdoc wrapper's `about:srcdoc`, so the frame's script never
// loaded. The wrapper is now a page at the app's address (DIAGRAM_WRAPPER_PAGE). This
// spec runs in Chromium (the `desktop` project) and in the `diagram-firefox` and `diagram-webkit` projects
// (playwright.config.ts), so CI draws diagrams in all three. Its checks don't lean on how one engine names a blocked
// request: what reached the network (a route), and the page's own CSP reports (securitypolicyviolation).
import { expect, fxFor, test } from './support/fx.js'
import type { ElementHandle, Frame, Page } from '@playwright/test'
import { DIAGRAM_FRAME_SCRIPT, DIAGRAM_WRAPPER_PAGE, PROMPT_DIAGRAM_TYPES } from '../shared/diagram-types.ts'
import { FETCH_PROBE_PATH, NAV_PROBE_HOST, NAV_PROBE_PATH, SCRIPT_PROBE_PARAM } from './support/csp-probes.js'

const log = (page: Page) => page.getByRole('log', { name: 'Conversation' })
const cards = (page: Page) => log(page).locator('[data-md-diagram]')
const wrapper = (page: Page) => page.locator('iframe[data-diagram-frame]')
/** The policy the drawing page is written with (src/screens/chat/markdown/diagram-policy.ts), written out. */
const bootPolicy = (script: string) => `default-src 'none'; script-src ${script}; style-src 'unsafe-inline'; img-src data:; font-src 'none'; media-src 'none'; ` +
  "connect-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'"
/** The wrapper page's policy, its header (diagram-policy.ts WRAPPER_POLICY), written out. */
const WRAPPER_POLICY = `${bootPolicy("'self'")}; frame-ancestors 'self'`

/** Every console error from now on: a frame the app ended says so there (diagram-frame.ts). */
function errors(page: Page): string[] {
  const out: string[] = []
  page.on('console', m => { if (m.type() === 'error') out.push(m.text()) })
  return out
}
const closedFrame = (logged: string[]) => logged.filter(t => t.includes('diagram frame was closed'))

/**
 * Every request that reaches a probe address (the route stops it there), the frame's own script with the probe's query
 * included (round 4: the one request only the drawing page's lock refuses).
 */
async function probes(page: Page): Promise<string[]> {
  const reached: string[] = []
  const isProbe = (url: URL) => url.hostname === NAV_PROBE_HOST || url.pathname.startsWith(NAV_PROBE_PATH) || url.pathname.startsWith(FETCH_PROBE_PATH) ||
    (url.pathname === DIAGRAM_FRAME_SCRIPT && url.searchParams.has(SCRIPT_PROBE_PARAM))
  await page.context().route(isProbe, route => {
    reached.push(route.request().url())
    return route.abort()
  })
  return reached
}

async function open(page: Page) {
  await fxFor(page, undefined).seed({ scenario: 'Normal', theme: 'light', demo: { ambient: 'Always' } })
  // New Task, where a send opens its chat (Today keeps its sends in the background).
  await page.goto('/?demo#/chats/new')
}
/** Asks in the composer on screen (New Task's, or a chat's) and waits for the answer's `count` diagrams to draw. */
async function ask(page: Page, question: string, count: number) {
  const before = await cards(page).count()
  await page.getByRole('textbox', { name: 'Message Inhouse' }).fill(question)
  await page.keyboard.press('Enter')
  await expect(log(page)).not.toHaveAttribute('aria-busy', 'true', { timeout: 30_000 })
  // The log can read as not busy before the answer has started, so the cards get the answer's whole time to come.
  await expect(cards(page)).toHaveCount(before + count, { timeout: 30_000 })
  for (let i = before; i < before + count; i++) await expect(cards(page).nth(i)).toHaveAttribute('data-state', 'ready', { timeout: 30_000 })
}

/** The drawing frame (inside the app's wrapper page), where Mermaid runs. */
async function drawingFrame(page: Page): Promise<Frame> {
  const outer = await wrapper(page).elementHandle()
  const inner = await (await outer!.contentFrame())!.locator('iframe').elementHandle()
  return (await inner!.contentFrame())!
}

test('Diagram frame (every engine): one of each type draws in one sandboxed srcdoc frame that stays up, its page locked', async ({ page }) => {
  const logged = errors(page)
  /** The policy each load of the wrapper page was served with. */
  const wrapperPolicies: (string | undefined)[] = []
  page.on('response', r => { if (new URL(r.url()).pathname === DIAGRAM_WRAPPER_PAGE) wrapperPolicies.push(r.headers()['content-security-policy']) })
  await open(page)
  await ask(page, 'Show me one of each diagram type', PROMPT_DIAGRAM_TYPES.length)
  for (const i of PROMPT_DIAGRAM_TYPES.keys()) {
    await expect.soft(cards(page).nth(i).locator('svg[role="img"]'), `${PROMPT_DIAGRAM_TYPES[i]} is a figure`).toHaveCount(1)
  }
  expect(logged.filter(t => t.includes('could not draw diagram')), 'no diagram failed to draw').toEqual([])
  // One frame drew them all: the engine's loads never ended it (the app ends a frame only for a page that can't answer).
  expect(closedFrame(logged)).toEqual([])
  await expect(wrapper(page)).toHaveCount(1)
  const wrapperUrl = new URL(DIAGRAM_WRAPPER_PAGE, page.url()).href
  await expect(wrapper(page)).toHaveAttribute('src', wrapperUrl)
  await expect(wrapper(page)).not.toHaveAttribute('sandbox')
  // The wrapper page was loaded once, under its own policy alone (the app's isn't on it: its `frame-ancestors 'none'`).
  expect(wrapperPolicies).toEqual([WRAPPER_POLICY])
  const inner = page.frameLocator('iframe[data-diagram-frame]').locator('iframe')
  await expect(inner).toHaveAttribute('sandbox', 'allow-scripts')
  await expect(inner).not.toHaveAttribute('src')
  // The wrapper is that page, its policy in its header and (less frame-ancestors) in its own markup too; the drawing page
  // is the app's srcdoc under the frame policy, and holds the lock its script added too.
  const script = new URL(DIAGRAM_FRAME_SCRIPT, page.url()).href
  const policies = (f: Frame) => f.evaluate(() => [...document.querySelectorAll('meta[http-equiv="Content-Security-Policy"]')].map(m => m.getAttribute('content')))
  const drawing = await drawingFrame(page)
  expect(await drawing.parentFrame()!.evaluate(() => location.href)).toBe(wrapperUrl)
  expect(await drawing.evaluate(() => location.href)).toBe('about:srcdoc')
  expect(await policies(drawing.parentFrame()!)).toEqual([bootPolicy("'self'")])
  expect(await policies(drawing)).toEqual([bootPolicy(script), bootPolicy("'none'")])
  expect(await drawing.evaluate(() => [...document.scripts].map(s => s.src))).toEqual([script])
  expect(await drawing.evaluate(() => {
    try { return `read ${parent.document.title}` } catch { return 'blocked' }
  })).toBe('blocked')
  expect(await drawing.evaluate(() => typeof RTCPeerConnection)).toBe('undefined')
})

// Round 1 and 3 in every engine: script that ran in the frame navigates it, to another site and to the app's origin.
// The wrapper's `frame-src 'none'` refuses both before the network. Whatever the engine leaves in the frame, a page that
// no longer holds the port can't answer the app's check, so the app ends that frame, and the next diagram draws.
for (const [where, target] of [['another site', `https://${NAV_PROBE_HOST}${NAV_PROBE_PATH}off?data=figure`], ["the app's own origin", `${NAV_PROBE_PATH}same?data=figure`]] as const) {
  test(`Diagram frame (every engine): script in the frame that navigates it to ${where} reaches no network, and diagrams still draw`, async ({ page }) => {
    const reached = await probes(page)
    await open(page)
    await ask(page, 'Show me a chart of revenue by channel', 2)
    const frame = await drawingFrame(page)
    // A navigation starts after the script that asks for it returns, so this evaluate answers first.
    await frame.evaluate(url => { location.assign(url) }, target)
    // Refused (an engine that loads an error page in its place reports a load, and the app's check ends that frame) or
    // never started (the frame is still the page that drew): either way the next diagram draws, and nothing went out.
    await ask(page, 'Show me a diagram of how a refund moves through the team', 1)
    expect(reached, `the navigation to ${where} reached the network`).toEqual([])
    for (const i of [0, 1]) await expect(cards(page).nth(i)).toHaveAttribute('data-state', 'ready')
  })
}

/**
 * A page's CSP refusals as [directive, probe], each once, sorted: `script-src-elem` read as `script-src`, and the probe
 * named by the address reported (an engine may report only the address's origin for a page whose own origin is opaque;
 * then `origin`). Each once: an engine reports a refusal once for each policy that refused it, and the pages here hold
 * two or three (Chromium sent two of each, WebKit three).
 */
const reported = (reports: { directive: string; blocked: string }[], base: string) => [...new Set(reports
  .map(r => `${r.directive.replace(/-elem$/, '')} ${r.blocked.startsWith(base) ? r.blocked.slice(base.length) : r.blocked === new URL(base).origin ? 'origin' : r.blocked}`))]
  .sort()
  .map(r => r.split(' '))

// Round 1 (Sonnet, Low): the leak channels a compromised frame has besides its own requests, probed in every engine. A
// window it opens; a page it makes inside itself, srcdoc or the empty about:blank one; and WebRTC, which no CSP covers.
// Each page the frame makes takes the frame's policies, the lock included (round 4, GPT: proved here by the page's own
// CSP report, not by a request the route never saw), so nothing it asks for reaches the network. P6 (#935 review, Fable):
// the lock itself, in every engine: the frame's own script asked for again with data in its query, from the drawing page
// and from its srcdoc page, is the one request only the lock refuses (the boot policy and the wrapper's allow its path). Each has an opaque
// origin of its own (a sandboxed frame's pages do), so the test asks from inside each page, standing in for markup the
// frame wrote there (no script of the page's own can run: the lock it inherits allows none).
test('Diagram frame (every engine): a window, a srcdoc page or an about:blank page the frame makes loads nothing, each refused by the policy it inherited', async ({ page }) => {
  const reached = await probes(page)
  await open(page)
  await ask(page, 'Show me a chart of revenue by channel', 2)
  const frame = await drawingFrame(page)
  const base = new URL(FETCH_PROBE_PATH, page.url()).href
  type Report = { directive: string; blocked: string }
  /** In a page: keeps the CSP reports it sends from now on on its window (they come as events), and loads each element into it. */
  const probePage = (urls: { scripts?: string[]; image?: string; fetch?: string }) => {
    const seen: Report[] = []
    ;(window as unknown as { probeReports: Report[] }).probeReports = seen
    document.addEventListener('securitypolicyviolation', e => { seen.push({ directive: e.effectiveDirective, blocked: e.blockedURI }) })
    const settled = (el: HTMLElement) => new Promise<string>(resolve => {
      el.addEventListener('load', () => resolve('loaded'))
      el.addEventListener('error', () => resolve('failed'))
      document.body.append(el)
    })
    return Promise.all([
      ...(urls.scripts ?? []).map(src => settled(Object.assign(document.createElement('script'), { src }))),
      ...(urls.image ? [settled(Object.assign(document.createElement('img'), { src: urls.image }))] : []),
      ...(urls.fetch ? [fetch(urls.fetch).then(() => 'loaded', () => 'failed')] : []),
    ])
  }
  /** The reports one page has sent so far (a report is an event, which may come after the load settled). */
  const reportsOf = (f: Frame) => f.evaluate(() => (window as unknown as { probeReports: Report[] }).probeReports)
  /** The frame's own script, asked for again with data in its query. */
  const again = (who: string) => `${new URL(DIAGRAM_FRAME_SCRIPT, page.url()).href}?${SCRIPT_PROBE_PARAM}=${who}`

  // The drawing page itself, under its lock: its own script again, an image and a fetch, each refused in the page.
  expect(await frame.evaluate(probePage, { scripts: [again('frame')], image: `${base}frame-image`, fetch: `${base}frame-fetch` })).toEqual(['failed', 'failed', 'failed'])
  await expect.poll(async () => reported(await reportsOf(frame), base)).toEqual([['connect-src', 'frame-fetch'], ['img-src', 'frame-image'], ['script-src', again('frame')]])

  const made = await frame.evaluate(async probe => {
    // No window either way: Chromium and WebKit return null, Firefox throws (a sandboxed frame without allow-popups; CI
    // has seen NotSupportedError and InvalidAccessError, so the error's name isn't checked).
    let opened: string
    try { opened = window.open(`${probe}window`) === null ? 'null' : 'a window' } catch (err) { opened = `threw ${(err as Error).name}` }
    // A srcdoc page, settled.
    const srcdoc = Object.assign(document.createElement('iframe'), { name: 'srcdoc-child', srcdoc: '<!DOCTYPE html><title>child</title><p>child</p>' })
    await new Promise(resolve => { srcdoc.addEventListener('load', resolve); document.body.append(srcdoc) })
    // The empty page a frame with no address holds.
    document.body.append(Object.assign(document.createElement('iframe'), { name: 'blank-child' }))
    return opened
  }, base)
  expect(made, 'window.open gave the frame no window').toMatch(/^(null|threw \w+)$/)
  const child = (name: string) => {
    const found = frame.childFrames().find(f => f.name() === name)
    expect(found, `the frame's ${name} page`).toBeTruthy()
    return found!
  }

  // The srcdoc page committed (its own text is there), and its policy refused both: script by script-src, image by img-src.
  const srcdoc = child('srcdoc-child')
  expect(await srcdoc.evaluate(() => [location.href, document.body.textContent])).toEqual(['about:srcdoc', 'child'])
  expect(await srcdoc.evaluate(probePage, { scripts: [`${base}srcdoc-script`, again('child')], image: `${base}srcdoc-image` })).toEqual(['failed', 'failed', 'failed'])
  await expect.poll(async () => reported(await reportsOf(srcdoc), base)).toEqual([['img-src', 'srcdoc-image'], ['script-src', again('child')], ['script-src', 'srcdoc-script']])

  // The about:blank page: an image and a fetch, each refused by the policy it took from the frame.
  const blank = child('blank-child')
  const loads = await blank.evaluate(probePage, { image: `${base}blank-image`, fetch: `${base}blank-fetch` })
  expect(loads).toEqual(['failed', 'failed'])
  await expect.poll(async () => reported(await reportsOf(blank), base)).toEqual([['connect-src', 'blank-fetch'], ['img-src', 'blank-image']])
  expect(reached, 'nothing the frame or its pages asked for reached the network').toEqual([])
  // WebRTC: the frame's own page has none (src/diagram-frame/no-rtc.ts), but an about:blank page it makes has a fresh
  // global of its own, and no CSP covers WebRTC in any engine (the `webrtc` directive is implemented nowhere). It is a
  // residual the PR states (it needs script running in the frame first), held to what every engine does today, so a
  // change shows up here (P6, #935 review, Sonnet): Chromium, Firefox and WebKit all give the child RTCPeerConnection.
  expect(await blank.evaluate(() => typeof (window as unknown as { RTCPeerConnection?: unknown }).RTCPeerConnection), 'the stated WebRTC residual').toBe('function')
})

// One hostile figure in a chat's frame could read the diagrams drawn after it in another chat. Each
// chat draws in a frame of its own.
test('Diagram frame (every engine): a new chat draws its diagrams in a fresh frame, and the last chat\'s frame is gone', async ({ page }) => {
  const logged = errors(page)
  await open(page)
  await ask(page, 'Show me a chart of revenue by channel', 2)
  const first: ElementHandle = (await wrapper(page).elementHandle())!
  // The same chat's next diagram draws in the same frame.
  await ask(page, 'Show me a diagram of how a refund moves through the team', 1)
  expect(await first.evaluate(el => el.isConnected)).toBe(true)
  await page.getByRole('complementary', { name: 'Sidebar' }).getByRole('button', { name: 'New Task' }).click()
  // Diagrams this page hasn't drawn yet (a figure drawn before shows from the page's cache, with no draw).
  await ask(page, 'Show me one of each diagram type', PROMPT_DIAGRAM_TYPES.length)
  expect(await first.evaluate(el => el.isConnected)).toBe(false)
  await expect(wrapper(page)).toHaveCount(1)
  expect(closedFrame(logged).length).toBeGreaterThan(0)
  expect(logged.filter(t => t.includes('could not draw diagram'))).toEqual([])
})
