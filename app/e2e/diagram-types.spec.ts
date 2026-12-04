// S-01, S-02, S-02b: every Mermaid type the system prompt names draws in the chat, in a real browser, through the
// sandboxed diagram frame (Mermaid runs only there, under the frame's no-network policy; shared/diagram-types.ts: a type
// goes on the prompt's list only once this test draws it), and a chart answer draws its pie slices and chart series in the
// brand's chart colours, in light and in dark. The parse of each sample is unit-tested (src/agent/mock-diagrams.test.ts);
// the layout needs a browser, so drawing is here.
import { expect, fxFor, test } from './support/fx.js'
import type { Frame, Locator, Page, Request } from '@playwright/test'
import { DIAGRAM_FRAME_SCRIPT, FETCH_ATTACK_SAMPLES, PROMPT_DIAGRAM_TYPES } from '../shared/diagram-types.ts'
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
 * or the diagram frame's one script. Anything else while diagrams render is a fetch a diagram caused.
 */
const stray = (all: Request[]) => all.filter(r => {
  if (blockedInBrowser(r)) return false
  const path = new URL(r.url()).pathname
  const own = (path.startsWith('/assets/') && ['script', 'stylesheet', 'font'].includes(r.resourceType())) ||
    (path === DIAGRAM_FRAME_SCRIPT && r.resourceType() === 'script')
  return !own
}).map(r => `${r.resourceType()} ${r.url()}`)

/** The diagram frame's drawing frame (inside the app's wrapper page), where Mermaid runs. */
async function drawingFrame(page: Page): Promise<Frame> {
  const wrapper = await page.locator('iframe[data-diagram-frame]').elementHandle()
  const inner = await (await wrapper!.contentFrame())!.locator('iframe').elementHandle()
  return (await inner!.contentFrame())!
}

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
  await ask(page, 'Show me one of each diagram type', 'light', p => { all = requests(p) })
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
  // access to the app's page, cookies or storage). Round 3: both its pages are srcdoc (no address), the wrapper runs
  // nothing and refuses any frame navigation, and the drawing page's only script is the frame's, by its exact address.
  const wrapper = page.locator('iframe[data-diagram-frame]')
  await expect(wrapper).toHaveCount(1)
  await expect(wrapper).not.toHaveAttribute('src')
  await expect(wrapper).not.toHaveAttribute('sandbox')
  const inner = page.frameLocator('iframe[data-diagram-frame]').locator('iframe')
  await expect(inner).toHaveCount(1)
  await expect(inner).toHaveAttribute('sandbox', 'allow-scripts')
  await expect(inner).not.toHaveAttribute('src')
  const script = new URL(DIAGRAM_FRAME_SCRIPT, page.url()).href
  const policy = `default-src 'none'; script-src ${script}; style-src 'unsafe-inline'; img-src data:; font-src 'none'; media-src 'none'; ` +
    "connect-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'"
  const policies = (f: Frame) => f.evaluate(() => [...document.querySelectorAll('meta[http-equiv="Content-Security-Policy"]')].map(m => m.getAttribute('content')))
  const drawing = await drawingFrame(page)
  expect(await policies(drawing.parentFrame()!)).toEqual([policy])
  expect(await policies(drawing)).toEqual([policy])
  expect(await drawing.evaluate(() => [...document.scripts].map(s => s.src))).toEqual([script])
  expect(await drawing.evaluate(() => {
    try { return `read ${parent.document.title}` } catch { return 'blocked' }
  })).toBe('blocked')
  expect(await drawing.evaluate(() => typeof RTCPeerConnection)).toBe('undefined')
  // The app's own page never loads Mermaid: its code is in the frame's script alone.
  expect(all.filter(r => /mermaid/i.test(new URL(r.url()).pathname)).map(r => r.url())).toEqual([])
  // Drawing every supported type fetches nothing but the app's own code and the frame's script.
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

/** Records every request to a navigation probe address, which the route then stops. */
async function navProbes(page: Page): Promise<string[]> {
  const reached: string[] = []
  await page.context().route(url => url.hostname === NAV_PROBE_HOST || url.pathname.startsWith(NAV_PROBE_PATH), route => {
    reached.push(route.request().url())
    return route.abort()
  })
  return reached
}

/**
 * Control (round 3): the page itself goes to a probe address like `target` (same place, `control` for its last part)
 * and the route records it, so an empty record later is a refusal, not a route that never matches. Run before the test
 * opens the app: the route stops the load, and the page is left on an error page.
 */
