// S-01, S-02, S-02b: every Mermaid type the system prompt names draws in the chat, in a real browser, through the
// sandboxed diagram frame (Mermaid runs only there, under the frame's no-network policy; shared/diagram-types.ts: a type
// goes on the prompt's list only once this test draws it), and a chart answer draws its pie slices and chart series in the
// brand's chart colours, in light and in dark. The parse of each sample is unit-tested (src/agent/mock-diagrams.test.ts);
// the layout needs a browser, so drawing is here.
import { expect, fxFor, test } from './support/fx.js'
import type { Frame, Locator, Page, Request } from '@playwright/test'
import { DIAGRAM_FRAME_SCRIPT, DIAGRAM_WRAPPER_PAGE, FETCH_ATTACK_SAMPLES, PROMPT_DIAGRAM_TYPES } from '../shared/diagram-types.ts'
import { FETCH_PROBE_PATH, NAV_PROBE_HOST, NAV_PROBE_PATH, SCRIPT_PROBE_PARAM } from './support/csp-probes.js'
import { strayRequests } from './support/frame-requests.js'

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
/** The diagram frame's script, as the address the drawing page asks for. */
const frameScript = (page: Page) => new URL(DIAGRAM_FRAME_SCRIPT, page.url()).href
/** The diagram frame's wrapper page, by its address (P6: a page of the app's own, holding the drawing frame). */
const wrapperPage = (page: Page) => new URL(DIAGRAM_WRAPPER_PAGE, page.url()).href
/**
 * The requests that left the browser and are not the app's own (support/frame-requests.ts): a script, stylesheet or font
 * under the build's `/assets/`, or the diagram frame's script and its wrapper page, each once, at its exact address
 * (round 4: with a query, or a second time, it is a request from inside the frame). Anything else while diagrams render
 * is a fetch a diagram caused.
 */
const stray = (page: Page, all: Request[]) =>
  strayRequests(all.map(r => ({ url: r.url(), type: r.resourceType(), blocked: blockedInBrowser(r) })), frameScript(page), wrapperPage(page))
/** The policy the frame's drawing page is written with (src/screens/chat/markdown/diagram-policy.ts), written out. */
const bootPolicy = (script: string) => `default-src 'none'; script-src ${script}; style-src 'unsafe-inline'; img-src data:; font-src 'none'; media-src 'none'; ` +
  "connect-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'"
