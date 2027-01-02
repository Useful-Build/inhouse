// A skill's page on the product (test build): steady from first paint (U-07) and showing only the skill's own words (U-08). Ways
// it could fail, written first:
//  1. opening a skill shows its instructions, takes them away and shows them again (a list read landing mid-way drops them),
//     or reads route 84 twice, or re-reads the list on the way in;
//  2. the page lays out twice: the side rail moves sideways when the instructions arrive, or the instructions' card isn't there
//     until they do;
//  3. a word on the page isn't the skill's: the description written for the agent, a made-up summary, a second "Made by";
import type { Page } from '@playwright/test'
import { expect, test } from '../support/test-build/index.js'
import { open, signInAs } from '../support/clients/real.js'
import { settleAnimations } from '../support/settle-animations.js'

/** The line written for people (WORDS in server/skills/list.ts). */
const PDF_LINE = 'Makes letters, forms, invoices and price lists. Reads attached PDFs.'
const ARTICLE = 'article[aria-labelledby="skill-instructions"]'
const RAIL = 'aside[aria-label="About this skill"]'
const EXAMPLES = ['Make a printable price list of our products as a PDF.', 'Make a PDF invoice for a wholesale order.', 'Write a letter to a supplier as a PDF.']

/** Watches the document from its first byte: how often the instructions' article is removed, where the side rail's left edge has been, and each `[data-page-loading]` that appears after `reset`. */
const WATCH = () => {
  const w = { removed: 0, rails: new Set<number>(), loading: 0, reset() { w.rails.clear(); w.removed = 0; w.loading = 0 } }
  ;(window as unknown as { skillWatch: typeof w }).skillWatch = w
  const isArticle = (n: Node) => n instanceof Element && (n.matches('article[aria-labelledby="skill-instructions"]') || n.querySelector('article[aria-labelledby="skill-instructions"]') !== null)
  new MutationObserver(records => {
    for (const r of records) {
      r.removedNodes.forEach(n => { if (isArticle(n)) w.removed++ })
      r.addedNodes.forEach(n => { if (n instanceof Element && (n.matches('[data-page-loading]') || n.querySelector('[data-page-loading]'))) w.loading++ })
    }
  }).observe(document, { childList: true, subtree: true })
  const frame = () => {
    const rail = document.querySelector('aside[aria-label="About this skill"]')
    if (rail) w.rails.add(Math.round(rail.getBoundingClientRect().left))
    requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)
}
type Watched = { removed: number; rails: Set<number>; loading: number; reset(): void }
const watched = (page: Page) => page.evaluate(() => {
  const w = (window as unknown as { skillWatch: Watched }).skillWatch
  return { removed: w.removed, rails: [...w.rails], loading: w.loading }
})

/** Every piece of text in the page's main column outside the instructions, one string per text node (icons and the placeholder left out). */
const ownWords = (page: Page) => page.getByRole('main').evaluate((main, article) => {
  const copy = main.cloneNode(true) as HTMLElement
  copy.querySelectorAll(`${article}, .ms, [aria-hidden="true"], [role="status"]`).forEach(e => e.remove())
  const words: string[] = []
  const walk = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT)
  for (let n = walk.nextNode(); n; n = walk.nextNode()) { const t = (n.textContent ?? '').replace(/\s+/g, ' ').trim(); if (t) words.push(t) }
  return words
}, ARTICLE)

/** The list with these skills as a person's own: only theirs show their instructions. */
const asTeamSkills = (page: Page, names: string[], references?: unknown[]) => page.route(url => url.pathname === '/api/skills', async route => {
  const res = await route.fetch()
  const list = await res.json() as { n: string; mine?: boolean; references?: unknown[] }[]
  for (const s of list) if (names.includes(s.n)) Object.assign(s, { mine: true }, references ? { references } : {})
  await route.fulfill({ status: res.status(), contentType: 'application/json', body: JSON.stringify(list) })
})

