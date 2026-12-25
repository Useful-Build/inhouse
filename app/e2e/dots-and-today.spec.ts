// UI polish A: the dotted background sits behind every card, Today shows only the title, the composer and the
// Needs you cards, and the composer's logo row stops at 3 logos plus a "+N" chip.
import { expect, fxFor, test } from './support/fx.js'
import type { Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { atRest } from './states.js'

async function start(page: Page, hash: string, scenario = 'Normal') {
  await fxFor(page, undefined).seed({ scenario, demo: { ambient: 'Always' } })
  await page.goto('/?demo' + hash)
}
const todayField = (page: Page) => page.getByRole('textbox', { name: 'Ask Inhouse' })

/** Screenshots go to POLISH_SHOTS when set (a verify folder), else to the test's output folder. */
async function shot(page: Page, name: string) {
  await atRest(page)
  const dir = process.env.POLISH_SHOTS
  if (dir) mkdirSync(dir, { recursive: true })
  await page.screenshot({ path: dir ? join(dir, `${name}.png`) : test.info().outputPath(`${name}.png`), fullPage: true })
}

/** The element on top at the middle of each target, with the Skyspace layer made hit-testable. It must never cover the UI. */
async function skyspaceBehind(page: Page, mode: 'hero' | 'subtle', selectors: string[]) {
  const tops = await page.evaluate(({ m, sels }) => {
    // The full-shell Skyspace layer sits on the app shell behind both the floating sidebar and main.
    const bg = document.querySelector(`[data-skyspace="${m}"]`) as HTMLElement | null
    if (!bg) return null
    bg.style.pointerEvents = 'auto'
    const out = sels.map(sel => {
      const el = document.querySelector(sel)
      if (!el) return `${sel}: missing`
      const r = el.getBoundingClientRect()
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      return top && bg.contains(top) ? `${sel}: skyspace on top` : 'ok'
    })
    bg.style.pointerEvents = 'none'
    return out
  }, { m: mode, sels: selectors })
  expect(tops, `skyspace (${mode}) layer exists`).not.toBeNull()
  expect(tops).toEqual(selectors.map(() => 'ok'))
}

test('All tasks has the plain background; full-shell Skyspace sits behind sidebar and cards on Today, blank New task and active tasks', async ({ page }) => {
  await start(page, '#/chats/all')
  await expect(page.getByRole('heading', { name: 'All tasks' })).toBeVisible()
  await expect(page.locator('[data-skyspace]')).toHaveCount(0)
  await shot(page, 'all-chats-1440')

  await page.goto('/?demo#/today')
  await expect(page.getByRole('heading', { level: 1 })).toContainText('things need you today')
  await skyspaceBehind(page, 'hero', ['#sidebar', 'main article[data-front]', '[data-composer]'])

  // A chat with messages keeps a softly quieted Skyspace background behind messages.
  await page.goto('/?demo#/chats')
  await expect(page.getByRole('textbox', { name: 'Message Inhouse' })).toBeVisible()
  await expect(page.locator('[data-chat-msg]').first()).toBeVisible()
  await skyspaceBehind(page, 'subtle', ['#sidebar', '[data-chat-msg]', '[data-composer]'])
  await shot(page, 'chat-1440')

  // An empty new chat keeps the full hero Skyspace with centered composer.
  await page.goto('/?demo#/chats/new')
  await expect(page.getByRole('heading', { name: 'What should we work on today?' })).toBeVisible()
  await skyspaceBehind(page, 'hero', ['#sidebar', '[data-composer]'])
})

test('Today with findings: the title, the lines under it and the cards, with the composer docked at the foot', async ({ page }) => {
  {
    await fxFor(page, undefined).restage({ demo: { ambient: 'Always' } })
    await page.goto('/?demo#/today')
    const h1 = page.getByRole('heading', { level: 1 })
    await expect(h1).toContainText('Good morning, Sam.')
    await expect(h1).toContainText('3 things need you today.')
    // Under the title: the line to Approvals and when the store was last checked, on one row. No other line.
    const status = page.locator('[data-today-status]')
    await expect(status.locator('[data-approvals-line]')).toBeVisible()
    await expect(status.locator('[data-check-line]')).toHaveText(/^Checked \d{1,2}:\d\d\s[AP]M\. Next /)
    const [line, fresh] = await Promise.all([status.locator('[data-approvals-line]').boundingBox(), status.locator('[data-check-line]').boundingBox()])
    expect(Math.abs(line!.y + line!.height / 2 - (fresh!.y + fresh!.height / 2)), 'one row').toBeLessThanOrEqual(2)
    await expect(page.getByText(/Nothing goes out until you approve it/)).toHaveCount(0)
    await expect(page.getByText(/always wait for a person/)).toHaveCount(0)
    await expect(page.getByText(/changed nothing/)).toHaveCount(0)
    await expect(page.getByText(/Inhouse agent checked your 6 tools/)).toHaveCount(0)
    await expect(page.getByText(/Last job done at 6:10\sAM/)).toHaveCount(0)
    // The cards sit under the lines; the composer docks at the foot of the window, in the bottom dock.
    const place = await page.evaluate(() => {
      const c = document.querySelector('[data-composer]')!.getBoundingClientRect()
      const card = document.querySelector('main article[data-front]')!.getBoundingClientRect()
      return { footGap: window.innerHeight - c.bottom, docked: !!document.querySelector('[data-bottom-dock] [data-composer]'), cardAboveComposer: card.top < c.top }
    })
    expect(place.docked, 'the composer is in the bottom dock').toBe(true)
    expect(place.footGap, 'the composer sits at the foot').toBeLessThan(40)
    expect(place.cardAboveComposer, 'the cards come before the composer').toBe(true)
    await expect(page.getByRole('button', { name: /^Notifications/ })).toBeVisible()
    await shot(page, 'today-1440')
  }
  // A page with its own heading doesn't repeat it in the top bar.
  await page.goto('/?demo#/chats/all')
  await expect(page.getByRole('heading', { level: 1, name: 'All tasks' })).toBeVisible()
  await expect(page.locator('header').getByText('All tasks')).toHaveCount(0)
})

test('Composer logo row: 3 logos, a +N chip for the rest, and the real count', async ({ page }) => {
  await start(page, '#/today')
  // Today's composer shows its tools once it opens.
  await todayField(page).click()
  const chip = page.getByRole('button', { name: /Tools read in this task/ })
  const logos = chip.locator('img')
  const more = chip.getByTestId('tools-more')

  // The sample has 9 tools, all read (6 built-in, and Larkdesk, Tidewell and Higgsfield, connected by address): the logos and +6 say so,
  // and the count is in the button's name, not written out.
  await expect(chip).toHaveAccessibleName(/9 tools connected$/)
  await expect(chip).not.toContainText('tools connected')
  await expect(logos).toHaveCount(3)
  await expect(more).toHaveText('+6')
  await shot(page, 'today-logo-row-1440')

  // Turning tools off in the menu: the count drops and so does +N, until 3 or fewer show them all with no chip.
  await chip.click()
  const menu = page.getByRole('menu')
  await menu.getByRole('menuitemcheckbox', { name: /Shopify/ }).click()
  await expect(chip).toContainText('8 of 9 tools on in this task')
  await expect(more).toHaveText('+5')
  await menu.getByRole('menuitemcheckbox', { name: /Amazon/ }).click()
  await menu.getByRole('menuitemcheckbox', { name: /ShipBob/ }).click()
  await expect(chip).toContainText('6 of 9 tools on in this task')
  await expect(logos).toHaveCount(3)
  await expect(more).toHaveText('+3')
  // Larkdesk has no logo file: its mark is its first letter (the stack's next tile would cover a second), never an image.
  await menu.getByRole('menuitemcheckbox', { name: /Xero/ }).click()
  await expect(chip).toContainText('5 of 9 tools on in this task')
  await expect(logos).toHaveCount(2)
  await expect(chip.getByText('L', { exact: true })).toBeVisible()
  await expect(more).toHaveText('+2')
  await menu.getByRole('menuitemcheckbox', { name: /Tidewell/ }).click()
  await expect(more).toHaveText('+1')
  await menu.getByRole('menuitemcheckbox', { name: /Higgsfield/ }).click()
  await expect(chip).toContainText('3 of 9 tools on in this task')
  await expect(more).toHaveCount(0)
  await menu.getByRole('menuitemcheckbox', { name: /Larkdesk/ }).click()
  await expect(chip).toContainText('2 of 9 tools on in this task')
  await expect(logos).toHaveCount(2)
  await expect(chip.getByText('L', { exact: true })).toHaveCount(0)
  await page.keyboard.press('Escape')

  // A task uses the same row with its own switches: Today's are for the next task, so the one open here still reads all 9.
  await page.goto('/?demo#/chats')
  const chatChip = page.getByRole('button', { name: /Tools read in this task/ })
  await expect(chatChip).toHaveAccessibleName(/9 tools connected$/)
  await expect(chatChip.locator('img')).toHaveCount(3)
  await expect(chatChip.getByTestId('tools-more')).toHaveText('+6')
})

test('Composer tools menu: the list scrolls under a fixed label and Manage tools', async ({ page }) => {
  await start(page, '#/today')
  await todayField(page).click()
  await page.getByRole('button', { name: /Tools read in this task/ }).click()
  const menu = page.getByRole('menu')
  const label = menu.getByText('Tools read in this task', { exact: true })
  const manage = menu.getByRole('menuitem', { name: /Manage tools/ })
  const list = menu.getByRole('group', { name: 'Tools read in this task' })
  // Measured once the menu's open animation has settled, so its scale doesn't read as movement.
  await expect(menu).toBeVisible()
  await atRest(page)
  // The sample's 9 tools are more than the list's height holds (index.css `--app-menu-tools-list`), so the list scrolls.
  const size = () => list.evaluate(el => ({ scroll: el.scrollHeight, client: el.clientHeight, top: el.scrollTop }))
  const before = await size()
  expect(before.client).toBeLessThanOrEqual(234)
  expect(before.scroll).toBeGreaterThan(before.client)
  const labelAt = await label.boundingBox()
  const manageAt = await manage.boundingBox()
  await list.hover()
  await page.mouse.wheel(0, 400)
  await expect.poll(async () => (await size()).top).toBeGreaterThan(0)
  // Scrolled to the end: the last tool is in view, and the label and Manage tools haven't moved.
  await expect(menu.getByRole('menuitemcheckbox').last()).toBeInViewport({ ratio: 1 })
  expect(await label.boundingBox()).toEqual(labelAt)
  expect(await manage.boundingBox()).toEqual(manageAt)
  await expect(manage).toBeInViewport({ ratio: 1 })

  // By keyboard from the top: the arrow keys bring the last switch into view.
  await list.evaluate(el => { el.scrollTop = 0 })
  await expect(menu.getByRole('menuitemcheckbox').last()).not.toBeInViewport({ ratio: 1 })
  await page.keyboard.press('End')
  await expect(manage).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(menu.getByRole('menuitemcheckbox').last()).toBeFocused()
  await expect(menu.getByRole('menuitemcheckbox').last()).toBeInViewport({ ratio: 1 })
})

test('Composer logo row with a longer list: +N and the count match', async ({ page }) => {
  // Test-only fixture: add a 7th built-in tool to the built sample data.
  // Every script is read, and only the chunk that holds the data is changed (the demo agent's lazy chunks load beside it).
  let applied = false
  await page.route('**/assets/*.js', async route => {
    const res = await route.fetch()
    const body = await res.text()
    const next = body.replace('connected:[`shopify`,`amazon`,`shipbob`,`xero`,`gorgias`,`meta-ads`]', 'connected:[`shopify`,`amazon`,`shipbob`,`xero`,`gorgias`,`meta-ads`,`klaviyo`]')
    if (next !== body) applied = true
    await route.fulfill({ response: res, body: next })
  })
  await start(page, '#/today')
  expect(applied, 'fixture applied to the bundle').toBe(true)
  // The rest of the scripts load untouched, so none is still being read here when the test ends.
  await page.unrouteAll({ behavior: 'wait' })
  await todayField(page).click()
  // Klaviyo is still being connected (its tool details say so), so the agent reads nine of the ten (Larkdesk, Tidewell and
  // Higgsfield, connected by address, are three of them): the row, the count and the menu all say nine.
  const chip = page.getByRole('button', { name: /Tools read in this task/ })
  await expect(chip).toContainText('9 of 10 tools connected')
  await expect(chip.locator('img')).toHaveCount(3)
  await expect(chip.getByTestId('tools-more')).toHaveText('+6')
  await chip.click()
  await expect(page.getByRole('menuitemcheckbox')).toHaveCount(9)
  await shot(page, 'today-logo-row-7-tools-1440')
})

test('Pages: every other page has no Skyspace layer, so nothing can sit under a card', async ({ page }) => {
  for (const [name, hash] of [['library', '#/library'], ['approvals', '#/approvals'], ['routines', '#/routines'], ['activity', '#/activity'], ['tools', '#/tools'], ['skills', '#/skills'], ['usage', '#/usage'], ['settings', '#/settings/you-general']]) {
    await page.goto('/?demo' + hash)
    await expect(page.locator('main')).toBeVisible()
    await expect(page.locator('[data-skyspace]')).toHaveCount(0)
    await shot(page, `${name}-1440`)
  }
})
