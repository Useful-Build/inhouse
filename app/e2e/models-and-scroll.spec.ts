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
/** A mode's one menu, by what its button says the mode runs on. */
const runs = (page: Page, mode: string, on: string) => page.getByRole('button', { name: `Model and thinking for ${mode}: ${on}`, exact: true })
const modeSwitch = (page: Page, mode: string) => page.getByRole('switch', { name: mode, exact: true })
const makeDefault = (page: Page, mode: string) => page.getByRole('button', { name: `Make default: ${mode}`, exact: true })
const expectDefault = (page: Page, mode: string) => expect(makeDefault(page, mode)).toHaveAttribute('aria-pressed', 'true')
const box = async (loc: ReturnType<Page['locator']>) => { const b = await loc.boundingBox(); expect(b).not.toBeNull(); return b! }

test('Models: Expert, Smart and Fast with Smart default; switching one off hides it; effort persists and Reset demo clears it', async ({ page }) => {
  await start(page)
  await picker(page, 'Smart').click()
  const items = page.getByRole('menuitemradio')
  await expect(items).toHaveCount(3)
  await expect(items.nth(0)).toContainText('Expert')
  await expect(items.nth(0)).toContainText('Opus 5.6 · Extra high')
  await expect(items.nth(0)).toContainText('Hard problems. Costs the most.')
  await expect(items.nth(1)).toContainText('Smart')
  await expect(items.nth(1)).toContainText(/Opus 5\.6 · Medium.*Best for everyday work\./)
  await expect(items.nth(2)).toContainText('Fast')
  await expect(items.nth(2)).toContainText(/Sonnet 5\.6 · Medium.*Quick questions\. Costs the least\./)
  await expect(items.nth(1)).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByText('Admins choose which models the team can use, in Settings.')).toBeVisible()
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
  await expect(page.getByRole('menuitemradio')).toHaveCount(2)
  await expect(page.getByRole('menuitemradio', { name: /Expert/ })).toHaveCount(0)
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
  const items = page.getByRole('menuitemradio')
  await expect(items).toHaveText([/^Expert.*Fable 5\.2 · Extra high/, /^Smart.*Opus 5\.6 · Medium/])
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
