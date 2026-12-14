// Today redesign, build 1, on a computer: each Today state, the checklist's Hide setup and its two ways back, the sample
// questions, Approvals' three sections, and the sidebar's New chat keys. It would fail if:
//  - a state lost its own head or content (the checklist on day one, the figures on a quiet day, the amber line and its
//    fix when the check didn't finish), or a failed check ever said "all caught up";
//  - Hide setup didn't last through a reload, or neither "Finish setup" nor Tools brought the checklist back, or focus
//    was lost when the checklist went or came back;
//  - Today with cards opened centred and then jumped to the docked composer (a new composer, focus lost);
//  - a short state sat at the top of the window instead of near 40%, or Today with cards lost its docked composer
//    when the last card was set aside;
//  - the Approvals line, the badge and Approvals' sections counted differently;
//  - the New chat keys showed at rest, or not on hover and keyboard focus.
// The strings are the sample data's and the question table's (src/state/sample-questions.ts), written out: a spec
// reads no app module.
import type { Page } from '@playwright/test'
import { expect, test, type Fx } from './support/fx.js'

const NO_TOOLS = [
  'What can you do for my brand once Shopify is connected?',
  'What do you need from me to get set up?',
  'Ask me five questions about how we run the brand, and remember the answers',
]
const SHOPIFY_POOL = [
  'What changed in sales this week against last week, and which products drove it?',
  'Which products will sell out in the next 14 days at the current pace?',
  'Which paid orders have waited longest to ship, and what are they worth?',
  'How has average order value moved month on month over the last six months?',
  "Which products haven't sold in the last 60 days, and how much stock do they hold?",
  'Which products were refunded most in the last 30 days, and what reasons did customers give?',
]
const ROUTINE = "Every Monday at 8, send me last week's sales, best sellers and refunds against the week before."
const FINDINGS = ['Trail Shell Jacket (M, Olive) is oversold by 5', 'Ridge 30L Pack runs out in 9 days', 'PO-1187 from Kestrel is 6 days late']

async function open(page: Page, fx: Fx, scenario: string, hash = '#/today') {
  await fx.seed({ scenario, demo: { ambient: 'Off' } })
  await page.goto('/?demo' + hash)
}
const h1 = (page: Page) => page.getByRole('heading', { level: 1 })
const go = (page: Page, hash: string) => page.evaluate(h => { location.hash = h }, hash)
const composer = (page: Page) => page.getByRole('textbox', { name: 'Ask Inhouse' })
/** The group a short state centres (greeting, composer, content), as a share of the page's height. */
async function centreShare(page: Page) {
  const scroller = (await page.locator('[data-today-centred]').boundingBox())!
  // The parts are in docked order in the page; centred, CSS order shows them greeting, composer, content.
  const boxes = await page.locator('[data-today-centred] > [data-today-part]').evaluateAll(els => els.map(e => e.getBoundingClientRect()).map(r => [r.top, r.bottom]))
  const top = Math.min(...boxes.map(b => b[0]!)), bottom = Math.max(...boxes.map(b => b[1]!))
  return ((top + bottom) / 2 - scroller.y) / scroller.height
}

test('First day: the checklist, no-tools questions with no routine, and "Message Inhouse"', async ({ fx, page }) => {
  await open(page, fx, 'First day')
  await expect(h1(page)).toContainText("Let's get your Inhouse agent ready.")
  const setup = page.locator('[data-setup]')
  await expect(setup).toBeVisible()
  await expect(setup.locator('[data-setup-step]')).toHaveCount(3)
  await expect(setup).toContainText('Shopify')
  await expect(page.locator('main')).not.toContainText(/0 of 0 tools connected/)
  await expect(page.locator('[data-approvals-line]')).toHaveCount(0)
  await expect(page.locator('[data-check-line]')).toHaveCount(0)

  const bento = page.locator('main [data-prompt-bento]')
  const cards = bento.locator('[data-prompt-card]')
  await expect(cards).toHaveCount(3)
  for (const [i, q] of NO_TOOLS.entries()) await expect(cards.nth(i)).toContainText(q)
  await expect(bento.locator('[data-prompt-routine]')).toHaveCount(0)
  await expect(composer(page)).toHaveAttribute('placeholder', 'Message Inhouse')
  // Short, so it sits near 40% of the window, not at the top.
  await expect(page.locator('[data-bottom-dock]')).toHaveCount(0)
})