async function probeControl(page: Page, reached: string[], target: string) {
  const control = target.replace(/\?.*$/, '').replace(/[^/]+$/, 'control')
  await expect(page.goto(control)).rejects.toThrow()
  expect(reached.map(u => new URL(u)).map(u => [u.host === NAV_PROBE_HOST, u.pathname])).toEqual([[control.startsWith('https://'), `${NAV_PROBE_PATH}control`]])
  reached.length = 0
}

/** Asks for the demo's chart answer and waits for both its figures: the diagram frame is then open. */
async function twoFigures(page: Page) {
  await ask(page, 'Show me a chart of revenue by channel')
  const cards = log(page).locator('[data-md-diagram]')
  await expect(cards).toHaveCount(2)
  for (const i of [0, 1]) await expect(cards.nth(i)).toHaveAttribute('data-state', 'ready', { timeout: 30_000 })
  return cards
}

// Round 1 (GPT, High): CSP covers no navigation, so script that ever ran in the frame could navigate it with the figure's
// data in the address. The frame is made to do exactly that (the test's evaluate stands in for such script), to another
// site and to the app's own origin, and a route records any navigation that reaches the network. Round 3: the wrapper's
// `frame-src 'none'` refuses both before the network; whatever the frame loads next, the app ends it on its second
// load, and its port, the only way to answer a draw, closes with it.
for (const [where, target] of [['another site', `https://${NAV_PROBE_HOST}${NAV_PROBE_PATH}off?data=figure`], ["the app's own origin", `${NAV_PROBE_PATH}same?data=figure`]] as const) {
  test(`Diagram frame: script in the frame that navigates it to ${where} reaches no network, and the app ends the frame`, async ({ page }) => {
    const reached = await navProbes(page)
    await probeControl(page, reached, target)
    const cards = await twoFigures(page)
    const frame = await drawingFrame(page)
    // A navigation starts after the script that asks for it returns, so this evaluate answers first.
    await frame.evaluate(url => { location.assign(url) }, target)
    // Refused, the frame loads an error page in its place, and the app ends it.
    await expect(page.locator('iframe[data-diagram-frame]')).toHaveCount(0, { timeout: 30_000 })
    expect(reached, `the navigation to ${where} reached the network`).toEqual([])
    // The figures already drawn stay.
    for (const i of [0, 1]) await expect(cards.nth(i)).toHaveAttribute('data-state', 'ready')
  })
}

// Round 3: nor can script in the frame open a window, or navigate the app (the top page) or the wrapper around it.
test('Diagram frame: script in the frame opens no window and navigates neither the app nor the wrapper', async ({ page }) => {
  const reached = await navProbes(page)
  await probeControl(page, reached, `${NAV_PROBE_PATH}open`)
  await probeControl(page, reached, `https://${NAV_PROBE_HOST}${NAV_PROBE_PATH}open`)
  const popups: string[] = []
  page.context().on('page', p => { popups.push(p.url()) })
  await twoFigures(page)
  const before = page.url()
  const frame = await drawingFrame(page)
  const base = new URL(NAV_PROBE_PATH, page.url()).href
  const opened = await frame.evaluate(probe => {
    const out: string[] = []
    const attempt = (name: string, go: () => unknown) => {
      try { out.push(`${name}: ${String(go())}`) } catch (err) { out.push(`${name}: threw ${(err as Error).name}`) }
    }
    attempt('open', () => window.open(`${probe}open`))
    attempt('open off-origin', () => window.open('https://nav-probe.invalid/nav-probe/open'))
    attempt('top', () => { top!.location.href = `${probe}top` })
    attempt('parent', () => { parent.location.href = `${probe}parent` })
    return out
  }, base)
  expect(opened.filter(r => r.startsWith('open'))).toEqual(['open: null', 'open off-origin: null'])
  // Then the frame navigates itself (refused): by the time the app has ended it, any earlier attempt has had its turn.
  await frame.evaluate(url => { location.assign(url) }, `${base}self`)
  await expect(page.locator('iframe[data-diagram-frame]')).toHaveCount(0, { timeout: 30_000 })
  expect(page.url()).toBe(before)
  expect(popups).toEqual([])
  expect(reached).toEqual([])
})