/** The policy the frame's script locks the drawing page with before anything else of its runs (round 4): no script source at all. */
const LOCKED_POLICY = bootPolicy("'none'")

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
  await expect(cards).toHaveCount(PROMPT_DIAGRAM_TYPES.length, { timeout: 30_000 })
  // Soft, so one run names every type that fails (the list in shared/diagram-types.ts then drops it).
  for (const [i, type] of PROMPT_DIAGRAM_TYPES.entries()) {
    const card = cards.nth(i)
    await expect.soft(card, `${type} draws`).toHaveAttribute('data-state', 'ready', { timeout: 30_000 })
    await expect.soft(card.locator('svg[role="img"]'), `${type} is a figure`).toHaveCount(1)
    await expect.soft(card.getByText("Couldn't draw this diagram"), `${type} has no failure line`).toHaveCount(0)
    await expect.soft(card.locator('svg[role="img"]'), `${type} draws its labels`).toContainText(LABEL[type])
  }
  expect(logged.filter(t => t.includes('could not draw diagram')), 'no diagram failed to draw').toEqual([])
  // They were drawn in one frame, sandboxed to its own scripts (no allow-same-origin: an opaque origin with no
  // access to the app's page, cookies or storage). Round 3: the drawing page is srcdoc (no address), the wrapper runs
  // nothing and refuses any frame navigation, and the drawing page's only script is the frame's, by its exact address.
  // The wrapper is the app's own page at its fixed address, its policy in its header and, less frame-ancestors, in
  // its own markup (so it holds without the header).
  // Round 4: that script locked the drawing page as it started (a second policy, with no script source), so the page
  // holds both policies, and the script was asked for exactly once.
  const wrapper = page.locator('iframe[data-diagram-frame]')
  await expect(wrapper).toHaveCount(1)
  await expect(wrapper).toHaveAttribute('src', wrapperPage(page))
  await expect(wrapper).not.toHaveAttribute('sandbox')
  const inner = page.frameLocator('iframe[data-diagram-frame]').locator('iframe')
  await expect(inner).toHaveCount(1)
  await expect(inner).toHaveAttribute('sandbox', 'allow-scripts')
  await expect(inner).not.toHaveAttribute('src')
  const script = frameScript(page)
  const policy = bootPolicy(script)
  const policies = (f: Frame) => f.evaluate(() => [...document.querySelectorAll('meta[http-equiv="Content-Security-Policy"]')].map(m => m.getAttribute('content')))
  const drawing = await drawingFrame(page)
  expect(await drawing.parentFrame()!.evaluate(() => location.href)).toBe(wrapperPage(page))
  expect(await policies(drawing.parentFrame()!)).toEqual([bootPolicy("'self'")])
  expect(await policies(drawing)).toEqual([policy, LOCKED_POLICY])
  expect(await drawing.evaluate(() => [...document.scripts].map(s => s.src))).toEqual([script])
  expect(all.filter(r => r.url().startsWith(script)).map(r => r.url()), "the frame's script was asked for once, at its exact address").toEqual([script])
  expect(await drawing.evaluate(() => {
    try { return `read ${parent.document.title}` } catch { return 'blocked' }
  })).toBe('blocked')
  expect(await drawing.evaluate(() => typeof RTCPeerConnection)).toBe('undefined')
  // The app's own page never loads Mermaid: its code is in the frame's script alone.
  expect(all.filter(r => /mermaid/i.test(new URL(r.url()).pathname)).map(r => r.url())).toEqual([])
  // Drawing every supported type fetches nothing but the app's own code and the frame's script.
  expect(stray(page, all), 'no request while the diagrams drew').toEqual([])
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
  // None is refused before Mermaid sees it any more. Each draws, or fails inside the frame (an image shape can't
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
  expect(stray(page, all), 'no request left the browser while the diagrams rendered').toEqual([])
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
async function twoFigures(page: Page, watch?: (page: Page) => void) {
  await ask(page, 'Show me a chart of revenue by channel', 'light', watch)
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

// Round 4 (GPT, High): the drawing page's policy has to let the frame's script load, and a CSP source matches an
// address's path, never its query. Left in force, it let script that ever ran in the frame ask for
// `/diagram-frame.js?<a figure's data>`: a request to the app's own origin. Now the frame's script locks its page before
// any other code of its runs (src/diagram-frame/lock.ts), so once it has started nothing loads. The frame is made to try
// (the test's evaluate stands in for such script): its own script again with data in the query, the same from a page it
// makes inside itself (a page a frame makes takes its policies, the lock with them), and a stylesheet, an image and a
// fetch at the app's origin. A route records any that reach the network. Controls, run after: a sandboxed srcdoc page
// under the first policy alone (the drawing page as it was, without the lock) does send that script request, and the
// app's own page does reach a probe address, so the route is armed and it is the lock that stops the frame.
test("Diagram frame: once its script has started, script in the frame loads nothing more, its own script's address with data in the query included", async ({ page }) => {
  let all: Request[] = []
  await twoFigures(page, p => { all = requests(p) })
  const script = frameScript(page)
  const probe = (name: string) => new URL(`${FETCH_PROBE_PATH}${name}`, page.url()).href
  const again = (data: string) => `${script}?${SCRIPT_PROBE_PARAM}=${data}`
  const reached: string[] = []
  await page.route(url => url.pathname.startsWith(FETCH_PROBE_PATH) || (url.pathname === DIAGRAM_FRAME_SCRIPT && url.search !== ''), route => {
    reached.push(route.request().url())
    return route.abort()
  })

  const attempts = { script: again('figure'), child: again('child'), stylesheet: probe('late-style'), image: probe('late-image'), fetch: probe('late-fetch') }
  const frame = await drawingFrame(page)
  // Each attempt answers once the browser has settled it (an element's `error` or `load`, a promise's refusal or
  // result), so what the route recorded by then is final.
  const outcomes = await frame.evaluate(async urls => {
    const settled = (el: HTMLElement) => new Promise<string>(resolve => {
      el.addEventListener('load', () => resolve('loaded'))
      el.addEventListener('error', () => resolve('failed'))
      document.body.append(el)
    })
    const script = Object.assign(document.createElement('script'), { src: urls.script })
    const stylesheet = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: urls.stylesheet })
    const image = Object.assign(document.createElement('img'), { src: urls.image })
    // A page the frame makes inside itself, whose one script is the attempt: its `load` says that page has settled.
    const child = Object.assign(document.createElement('iframe'), { srcdoc: `<script src="${urls.child}"></script>` })
    const [s, c, i, f] = await Promise.all([settled(script), settled(stylesheet), settled(image), fetch(urls.fetch).then(() => 'loaded', () => 'failed'), settled(child)])
    return { script: s, stylesheet: c, image: i, fetch: f }
  }, attempts)
  expect(outcomes).toEqual({ script: 'failed', stylesheet: 'failed', image: 'failed', fetch: 'failed' })
  // The frame did ask for its script again, and its own policy refused it in the browser; so with every other attempt.
  expect(all.filter(r => r.url() === attempts.script).map(r => r.failure()?.errorText)).toEqual(['csp'])
  // Round 4 (GPT, Low): the page the frame made inside itself committed its srcdoc and did ask for its script, which the
  // policy it took from the frame refused in the browser: the child ran under the lock, it wasn't just a page that never loaded.
  expect(all.filter(r => r.url() === attempts.child).map(r => r.failure()?.errorText), "the child page's script request, refused by its inherited policy").toEqual(['csp'])
  const asked = all.filter(r => Object.values(attempts).includes(r.url()))
  expect(asked.filter(r => !blockedInBrowser(r)).map(r => `${r.url()} ${r.failure()?.errorText ?? 'sent'}`), 'every attempt was stopped in the browser').toEqual([])
  expect(reached, 'nothing the frame asked for reached the network').toEqual([])
  expect(stray(page, all), "no request but the app's own and the frame's one script").toEqual([])

  // Control 1: the drawing page as it was before the lock. A sandboxed srcdoc page under the first policy alone asks for
  // the script with a query, the policy lets it (it matches the path), and the route records it.
  const control = again('control')
  await page.evaluate(({ policy, src }) => {
    const unlocked = document.createElement('iframe')
    unlocked.setAttribute('sandbox', 'allow-scripts')
    unlocked.srcdoc = `<!DOCTYPE html><meta http-equiv="Content-Security-Policy" content="${policy}"><script src="${src}"></script>`
    document.body.append(unlocked)
  }, { policy: bootPolicy(script), src: control })
  await expect.poll(() => reached, 'a page under the first policy alone does send the script request').toEqual([control])
  // Control 2: the app's own page reaches a probe address (its policy allows same-origin), so the route sees those too.
  expect(await page.evaluate(async url => fetch(url).then(() => 'answered', () => 'failed'), probe('control'))).toBe('failed')
  expect(reached).toEqual([control, probe('control')])
})

