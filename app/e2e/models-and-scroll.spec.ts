// The three modes, the Models settings page, and scrolling that keeps side menus put.
import { expect, fxFor, test } from './support/fx.js'
import { libraryTitle, placeButton } from './support/library.js'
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
/** A mode's one menu, by what its button says the mode runs on. */
const runs = (page: Page, mode: string, on: string) => page.getByRole('button', { name: `Model and thinking for ${mode}: ${on}`, exact: true })
const modeMenu = (page: Page) => page.getByRole('dialog', { name: 'Model', exact: true })
const modes = (page: Page) => modeMenu(page).getByRole('radio')
const modeSwitch = (page: Page, mode: string) => page.getByRole('switch', { name: mode, exact: true })
const makeDefault = (page: Page, mode: string) => page.getByRole('button', { name: `Make default: ${mode}`, exact: true })
const expectDefault = (page: Page, mode: string) => expect(makeDefault(page, mode)).toHaveAttribute('aria-pressed', 'true')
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

  // The page: three cards in the message box's order, their defaults, and every one on.
  await page.goto('/?demo#/settings/team-modes')
  await expect(page.getByRole('heading', { name: 'Models', level: 1 })).toBeVisible()
  await expect(runs(page, 'Expert', 'Opus 5.6 Extra high')).toBeVisible()
  await expect(runs(page, 'Smart', 'Opus 5.6 Medium')).toBeVisible()
  await expect(runs(page, 'Fast', 'Sonnet 5.6 Medium')).toBeVisible()
  for (const m of ['Expert', 'Smart', 'Fast']) await expect(modeSwitch(page, m)).toHaveAttribute('aria-checked', 'true')
  const tasks = page.getByRole('group', { name: 'Task models', exact: true })
  await expect(tasks.locator('[data-model]')).toHaveCount(3)
  for (const [i, m] of ['Fast', 'Smart', 'Expert'].entries()) await expect(tasks.locator('[data-model]').nth(i)).toHaveAttribute('data-setting', m)
  await expectDefault(page, 'Smart')
  await expect(page.getByText('New tasks start on Smart. Anyone can pick another in the message box.', { exact: true })).toBeVisible()
  await expect(tasks).toContainText('Hard problems and long jobs. Costs the most.')
  // The ring is on the default's card, edge to edge.
  const onCard = async (mode: string) => {
    await expect.poll(async () => {
      const [ring, card] = [await box(tasks.locator('[data-default-ring]')), await box(tasks.locator(`[data-setting="${mode}"]`))]
      return Math.max(Math.abs(ring.x - card.x), Math.abs(ring.y - card.y), Math.abs(ring.width - card.width), Math.abs(ring.height - card.height))
    }, { message: `the ring on ${mode}` }).toBeLessThanOrEqual(1)
  }
  await onCard('Smart')
  await keep(page, '1440-thinking-modes-page')

  // Turning the default off asks which one takes over; Cancel leaves both as they were.
  await modeSwitch(page, 'Smart').click()
  const turnOff = page.getByRole('dialog', { name: 'Turn off Smart?', exact: true })
  await expect(turnOff.getByRole('radiogroup', { name: 'New default' }).getByRole('radio')).toHaveCount(2)
  await expect(turnOff.getByRole('radio', { name: 'Fast', exact: true })).toBeChecked()
  await turnOff.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(turnOff).toHaveCount(0)
  await expect(modeSwitch(page, 'Smart')).toBeChecked()
  await expectDefault(page, 'Smart')

  // Switch Expert off: it leaves the picker, and can't be the default.
  await modeSwitch(page, 'Expert').click()
  await expect(modeSwitch(page, 'Expert')).toHaveAttribute('aria-checked', 'false')
  await expect(tasks.getByRole('button', { name: /^Make default: / })).toHaveCount(2)
  await expect(makeDefault(page, 'Expert')).toHaveCount(0)
  await expect(tasks.locator('[data-setting="Expert"]')).toContainText('Off. Nobody can pick it.')
  // Another default: turning that one off is what asks now.
  await makeDefault(page, 'Fast').click()
  await expectDefault(page, 'Fast')
  await expect(makeDefault(page, 'Smart')).toHaveAttribute('aria-pressed', 'false')
  await onCard('Fast')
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
  await runs(page, 'Smart', 'Opus 5.6 Medium').click()
  const levels = page.getByRole('group', { name: 'Thinking', exact: true }).getByRole('menuitemradio')
  await expect(levels).toHaveCount(5)
  for (const [i, o] of ['Low', 'Medium', 'High', 'Extra high', 'Highest'].entries()) await expect(levels.nth(i)).toHaveAccessibleName(o)
  await levels.nth(4).click()
  await expect(levels.nth(4)).toBeChecked()
  await page.keyboard.press('Escape')
  await expect(runs(page, 'Smart', 'Opus 5.6 Highest')).toBeVisible()
  await page.reload()
  await expect(runs(page, 'Smart', 'Opus 5.6 Highest')).toBeVisible()
  await expect(modeSwitch(page, 'Expert')).toHaveAttribute('aria-checked', 'false')

  // Reset demo clears all of it.
  await page.getByRole('button', { name: /Demo switches/ }).click()
  await page.getByRole('button', { name: 'Reset demo', exact: true }).click()
  await expect(picker(page, 'Smart')).toBeVisible()
  await page.goto('/?demo#/settings/team-modes')
  await expect(runs(page, 'Smart', 'Opus 5.6 Medium')).toBeVisible()
  await expect(modeSwitch(page, 'Expert')).toHaveAttribute('aria-checked', 'true')
  await expectDefault(page, 'Smart')
})

