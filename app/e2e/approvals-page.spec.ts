// Approvals cleared by hand, in the demo. It would fail if:
//  - a group's yes reached a request that was left out, or a double click on it answered the card that moved under it;
//  - the one left out wasn't still waiting, on its own, or the badge disagreed;
//  - a request didn't show its answers, two cards didn't share a row on a computer, or a question didn't take one of its own;
//  - a card was taller or shorter than the others, or a risky one was approved with a row out of sight;
//  - the arrows didn't move the keyboard from card to card, or a letter answered with a field open;
//  - the answers' keys showed before a key was used, or came up under a mouse press, which then missed its button.
// Every other key, group and late card case: src/screens/approvals/board.test.ts.
import AxeBuilder from '@axe-core/playwright'
import type { Locator, Page } from '@playwright/test'
import { expect, fxFor, test } from './support/fx.js'
import { approveInPanel, cardPanel, openRequest, requests, said } from './support/approvals.js'
import { settleAnimations } from './support/settle-animations.js'
import { cutText } from './today-approvals-helpers.js'

const GROUP = 'Tagging orders “Wholesale”'
const LEFT = 'Add a tag to order 4519'
const badge = (page: Page) => page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: /^Approvals/ })

async function start(page: Page) {
  await fxFor(page, undefined).seed({ scenario: 'Normal' })
  await page.goto('/?demo#/approvals')
  // Everything is read: the drafts show first, then the agent's requests above them.
  await expect(page.locator('[data-section=answer]').first()).toBeVisible()
}
async function checked(page: Page, name: string, where = '[data-approvals]') {
  await settleAnimations(page)
  const { violations } = await new AxeBuilder({ page }).include(where).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  expect(violations.map(v => `${v.id}: ${v.nodes.map(n => n.target.join(' ')).join(', ')}`), name).toEqual([])
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) })
}

test('like requests take one answer: one left out waits on its own, and a double click answers nothing else', async ({ page }) => {
  await start(page)
  await expect(badge(page)).toContainText('16')
  const group = page.locator('[data-like-group]')
  await openRequest(page, group)
  await expect(group.getByRole('heading', { name: GROUP })).toBeVisible()
  await expect(group.locator('[data-like-card]')).toHaveCount(3)
  await expect(group.locator('[data-card-answer]')).toHaveText(['Approve all 3', 'Change something', 'No to all'])
  await checked(page, 'approvals-group')

  await group.getByRole('button', { name: `Leave out: ${LEFT}` }).click()
  await expect(group.locator('[data-card-caption]')).toHaveText('Covers 2 of the 3 listed here. Any that arrive later wait for their own answer.')
  await group.getByRole('button', { name: 'Approve all 2', exact: true }).dblclick()
  await expect(said(page)).toContainText(`${GROUP}. 2 requests went out.`, { timeout: 15_000 })
  await expect(requests(page).filter({ has: page.getByRole('heading', { name: LEFT, exact: true }) })).toHaveCount(1)
  await expect(requests(page).filter({ has: page.getByRole('heading', { name: GROUP, exact: true }) })).toHaveCount(0)
  await expect(badge(page)).toContainText('14')
})

