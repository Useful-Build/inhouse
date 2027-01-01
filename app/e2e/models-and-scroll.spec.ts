// The four models, the Models settings page, and scrolling that keeps side menus put.
import { expect, fxFor, test } from './support/fx.js'
import type { Page } from '@playwright/test'
import { atRest } from './states.js'
import { showAll } from './support/show-all.js'

async function start(page: Page, hash = '#/today') {
  await fxFor(page, undefined).seed({ demo: { ambient: 'Always' } })
  await page.goto('/?demo' + hash)
}

const out = process.env.VERIFY_DIR ?? 'e2e-artifacts'
const keep = async (page: Page, name: string, fullPage = false) => { await atRest(page); await page.screenshot({ path: `${out}/${name}.png`, fullPage }) }
const picker = (page: Page, label: string) => page.getByRole('button', { name: `Model: ${label}` })
const effort = (page: Page, mode: string, value: string) => page.getByRole('combobox', { name: `Thinking for ${mode}: ${value}`, exact: true })
const model = (page: Page, mode: string, value: string) => page.getByRole('combobox', { name: `Model for ${mode}: ${value}`, exact: true })
const modeSwitch = (page: Page, mode: string) => page.getByRole('switch', { name: mode, exact: true })
const defaultDot = (page: Page, mode: string) => page.getByRole('radio', { name: `Make ${mode} the default`, exact: true })
const box = async (loc: ReturnType<Page['locator']>) => { const b = await loc.boundingBox(); expect(b).not.toBeNull(); return b! }

