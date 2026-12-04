// S-01, S-02, S-02b: every Mermaid type the system prompt names draws in the chat, in a real browser, through the
// sandboxed diagram frame (Mermaid runs only there, under the frame page's no-network CSP; shared/diagram-types.ts: a type
// goes on the prompt's list only once this test draws it), and a chart answer draws its pie slices and chart series in the
// brand's chart colours, in light and in dark. The parse of each sample is unit-tested (src/agent/mock-diagrams.test.ts);
// the layout needs a browser, so drawing is here.
import { expect, fxFor, test } from './support/fx.js'
import type { Locator, Page, Request, Response } from '@playwright/test'
import { DIAGRAM_FRAME_URL, FETCH_ATTACK_SAMPLES, PROMPT_DIAGRAM_TYPES } from '../shared/diagram-types.ts'
import { NAV_PROBE_HOST, NAV_PROBE_PATH } from './support/csp-probes.js'

const log = (page: Page) => page.getByRole('log', { name: 'Conversation' })

/** Every request the page or any of its frames starts from now on, the ones the CSP stopped in the browser included. */
function requests(page: Page): Request[] {
  const all: Request[] = []
  page.on('request', r => { all.push(r) })
  return all
}
/**
 * A request the browser stopped before it left: Chromium names the failure for its blocked reason. `csp` is the frame's
 * no-network policy; `origin` is the address in a CSS `filter:url(...)`, an SVG resource Chromium fetches same-origin
 * only, so from the frame's opaque origin it is refused before the policy is even checked. The probes' route below is
 * the proof that none got further.
 */
const blockedInBrowser = (r: Request) => ['csp', 'origin'].includes(r.failure()?.errorText ?? '')
/**
 * The requests that left the browser and are not the app's own: a script, stylesheet or font under the build's `/assets/`,
 * or the diagram frame's page itself. Anything else while diagrams render is a fetch a diagram caused.
 */
const stray = (all: Request[]) => all.filter(r => {
  if (blockedInBrowser(r)) return false
  const path = new URL(r.url()).pathname
  const own = (path.startsWith('/assets/') && ['script', 'stylesheet', 'font'].includes(r.resourceType())) ||
    (path === DIAGRAM_FRAME_URL && r.resourceType() === 'document')
  return !own
}).map(r => `${r.resourceType()} ${r.url()}`)

/** The diagram frame's page as the browser got it (start waiting before the first diagram is asked for). */
const frameResponse = (page: Page): Promise<Response> => page.waitForResponse(r => new URL(r.url()).pathname === DIAGRAM_FRAME_URL)

/** One word of label text from each type's sample (src/agent/mock-script.ts DIAGRAM_SAMPLES): its labels survive the sanitizer's allowlist. */
const LABEL: Record<(typeof PROMPT_DIAGRAM_TYPES)[number], string> = {
  'xychart-beta': 'Orders', pie: 'Damaged', quadrantChart: 'Stars', flowchart: 'Reshoot', sequenceDiagram: 'Customer',
  'stateDiagram-v2': 'Declined', erDiagram: 'PRODUCT', gantt: 'Photos', timeline: 'November', journey: 'parcel',
}

async function ask(page: Page, question: string, theme: 'light' | 'dark' = 'light', watch?: (page: Page) => void) {
  await fxFor(page, undefined).seed({ scenario: 'Normal', theme, demo: { ambient: 'Always' } })
  await page.goto('/?demo#/today')
  await page.getByRole('textbox', { name: 'Ask Inhouse' }).fill(question)
  watch?.(page)
  await page.keyboard.press('Enter')
  await expect(log(page)).not.toHaveAttribute('aria-busy', 'true', { timeout: 30_000 })
}