test('every request shows its answers at once, two to a row, and one press gives one', async ({ page }) => {
  await start(page)
  // Everything this person can answer has its answers in view: nothing to open first.
  for (const r of await page.locator('[data-request]:not([data-section=team])').all()) expect(await r.locator('[data-card-answer], [data-card-actions] button, [data-question] button').count(), await r.getAttribute('aria-label') ?? '').toBeGreaterThan(0)
  await expect.poll(async () => {
    const [a, b] = await Promise.all([0, 1].map(i => page.locator('[data-request][data-section=quick]').nth(i).boundingBox()))
    return { sameRow: a!.y === b!.y, sameWidth: Math.round(a!.width) === Math.round(b!.width), sameHeight: Math.round(a!.height) === Math.round(b!.height) }
  }).toEqual({ sameRow: true, sameWidth: true, sameHeight: true })
  const question = page.locator('[data-request][data-section=answer]').first()
  await expect.poll(async () => {
    const [q, c] = await Promise.all([question, page.locator('[data-request][data-section=quick]').first()].map(l => l.boundingBox()))
    return Math.round(q!.width - 2 * c!.width)
  }, 'a question is as wide as two cards and the gap between them').toBe(16)
  const refund = requests(page).filter({ has: page.getByRole('heading', { name: /^Refund \$238/ }) })
  await refund.getByRole('button', { name: 'No', exact: true }).click()
  await expect(said(page)).toContainText('Nothing went out.')
  await expect(refund).toHaveCount(0)
  await expect(badge(page)).toContainText('15')
})

test('from the keyboard: the arrows move from card to card, C asks for a change, a letter typed there answers nothing, and N says no', async ({ page }) => {
  await start(page)
  await expect(requests(page).locator('kbd')).toHaveCount(0)
  await page.keyboard.press('ArrowDown')
  await expect(requests(page).first()).toBeFocused()
  await expect(requests(page).first()).toHaveCSS('outline-style', 'solid')
  const at = page.locator('[data-request]:focus')
  const title = 'Generate 1 image for 0.15 credits'
  for (let i = 0, n = await requests(page).count(); i < n && !(await at.innerText()).includes(title); i++) await page.keyboard.press('ArrowDown')
  await expect(at).toContainText(title)
  const card = page.locator('[data-action-card]').filter({ has: page.getByRole('heading', { name: title }) })
  await expect(card.locator('kbd')).toHaveText(['A', 'C', 'N'])
  await checked(page, 'approvals-keys')

  await page.keyboard.press('c')
  const field = card.getByRole('textbox', { name: 'What should change?' })
  await expect(field).toBeFocused()
  await page.keyboard.type('an')
  await expect(field).toHaveValue('an')
  await page.keyboard.press('Escape')
  await expect(card).toHaveAttribute('data-action-card', 'waiting')
  await page.keyboard.press('n')
  await expect(said(page)).toContainText(`${title}. You said no. Nothing went out.`)
  await expect(badge(page)).toContainText('15')
})

const oneLine = async (answers: Locator, count = 4) => {
  await expect.poll(async () => {
    const tops = await answers.evaluateAll(els => els.map(el => Math.round(el.getBoundingClientRect().top)))
    return { count: tops.length, oneTop: new Set(tops).size === 1 }
  }).toEqual({ count, oneTop: true })
}

test('a group’s three answers sit on one line with their keys shown, two cards to a row at the narrowest', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await start(page)
  await page.keyboard.press('ArrowDown')
  const at = page.locator('[data-request]:focus')
  for (let i = 0, n = await requests(page).count(); i < n && !(await at.innerText()).includes(GROUP); i++) await page.keyboard.press('ArrowDown')
  await expect(at).toContainText(GROUP)
  const answers = at.locator('[data-answers] button')
  await expect(answers).toHaveText(['Approve all 3A', 'Change somethingC', 'No to allN'])
  await oneLine(answers, 3)
})