test('Models: Max, Smart, Fast and Instant with Smart default; switching one off hides it; effort persists and Reset demo clears it', async ({ page }) => {
  await start(page)
  await picker(page, 'Smart').click()
  const items = page.getByRole('menuitemradio')
  await expect(items).toHaveCount(4)
  await expect(items.nth(0)).toContainText('Max')
  await expect(items.nth(0)).toContainText('Opus 5.6 · Extra high')
  await expect(items.nth(0)).toContainText('Complex problems and long jobs · Highest cost')
  await expect(items.nth(1)).toContainText('Smart')
  await expect(items.nth(1)).toContainText(/Opus 5\.6 · Medium.*Best for everyday work/)
  await expect(items.nth(2)).toContainText('Fast')
  await expect(items.nth(2)).toContainText(/Sonnet 5\.6 · Medium.*Quick, reliable answers · Lower cost/)
  await expect(items.nth(3)).toContainText('Instant')
  await expect(items.nth(3)).toContainText(/Haiku 5\.5 · Low.*Simple lookups and sorting · Lowest cost/)
  await expect(items.nth(1)).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByText('Admins choose which models the team can use, in Settings.')).toBeVisible()
  await keep(page, '1440-mode-picker')
  await page.keyboard.press('Escape')

  // The page: four rows in order, their defaults, and every one on.
  await page.goto('/?demo#/settings/team-modes')
  await expect(page.getByRole('heading', { name: 'Models', level: 1 })).toBeVisible()
  await expect(effort(page, 'Max', 'Extra high')).toBeVisible()
  await expect(effort(page, 'Smart', 'Medium')).toBeVisible()
  await expect(effort(page, 'Fast', 'Medium')).toBeVisible()
  await expect(effort(page, 'Instant', 'Low')).toBeVisible()
  for (const m of ['Max', 'Smart', 'Fast', 'Instant']) await expect(modeSwitch(page, m)).toHaveAttribute('aria-checked', 'true')
  const tasks = page.getByRole('radiogroup', { name: 'Default task model', exact: true })
  await expect(tasks.locator('[data-model]')).toHaveCount(4)
  for (const [i, m] of ['Max', 'Smart', 'Fast', 'Instant'].entries()) await expect(tasks.locator('[data-model]').nth(i)).toHaveAttribute('data-setting', m)
  await expect(defaultDot(page, 'Smart')).toBeChecked()
  await keep(page, '1440-thinking-modes-page')

  // Turning the default off asks which one takes over; Cancel leaves both as they were.
  await modeSwitch(page, 'Smart').click()
  const turnOff = page.getByRole('dialog', { name: 'Turn off Smart?', exact: true })
  await expect(turnOff.getByRole('radiogroup', { name: 'New default' }).getByRole('radio')).toHaveCount(3)
  await expect(turnOff.getByRole('radio', { name: 'Fast', exact: true })).toBeChecked()
  await turnOff.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(turnOff).toHaveCount(0)
  await expect(modeSwitch(page, 'Smart')).toBeChecked()
  await expect(defaultDot(page, 'Smart')).toBeChecked()

  // Switch Instant off: it leaves the picker, and can't be the default.
  await modeSwitch(page, 'Instant').click()
  await expect(modeSwitch(page, 'Instant')).toHaveAttribute('aria-checked', 'false')
  await expect(tasks.getByRole('radio', { name: /^Make .+ the default$/ })).toHaveCount(3)
  await expect(defaultDot(page, 'Instant')).toHaveCount(0)
  // Another default: turning that one off is what asks now.
  await defaultDot(page, 'Fast').click()
  await expect(defaultDot(page, 'Fast')).toBeChecked()
  await expect(defaultDot(page, 'Smart')).not.toBeChecked()
  await modeSwitch(page, 'Fast').click()
  await expect(page.getByRole('dialog', { name: 'Turn off Fast?', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(modeSwitch(page, 'Fast')).toBeChecked()
  await page.goto('/?demo#/today')
  await expect(picker(page, 'Fast')).toBeVisible()
  await picker(page, 'Fast').click()
  await expect(page.getByRole('menuitemradio')).toHaveCount(3)
  await expect(page.getByRole('menuitemradio', { name: /Instant/ })).toHaveCount(0)
  await page.keyboard.press('Escape')

  // Effort persists across a reload.
  await page.goto('/?demo#/settings/team-modes')
  await effort(page, 'Max', 'Extra high').click()
  await expect(page.getByRole('option')).toHaveCount(5)
  for (const o of ['Low', 'Medium', 'High', 'Extra high', 'Highest']) await expect(page.getByRole('option', { name: o, exact: true })).toBeVisible()
  await page.getByRole('option', { name: 'Highest' }).click()
  await expect(effort(page, 'Max', 'Highest')).toBeVisible()
  await page.reload()
  await expect(effort(page, 'Max', 'Highest')).toBeVisible()
  await expect(modeSwitch(page, 'Instant')).toHaveAttribute('aria-checked', 'false')

  // Reset demo clears all of it.
  await page.getByRole('button', { name: /Demo switches/ }).click()
  await page.getByRole('button', { name: 'Reset demo', exact: true }).click()
  await expect(picker(page, 'Smart')).toBeVisible()
  await page.goto('/?demo#/settings/team-modes')
  await expect(effort(page, 'Max', 'Extra high')).toBeVisible()
  await expect(modeSwitch(page, 'Instant')).toHaveAttribute('aria-checked', 'true')
  await expect(defaultDot(page, 'Smart')).toBeChecked()
})

test('An Admin gives Max another model: the column saves it, the message box says so and no other mode changes; a mode that is off has no choice', async ({ page }) => {
  await start(page, '#/settings/team-modes')
  for (const [m, on] of [['Max', 'Opus 5.6'], ['Smart', 'Opus 5.6'], ['Fast', 'Sonnet 5.6'], ['Instant', 'Haiku 5.5']] as const) await expect(model(page, m, on)).toBeVisible()
  await model(page, 'Max', 'Opus 5.6').click()
  await expect(page.getByRole('option')).toHaveText([/^Fable 5\.2/, /^Opus 5\.6/, /^Sonnet 5\.6/, /^Haiku 5\.5/])
  await keep(page, '1440-model-picker-open')
  await page.getByRole('option', { name: /^Fable 5\.2/ }).click()
  await expect(model(page, 'Max', 'Fable 5.2')).toBeVisible()
  await expect(effort(page, 'Max', 'Extra high')).toBeVisible()
  await modeSwitch(page, 'Instant').click()
  await expect(page.getByRole('combobox', { name: /^Model for Instant/ })).toHaveCount(0)

  await page.goto('/?demo#/today')
  await picker(page, 'Smart').click()
  const items = page.getByRole('menuitemradio')
  await expect(items).toHaveText([/^Max.*Fable 5\.2 · Extra high/, /^Smart.*Opus 5\.6 · Medium/, /^Fast.*Sonnet 5\.6 · Medium/])
})

test('Settings search finds Models by its name, effort, Thinking effort and each mode label', async ({ page }) => {
  await start(page, '#/settings/you-general')
  const search = page.getByRole('searchbox', { name: 'Search settings' })
  const menu = page.getByRole('navigation', { name: 'Settings' })
  for (const q of ['Models', 'effort', 'Thinking effort', 'Max', 'Smart', 'Fast', 'Instant']) {
    await search.fill(q)
    await expect(menu.getByRole('button', { name: /Models/ }), q).toBeVisible()
  }
  await search.fill('Default model')
  await expect(menu.getByRole('button', { name: /Models/ })).toBeVisible()
  await expect(menu.getByRole('button', { name: 'Account', exact: true })).toHaveCount(0)
})

test('Scrolling at 1440: the settings menu, the Library places panel and the sidebar stay put while only the content scrolls', async ({ page }) => {
  // Settings: its longest page, scrolled to the bottom, in a window short enough for it to have a long way to go.
  await page.setViewportSize({ width: 1440, height: 640 })
  await start(page, '#/settings/team-modes')
  const nav = page.getByRole('navigation', { name: 'Settings' })
  const first = nav.getByRole('button', { name: 'Account' })
  const content = page.locator('[data-settings-content]')
  const last = page.locator('[data-setting="Background removal"]')
  // Four for tasks and seven for images.
  await expect(page.locator('[data-model]')).toHaveCount(11)
  await expect(last).toBeAttached()
  await atRest(page)
  const sidebar = page.getByRole('complementary', { name: 'Sidebar' })
  const [firstBefore, sideBefore] = [await box(first), await box(sidebar)]
  expect(await content.evaluate(el => el.scrollHeight > el.clientHeight + 200)).toBe(true)
  await content.evaluate(el => { el.scrollTop = el.scrollHeight })
  await expect.poll(() => content.evaluate(el => el.scrollTop)).toBeGreaterThan(200)
  expect(await box(first)).toEqual(firstBefore)
  expect(await box(sidebar)).toEqual(sideBefore)
  expect(await page.locator('main').evaluate(el => el.scrollTop)).toBe(0)
  expect(await page.evaluate(() => document.documentElement.scrollTop)).toBe(0)
  await expect(first).toBeInViewport()
  await expect(last).toBeInViewport()
  await keep(page, '1440-settings-scrolled')

  // Each settings page keeps its own scroll position.
  await nav.getByRole('button', { name: 'Change history' }).click()
  await expect.poll(() => content.evaluate(el => el.scrollTop)).toBe(0)
  await nav.getByRole('button', { name: 'Models' }).click()
  await expect.poll(() => content.evaluate(el => el.scrollTop)).toBeGreaterThan(200)

  // Library: the places panel and the title row stay, the files scroll. The sidebar is whole again here.
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/?demo#/library')
  const places = page.getByRole('complementary', { name: 'Places' })
  const all = places.getByRole('button', { name: /All files/ })
  const title = page.getByRole('heading', { level: 1, name: 'All files' })
  await showAll(page, page.getByRole('list', { name: 'Files' }).getByRole('listitem'))
  const files = page.getByRole('list', { name: 'Files' }).locator('xpath=..')
  await atRest(page)
  const [allBefore, titleBefore, wholeBefore] = [await box(all), await box(title), await box(sidebar)]
  expect(await files.evaluate(el => el.scrollHeight > el.clientHeight + 200)).toBe(true)
  await files.evaluate(el => { el.scrollTop = el.scrollHeight })
  await expect.poll(() => files.evaluate(el => el.scrollTop)).toBeGreaterThan(200)
  expect(await box(all)).toEqual(allBefore)
  expect(await box(title)).toEqual(titleBefore)
  expect(await box(sidebar)).toEqual(wholeBefore)
  expect(await page.locator('main').evaluate(el => el.scrollTop)).toBe(0)
  await expect(all).toBeInViewport()
  await keep(page, '1440-library-scrolled')
})

// Other pages: the sidebar stays where it is while main scrolls.
for (const [name, hash] of [['today', '#/today'], ['tool-shopify', '#/tools/shopify'], ['chat', '#/chats/refunds'], ['chats-all', '#/chats/all']] as const) {
  test(`Scrolling at 1440: the sidebar stays put on ${name}`, async ({ page }) => {
    await start(page, hash)
    await atRest(page)
    const sidebar = page.getByRole('complementary', { name: 'Sidebar' })
    const before = await box(sidebar)
    await page.locator('main').evaluate(el => { el.scrollTop = el.scrollHeight })
    await page.evaluate(() => document.querySelectorAll('main *').forEach(el => { if (el.scrollHeight > el.clientHeight + 40 && /auto|scroll/.test(getComputedStyle(el).overflowY)) el.scrollTop = el.scrollHeight }))
    expect(await box(sidebar)).toEqual(before)
    expect(await page.evaluate(() => document.documentElement.scrollTop)).toBe(0)
    await keep(page, `1440-${name}-scrolled`)
  })
}