test('Diagram types: one of each type the prompt names draws as a figure through the sandboxed frame, none falls back to its source', async ({ page }) => {
  const logged: string[] = []
  page.on('console', m => { if (m.type() === 'error') logged.push(m.text()) })
  let all: Request[] = []
  let framePage: Promise<Response> | undefined
  await ask(page, 'Show me one of each diagram type', 'light', p => { all = requests(p); framePage = frameResponse(p) })
  const cards = log(page).locator('[data-md-diagram]')
  await expect(cards).toHaveCount(PROMPT_DIAGRAM_TYPES.length)
  // Soft, so one run names every type that fails (the list in shared/diagram-types.ts then drops it).
  for (const [i, type] of PROMPT_DIAGRAM_TYPES.entries()) {
    const card = cards.nth(i)
    await expect.soft(card, `${type} draws`).toHaveAttribute('data-state', 'ready', { timeout: 30_000 })
    await expect.soft(card.locator('svg[role="img"]'), `${type} is a figure`).toHaveCount(1)
    await expect.soft(card.getByText("Couldn't draw this diagram."), `${type} has no failure line`).toHaveCount(0)
    await expect.soft(card.locator('svg[role="img"]'), `${type} draws its labels`).toContainText(LABEL[type])
  }
  expect(logged.filter(t => t.includes('could not draw diagram')), 'no diagram failed to draw').toEqual([])
  // S-02b: they were drawn in one frame, sandboxed to its own scripts (no allow-same-origin: an opaque origin with no
  // access to the app's page, cookies or storage), whose page came with the no-network policy and sandbox header.
  const frame = page.locator('iframe[data-diagram-frame]')
  await expect(frame).toHaveCount(1)
  await expect(frame).toHaveAttribute('sandbox', 'allow-scripts')
  await expect(frame).toHaveAttribute('src', DIAGRAM_FRAME_URL)
  const headers = (await framePage!).headers()
  expect(headers['content-security-policy']).toBe("default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'; sandbox allow-scripts")
  expect(await page.frameLocator('iframe[data-diagram-frame]').locator(':root').evaluate(() => {
    try { return `read ${parent.document.title}` } catch { return 'blocked' }
  })).toBe('blocked')
  // The app's own page never loads Mermaid: its code is in the frame's page alone.
  expect(all.filter(r => /mermaid/i.test(new URL(r.url()).pathname)).map(r => r.url())).toEqual([])
  // Drawing every supported type fetches nothing but the app's own code and the frame's page.
  expect(stray(all), 'no request while the diagrams drew').toEqual([])
  await page.screenshot({ path: test.info().outputPath('diagram-types.png'), fullPage: true })
})

test('Diagram types: a diagram that tries to load an image or an address makes no request: the sandbox stops it, and an HTML label now draws', async ({ page }) => {
  const logged: string[] = []
  page.on('console', m => { if (m.type() === 'error') logged.push(m.text()) })
  let all: Request[] = []
  // Any probe that reaches the browser's network layer lands here (and goes no further): it must stay empty.
  const reached: string[] = []
  await page.route('**/fetch-probe/**', route => { reached.push(route.request().url()); return route.abort() })
  await ask(page, 'Show me the diagrams that load images', 'light', p => { all = requests(p) })
  const cards = log(page).locator('[data-md-diagram]')
  // Round 1: as long as every other wait here (23 cards take longer than the default to all mount).
  await expect(cards).toHaveCount(FETCH_ATTACK_SAMPLES.length, { timeout: 30_000 })
  // S-02b: none is refused before Mermaid sees it any more. Each draws, or fails inside the frame (an image shape can't
  // load its picture); either way it settles, and a drawn one holds no image, link, HTML or address.
  for (const [i, source] of FETCH_ATTACK_SAMPLES.entries()) {
    const card = cards.nth(i)
    await expect.soft(card, `${source} settles`).toHaveAttribute('data-state', /^(ready|failed)$/, { timeout: 30_000 })
    await expect.soft(card.locator('image, a, foreignObject, script, feImage'), `${source} draws nothing that loads`).toHaveCount(0)
  }
  // An <img> in a flowchart label (FETCH_ATTACK_SAMPLES[2]) was refused before; now the label is drawn without the image.
  await expect(cards.nth(2)).toHaveAttribute('data-state', 'ready')
  await expect(cards.nth(2).locator('svg[role="img"]')).toContainText('Shop')
  await expect(log(page)).not.toHaveAttribute('aria-busy', 'true')
  // Every probe address a diagram asked for was stopped in the browser by the frame's sandbox; nothing else left either.
  const probes = all.filter(r => r.url().includes('/fetch-probe/'))
  expect(probes.length, 'the diagrams did ask for their probes').toBeGreaterThan(0)
  expect(probes.filter(r => !blockedInBrowser(r)).map(r => `${r.url()} ${r.failure()?.errorText ?? 'sent'}`), 'every probe was stopped in the browser').toEqual([])
  expect(reached, 'no probe reached the network').toEqual([])
  expect(stray(all), 'no request left the browser while the diagrams rendered').toEqual([])
  // Round 1 (positive control): the route above is armed. A probe the app's own page fetches (its CSP allows
  // same-origin) is the one request it records.
  const control = new URL('/fetch-probe/control', page.url()).href
  expect(await page.evaluate(async url => fetch(url).then(() => 'answered', () => 'failed'), control)).toBe('failed')
  expect(reached).toEqual([control])
  // One logged failure per card that didn't draw (an image shape whose picture the frame wouldn't load), none for the rest.
  const failed = await cards.evaluateAll(els => els.filter(el => el.getAttribute('data-state') === 'failed').length)
  expect(logged.filter(t => t.includes('could not draw diagram'))).toHaveLength(failed)
})