test('four answers sit on one line at desktop width, on Approvals with their keys shown and in the task they came from', async ({ page }) => {
  await start(page)
  await page.keyboard.press('ArrowDown')
  const at = page.locator('[data-request]:focus')
  const title = 'Add a tag to order 4466'
  for (let i = 0, n = await requests(page).count(); i < n && !(await at.innerText()).includes(title); i++) await page.keyboard.press('ArrowDown')
  await expect(at).toContainText(title)
  const card = page.locator('[data-action-card]').filter({ has: page.getByRole('heading', { name: title, exact: true }) })
  // With their keys shown (each key ends its button's text) the row is the widest it gets on this page.
  const answers = card.locator('[data-answers] button')
  await expect(answers).toHaveText(['Allow onceA', 'Always allow', 'Change somethingC', 'NoN'])
  await card.scrollIntoViewIfNeeded()
  await oneLine(answers)
  // The longest label a card draws: a connected tool's "Always allow this tool" (the demo's Larkdesk is on Always allow).
  await answers.nth(1).evaluate(el => { el.lastChild!.textContent = 'Always allow this tool' })
  await expect(answers.nth(1)).toHaveText('Always allow this tool')
  await oneLine(answers)

  await page.goto('/?demo#/chats/order-tags')
  const inTask = page.locator('[data-action-card]').filter({ has: page.getByRole('heading', { name: 'Add a tag to order 4512', exact: true }) })
  await expect(inTask).toBeVisible()
  await inTask.scrollIntoViewIfNeeded()
  await expect(inTask.locator('[data-answers] button')).toHaveText(['Allow once', 'Always allow', 'Change something', 'No'])
  await oneLine(inTask.locator('[data-answers] button'))
})

test('after the keyboard was used, a mouse press on another card still answers it', async ({ page }) => {
  await start(page)
  await page.keyboard.press('ArrowDown')
  const card = page.locator('[data-action-card]').filter({ has: page.getByRole('heading', { name: /^Refund \$238/ }) })
  await openRequest(page, card)
  await expect(card.locator('kbd')).toHaveCount(0)
  await card.getByRole('button', { name: 'No', exact: true }).click()
  await expect(said(page)).toContainText("Refund $238.00 (USD) on order 4838. It wasn't approved. Nothing went out.")
  await expect(card).toHaveCount(0)
})

/** The one height of every card, from the tokens. */
const CARD_HEIGHT = 328

for (const width of [1440, 1100]) {
  test(`at ${width} every card that waits is one height, and none cuts its words`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await start(page)
    await settleAnimations(page)
    const heights = await page.locator('[data-request]:not([data-section=answer])').evaluateAll(els => els.map(el => [el.getAttribute('aria-label'), Math.round(el.getBoundingClientRect().height)] as const))
    expect(heights.filter(([, h]) => h !== CARD_HEIGHT)).toEqual([])
    expect(await cutText(page)).toEqual([])
  })
}

test('a refund with rows behind Show all is approved in its panel, with every row in view', async ({ page }) => {
  await start(page)
  // By its words, not its heading: an open panel hides the page behind it from roles.
  const refund = page.locator('[data-action-card]').filter({ hasText: 'Refund $238.00 (USD) on order 4838' })
  await openRequest(page, refund)
  const all = Number((await refund.locator('[data-show-all]').innerText()).replace(/\D/g, ''))
  expect(await refund.locator('[data-row]').count()).toBeLessThan(all)
  await refund.getByRole('button', { name: 'Approve', exact: true }).click()
  await expect(cardPanel(page).locator('[data-row]')).toHaveCount(all)
  await expect(refund).toHaveAttribute('data-action-card', 'waiting')
  await checked(page, 'approvals-panel', '[data-card-sheet]')
  await page.keyboard.press('Escape')
  await expect(cardPanel(page)).toHaveCount(0)
  await approveInPanel(page, refund, 'Approve')
  await expect(said(page)).toContainText('Refund $238.00 (USD) on order 4838.')
})

test('a number picks a question’s answer, and a clicked card keeps its ring', async ({ page }) => {
  await start(page)
  const question = page.locator('[data-request][data-section=answer]').first()
  const first = await question.getAttribute('aria-label')
  await page.keyboard.press('ArrowDown')
  await expect(question).toBeFocused()
  await checked(page, 'approvals-question')
  await page.keyboard.press('1')
  await expect(said(page)).toContainText(`${first} You answered:`)
  const card = page.locator('[data-request][data-section=quick]').first()
  await card.getByRole('heading').click()
  await expect(card).toHaveCSS('outline-style', 'solid')
  await expect(card).toHaveCSS('outline-width', '2px')
})
