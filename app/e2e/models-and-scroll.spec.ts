// The three modes, the Models settings page, and scrolling that keeps side menus put.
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
const modeMenu = (page: Page) => page.getByRole('dialog', { name: 'Model', exact: true })
const modes = (page: Page) => modeMenu(page).getByRole('radio')
const effort = (page: Page, mode: string, value: string) => page.getByRole('combobox', { name: `Thinking for ${mode}: ${value}`, exact: true })
const model = (page: Page, mode: string, value: string) => page.getByRole('combobox', { name: `Model for ${mode}: ${value}`, exact: true })
const modeSwitch = (page: Page, mode: string) => page.getByRole('switch', { name: mode, exact: true })
const defaultDot = (page: Page, mode: string) => page.getByRole('radio', { name: `Make ${mode} the default`, exact: true })
const box = async (loc: ReturnType<Page['locator']>) => { const b = await loc.boundingBox(); expect(b).not.toBeNull(); return b! }

test('Models: Expert, Smart and Fast with Smart default; switching one off hides it; effort persists and Reset demo clears it', async ({ page }) => {
  await start(page)
  await picker(page, 'Smart').click()
  const items = modes(page)
  await expect(items).toHaveText(['Fast', 'Smart', 'Expert'])
  await expect(items.nth(0)).toHaveAccessibleDescription('Quick questions. Costs the least.')
  await expect(items.nth(1)).toHaveAccessibleDescription('Best for everyday work.')
  await expect(items.nth(2)).toHaveAccessibleDescription('Hard problems. Costs the most.')
  await expect(items.nth(1)).toBeChecked()
  // What each runs on is the Models page's to say.
  await expect(modeMenu(page)).not.toContainText(/Opus|Sonnet|Admins/)
  await keep(page, '1440-mode-picker')
  await page.keyboard.press('Escape')

  // The page: three rows in order, their defaults, and every one on.
  await page.goto('/?demo#/settings/team-modes')
  await expect(page.getByRole('heading', { name: 'Models', level: 1 })).toBeVisible()
  await expect(effort(page, 'Expert', 'Extra high')).toBeVisible()
  await expect(effort(page, 'Smart', 'Medium')).toBeVisible()
  await expect(effort(page, 'Fast', 'Medium')).toBeVisible()
  for (const m of ['Expert', 'Smart', 'Fast']) await expect(modeSwitch(page, m)).toHaveAttribute('aria-checked', 'true')
  const tasks = page.getByRole('radiogroup', { name: 'Default task model', exact: true })
  await expect(tasks.locator('[data-model]')).toHaveCount(3)
  for (const [i, m] of ['Expert', 'Smart', 'Fast'].entries()) await expect(tasks.locator('[data-model]').nth(i)).toHaveAttribute('data-setting', m)
  await expect(defaultDot(page, 'Smart')).toBeChecked()
  await expect(tasks).toContainText('Hard problems and long jobs. Costs the most.')
  await keep(page, '1440-thinking-modes-page')

  // Turning the default off asks which one takes over; Cancel leaves both as they were.
  await modeSwitch(page, 'Smart').click()
  const turnOff = page.getByRole('dialog', { name: 'Turn off Smart?', exact: true })
  await expect(turnOff.getByRole('radiogroup', { name: 'New default' }).getByRole('radio')).toHaveCount(2)
  await expect(turnOff.getByRole('radio', { name: 'Fast', exact: true })).toBeChecked()
  await turnOff.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(turnOff).toHaveCount(0)
  await expect(modeSwitch(page, 'Smart')).toBeChecked()
  await expect(defaultDot(page, 'Smart')).toBeChecked()

  // Switch Expert off: it leaves the picker, and can't be the default.
  await modeSwitch(page, 'Expert').click()
  await expect(modeSwitch(page, 'Expert')).toHaveAttribute('aria-checked', 'false')
  await expect(tasks.getByRole('radio', { name: /^Make .+ the default$/ })).toHaveCount(2)
  await expect(defaultDot(page, 'Expert')).toHaveCount(0)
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
  await expect(modes(page)).toHaveText(['Fast', 'Smart'])
  await page.keyboard.press('Escape')

  // Effort persists across a reload.
  await page.goto('/?demo#/settings/team-modes')
  await effort(page, 'Smart', 'Medium').click()
  await expect(page.getByRole('option')).toHaveCount(5)
  for (const o of ['Low', 'Medium', 'High', 'Extra high', 'Highest']) await expect(page.getByRole('option', { name: o, exact: true })).toBeVisible()
  await page.getByRole('option', { name: 'Highest' }).click()
  await expect(effort(page, 'Smart', 'Highest')).toBeVisible()
  await page.reload()
  await expect(effort(page, 'Smart', 'Highest')).toBeVisible()
  await expect(modeSwitch(page, 'Expert')).toHaveAttribute('aria-checked', 'false')

  // Reset demo clears all of it.
  await page.getByRole('button', { name: /Demo switches/ }).click()
  await page.getByRole('button', { name: 'Reset demo', exact: true }).click()
  await expect(picker(page, 'Smart')).toBeVisible()
  await page.goto('/?demo#/settings/team-modes')
  await expect(effort(page, 'Smart', 'Medium')).toBeVisible()
  await expect(modeSwitch(page, 'Expert')).toHaveAttribute('aria-checked', 'true')
  await expect(defaultDot(page, 'Smart')).toBeChecked()
})