test('Hide setup: "Start with a question.", lasts through a reload, and both ways back bring the checklist again', async ({ fx, page }) => {
  await open(page, fx, 'First day')
  await expect(page.locator('[data-setup]')).toBeVisible()
  await page.locator('[data-hide-setup]').click()
  await expect(h1(page)).toContainText('Start with a question.')
  await expect(page.locator('[data-setup]')).toHaveCount(0)
  const finish = page.locator('[data-finish-setup]')
  await expect(finish).toContainText(/Finish setup\s*·\s*\d steps? left/)
  // Focus moves to the way back, and back to Hide setup when the checklist returns.
  await expect(finish).toBeFocused()
  await finish.click()
  await expect(page.locator('[data-hide-setup]')).toBeFocused()
  await page.locator('[data-hide-setup]').click()
  await expect(finish).toBeFocused()

  await page.reload()
  await expect(h1(page)).toContainText('Start with a question.')
  await expect(page.locator('[data-setup]')).toHaveCount(0)

  // The way back on Tools.
  await go(page, '#/tools')
  const show = page.locator('[data-show-setup]')
  await expect(show).toContainText('Setup is hidden on Today')
  await show.getByRole('button', { name: 'Show setup' }).click()
  await expect.poll(() => page.evaluate(() => location.hash)).toBe('#/today')
  await expect(page.locator('[data-setup]')).toBeVisible()
  await expect(h1(page)).toContainText("Let's get your Inhouse agent ready.")

  // And the line under the greeting.
  await page.locator('[data-hide-setup]').click()
  await expect(page.locator('[data-setup]')).toHaveCount(0)
  await go(page, '#/tools')
  await expect(page.locator('[data-show-setup]')).toBeVisible()
  await go(page, '#/today')
  await page.locator('[data-finish-setup]').click()
  await expect(page.locator('[data-setup]')).toBeVisible()
  await go(page, '#/tools')
  await expect(page.getByRole('heading', { level: 1, name: 'Tools', exact: true })).toBeVisible()
  await expect(page.locator('[data-show-setup]')).toHaveCount(0)
})

test('Setup hidden: centred near 40% of the window, and Finish setup brings the checklist back', async ({ fx, page }) => {
  await open(page, fx, 'Setup hidden')
  await expect(h1(page)).toContainText('Start with a question.')
  await expect(page.locator('[data-finish-setup]')).toBeVisible()
  const share = await centreShare(page)
  expect(share, 'the short group sits near 40% of the page').toBeGreaterThan(0.3)
  expect(share).toBeLessThan(0.5)
  await page.locator('[data-finish-setup]').click()
  await expect(page.locator('[data-setup]')).toBeVisible()
  await expect(page.locator('[data-finish-setup]')).toHaveCount(0)
})

test('Cards: findings above a docked composer, the Approvals line and the freshness line on one row', async ({ fx, page }) => {
  await open(page, fx, 'Normal')
  await expect(h1(page)).toContainText('3 things need you today.')
  await expect(page.getByRole('main').getByRole('article')).toContainText(FINDINGS)
  const line = page.locator('[data-approvals-line]')
  await expect(line).toContainText('12 waiting for you')
  await expect(line).toContainText('Open Approvals')
  await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: /Approvals/ })).toContainText('12')
  const fresh = page.locator('[data-check-line]')
  await expect(fresh).toHaveText(/^Last checked 6:00\sAM · next tomorrow at 6:00\sAM$/)
  const a = (await line.boundingBox())!, f = (await fresh.boundingBox())!
  expect(Math.abs(a.y + a.height / 2 - (f.y + f.height / 2)), 'one row').toBeLessThan(6)
  // No approving from Today.
  await expect(page.getByRole('main').getByRole('button', { name: /^Approve/ })).toHaveCount(0)
  await expect(composer(page)).toHaveAttribute('placeholder', 'Ask about orders, stock, refunds or sales')
  const dock = page.locator('[data-bottom-dock]')
  await expect(dock.locator('[data-composer]')).toBeVisible()
  const last = (await page.getByRole('main').getByRole('article').last().boundingBox())!
  expect(last.y).toBeLessThan((await dock.boundingBox())!.y)

  // Every card set aside: the layout stays as it opened (docked), with Activity's note.
  for (const title of FINDINGS) {
    await page.getByRole('article', { name: title }).getByRole('button', { name: 'More' }).click()
    await page.getByRole('menuitem', { name: 'Snooze until tomorrow' }).click()
    await expect(page.getByRole('article', { name: title })).toHaveCount(0)
  }
  await expect(page.locator('main')).toContainText('Every card is set aside for today.')
  await expect(dock.locator('[data-composer]')).toBeVisible()

  await line.click()
  await expect(h1(page)).toHaveText('Approvals')
})

