// A long list in a real browser: All tasks shows fifteen, the rest on a press, and the keyboard lands on the first new row.
import { expect, fxFor, test } from './support/fx.js'

test('All tasks shows the first fifteen, then the rest, with focus on the first one shown', async ({ page }) => {
  await fxFor(page, undefined).seed({ demo: { ambient: 'Always' } })
  await page.goto('/?demo#/chats/all')
  const rows = page.locator('main [data-chat-row]')
  await expect(page.getByRole('heading', { level: 1, name: 'All tasks' })).toBeVisible()
  await expect(rows).toHaveCount(15)
  const more = page.locator('main [data-show-more]')
  await expect(more).toHaveText(/^Show all \d+$/)
  const total = Number((await more.innerText()).match(/\d+/)![0])
  await more.focus()
  await page.keyboard.press('Enter')
  await expect(rows).toHaveCount(total)
  await expect(rows.nth(15).locator('[data-chat-open]')).toBeFocused()
  await expect(more).toHaveCount(0)
})