test("Opening a skill: the instructions appear once and stay, the page reads route 84 once and not the list, and the side rail never moves", async ({ page, context }) => {
  await signInAs(context, 'admin')
  await page.addInitScript(WATCH)
  await asTeamSkills(page, ['pdf', 'word'])
  const reads = { list: 0, page: 0 }
  page.on('request', r => {
    const path = new URL(r.url()).pathname
    if (path === '/api/skills') reads.list++
    if (path === '/api/skills/pdf') reads.page++
  })
  await open(page, 'admin', '#/skills')
  const row = page.getByRole('main').getByRole('button', { name: 'PDF reports', exact: true })
  await expect(row).toBeVisible()
  await settleAnimations(page)
  await page.screenshot({ path: test.info().outputPath('skills-built-in.png') })
  const listReadsBefore = reads.list
  await page.evaluate(() => (window as unknown as { skillWatch: Watched }).skillWatch.reset())

  await row.click()
  await expect(page.getByRole('heading', { level: 1, name: 'PDF reports', exact: true })).toBeVisible()
  // The layout is whole from the first paint: the instructions' card and the rail.
  await expect(page.getByRole('heading', { name: 'Instructions' })).toBeVisible()
  await expect(page.locator(RAIL)).toBeVisible()
  await expect(page.locator(ARTICLE)).toContainText('reportlab')
  await expect.poll(() => reads.page).toBe(1)
  // Nothing reads the list on the way in, so no answer of it can land on the instructions.
  expect(reads.list).toBe(listReadsBefore)
  const seen = await watched(page)
  expect(seen.removed, 'the instructions were removed and put back').toBe(0)
  expect(seen.rails, 'the side rail moved sideways').toHaveLength(1)

  // A second skill (the page's own code is loaded now, so it shows no page skeleton on the way).
  await page.getByRole('main').getByRole('button', { name: 'Skills', exact: true }).click()
  await expect(row).toBeVisible()
  await page.evaluate(() => (window as unknown as { skillWatch: Watched }).skillWatch.reset())
  await page.getByRole('main').getByRole('button', { name: 'Word documents', exact: true }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Word documents', exact: true })).toBeVisible()
  await expect(page.locator(ARTICLE)).toContainText('python-docx')
  const second = await watched(page)
  expect(second.removed).toBe(0)
  expect(second.rails).toHaveLength(1)
  expect(second.loading, 'the page skeleton showed on the way in').toBe(0)
})

test("A skill's page says only the skill's own words and the page's fixed labels", async ({ page, context }) => {
  await signInAs(context, 'admin')
  await open(page, 'admin', '#/skills/pdf')
  await expect(page.getByRole('button', { name: EXAMPLES[0] })).toBeVisible()
  await expect(page.locator(ARTICLE)).toHaveCount(0)
  await settleAnimations(page)
  await page.screenshot({ path: test.info().outputPath('skill-page-built-in.png') })
  const words = await ownWords(page)
  const allowed: (string | RegExp)[] = [
    'Skills', 'PDF reports', PDF_LINE, 'Use', 'Try asking', ...EXAMPLES,
    'About', 'Made by', 'Inhouse', 'Who can change it', 'Changed', /^[A-Z][a-z]{2} \d{1,2}(, \d{4})?$|^Today$/,
  ]
  const stray = words.filter(w => !allowed.some(a => (typeof a === 'string' ? a === w : a.test(w))))
  expect(stray, 'text on the page that is not the skill\'s own words or a fixed label').toEqual([])
  // The line written for people, never the one the agent reads.
  expect(words).toContain(PDF_LINE)
  // "Made by" is said once: in the side rail, not again under the title.
  expect(words.filter(w => /made by|by inhouse/i.test(w))).toEqual(['Made by'])
})

test("a skill's references wait for its instructions, and an opened reference stays in view", async ({ page, context }) => {
  await signInAs(context, 'admin')
  const refs = [{ path: 'references/seasonal-demand.md', title: 'Seasonal demand', body: '# Seasonal demand\n\nSales climb from March.' }]
  const long = '# PDF files\n\n' + Array.from({ length: 80 }, (_, i) => `## Part ${i + 1}\n\nA long paragraph of instructions so the card grows well past the loading placeholder and the viewport.`).join('\n\n')
  await asTeamSkills(page, ['pdf'], refs)
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  await page.route(url => url.pathname === '/api/skills/pdf', async route => {
    await held
    const res = await route.fetch()
    const read = await res.json() as Record<string, unknown>
    await route.fulfill({ status: res.status(), contentType: 'application/json', body: JSON.stringify({ ...read, body: long, references: refs }) })
  })
  await open(page, 'admin', '#/skills/pdf')
  await expect(page.getByRole('heading', { level: 1, name: 'PDF reports', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Pages', exact: true })).toHaveCount(0)
  const ref = page.getByRole('button', { name: 'Seasonal demand', exact: true })
  await expect(ref).toHaveCount(0)
  release()
  await expect(page.getByRole('heading', { name: 'Pages', exact: true })).toBeVisible()
  await ref.click()
  const reference = page.getByRole('article', { name: 'Seasonal demand' })
  await expect(reference).toContainText('Sales climb from March.')
  await expect(reference).toBeInViewport()
})
