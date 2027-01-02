// Settings beside the app (desktop): the sidebar steps back to its icons, Settings' own menu stands next to it, and the page
// scrolls on its own. It would fail if:
//  - the three didn't sit side by side, or anything scrolled sideways, at 1440 or 1024;
//  - beside the expanded sidebar a page scrolled sideways, or a table squeezed its names away;
//  - Settings changed the sidebar a person had chosen, by its button, its shortcut or by leaving;
//  - the sidebar couldn't be expanded from Settings, or an expand there outlived the visit;
//  - the menu and the page moved together, or the page around them scrolled and took the menu with it;
//  - a setting found by the search opened at the wrong place, or unlit;
//  - a typed name wasn't saved, said so nowhere, or Escape didn't bring the saved one back;
//  - an image model's default, quality or switch, or the images a day, wasn't kept, or the default could be turned off with nothing to take over;
//  - one page's switches had another "on" colour than the rest;
//  - a "..." menu pressed again while it fades out closed at once in place of opening.
import { expect, test, type Fx } from './support/fx.js'
import type { Page } from '@playwright/test'
import { noSidewaysScroll } from './support/checks.js'
import { main, savedMark } from './support/settings.js'
import { atRest, pointerAway } from './states.js'

const PAGES = ['Account', 'Auto-approvals', 'General', 'Members', 'Models', 'Web access', 'Notifications', 'Spending', 'Data and privacy', 'Change history']

const side = (page: Page) => page.getByRole('complementary', { name: 'Sidebar' })
const nav = (page: Page) => page.getByRole('navigation', { name: 'Settings' })
const content = (page: Page) => page.locator('[data-settings-content]')
const h1 = (page: Page, name: string) => page.getByRole('heading', { level: 1, name, exact: true })
const toggle = (page: Page) => page.getByRole('button', { name: 'Sidebar', exact: true })
const go = (page: Page, hash: string) => page.evaluate(h => { location.hash = h }, hash)
/** Once it has stopped moving. */
const sideWidth = async (page: Page) => { await atRest(page); return Math.round((await side(page).boundingBox())!.width) }

async function start(fx: Fx, hash: string) {
  await fx.seed({})
  await fx.open(hash)
}

for (const width of [1440, 1024]) {
  test(`At ${width} the icons, the Settings menu and the page sit side by side, and no page scrolls sideways`, async ({ fx, page }) => {
    await page.setViewportSize({ width, height: 900 })
    await start(fx, '#/settings/you-general')
    await expect(h1(page, 'Account')).toBeVisible()
    // The sidebar is its icons: no tasks, the button that expands it, and its pages still go by name.
    await expect(side(page).locator('[data-chat-row]')).toHaveCount(0)
    await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false')
    await expect(side(page).getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Today', exact: true })).toBeVisible()
    await expect.poll(async () => {
      const [icons, menu, body] = await Promise.all([side(page), nav(page), content(page)].map(async l => (await l.boundingBox())!))
      return icons!.width < 100 && icons!.x + icons!.width <= menu!.x + 1 && menu!.x + menu!.width <= body!.x + 1 && body!.x + body!.width <= width
    }, { message: 'icons, menu and page, left to right' }).toBe(true)

    // Each page is named as its menu item is.
    await expect(nav(page).locator('button[data-nav-row]')).toHaveCount(PAGES.length)
    for (const name of PAGES) {
      await nav(page).getByRole('button', { name, exact: true }).click()
      await expect(h1(page, name)).toBeVisible()
      await noSidewaysScroll(page)
      await expect.poll(() => content(page).evaluate(el => el.scrollWidth - el.clientWidth), { message: 'the page under the menu' }).toBeLessThanOrEqual(1)
    }

    // The full sidebar beside them, on the widest page.
    await nav(page).getByRole('button', { name: 'Models', exact: true }).click()
    await expect(h1(page, 'Models')).toBeVisible()
    await toggle(page).click()
    await expect(toggle(page)).toHaveAttribute('aria-expanded', 'true')
    await expect(side(page).locator('[data-chat-row]').first()).toBeVisible()
    await atRest(page)
    await noSidewaysScroll(page)
    await expect.poll(() => content(page).evaluate(el => el.scrollWidth - el.clientWidth), { message: 'the page beside the full sidebar' }).toBeLessThanOrEqual(1)
    await page.screenshot({ path: test.info().outputPath(`settings-sidebar-expanded-${width}.png`) })
  })
}

test('In a half-screen window with the sidebar expanded, no page scrolls sideways and every model can be read', async ({ fx, page }) => {
  await page.setViewportSize({ width: 864, height: 900 })
  await start(fx, '#/settings/you-general')
  await toggle(page).click()
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'true')
  await atRest(page)
  for (const name of PAGES) {
    await nav(page).getByRole('button', { name, exact: true }).click()
    await expect(h1(page, name)).toBeVisible()
    await noSidewaysScroll(page)
    await expect.poll(() => content(page).evaluate(el => el.scrollWidth - el.clientWidth), { message: name }).toBeLessThanOrEqual(1)
    if (name !== 'Models') continue
    await expect(page.locator('[data-model]')).toHaveCount(10)
    // The room each model's name and line have, its price and level under them.
    await expect.poll(() => page.locator('[data-model] > div:first-of-type').evaluateAll(els => Math.min(...els.map(el => el.getBoundingClientRect().width))), { message: 'the narrowest name' }).toBeGreaterThan(140)
    await page.screenshot({ path: test.info().outputPath('settings-models-864.png') })
  }
})

