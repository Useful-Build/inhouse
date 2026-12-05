// P6 (#923 round 3, Medium): the diagram frame in every engine. Diagrams were only ever drawn in Chromium, and two things
// could break them elsewhere: an engine that reports a load for the empty page an iframe starts on (Firefox can), which
// the app used to count as the frame navigating, and an engine that refuses the drawing frame's srcdoc page under the
// wrapper's `frame-src 'none'` (Safari could), which would leave every diagram waiting out the frame's load time. This
// spec runs in Chromium (the `desktop` project) and in the `diagram-firefox` and `diagram-webkit` projects
// (playwright.config.ts), so CI draws diagrams in all three. Its checks don't lean on how one engine names a blocked
// request: what reached the network (a route), and the page's own CSP reports (securitypolicyviolation).
import { expect, fxFor, test } from './support/fx.js'
import type { ElementHandle, Frame, Page } from '@playwright/test'
import { DIAGRAM_FRAME_SCRIPT, PROMPT_DIAGRAM_TYPES } from '../shared/diagram-types.ts'
import { FETCH_PROBE_PATH, NAV_PROBE_HOST, NAV_PROBE_PATH } from './support/csp-probes.js'

const log = (page: Page) => page.getByRole('log', { name: 'Conversation' })
const cards = (page: Page) => log(page).locator('[data-md-diagram]')
const wrapper = (page: Page) => page.locator('iframe[data-diagram-frame]')
/** The policy both of the frame's pages are written with (src/screens/chat/markdown/diagram-policy.ts), written out. */
const bootPolicy = (script: string) => `default-src 'none'; script-src ${script}; style-src 'unsafe-inline'; img-src data:; font-src 'none'; media-src 'none'; ` +
  "connect-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'"

/** Every console error from now on: a frame the app ended says so there (diagram-frame.ts). */
function errors(page: Page): string[] {
  const out: string[] = []
  page.on('console', m => { if (m.type() === 'error') out.push(m.text()) })
  return out
}
const closedFrame = (logged: string[]) => logged.filter(t => t.includes('diagram frame was closed'))

/** Every request that reaches a probe address (the route stops it there). */
async function probes(page: Page): Promise<string[]> {
  const reached: string[] = []
  await page.context().route(url => url.hostname === NAV_PROBE_HOST || url.pathname.startsWith(NAV_PROBE_PATH) || url.pathname.startsWith(FETCH_PROBE_PATH), route => {
    reached.push(route.request().url())
    return route.abort()
  })
  return reached
}

