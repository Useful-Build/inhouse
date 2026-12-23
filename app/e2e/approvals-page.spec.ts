// Approvals cleared by hand, in the demo. It would fail if:
//  - a group's yes reached a request that was left out, or a double click on it answered the request that opens next;
//  - the one left out wasn't still waiting, on its own, or the badge disagreed;
//  - the arrows didn't move the keyboard down the list, Enter didn't open the row, or a letter answered with a field open;
//  - the answers' keys showed before a key was used.
// Every other key, group and late card case: src/screens/approvals/board.test.ts.
import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, fxFor, test } from './support/fx.js'
import { opened, openRequest, requests, said } from './support/approvals.js'
import { settleAnimations } from './support/settle-animations.js'

const GROUP = 'Tagging orders “Wholesale”'
const LEFT = 'Add a tag to order 4519'
const badge = (page: Page) => page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: /^Approvals/ })

async function start(page: Page) {
  await fxFor(page, undefined).seed({ scenario: 'Normal' })
  await page.goto('/?demo#/approvals')
  // Everything is read: the drafts show first, then the agent's requests above them.
  await expect(page.locator('[data-section=answer]')).toBeVisible()
}
async function checked(page: Page, name: string) {
  await settleAnimations(page)
  const { violations } = await new AxeBuilder({ page }).include('[data-approvals]').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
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
  await expect(group.locator('[data-card-caption]')).toHaveText('Covers the 2 listed here. Any that arrive later wait for their own answer.')
  await group.getByRole('button', { name: 'Approve all 2', exact: true }).dblclick()
  await expect(said(page)).toContainText(`${GROUP}. 2 requests went out.`, { timeout: 15_000 })
  await expect(opened(page)).toBeVisible()
  await expect(requests(page).filter({ hasText: LEFT })).toHaveCount(1)
  await expect(requests(page).filter({ hasText: GROUP })).toHaveCount(0)
  await expect(badge(page)).toContainText('14')
})

test('from the keyboard: the arrows move, Enter opens, C asks for a change, a letter typed there answers nothing, and N says no', async ({ page }) => {
  await start(page)
  await expect(opened(page).locator('kbd')).toHaveCount(0)
  await page.keyboard.press('ArrowDown')
  await expect(requests(page).nth(1)).toBeFocused()
  const at = page.locator('[data-request]:focus')
  const title = 'Generate 1 image for 0.15 credits'
  for (let i = 0, n = await requests(page).count(); i < n && !(await at.innerText()).includes(title); i++) await page.keyboard.press('ArrowDown')
  await expect(at).toContainText(title)
  await page.keyboard.press('Enter')
  const card = opened(page).locator('[data-action-card]')
  await expect(card.getByRole('heading', { name: title })).toBeFocused()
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
