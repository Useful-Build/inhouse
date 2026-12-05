// Activity's empty words (U-05): "Nothing yet" or "No lines match" show only when neither the action rows nor the day
// lines have anything to show. It would fail if a search that finds only an action showed "No lines match" under it.
import { expect, fxFor, test } from './support/fx.js'

test('Activity: a search that matches only an action shows that action and no empty state', async ({ page }) => {
  await fxFor(page, undefined).seed({ scenario: 'Normal', demo: { ambient: 'Always' } })
  await page.goto('/?demo#/activity')
  const action = page.locator('[data-activity-action]').first()
  await expect(action).toBeVisible()
  // The action line's own longest word: a search for it keeps that row.
  const words = ((await action.innerText()).match(/[A-Za-z]{6,}/g) ?? []).sort((a, b) => b.length - a.length)
  expect(words.length).toBeGreaterThan(0)
  await page.getByRole('searchbox', { name: 'Search activity' }).fill(words[0]!)
  await expect(page.locator('[data-activity-action]').first()).toBeVisible()
  await expect(page.getByText(/^No lines match/)).toHaveCount(0)
  await expect(page.getByText('Nothing yet. Lines show here once your Inhouse agent starts working.')).toHaveCount(0)
})