test("In a half-screen window with the sidebar expanded, General's rows wrap instead of squeezing their words", async ({ fx, page }) => {
  await page.setViewportSize({ width: 864, height: 900 })
  await start(fx, '#/settings/team-general')
  await expect(h1(page, 'General')).toBeVisible()
  await toggle(page).click()
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'true')
  await atRest(page)
  // Each row's words keep a readable width, and no control runs past its row.
  const rows = content(page).locator('[data-setting]')
  await expect(rows).not.toHaveCount(0)
  await expect.poll(() => rows.evaluateAll(els => els.filter(el => {
    const box = el.getBoundingClientRect()
    const words = el.firstElementChild!.getBoundingClientRect()
    return words.width < 200 || [...el.querySelectorAll('button, input')].some(c => c.getBoundingClientRect().right > box.right + 1)
  }).map(el => el.getAttribute('data-setting'))), { message: 'rows squeezed or overrun' }).toEqual([])
  await page.screenshot({ path: test.info().outputPath('settings-general-864.png') })
})

test('The Settings menu stays where it is on every page, however far the page scrolls', async ({ fx, page }) => {
  await page.setViewportSize({ width: 1440, height: 600 })
  await start(fx, '#/settings/you-general')
  await expect(h1(page, 'Account')).toBeVisible()
  await atRest(page)
  const at = await nav(page).boundingBox()
  for (const name of PAGES) {
    await nav(page).getByRole('button', { name, exact: true }).click()
    await expect(h1(page, name)).toBeVisible()
    await content(page).hover({ position: { x: 5, y: 300 } })
    await page.mouse.wheel(0, 5000)
    await expect.poll(() => content(page).evaluate(el => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop)), { message: `${name} reaches its end` }).toBeLessThanOrEqual(1)
    // A wheel that goes on past the page's end is handed to what is around it, so nothing there may scroll.
    await expect.poll(() => main(page).evaluate(el => { el.scrollTop = 5000; return el.scrollTop }), { message: `nothing around ${name} scrolls` }).toBe(0)
    await expect.poll(() => nav(page).boundingBox(), { message: name }).toEqual(at)
  }
})

test("Leaving Settings brings the person's own sidebar back as it was, open or closed", async ({ fx, page }) => {
  await start(fx, '#/today')
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'true')
  const open = await sideWidth(page)

  await go(page, '#/settings/you-general')
  await expect(h1(page, 'Account')).toBeVisible()
  await expect.poll(() => sideWidth(page)).toBeLessThan(100)
  const icons = await sideWidth(page)
  // Its button is here too, and expands it; so does its shortcut. Neither is the person's choice for the rest of the app.
  await toggle(page).click()
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'true')
  await expect(toggle(page)).toBeFocused()
  await expect.poll(() => sideWidth(page)).toBe(open)
  await page.keyboard.press('ControlOrMeta+\\')
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false')
  await expect.poll(() => sideWidth(page)).toBe(icons)
  await side(page).getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Today', exact: true }).click()
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'true')
  await expect.poll(() => sideWidth(page)).toBe(open)

  // Closed by the person, it's still closed after a visit.
  await toggle(page).click()
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false')
  await go(page, '#/settings/you-general')
  await expect(h1(page, 'Account')).toBeVisible()
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false')
  await toggle(page).click()
  await expect.poll(() => sideWidth(page)).toBe(open)
  await go(page, '#/today')
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false')
  await expect.poll(() => sideWidth(page)).toBe(icons)
})