async function open(page: Page) {
  await fxFor(page, undefined).seed({ scenario: 'Normal', theme: 'light', demo: { ambient: 'Always' } })
  await page.goto('/?demo#/today')
}
/** Asks in the composer on screen (Today's, or a chat's) and waits for the answer's `count` diagrams to draw. */
async function ask(page: Page, question: string, count: number) {
  const before = await cards(page).count()
  await page.getByRole('textbox', { name: /^(Ask|Message) Inhouse$/ }).fill(question)
  await page.keyboard.press('Enter')
  await expect(log(page)).not.toHaveAttribute('aria-busy', 'true', { timeout: 30_000 })
  await expect(cards(page)).toHaveCount(before + count)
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
  await open(page)
  await ask(page, 'Show me one of each diagram type', PROMPT_DIAGRAM_TYPES.length)
  for (const i of PROMPT_DIAGRAM_TYPES.keys()) {
    await expect.soft(cards(page).nth(i).locator('svg[role="img"]'), `${PROMPT_DIAGRAM_TYPES[i]} is a figure`).toHaveCount(1)
  }
  expect(logged.filter(t => t.includes('could not draw diagram')), 'no diagram failed to draw').toEqual([])
  // One frame drew them all: the engine's loads never ended it (the app ends a frame only for a page that can't answer).
  expect(closedFrame(logged)).toEqual([])
  await expect(wrapper(page)).toHaveCount(1)
  await expect(wrapper(page)).not.toHaveAttribute('src')
  await expect(wrapper(page)).not.toHaveAttribute('sandbox')
  const inner = page.frameLocator('iframe[data-diagram-frame]').locator('iframe')
  await expect(inner).toHaveAttribute('sandbox', 'allow-scripts')
  await expect(inner).not.toHaveAttribute('src')
  // Both pages are the app's srcdoc, under the frame policy; the drawing page holds the lock its script added too.
  const script = new URL(DIAGRAM_FRAME_SCRIPT, page.url()).href
  const policies = (f: Frame) => f.evaluate(() => [...document.querySelectorAll('meta[http-equiv="Content-Security-Policy"]')].map(m => m.getAttribute('content')))
  const drawing = await drawingFrame(page)
  expect(await drawing.parentFrame()!.evaluate(() => location.href)).toBe('about:srcdoc')
  expect(await drawing.evaluate(() => location.href)).toBe('about:srcdoc')
  expect(await policies(drawing.parentFrame()!)).toEqual([bootPolicy(script)])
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
 * A page's CSP reports as [directive, probe], sorted: `script-src-elem` read as `script-src`, and the probe named by the
 * address reported (an engine may report only the address's origin for a page whose own origin is opaque; then `origin`).
 */
const reported = (reports: { directive: string; blocked: string }[], base: string) => reports
  .map(r => [r.directive.replace(/-elem$/, ''), r.blocked.startsWith(base) ? r.blocked.slice(base.length) : r.blocked === new URL(base).origin ? 'origin' : r.blocked])
  .sort((a, b) => a.join(' ').localeCompare(b.join(' ')))

// Round 1 (Sonnet, Low): the leak channels a compromised frame has besides its own requests, probed in every engine. A
// window it opens; a page it makes inside itself, srcdoc (a page of the frame's own) or the empty about:blank one (same
// origin as the frame, so the frame's script can write into it); and WebRTC, which no CSP covers. Each page the frame
// makes takes the frame's policies, the lock included (round 4, GPT: proved here by the page's own CSP report, not by a
// request the route never saw), so nothing it asks for reaches the network.
test('Diagram frame (every engine): a window, a srcdoc page or an about:blank page the frame makes loads nothing, each refused by the policy it inherited', async ({ page }) => {
  const reached = await probes(page)
  await open(page)
  await ask(page, 'Show me a chart of revenue by channel', 2)
  const frame = await drawingFrame(page)
  const base = new URL(FETCH_PROBE_PATH, page.url()).href
  const out = await frame.evaluate(async probe => {
    /** The CSP reports a page sends, from now on, kept on the frame's window for the test to read (they come as events). */
    const reports = (doc: Document) => {
      const seen: { directive: string; blocked: string }[] = []
      doc.addEventListener('securitypolicyviolation', e => { seen.push({ directive: e.effectiveDirective, blocked: e.blockedURI }) })
      return seen
    }
    const kept = window as unknown as { probeReports: Record<string, { directive: string; blocked: string }[]> }
    const settled = (el: HTMLElement, into: HTMLElement) => new Promise<string>(resolve => {
      el.addEventListener('load', () => resolve('loaded'))
      el.addEventListener('error', () => resolve('failed'))
      into.append(el)
    })
    const opened = window.open(`${probe}window`)
    // A srcdoc page, settled first, then asked for a script and an image.
    const srcdoc = Object.assign(document.createElement('iframe'), { srcdoc: '<!DOCTYPE html><title>child</title><p>child</p>' })
    await settled(srcdoc, document.body)
    const srcdocDoc = srcdoc.contentDocument!
    kept.probeReports = { srcdoc: reports(srcdocDoc) }
    const srcdocLoads = await Promise.all([
      settled(Object.assign(srcdocDoc.createElement('script'), { src: `${probe}srcdoc-script` }), srcdocDoc.body),
      settled(Object.assign(srcdocDoc.createElement('img'), { src: `${probe}srcdoc-image` }), srcdocDoc.body),
    ])
    // The empty page a frame with no address holds, written into from here.
    const blank = document.createElement('iframe')
    document.body.append(blank)
    const blankWin = blank.contentWindow as (Window & typeof globalThis) | null
    const blankDoc = blank.contentDocument!
    kept.probeReports.blank = reports(blankDoc)
    const blankLoads = await Promise.all([
      settled(Object.assign(blankDoc.createElement('img'), { src: `${probe}blank-image` }), blankDoc.body),
      blankWin!.fetch(`${probe}blank-fetch`).then(() => 'loaded', () => 'failed'),
    ])
    return {
      opened: opened === null ? 'null' : 'a window',
      srcdoc: { url: srcdocDoc.URL, text: srcdocDoc.body.textContent, loads: srcdocLoads },
      blank: { loads: blankLoads, rtc: typeof blankWin?.RTCPeerConnection },
    }
  }, base)
  /** The reports one of the pages has sent so far (a report is an event, which may come after the load settled). */
  const reportsOf = (which: 'srcdoc' | 'blank') => frame.evaluate(w => (window as unknown as { probeReports: Record<string, { directive: string; blocked: string }[]> }).probeReports[w]!, which)
  expect(out.opened).toBe('null')
  // The srcdoc page committed (its own text is there) and its policy refused both, script by script-src and image by img-src.
  expect(out.srcdoc.url).toBe('about:srcdoc')
  expect(out.srcdoc.text).toBe('child')
  expect(out.srcdoc.loads).toEqual(['failed', 'failed'])
  await expect.poll(async () => reported(await reportsOf('srcdoc'), base)).toEqual([['img-src', 'srcdoc-image'], ['script-src', 'srcdoc-script']])
  expect(out.blank.loads).toEqual(['failed', 'failed'])
  await expect.poll(async () => reported(await reportsOf('blank'), base)).toEqual([['connect-src', 'blank-fetch'], ['img-src', 'blank-image']])
  expect(reached, 'nothing the frame or its pages asked for reached the network').toEqual([])
  // WebRTC: the frame's own page has none (src/diagram-frame/no-rtc.ts), but an about:blank page it makes has a fresh
  // global of its own, and no CSP covers WebRTC in any engine (the `webrtc` directive is implemented nowhere). Recorded,
  // not passed or failed: it is a residual the PR states (it needs script running in the frame first).
  test.info().annotations.push({ type: 'webrtc-in-about-blank-child', description: out.blank.rtc })
})

// P6 (#923 round 2): one hostile figure in a chat's frame could read the diagrams drawn after it in another chat. Each
// chat draws in a frame of its own.
test('Diagram frame (every engine): a new chat draws its diagrams in a fresh frame, and the last chat\'s frame is gone', async ({ page }) => {
  const logged = errors(page)
  await open(page)
  await ask(page, 'Show me a chart of revenue by channel', 2)
  const first: ElementHandle = (await wrapper(page).elementHandle())!
  // The same chat's next diagram draws in the same frame.
  await ask(page, 'Show me a diagram of how a refund moves through the team', 1)
  expect(await first.evaluate(el => el.isConnected)).toBe(true)
  await page.getByRole('complementary', { name: 'Sidebar' }).getByRole('button', { name: 'New chat' }).click()
  // Diagrams this page hasn't drawn yet (a figure drawn before shows from the page's cache, with no draw).
  await ask(page, 'Show me one of each diagram type', PROMPT_DIAGRAM_TYPES.length)
  expect(await first.evaluate(el => el.isConnected)).toBe(false)
  await expect(wrapper(page)).toHaveCount(1)
  expect(closedFrame(logged).length).toBeGreaterThan(0)
  expect(logged.filter(t => t.includes('could not draw diagram'))).toEqual([])
})