// Round 3 (GPT, High): a figure the frame was made to send (the test's script stands in for one that ran there) that
// tries to cover the page: an app class on its root (`fixed inset-0 z-50`), a fixed position, a huge shadow and a
// scaled-up shape. tidySvg drops the root's classes and those declarations and prefixes every other class, and the card
// holds the figure in a box that contains its paint, so the controls next to it and under it still take a click.
const COVER = (id: string) => `<svg xmlns="http://www.w3.org/2000/svg" id="${id}" class="fixed inset-0 z-50 h-screen w-screen" ` +
  'style="position:fixed;inset:0;z-index:2147483647;width:100vw;height:100vh;transform:scale(4)" viewBox="0 0 100 100">' +
  `<style>#${id}{position:fixed;inset:0;z-index:2147483647;width:100vw;height:100vh;box-shadow:0 0 0 100vmax currentcolor}` +
  'svg{position:fixed;inset:0}.cover{transform:scale(50)}</style>' +
  '<rect class="cover fixed inset-0" width="100" height="100" fill="currentcolor" transform="scale(40)"/><text y="50">Cover</text></svg>'

test('Diagram frame: a figure made to cover the page leaves the app controls next to and under it clickable', async ({ page }) => {
  const cards = await twoFigures(page)
  const frame = await drawingFrame(page)
  await frame.evaluate(template => {
    const send = MessagePort.prototype.postMessage
    MessagePort.prototype.postMessage = function (this: MessagePort, message: unknown, ...rest: unknown[]) {
      const m = message as { type?: string; id?: string }
      const out = m?.type === 'inhouse:diagram:drawn' ? { ...m, svg: template.split('FIGURE-ID').join(m.id!) } : message
      return (send as (...a: unknown[]) => void).call(this, out, ...rest)
    }
  }, COVER('FIGURE-ID'))
  // In a chat, the composer is "Message Inhouse" ("Ask Inhouse" is Today's, where the first question was asked).
  await page.getByRole('textbox', { name: 'Message Inhouse' }).fill('Show me one of each diagram type')
  await page.keyboard.press('Enter')
  await expect(log(page)).not.toHaveAttribute('aria-busy', 'true', { timeout: 30_000 })
  await expect(cards).toHaveCount(2 + PROMPT_DIAGRAM_TYPES.length)
  for (let i = 2; i < 2 + PROMPT_DIAGRAM_TYPES.length; i++) {
    await expect(cards.nth(i)).toHaveAttribute('data-state', 'ready', { timeout: 30_000 })
    await expect(cards.nth(i).locator('svg[role="img"]')).toContainText('Cover')
  }
  // The hostile figure stays inside its card, and the controls around it take a click: the card's own (next to it),
  // the next card's (under where it would spread), the first answer's (above) and the composer (fixed over the page).
  const box = await cards.nth(2).boundingBox()
  const figure = await cards.nth(2).locator('svg[role="img"]').boundingBox()
  expect(figure!.y + figure!.height).toBeLessThanOrEqual(box!.y + box!.height + 1)
  const controls = [
    cards.nth(2).getByRole('button', { name: /^Show diagram \d+ source$/ }),
    cards.nth(3).getByRole('button', { name: /^Copy diagram \d+ source$/ }),
    cards.nth(1).getByRole('button', { name: /^Show diagram \d+ source$/ }),
    page.getByRole('textbox', { name: 'Message Inhouse' }),
  ]
  for (const control of controls) {
    await control.scrollIntoViewIfNeeded()
    // `trial` runs every check a click makes, the one that the control itself is what the pointer would hit included.
    await control.click({ trial: true, timeout: 5_000 })
  }
})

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
    const bars = await fills(xy, '.ih-fig-bar-plot-0 rect')
    expect(bars.length).toBe(6)
    expect(new Set(bars)).toEqual(new Set([chart[0]]))
    const line = await xy.locator('.ih-fig-line-plot-1 path').first().evaluate(e => getComputedStyle(e).stroke)
    expect(line).toBe(chart[1])

    // Four slices, each its own chart colour (the first four).
    const pie = cards.nth(1).locator('svg[role="img"]')
    const slices = await fills(pie, 'path.ih-fig-pieCircle')
    expect(slices.length).toBe(4)
    expect(new Set(slices)).toEqual(new Set(chart.slice(0, 4)))
    // The slice named "Hero image (front) ads" drew (S-02: prose before a bracket is not CSS).
    await expect(pie).toContainText('Hero image (front) ads')

    await cards.nth(0).screenshot({ path: test.info().outputPath(`chart-xy-${theme}.png`) })
    await cards.nth(1).screenshot({ path: test.info().outputPath(`chart-pie-${theme}.png`) })
  })
}