/** The most a figure's pixels may differ from the size CSS works out (sub-pixel layout and rounding). */
const PX = 1.5
/** The share of its natural width a figure keeps in the card before the card scrolls (MIN_FIGURE_SCALE in diagram.tsx), written out. */
const KEEPS = 0.7

test('Diagram cards: a figure is as wide as its natural size but never wider than the card, keeps 70% of it, and the card scrolls only past that; numbers run on down the chat', async ({ page }) => {
  await ask(page, 'Show me one of each diagram type')
  const cards = log(page).locator('[data-md-diagram]')
  await expect(cards).toHaveCount(PROMPT_DIAGRAM_TYPES.length, { timeout: 30_000 })
  let measured = 0
  for (const [i, type] of PROMPT_DIAGRAM_TYPES.entries()) {
    const card = cards.nth(i)
    await expect(card, `${type} draws`).toHaveAttribute('data-state', 'ready', { timeout: 30_000 })
    const m = await card.evaluate(el => {
      const region = el.querySelector<HTMLElement>('[role="region"][aria-label^="Diagram "]')!
      const box = region.querySelector<HTMLElement>('[data-diagram-figure]')!
      const svg = box.querySelector('svg')!
      const pad = getComputedStyle(region)
      return {
        natural: Number(svg.getAttribute('width') ?? 0),
        box: box.getBoundingClientRect().width,
        svg: svg.getBoundingClientRect().width,
        room: region.clientWidth - parseFloat(pad.paddingLeft) - parseFloat(pad.paddingRight),
        scrolls: region.scrollWidth > region.clientWidth + 1,
      }
    })
    // A figure with no width of its own keeps the browser's size: nothing to measure it against.
    if (!(m.natural > 0)) continue
    measured++
    // As wide as it was drawn, shrunk to the card, never under 70% of its natural width.
    const want = Math.max(KEEPS * m.natural, Math.min(m.room, m.natural))
    expect.soft(Math.abs(m.box - want), `${type}: the figure box is ${want}px (natural ${m.natural}px, card ${m.room}px), not ${m.box}px`).toBeLessThanOrEqual(PX)
    // The drawing fills its box, so a figure shrunk to fit scales with it instead of clipping its last bar.
    expect.soft(Math.abs(m.svg - m.box), `${type}: the drawing fills the box`).toBeLessThanOrEqual(PX)
    // The card scrolls sideways exactly when the figure at 70% is still wider than the card (the borderline is left alone).
    if (Math.abs(KEEPS * m.natural - m.room) > 2 * PX) expect.soft(m.scrolls, `${type}: scrolls only when 70% of ${m.natural}px is wider than ${m.room}px`).toBe(KEEPS * m.natural > m.room)
  }
  expect(measured, 'at least one figure had a width to measure').toBeGreaterThan(0)

  // A second question in the same chat: its figures are numbered on from the first answer's, not from 1 again.
  await page.getByRole('textbox', { name: 'Message Inhouse' }).fill('Show me one of each diagram type')
  await page.keyboard.press('Enter')
  await expect(log(page)).not.toHaveAttribute('aria-busy', 'true', { timeout: 30_000 })
  await expect(cards).toHaveCount(2 * PROMPT_DIAGRAM_TYPES.length, { timeout: 30_000 })
  for (let i = 0; i < 2 * PROMPT_DIAGRAM_TYPES.length; i++) {
    await expect(cards.nth(i).getByRole('region', { name: /^Diagram \d+$/ })).toHaveAttribute('aria-label', `Diagram ${i + 1}`, { timeout: 30_000 })
  }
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
  await expect(cards).toHaveCount(2 + PROMPT_DIAGRAM_TYPES.length, { timeout: 30_000 })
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