// Round 1 (GPT, High): CSP covers no navigation, so script that ever ran in the frame could navigate it with the figure's
// data in the address. The frame is made to do exactly that (the test's evaluate stands in for such script), to another
// site and to the app's own origin, and a route records any navigation that reaches the network. The app's own CSP
// (`default-src 'self'`, so `frame-src 'self'`) is what can stop the frame leaving; whatever the frame loads next, the
// app ends it on its second load and its port, the only way to answer a draw, closes with it.
for (const [where, target] of [['another site', `https://${NAV_PROBE_HOST}${NAV_PROBE_PATH}off?data=figure`], ["the app's own origin", `${NAV_PROBE_PATH}same?data=figure`]] as const) {
  test(`Diagram frame: script in the frame that navigates it to ${where} reaches no network, and the app ends the frame`, async ({ page }) => {
    const reached: string[] = []
    await page.context().route(url => url.hostname === NAV_PROBE_HOST || url.pathname.startsWith(NAV_PROBE_PATH), route => {
      reached.push(route.request().url())
      return route.abort()
    })
    await ask(page, 'Show me a chart of revenue by channel')
    const cards = log(page).locator('[data-md-diagram]')
    await expect(cards).toHaveCount(2)
    for (const i of [0, 1]) await expect(cards.nth(i)).toHaveAttribute('data-state', 'ready', { timeout: 30_000 })
    const frame = page.frames().find(f => f.url() !== '' && new URL(f.url()).pathname === DIAGRAM_FRAME_URL)
    expect(frame, 'the diagram frame is open').toBeDefined()
    // A navigation starts after the script that asks for it returns, so this evaluate answers first.
    await frame!.evaluate(url => { location.assign(url) }, target)
    // Blocked or not, the frame loads a second page (an error page at least), and the app ends it.
    await expect(page.locator('iframe[data-diagram-frame]')).toHaveCount(0, { timeout: 30_000 })
    expect(reached, `the navigation to ${where} reached the network`).toEqual([])
    // The figures already drawn stay.
    for (const i of [0, 1]) await expect(cards.nth(i)).toHaveAttribute('data-state', 'ready')
  })
}

/** A colour as the page computes it (rgb()), from any CSS colour: a token's value or an element's fill. */
const computed = (page: Page, colour: string) => page.evaluate(c => {
  const el = document.createElement('i')
  el.style.color = c
  document.body.append(el)
  const out = getComputedStyle(el).color
  el.remove()
  return out
}, colour)
const token = async (page: Page, name: string) =>
  computed(page, await page.evaluate(n => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name))
const fills = (figure: Locator, selector: string) => figure.locator(selector).evaluateAll(els => els.map(e => getComputedStyle(e).fill))

for (const theme of ['light', 'dark'] as const) {
  test(`Chart in chat (${theme}): the bar and line chart and the pie take the brand's chart colours`, async ({ page }) => {
    await ask(page, 'Show me a chart of revenue by channel', theme)
    const cards = log(page).locator('[data-md-diagram]')
    await expect(cards).toHaveCount(2)
    for (const i of [0, 1]) await expect(cards.nth(i)).toHaveAttribute('data-state', 'ready', { timeout: 30_000 })
    const chart = await Promise.all(['--chart-1', '--chart-2', '--chart-3', '--chart-4', '--chart-5'].map(n => token(page, n)))

    // The bars are the first series (--chart-1); the line the second (--chart-2).
    const xy = cards.nth(0).locator('svg[role="img"]')
    const bars = await fills(xy, '.bar-plot-0 rect')
    expect(bars.length).toBe(6)
    expect(new Set(bars)).toEqual(new Set([chart[0]]))
    const line = await xy.locator('.line-plot-1 path').first().evaluate(e => getComputedStyle(e).stroke)
    expect(line).toBe(chart[1])

    // Four slices, each its own chart colour (the first four).
    const pie = cards.nth(1).locator('svg[role="img"]')
    const slices = await fills(pie, 'path.pieCircle')
    expect(slices.length).toBe(4)
    expect(new Set(slices)).toEqual(new Set(chart.slice(0, 4)))
    // The slice named "Hero image (front) ads" drew (S-02: prose before a bracket is not CSS).
    await expect(pie).toContainText('Hero image (front) ads')

    await cards.nth(0).screenshot({ path: test.info().outputPath(`chart-xy-${theme}.png`) })
    await cards.nth(1).screenshot({ path: test.info().outputPath(`chart-pie-${theme}.png`) })
  })
}
