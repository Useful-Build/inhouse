// The ⌘K palette's filter tabs (desktop): it opens on All with New task selected and lists Actions, Pages and the three
// newest tasks (settings only once you type); Tab and Shift+Tab move between the tabs with focus kept in the field, a
// click works too, each tab lists its own kind, the empty state names the tab, the list never cuts a row, and closing
// and reopening starts on All again. Screenshots in light and dark go to the test's output.
import { expect, test, type Fx } from './support/fx.js'
import type { Locator, Page } from '@playwright/test'
import { settleAnimations } from './support/settle-animations.js'

async function start(page: Page, fx: Fx, scheme: 'light' | 'dark') {
  await page.emulateMedia({ colorScheme: scheme })
  await fx.seed({ demo: { ambient: 'Always' } })
  await page.goto('/?demo#/today')
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
}

const palette = (page: Page) => page.getByRole('dialog', { name: 'Search' })
const input = (page: Page) => palette(page).getByRole('combobox')
const tab = (page: Page, name: string) => palette(page).getByRole('tablist', { name: 'Filter' }).getByRole('tab', { name, exact: true })
const options = (page: Page) => palette(page).getByRole('option')
const shot = async (page: Page, name: string) => { await settleAnimations(page); await palette(page).screenshot({ path: test.info().outputPath(`${name}.png`) }) }

/** The open tab is this one, and only this one. */
async function onTab(page: Page, name: string) {
  await expect(tab(page, name)).toHaveAttribute('aria-selected', 'true')
  await expect(palette(page).getByRole('tab', { selected: true })).toHaveCount(1)
}

/** Every option is wholly inside the list's box or wholly outside it: no row is cut at the list's edge. */
async function noCutRows(list: Locator) {
  const cut = await list.evaluate(el => {
    const box = el.getBoundingClientRect()
    return [...el.querySelectorAll('[cmdk-item]')].map(i => i.getBoundingClientRect())
      .filter(r => r.bottom > box.top + 0.5 && r.top < box.bottom - 0.5 && (r.top < box.top - 0.5 || r.bottom > box.bottom + 0.5)).length
  })
  expect(cut, 'rows cut at the list edge').toBe(0)
}

for (const scheme of ['light', 'dark'] as const) {
  test(`Palette tabs (${scheme}): opens on All with actions first and recent tasks last; Tab, Shift+Tab and a click switch tabs; reopening starts over`, async ({ fx, page }) => {
    await start(page, fx, scheme)
    await page.keyboard.press('ControlOrMeta+k')
    await expect(input(page)).toBeFocused()
    await expect(input(page)).toHaveAttribute('placeholder', 'Search pages, tasks and settings')

    // All: Actions, Pages, then Recent tasks last, three of them, each with a short age. New task is selected.
    await onTab(page, 'All')
    await expect(options(page).first()).toHaveAccessibleName(/^New task/)
    await expect(options(page).first()).toHaveAttribute('aria-selected', 'true')
    const groups = await palette(page).locator('[cmdk-group-heading]').allTextContents()
    expect(groups).toEqual(['Actions', 'Pages', 'Recent tasks'])
    const recent = palette(page).getByRole('group', { name: 'Recent tasks' }).getByRole('option')
    await expect(recent).toHaveCount(3)
    for (const row of await recent.all()) await expect(row).toContainText(/(now|\d+[mhd]|Yesterday|[A-Z][a-z]{2} \d+)$/)
    await expect(options(page).last()).toHaveAttribute('data-value', /^chat:/)
    await expect(options(page).filter({ hasText: 'Members' })).toHaveCount(0)
    await expect(palette(page).getByText('Navigate')).toBeVisible()
    await noCutRows(palette(page).locator('[cmdk-list]'))
    await shot(page, `palette-all-${scheme}`)

    // Typing on All brings the settings pages in.
    await input(page).fill('members')
    await expect(options(page).filter({ hasText: 'Members' })).toHaveCount(1)
    await input(page).fill('')

    // Tab: Pages, with focus still in the field and its first row selected; typing keeps working.
    await page.keyboard.press('Tab')
    await onTab(page, 'Pages')
    await expect(input(page)).toBeFocused()
    await expect(options(page).first()).toHaveAttribute('data-value', 'page:today')
    await expect(options(page).first()).toHaveAttribute('aria-selected', 'true')
    expect(await options(page).evaluateAll(os => os.every(o => o.getAttribute('data-value')?.startsWith('page:')))).toBe(true)

    // Tab: Tasks, every task newest first, searchable.
    await page.keyboard.press('Tab')
    await onTab(page, 'Tasks')
    expect(await options(page).count()).toBeGreaterThan(3)
    expect(await options(page).evaluateAll(os => os.every(o => o.getAttribute('data-value')?.startsWith('chat:')))).toBe(true)
    await page.keyboard.type('refunds jump')
    await expect(options(page)).toHaveCount(1)
    await expect(options(page).first()).toContainText('Why did refunds jump?')
    await noCutRows(palette(page).locator('[cmdk-list]'))
    await shot(page, `palette-tasks-${scheme}`)

    // Tab: Settings keeps the search, which matches no setting: the empty state names the tab.
    await page.keyboard.press('Tab')
    await onTab(page, 'Settings')
    await expect(palette(page).getByText('No settings match.')).toBeVisible()
    await input(page).fill('')
    await expect(options(page).filter({ hasText: 'Members' })).toHaveCount(1)
    expect(await options(page).evaluateAll(os => os.every(o => o.getAttribute('data-value')?.startsWith('settings:')))).toBe(true)

    // Shift+Tab walks back; a click picks a tab and leaves focus in the field.
    await page.keyboard.press('Shift+Tab')
    await onTab(page, 'Tasks')
    await tab(page, 'Actions').click()
    await onTab(page, 'Actions')
    await expect(input(page)).toBeFocused()
    expect(await options(page).evaluateAll(os => os.map(o => o.getAttribute('data-value')))).toEqual(['action:new-chat', 'action:theme', 'action:reset'])
    // Tab from the last tab wraps to All.
    await page.keyboard.press('Tab')
    await onTab(page, 'All')

    // Closing and reopening starts over: All, an empty field, New task selected.
    await page.keyboard.press('Tab')
    await page.keyboard.type('xyz')
    await page.keyboard.press('Escape')
    await expect(palette(page)).toHaveCount(0)
    await page.keyboard.press('ControlOrMeta+k')
    await onTab(page, 'All')
    await expect(input(page)).toHaveValue('')
    await expect(options(page).first()).toHaveAttribute('aria-selected', 'true')
    await expect(options(page).first()).toHaveAccessibleName(/^New task/)
  })
}
