// PR 4, Today, Approvals and the review panel, at 1440: no card cuts a word (the agent's action cards too); a draft with no text of
// its own takes a note in the panel and is approved there, with no Undo (no approval has one). The 390 px twin is today-approvals-phone.spec.ts.
import { expect, test } from './csp.js'
import type { Page } from '@playwright/test'
import { cutText, expectNothingCut, start } from './today-approvals-helpers.js'
import { settleAnimations } from './support/settle-animations.js'
import { draftRows, openDraft } from './support/approvals.js'

const shot = async (page: Page, name: string) => {
  await settleAnimations(page)
  await page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: true })
}

// The demo has no stages since decision A13: one view, with the agent's action cards beside the drafts.
test('1440: no card on Today or Approvals cuts any text', async ({ page }) => {
  await start(page, '#/today')
  await expectNothingCut(page)
  await shot(page, 'approvals-1440')
})

// Two cards share a row, so every card is half the column, and a question is the whole of it.
test('1440: the cards on Approvals are two to a row, one width whatever their kind', async ({ page }) => {
  await start(page, '#/approvals')
  // One of each kind: an action, like requests and a draft.
  for (const card of ['[data-action-card]', '[data-like-group]', '[data-draft-card]']) {
    await expect.poll(async () => Math.round((await page.locator(card).first().boundingBox())!.width), card).toBe(554)
  }
  await expect.poll(async () => Math.round((await page.locator('[data-question]').first().boundingBox())!.width)).toBe(2 * 554 + 16)
})

test('A draft with no text: Edit opens the panel on a note field, and approving it there is done at once with no Undo', async ({ page }) => {
  await start(page, '#/approvals')
  await expect(draftRows(page)).toHaveCount(3)
  // The restock has lines but no text of its own; Edit always opens the panel.
  const card = await openDraft(page, '11 returns are not restocked')
  await expect(card.getByRole('button', { name: 'Approve and restock' })).toBeVisible()
  await card.getByRole('button', { name: 'Edit', exact: true }).click()
  const panel = page.getByRole('dialog')
  const note = panel.getByRole('textbox', { name: 'Your Note' })
  await expect(note).toBeVisible()
  await expect(panel).toContainText('Ridge 30L · Olive')
  await note.fill('Olive units first, the rest after the count.')
  await shot(page, 'panel-note-1440')

  // Done (Edit while not editing) sits in the draft's own header; "1 of 6" and Close sit on the window's top line, above the title.
  const done = await panel.getByRole('article', { name: 'Shopify change draft' }).getByRole('button', { name: 'Done', exact: true }).boundingBox()
  const close = await panel.getByRole('button', { name: 'Close', exact: true }).boundingBox()
  const title = await panel.getByRole('heading', { name: '11 returns are not restocked' }).boundingBox()
  expect(done, 'Done is in the draft').not.toBeNull()
  expect(close!.y + close!.height, 'Close sits above the title').toBeLessThanOrEqual(title!.y)
  await expect(panel.getByText(/^\d of 3$/)).toBeVisible()
  // The footer holds two buttons on one row, the main action then More (Don't send is inside More), inside the panel's box.
  const actions = await Promise.all(['More', 'Approve and restock'].map(n => panel.getByRole('button', { name: n, exact: true }).boundingBox()))
  const box = await panel.boundingBox()
  for (const b of actions) expect(b).not.toBeNull()
  expect(Math.abs(actions[0]!.y - actions[1]!.y), 'the two buttons share one row').toBeLessThanOrEqual(4)
  expect(actions[1]!.x, 'the main action comes first').toBeLessThan(actions[0]!.x)
  expect(actions[1]!.y + actions[1]!.height, 'the actions stay inside the panel').toBeLessThanOrEqual(box!.y + box!.height)

  await panel.getByRole('button', { name: 'Approve and restock', exact: true }).click()
  // Approve moves straight on to the next waiting draft.
  await expect(panel.getByRole('heading', { name: '11 returns are not restocked' })).toHaveCount(0)
  await expect(panel.getByRole('heading', { level: 2 })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  await expect(draftRows(page)).toHaveCount(2)
  await expect(page.locator('main').getByRole('button', { name: 'Undo', exact: true })).toHaveCount(0)
})

test('Approvals, First day: nothing is waiting, said once, with the way back to Today', async ({ page }) => {
  await start(page, '#/approvals', 'First day')
  const empty = page.locator('[data-approvals-empty]')
  await expect(empty).toContainText('Nothing is waiting for you.')
  await expect(empty).toContainText('When your Inhouse agent wants to change something, or needs an answer, it asks here first.')
  expect(await cutText(page)).toEqual([])
  await empty.getByRole('button', { name: 'Back to Today', exact: true }).click()
  await expect(page).toHaveURL(/#\/today$/)
})

test('Approvals, Loading: a loading status, never "Nothing is waiting"', async ({ page }) => {
  await start(page, '#/approvals', 'Loading')
  await expect(page.getByRole('status').filter({ hasText: 'Reading your tools' })).toHaveCount(1)
  await expect(page.locator('[data-approvals-empty]')).toHaveCount(0)
  expect(await cutText(page)).toEqual([])
})
