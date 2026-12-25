// Stage 2 S-26 in the demo: the agent gives its web sources. A page it opened on a listed site is a link; a search result
// on a site the brand doesn't list shows its address as text after its title, never as a link (the product's renderer
// rule, policy.ts and plugins.ts `rehypeBlockedLinkAddress`). The answer-side "[link removed]" check runs on the server
// (server/egress/answer-links.ts) and has no demo half: the demo's sample answers carry no private data. Ways it can fail:
//  1. the search source's address is dropped (only its title shows), or it becomes a link;
//  2. the listed site's link stops being clickable;
//  3. with Read web pages off, the search sources are missing or linked.
import { expect, test } from './support/fx.js'
import type { Page } from '@playwright/test'

const ASK = 'Search the web for competitor prices on bottles'
const TRAILGEAR = 'https://trailgear.example.test/bottles/insulated-750'
const PEAK = 'https://peaksupply.example.test/insulated'

const log = (page: Page) => page.getByRole('log', { name: 'Conversation' })

async function ask(page: Page): Promise<void> {
  await page.goto('/?demo#/chats/new')
  await page.getByRole('textbox', { name: 'Message Inhouse' }).fill(ASK)
  await page.keyboard.press('Enter')
}

test('a search source on an unlisted site shows its address as text beside the listed site\'s link', async ({ page, fx }) => {
  await fx.seedSaved({ scenario: 'Normal', demo: { ambient: 'Always' } }, { settings: { 't:webfetch': 'northline.example.test' } })
  await ask(page)
  await expect(log(page)).toContainText(`Also in the search results (not opened): Trailgear insulated bottles (${TRAILGEAR})`, { timeout: 15_000 })
  await expect(log(page)).not.toHaveAttribute('aria-busy', 'true')
  await expect(log(page).getByRole('link', { name: 'northline.example.test' })).toHaveAttribute('href', 'https://northline.example.test/')
  await expect(log(page).getByRole('link', { name: 'Trailgear insulated bottles' })).toHaveCount(0)
  await expect(log(page).locator('a[href^="https://trailgear.example.test"]')).toHaveCount(0)
  await page.screenshot({ path: test.info().outputPath('source-links-listed-and-search.png') })
})

test('with Read web pages off, the search results are the sources, each with its address as text', async ({ page, fx }) => {
  await fx.seedSaved({ scenario: 'Normal', demo: { ambient: 'Always' } }, { settings: { 't:webfetch': 'northline.example.test' }, toggles: { 't:websearch': true, 't:webfetch_on': false } })
  await ask(page)
  await expect(log(page)).toContainText(`Sources: Trailgear insulated bottles (${TRAILGEAR}), Peak Supply 750ml bottles (${PEAK})`, { timeout: 15_000 })
  await expect(log(page)).not.toHaveAttribute('aria-busy', 'true')
  await expect(log(page).locator('a[href^="https://"]')).toHaveCount(0)
  await page.screenshot({ path: test.info().outputPath('source-links-search-only.png') })
})
