// S-01, S-02: every Mermaid type the system prompt names draws in the chat, in a real browser with the real Mermaid chunk
// under the app's CSP (shared/diagram-types.ts: a type goes on the prompt's list only once this test draws it), and a
// chart answer draws its pie slices and chart series in the brand's chart colours, in light and in dark. The parse of each
// sample is unit-tested (src/agent/mock-diagrams.test.ts); the layout needs a browser, so drawing is here.
import { expect, fxFor, test } from './support/fx.js'
import type { Locator, Page, Request } from '@playwright/test'
import { FETCH_ATTACK_SAMPLES, PROMPT_DIAGRAM_TYPES } from '../shared/diagram-types.ts'

const log = (page: Page) => page.getByRole('log', { name: 'Conversation' })

/**
 * Every request the page makes from now on that is not the app's own code: a script, stylesheet or font under the
 * build's `/assets/` (Mermaid's chunks load with the first diagram). Anything else while diagrams render is a fetch a
 * diagram caused (an image shape, an image in a label, an address in a style), with the session's cookies.
 */
function strayRequests(page: Page): string[] {
  const stray: string[] = []
  page.on('request', (r: Request) => {
    const own = new URL(r.url()).pathname.startsWith('/assets/') && ['script', 'stylesheet', 'font'].includes(r.resourceType())
    if (!own) stray.push(`${r.resourceType()} ${r.url()}`)
  })
  return stray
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

test('Diagram types: one of each type the prompt names draws as a figure, none falls back to its source', async ({ page }) => {
  const logged: string[] = []
  page.on('console', m => { if (m.type() === 'error') logged.push(m.text()) })
  let stray: string[] = []
  await ask(page, 'Show me one of each diagram type', 'light', p => { stray = strayRequests(p) })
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
  // Drawing every supported type fetches nothing but Mermaid's own code.
  expect(stray, 'no request while the diagrams drew').toEqual([])
  await page.screenshot({ path: test.info().outputPath('diagram-types.png'), fullPage: true })
})

test('Diagram types: a diagram that would load an image is not drawn, shows its source, and the page fetches nothing', async ({ page }) => {
  const logged: string[] = []
  page.on('console', m => { if (m.type() === 'error') logged.push(m.text()) })
  let stray: string[] = []
  await ask(page, 'Show me the diagrams that load images', 'light', p => { stray = strayRequests(p) })
  const cards = log(page).locator('[data-md-diagram]')
  await expect(cards).toHaveCount(FETCH_ATTACK_SAMPLES.length)
  for (const [i, source] of FETCH_ATTACK_SAMPLES.entries()) {
    const card = cards.nth(i)
    await expect.soft(card, `${source} is refused`).toHaveAttribute('data-state', 'failed', { timeout: 30_000 })
    await expect.soft(card.locator('svg'), `${source} has no figure`).toHaveCount(0)
    await expect.soft(card.locator('[data-md-code]'), `${source} shows its source`).toContainText(source.split('\n')[0]!)
  }
  // One logged failure per card. Each is the check's refusal, not a parse error: every sample parses (mock-diagrams.test.ts).
  expect(logged.filter(t => t.includes('could not draw diagram'))).toHaveLength(FETCH_ATTACK_SAMPLES.length)
  expect(stray, 'no request while the diagrams rendered').toEqual([])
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
