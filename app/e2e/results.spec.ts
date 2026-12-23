// Results in the demo: Monday's line on Today, the page's one sentence, and the records behind each number.
// It would fail if:
//  - Monday's line or the sentence said a number other than the sample's own records add up to;
//  - a number opened a list of another length, or the refunds didn't add up to the total beside them;
//  - the arrows went past the first check or past today, or a period kept another one's records;
//  - a fix that came back read as held, or was left out;
//  - a store with no check yet showed zeros as if they were results;
//  - the page, the proof or the line failed axe or left the keyboard on the page.
import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, test } from './support/fx.js'
import { atRest, fontsReady } from './states.js'

const sentence = (page: Page) => page.locator('[data-results-sentence]')
const period = (page: Page) => page.locator('[data-results-period]')
const proof = (page: Page) => page.getByRole('dialog')
const rows = (page: Page) => proof(page).locator('[data-results-row]')
const axe = async (page: Page) => {
  await atRest(page)
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  expect(violations.map(v => `${v.id}: ${v.nodes.map(n => n.target.join(' ')).join(', ')}`)).toEqual([])
}

for (const theme of ['light', 'dark'] as const) {
  test(`${theme}: Monday's line opens last week, and October proves its numbers`, async ({ fx, page }) => {
    await page.emulateMedia({ colorScheme: theme })
    await fx.seed({ scenario: 'Normal', theme, demo: { ambient: 'Off' } })
    await page.goto('/?demo#/today')
    const line = page.locator('[data-last-week]')
    await expect(line).toContainText('Last week I found 6 problems and made 8 changes your team approved. 4 of 5 fixes from the week before held.')
    await line.getByRole('button', { name: 'Open Results' }).click()

    await expect(page).toHaveURL(/#\/results$/)
    await expect(page.getByRole('heading', { name: 'Results', level: 1 })).toBeFocused()
    await expect(period(page)).toHaveText('Nov 9 to Nov 15')
    await expect(sentence(page)).toHaveText('I found 6 problems. Your team approved 8 changes and all 8 went through.')
    // Last week's fixes haven't had their 7 days.
    await expect(page.getByRole('region', { name: 'The fixes' }).getByText('Too early to say.')).toHaveCount(4)
    await page.getByRole('button', { name: 'Next week' }).click()
    await expect(period(page)).toHaveText('Nov 16 to Nov 22')
    await expect(page.getByRole('button', { name: 'Next week' })).toBeDisabled()

    await page.getByRole('radio', { name: 'Month', exact: true }).click()
    await expect(period(page)).toHaveText('Nov 2026')
    await page.getByRole('button', { name: 'Earlier month' }).click()
    await expect(period(page)).toHaveText('Oct 2026')
    await expect(page.getByRole('button', { name: 'Earlier month' })).toBeDisabled()
    await expect(sentence(page)).toHaveText('I found 14 problems. Your team approved 33 changes and 32 went through. A week later, 8 of 11 fixes had held.')
    const rest = page.getByRole('region', { name: 'The other fixes' })
    await expect(rest.getByText('Came back.')).toHaveCount(2)
    await expect(rest.getByText("Can't tell.")).toHaveCount(1)
    await axe(page)
    await fontsReady(page)
    await page.screenshot({ path: test.info().outputPath(`results-october-${theme}.png`) })

    await sentence(page).getByRole('button', { name: '14 problems' }).click()
    await expect(rows(page)).toHaveCount(14)
    await page.keyboard.press('Escape')
    const held = sentence(page).getByRole('button', { name: '8 of 11 fixes had held' })
    await expect(sentence(page).getByRole('button', { name: '14 problems' })).toBeFocused()
    await held.click()
    await expect(rows(page)).toHaveCount(8)
    await expect(rows(page).filter({ hasText: 'Held.' })).toHaveCount(8)
    await axe(page)
    await page.keyboard.press('Escape')
    await expect(held).toBeFocused()

    const money = page.getByRole('region', { name: 'Money on your records' }).getByRole('button')
    await expect(money).toContainText('$605.50')
    await money.click()
    await expect(proof(page).getByRole('heading', { name: '4 refunds' })).toBeVisible()
    const amounts = await rows(page).evaluateAll(all => all.map(row => Number(/\$([\d.]+)$/.exec(row.textContent ?? '')?.[1])))
    expect(amounts.reduce((a, b) => a + b, 0)).toBe(605.5)
  })
}

test('a problem opens the check that found it', async ({ fx, page }) => {
  await fx.seed({ scenario: 'Normal', demo: { ambient: 'Off' } })
  await page.goto('/?demo#/activity')
  await page.getByRole('button', { name: 'Results', exact: true }).click()
  await page.getByRole('radio', { name: 'Week', exact: true }).click()
  await expect(period(page)).toHaveText('Nov 9 to Nov 15')
  await sentence(page).getByRole('button', { name: '6 problems' }).click()
  await rows(page).getByRole('button').first().click()
  await expect(page).toHaveURL(/#\/routines\/routine-morning-check\/runs\//)
})

test('before the first check there is nothing to show, on Today or here', async ({ fx, page }) => {
  await fx.seed({ scenario: 'First day', demo: { ambient: 'Off' } })
  await page.goto('/?demo#/today')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await expect(page.locator('[data-last-week]')).toHaveCount(0)
  await page.goto('/?demo#/results')
  await expect(sentence(page)).toHaveText('No checks ran in this time, so there is nothing to show.')
  await expect(sentence(page).getByRole('button')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Earlier month' })).toBeDisabled()
})