test('Cold load with cards (demo smoke check; the held-reads case is e2e/real/list-states): the composer stays the same element in the same place', async ({ fx, page }) => {
  await open(page, fx, 'Normal')
  await expect(h1(page)).toContainText('3 things need you today.')
  await expect(page.locator('[data-bottom-dock] [data-composer]')).toBeVisible()
  // On the next load, note the composer the first time it's in the page, and where it was then.
  await page.addInitScript(() => {
    const w = window as unknown as { firstComposer?: { el: Element; top: number } }
    new MutationObserver(() => {
      const el = w.firstComposer ? null : document.querySelector('[data-composer]')
      if (el) w.firstComposer = { el, top: el.getBoundingClientRect().top }
    }).observe(document, { childList: true, subtree: true })
  })
  await page.reload()
  await expect(h1(page)).toContainText('3 things need you today.')
  await expect(page.getByRole('main').getByRole('article')).toHaveCount(3)
  const seen = await page.evaluate(() => {
    const first = (window as unknown as { firstComposer?: { el: Element; top: number } }).firstComposer
    const el = document.querySelector('[data-composer]')
    return { found: first !== undefined, same: first?.el === el, from: first?.top ?? NaN, to: el?.getBoundingClientRect().top ?? NaN }
  })
  expect(seen.found, 'the composer was seen while the page loaded').toBe(true)
  expect(seen.same, 'the same composer, never remounted').toBe(true)
  expect(Math.abs(seen.from - seen.to), `the composer stayed put (${seen.from} then ${seen.to})`).toBeLessThan(1)
})

test('Docked: a card focused by keyboard is never under the composer', async ({ fx, page }) => {
  await page.setViewportSize({ width: 1440, height: 560 })
  await open(page, fx, 'Normal')
  await expect(h1(page)).toContainText('3 things need you today.')
  const dock = page.locator('[data-bottom-dock]')
  const buttons = await page.getByRole('article').getByRole('button', { name: /^Ask Inhouse about/ }).all()
  expect(buttons).toHaveLength(3)
  for (const b of buttons) {
    await b.focus()
    const box = (await b.boundingBox())!
    expect(box.y + box.height, `${await b.getAttribute('aria-label')} clears the composer`).toBeLessThanOrEqual((await dock.boundingBox())!.y)
  }
})

test('Quiet day: the figures, each with its question, and the routine; no Approvals line', async ({ fx, page }) => {
  await open(page, fx, 'Quiet day')
  await expect(h1(page)).toContainText("You're all caught up.")
  await expect(page.locator('[data-today-sub]')).toHaveText(/^Checked at 6:00\sAM\. Nothing needs you\.$/)
  await expect(page.locator('[data-approvals-line]')).toHaveCount(0)
  const figures = page.locator('[data-figures]')
  await expect(figures).toContainText('As of')
  await expect(figures.locator('[data-figure=sales]')).toContainText('$48,260')
  await expect(figures.locator('[data-figure=sales]')).toContainText(/8\.4%\s*on the 7 days before/)
  await expect(figures.locator('[data-figure=waiting]')).toContainText('23')
  await expect(figures.locator('[data-figure=waiting]')).toContainText('Oldest paid 4 days ago')
  await expect(figures.locator('[data-figure=refunds]')).toContainText('$1,013')
  await expect(figures.locator('[data-figure=refunds]')).toContainText('2.1% of sales')
  await expect(figures.locator('[data-prompt-routine]')).toContainText(ROUTINE)
  expect(await centreShare(page)).toBeLessThan(0.5)

  // The routine opens as a draft to edit in a new chat, not a scheduled job.
  await figures.locator('[data-prompt-routine]').click()
  await expect(page.getByRole('textbox', { name: 'Message Inhouse' })).toHaveValue(ROUTINE)

  // A figure's question is asked as written.
  await go(page, '#/today')
  await page.locator('[data-figure=sales]').getByRole('button', { name: SHOPIFY_POOL[0] }).click()
  await expect(page.getByRole('log', { name: 'Conversation' })).toContainText(SHOPIFY_POOL[0]!)
})