test('An Admin gives Expert another model: its menu saves it, the message box says so and no other mode changes; a mode that is off has no choice', async ({ page }) => {
  await start(page, '#/settings/team-modes')
  for (const [m, on] of [['Expert', 'Opus 5.6 Extra high'], ['Smart', 'Opus 5.6 Medium'], ['Fast', 'Sonnet 5.6 Medium']] as const) await expect(runs(page, m, on)).toBeVisible()
  await runs(page, 'Expert', 'Opus 5.6 Extra high').click()
  const offered = page.getByRole('group', { name: 'Model', exact: true }).getByRole('menuitemradio')
  await expect(offered).toHaveText([/^Fable 5\.2/, /^Opus 5\.6/, /^Sonnet 5\.6/])
  await keep(page, '1440-model-picker-open')
  await offered.first().click()
  await expect(offered.first()).toBeChecked()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(runs(page, 'Expert', 'Fable 5.2 Extra high')).toBeVisible()
  await modeSwitch(page, 'Fast').click()
  await expect(page.getByRole('button', { name: /^Model and thinking for Fast/ })).toHaveCount(0)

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

test('Scrolling at 1440: the settings menu, the Library header and the sidebar stay put while only the content scrolls', async ({ page }) => {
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

  // Library: the title row and its icons stay, the files scroll. The sidebar is whole again here.
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/?demo#/library')
  const folder = placeButton(page)
  const title = libraryTitle(page)
  await showAll(page, page.getByRole('list', { name: 'Files' }).getByRole('listitem'))
  const files = page.getByRole('list', { name: 'Files' }).locator('xpath=..')
  await atRest(page)
  const [folderBefore, titleBefore, wholeBefore] = [await box(folder), await box(title), await box(sidebar)]
  expect(await files.evaluate(el => el.scrollHeight > el.clientHeight + 200)).toBe(true)
  await files.evaluate(el => { el.scrollTop = el.scrollHeight })
  await expect.poll(() => files.evaluate(el => el.scrollTop)).toBeGreaterThan(200)
  expect(await box(folder)).toEqual(folderBefore)
  expect(await box(title)).toEqual(titleBefore)
  expect(await box(sidebar)).toEqual(wholeBefore)
  expect(await page.locator('main').evaluate(el => el.scrollTop)).toBe(0)
  await expect(folder).toBeInViewport()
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