test('An Admin gives Expert another model: the column saves it, the message box says so and no other mode changes; a mode that is off has no choice', async ({ page }) => {
  await start(page, '#/settings/team-modes')
  for (const [m, on] of [['Expert', 'Opus 5.6'], ['Smart', 'Opus 5.6'], ['Fast', 'Sonnet 5.6']] as const) await expect(model(page, m, on)).toBeVisible()
  await model(page, 'Expert', 'Opus 5.6').click()
  await expect(page.getByRole('option')).toHaveText([/^Fable 5\.2/, /^Opus 5\.6/, /^Sonnet 5\.6/])
  await keep(page, '1440-model-picker-open')
  await page.getByRole('option', { name: /^Fable 5\.2/ }).click()
  await expect(model(page, 'Expert', 'Fable 5.2')).toBeVisible()
  await expect(effort(page, 'Expert', 'Extra high')).toBeVisible()
  await modeSwitch(page, 'Fast').click()
  await expect(page.getByRole('combobox', { name: /^Model for Fast/ })).toHaveCount(0)

  await page.goto('/?demo#/today')
  await picker(page, 'Smart').click()
  await expect(modes(page)).toHaveText(['Smart', 'Expert'])
  // On another model its cost is no longer the most.
  await expect(modes(page).nth(1)).toHaveAccessibleDescription('Hard problems.')
  await expect(modes(page).nth(0)).toHaveAccessibleDescription('Best for everyday work.')
})

test('The mode picker: drag, a press and the keys pick; a mode that is off leaves no hole, and with one left there is no menu', async ({ page }) => {
  await start(page)
  await picker(page, 'Smart').click()
  const track = page.locator('[data-mode-switch]'), pill = page.locator('[data-mode-pill]'), glass = page.locator('[data-mode-glass]')
  await atRest(page)
  const places = async () => { const t = await box(track), p = await box(pill), m = await box(modeMenu(page)); return { track: [t.width, t.height], pill: [p.width, p.height], from: p.x - t.x, menu: m.width } }
  await expect.poll(places).toEqual({ track: [240, 34], pill: [78, 28], from: 81, menu: 256 })
  await expect(glass).toHaveCSS('opacity', '0')

  // Held, the pill is glass; dragged to Expert it picks it, lands there and is plain again.
  const composer = await box(page.locator('[data-composer]'))
  const from = await box(pill)
  await page.mouse.move(from.x + 39, from.y + 14)
  await page.mouse.down()
  await expect(glass).toHaveCSS('opacity', '1')
  await page.mouse.move(from.x + 78, from.y + 14, { steps: 8 })
  await keep(page, '1440-mode-picker-glass')
  await page.mouse.move(from.x + 117, from.y + 14, { steps: 8 })
  await expect(picker(page, 'Expert')).toBeVisible()
  await page.mouse.up()
  await expect(glass).toHaveCSS('opacity', '0')
  await expect.poll(async () => (await places()).from).toBe(159)
  await expect.poll(() => box(page.locator('[data-composer]'))).toEqual(composer)

  // A press on a word, then the keys; Enter closes it.
  await modes(page).nth(0).click()
  await expect(picker(page, 'Fast')).toBeVisible()
  await page.keyboard.press('End')
  await expect(modes(page).nth(2)).toBeFocused()
  await expect(picker(page, 'Expert')).toBeVisible()
  await page.keyboard.press('Home')
  await page.keyboard.press('ArrowRight')
  await expect(modes(page).nth(1)).toBeChecked()
  await page.keyboard.press('Enter')
  await expect(modeMenu(page)).toHaveCount(0)
  await expect(picker(page, 'Smart')).toBeFocused()

  await page.goto('/?demo#/settings/team-modes')
  await modeSwitch(page, 'Expert').click()
  await expect(modeSwitch(page, 'Expert')).not.toBeChecked()
  await page.goto('/?demo#/today')
  await picker(page, 'Smart').click()
  await atRest(page)
  await expect.poll(async () => (await places()).track).toEqual([162, 34])
  await page.keyboard.press('Escape')

  await page.goto('/?demo#/settings/team-modes')
  await modeSwitch(page, 'Fast').click()
  await expect(modeSwitch(page, 'Fast')).not.toBeChecked()
  await page.goto('/?demo#/today')
  await expect(page.locator('[data-composer-model]')).toHaveText('Model: Smart')
  await expect(picker(page, 'Smart')).toHaveCount(0)
})

test('Settings search finds Models by its name, effort, Thinking effort and each mode label', async ({ page }) => {
  await start(page, '#/settings/you-general')
  const search = page.getByRole('searchbox', { name: 'Search settings' })
  const menu = page.getByRole('navigation', { name: 'Settings' })
  for (const q of ['Models', 'effort', 'Thinking effort', 'Expert', 'Smart', 'Fast']) {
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
  // Three for tasks and seven for images.
  await expect(page.locator('[data-model]')).toHaveCount(10)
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