test('The Settings menu and the page each scroll on their own', async ({ fx, page }) => {
  // A window too short for either.
  await page.setViewportSize({ width: 1440, height: 420 })
  await start(fx, '#/settings/team-modes')
  await expect(page.locator('[data-model]')).toHaveCount(10)
  const top = (el: Element) => el.scrollTop
  const menu = nav(page).locator('xpath=./div[last()]')
  /** How far from its end. */
  const left = (el: Element) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop)
  const over = async (l: typeof menu) => { const b = (await l.boundingBox())!; await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2) }

  await over(content(page))
  await page.mouse.wheel(0, 5000)
  await expect.poll(() => content(page).evaluate(left)).toBeLessThanOrEqual(1)
  expect(await content(page).evaluate(top), 'the page is longer than its window').toBeGreaterThan(200)
  expect(await menu.evaluate(top), 'the menu stays put').toBe(0)
  const read = await content(page).evaluate(top)

  await over(menu)
  await page.mouse.wheel(0, 5000)
  await expect.poll(() => menu.evaluate(left)).toBeLessThanOrEqual(1)
  expect(await menu.evaluate(top), 'the menu is longer than its window').toBeGreaterThan(0)
  await expect(nav(page).getByRole('button', { name: 'Change history', exact: true })).toBeInViewport({ ratio: 1 })
  expect(await content(page).evaluate(top), 'the page stays put').toBe(read)
  // The search box is above what scrolls, so it's always there.
  await expect(page.getByRole('searchbox', { name: 'Search settings' })).toBeInViewport({ ratio: 1 })
  expect(await main(page).evaluate(top), 'nothing around them scrolls').toBe(0)
})