test("Check failed: the amber line with its fix, the last full check's figures, and never \"caught up\"", async ({ fx, page }) => {
  await open(page, fx, 'Check failed')
  await expect(h1(page)).toContainText("Your store wasn't checked today.")
  const amber = page.locator('[data-check-line=amber]')
  await expect(amber).toContainText("The 6:00 AM check didn't finish.")
  await expect(amber).toContainText('Last full check')
  await expect(page.locator('[data-figures]')).toContainText('As of')
  await expect(page.locator('main')).not.toContainText(/caught up/i)
  await expect(page.getByRole('main').getByRole('article')).toHaveCount(0)
  await amber.getByRole('button', { name: 'Run the check again' }).click()
  await expect(page.locator('[data-toast]').filter({ hasText: 'The morning check is running now' })).toBeVisible()
})

test('Approvals: Needs your answer, Needs your approval and Waiting on your team; their counts are the badge', async ({ fx, page }) => {
  await open(page, fx, 'Normal', '#/approvals')
  await expect(page.locator('main')).toContainText('Answer questions and review actions your Inhouse agent wants to take. Nothing changes until someone says yes.')
  const count = async (id: string) => Number((await page.locator(`#${id}`).innerText()).match(/·\s*(\d+)/)![1])
  await expect(page.locator('#agent-questions')).toContainText('Needs your answer')
  await expect(page.locator('#agent-actions')).toContainText('Needs your approval')
  await expect(page.locator('#agent-team-actions')).toContainText('Waiting on your team')
  const yours = await count('agent-questions') + await count('agent-actions')
  await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: /Approvals/ })).toContainText(String(yours))
  // The demo's drafts sit in Needs your approval, each naming its finding; the About row opens it.
  const about = page.locator('section[aria-labelledby=agent-actions] [data-about]')
  await expect(about).toHaveCount(3)
  await about.first().click()
  await expect(page.getByRole('dialog')).toBeVisible()
})

test('New task: blank task shows three questions and the routine; Search is 20px; the keys show on hover and keyboard focus only', async ({ fx, page }) => {
  await open(page, fx, 'Normal')
  await expect(h1(page)).toContainText('things need you today')
  const side = page.getByRole('complementary', { name: 'Sidebar' })
  const search = side.getByRole('button', { name: 'Search' })
  // Our own drawn glyph (DRAWN_ICONS), at the nav icons' 20px.
  await expect(search.locator('svg[data-icon="search"]')).toHaveCSS('width', '20px')

  const row = side.locator('[data-new-chat]')
  const keys = row.locator('[data-new-chat-keys]')
  await page.mouse.move(800, 600)
  await expect(keys).toBeHidden()
  await row.hover()
  await expect(keys).toBeVisible()
  await page.mouse.move(800, 600)
  await expect(keys).toBeHidden()
  // The bell sits between Search and New Task.
  await side.getByRole('button', { name: /^Notifications/ }).focus()
  await page.keyboard.press('Tab')
  await expect(row).toBeFocused()
  await expect(keys).toBeVisible()

  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { name: 'What should we work on today?' })).toBeVisible()
  const cards = page.locator('main [data-prompt-card]')
  await expect(cards).toHaveCount(3)
  for (const text of await cards.allInnerTexts()) expect(SHOPIFY_POOL.some(q => text.includes(q)), text).toBe(true)
  await expect(page.locator('main [data-prompt-routine]')).toContainText(ROUTINE)
})
