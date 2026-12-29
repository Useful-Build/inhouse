// Results in the demo: Monday's line on Today, the page's line and figures, and the records behind each number.
// It would fail if:
//  - Monday's line, the page's line or a figure said a number other than the sample's own records add up to;
//  - a number opened a list of another length, or the refunds didn't add up to the total beside them;
//  - Monday's line took a row of its own and pushed Today's cards out of view;
//  - the arrows went past the first check or past today, or a period kept another one's records;
//  - a fix that came back read as held, or was left out;
//  - a store with no check yet showed zeros as if they were results;
//  - the page, the proof or the line failed axe or left the keyboard on the page.
import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, test } from './support/fx.js'
import { atRest, fontsReady } from './states.js'
import { showAll } from './support/show-all.js'

const sentence = (page: Page) => page.locator('[data-results-sentence]')
const figure = (page: Page, key: string) => page.locator(`[data-results-figure=${key}]`)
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
    await expect(line).toContainText('Last week: 6 problems found, 8 changes made, 4 of 5 earlier fixes held.')
    await line.getByRole('button', { name: 'Open Results' }).click()

    await expect(page).toHaveURL(/#\/results$/)
    await expect(page.getByRole('heading', { name: 'Results', level: 1 })).toBeFocused()
    await expect(period(page)).toHaveText('Nov 9 to Nov 15')
    await expect(sentence(page)).toHaveText('All 8 changes went through.')
    await expect(figure(page, 'found').getByText('6', { exact: true })).toBeVisible()
    await expect(figure(page, 'approved').getByText('8', { exact: true })).toBeVisible()
    await expect(figure(page, 'approved')).toContainText('by your team')
    // Last week's fixes haven't had their 7 days.
    await expect(figure(page, 'held')).toContainText('Too early')
    await expect(page.getByRole('region', { name: 'Fixes to look at' }).getByText(/^Check after /)).toHaveCount(4)
    await page.getByRole('button', { name: 'Next week' }).click()
    await expect(period(page)).toHaveText('Nov 16 to Nov 22')
    await expect(page.getByRole('button', { name: 'Next week' })).toBeDisabled()

    await page.getByRole('radio', { name: 'Month', exact: true }).click()
    await expect(period(page)).toHaveText('Nov 2026')
    await page.getByRole('button', { name: 'Earlier month' }).click()
    await expect(period(page)).toHaveText('Oct 2026')
    await expect(page.getByRole('button', { name: 'Earlier month' })).toBeDisabled()
    await expect(sentence(page)).toHaveText('2 fixes came back.')
    for (const [key, count] of [['found', '14'], ['approved', '33'], ['done', '32']] as const) await expect(figure(page, key).getByText(count, { exact: true })).toBeVisible()
    await expect(figure(page, 'done')).toContainText("1 didn't happen")
    await expect(figure(page, 'held')).toContainText('2 came back')
    const rest = page.getByRole('region', { name: 'Fixes to look at' })
    await expect(rest.getByText('Came back')).toHaveCount(2)
    await expect(rest.getByText("Can't tell")).toHaveCount(1)
    await axe(page)
    await fontsReady(page)
    await page.screenshot({ path: test.info().outputPath(`results-october-${theme}.png`) })
    if (theme === 'dark') return

    const problems = figure(page, 'found').getByRole('button')
    await problems.click()
    await showAll(proof(page), rows(page))
    await expect(rows(page)).toHaveCount(14)
    await page.keyboard.press('Escape')
    const held = figure(page, 'held').getByRole('button')
    await expect(held).toContainText('8 of 11')
    await expect(problems).toBeFocused()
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

test("Monday's line shares the date's row on a small window, so the cards keep their room", async ({ fx, page }) => {
  await page.setViewportSize({ width: 1100, height: 800 })
  await fx.seed({ scenario: 'Normal', demo: { ambient: 'Off' } })
  await page.goto('/?demo#/today')
  const [line, date] = [page.locator('[data-last-week]'), page.locator('[data-today-date]')]
  await expect(line).toBeVisible()
  await fontsReady(page)
  await atRest(page)
  const [a, b] = [(await line.boundingBox())!, (await date.boundingBox())!]
  expect(Math.abs(a.y + a.height / 2 - (b.y + b.height / 2))).toBeLessThanOrEqual(2)
  expect(a.height).toBeLessThanOrEqual(b.height + 2)
  await page.screenshot({ path: test.info().outputPath('last-week-1100.png') })
})

test('a problem opens the check that found it', async ({ fx, page }) => {
  await fx.seed({ scenario: 'Normal', demo: { ambient: 'Off' } })
  await page.goto('/?demo#/activity')
  await page.getByRole('button', { name: 'Results', exact: true }).click()
  await page.getByRole('radio', { name: 'Week', exact: true }).click()
  await expect(period(page)).toHaveText('Nov 9 to Nov 15')
  await figure(page, 'found').getByRole('button').click()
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
  await expect(page.locator('[data-results-figures]')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Earlier month' })).toBeDisabled()
})