test('The menu search finds a setting and opens its page there, lit for a moment', async ({ fx, page }) => {
  await start(fx, '#/settings/you-general')
  await page.getByRole('searchbox', { name: 'Search settings' }).fill('background removal')
  const hit = nav(page).locator('[data-setting-hit]')
  await expect(hit).toHaveText(['Background removal'])
  await hit.click()
  const row = page.locator('[data-setting="Background removal"]')
  await expect(row).toHaveAttribute('data-lit')
  await expect(row).toBeInViewport({ ratio: 1 })
  await expect(h1(page, 'Models')).toBeVisible()
  await expect(page).toHaveURL(/#\/settings\/team-modes$/)
  await expect(row).not.toHaveAttribute('data-lit')
})

test('A name is saved with a quiet Saved beside it, and Escape puts the saved one back', async ({ fx, page }) => {
  await start(fx, '#/settings/you-general')
  const name = main(page).getByRole('textbox', { name: 'Name', exact: true })
  await expect(name).toHaveValue('Sam Mercer')
  await expect(savedMark(page, 'Name')).toHaveCount(0)
  await name.fill('Samuel Mercer')
  await name.press('Enter')
  await expect(savedMark(page, 'Name')).toBeVisible()
  // In the row and read out, not a toast, and only for a moment.
  await expect(page.locator('[data-toast]')).toHaveCount(0)
  await expect(savedMark(page, 'Name')).toHaveCount(0)

  await name.fill('Somebody else')
  await name.press('Escape')
  await expect(name).toHaveValue('Samuel Mercer')
  await name.blur()
  await expect(savedMark(page, 'Name')).toHaveCount(0)
  await page.reload()
  await expect(name).toHaveValue('Samuel Mercer')
})

test('The image models keep their default, quality, switches and daily limit, and the default hands over before it goes off', async ({ fx, page }) => {
  await start(fx, '#/settings/team-modes')
  const image = (name: string) => main(page).locator('[data-model]').filter({ has: page.getByRole('switch', { name, exact: true }) })
  const isDefault = (name: string) => expect(main(page).getByRole('combobox', { name: `Default image model: ${name}`, exact: true })).toBeVisible()
  const makeDefault = (name: string) => main(page).getByRole('button', { name: `Make default: ${name}`, exact: true })
  await isDefault('FLUX 3.1')
  // The one that starts off: no choice of default, and its price only once it's on.
  await expect(main(page).getByRole('switch', { name: 'Recraft V4.1 Vector', exact: true })).not.toBeChecked()
  await expect(makeDefault('Recraft V4.1 Vector')).toHaveCount(0)
  await expect(image('Recraft V4.1 Vector')).not.toContainText('$')
  await main(page).getByRole('switch', { name: 'Recraft V4.1 Vector', exact: true }).click()
  await expect(image('Recraft V4.1 Vector')).toContainText('$0.08')
  // The button shows on the row under the pointer, and under the keyboard.
  await expect(makeDefault('GPT Image 2.6 Flare')).toHaveCSS('opacity', '0')
  await image('GPT Image 2.6 Flare').hover()
  await expect(makeDefault('GPT Image 2.6 Flare')).toHaveCSS('opacity', '1')
  await makeDefault('GPT Image 2.6 Flare').click()
  await isDefault('GPT Image 2.6 Flare')
  await expect(image('GPT Image 2.6 Flare')).toContainText('Default')
  await main(page).getByRole('combobox', { name: /^Quality for GPT Image 2\.6 Flare:/ }).click()
  await page.getByRole('option', { name: /^High/ }).click()
  await expect(image('GPT Image 2.6 Flare')).toContainText('$0.05')
  await main(page).getByRole('combobox', { name: /^Quality for GPT Image 2\.6 Sunburst:/ }).click()
  await page.getByRole('option', { name: /^Max/ }).click()
  await expect(image('GPT Image 2.6 Sunburst')).toContainText('$0.21')
  await expect(image('GPT Image 2.6 Flare')).toContainText('$0.05')
  await main(page).getByRole('combobox', { name: /^Images a day:/ }).click()
  await page.getByRole('option', { name: '1,000', exact: true }).click()

  await main(page).getByRole('switch', { name: 'GPT Image 2.6 Flare', exact: true }).click()
  const ask = page.getByRole('dialog', { name: 'Turn off GPT Image 2.6 Flare?' })
  await ask.getByRole('radio', { name: 'FLUX 3.1' }).click()
  await ask.getByRole('button', { name: 'Turn it off' }).click()
  await isDefault('FLUX 3.1')
  await page.reload()
  await isDefault('FLUX 3.1')
  await expect(main(page).getByRole('switch', { name: 'GPT Image 2.6 Flare', exact: true })).not.toBeChecked()
  await expect(makeDefault('GPT Image 2.6 Flare')).toHaveCount(0)
  await expect(main(page).getByRole('combobox', { name: 'Quality for GPT Image 2.6 Sunburst: Max $0.21', exact: true })).toBeVisible()
  await expect(main(page).getByRole('combobox', { name: 'Images a day: 1,000', exact: true })).toBeVisible()
  await noSidewaysScroll(page)
})

test('Every switch that is on has one colour, on Models, Web access and a connector', async ({ fx, page }) => {
  await start(fx, '#/settings/team-modes')
  // Read again until it holds: a switch that was just turned on fades to its colour.
  const colours = (state: 'checked' | 'unchecked') => main(page).locator(`[role="switch"][data-state="${state}"]`).evaluateAll(els => [...new Set(els.map(el => getComputedStyle(el).backgroundColor))])
  // Three task models, six of the seven image models (Recraft Vector starts off) and Make images.
  await expect(main(page).getByRole('switch', { checked: true })).toHaveCount(10)
  await expect.poll(async () => (await colours('checked')).length, { message: 'one colour on Models' }).toBe(1)
  const on = await colours('checked')

  await go(page, '#/settings/team-web')
  const search = main(page).getByRole('switch', { name: 'Search the web', exact: true })
  await expect(search).toBeChecked()
  await search.click()
  await expect(search).not.toBeChecked()
  await expect.poll(() => colours('unchecked'), { message: 'off looks different' }).not.toEqual(on)
  await search.click()
  await expect(search).toBeChecked()
  await pointerAway(page)
  await expect.poll(() => colours('checked')).toEqual(on)

  await go(page, '#/tools/slack')
  await expect(main(page).getByRole('switch', { name: 'Inhouse in Slack', exact: true })).toBeChecked()
  await expect(main(page).getByRole('switch', { name: 'Post messages to Slack', exact: true })).toBeChecked()
  await expect.poll(() => colours('checked')).toEqual(on)
})

test('A menu pressed again while it is still fading out opens', async ({ fx, page }) => {
  await start(fx, '#/settings/team-members')
  // A long fade, so the second press always lands inside it.
  await page.evaluate(() => {
    const sheet = new CSSStyleSheet()
    sheet.replaceSync('[data-slot="dropdown-menu-content"][data-state="closed"] { animation-duration: 20s !important }')
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
  })
  const more = main(page).getByRole('button', { name: 'More for Dana Kim', exact: true })
  const menu = page.locator('[data-slot="dropdown-menu-content"]')
  await more.click()
  await expect(menu).toHaveAttribute('data-state', 'open')
  await page.keyboard.press('Escape')
  await expect(menu).toHaveAttribute('data-state', 'closed')
  await more.click()
  await expect(more).toHaveAttribute('aria-expanded', 'true')
  await page.getByRole('menuitem', { name: 'Remove Dana from the team', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Remove Dana Kim?' })).toBeVisible()
})
