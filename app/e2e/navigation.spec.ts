// PR 5, navigation (desktop): the ⌘K palette (a chat, a settings page, New chat, focus back on Escape), the shortcuts,
// the collapsible sidebar and its icon rail across a reload, notifications read one at a time and all at once, and the
// sidebar's two sections.
import { expect, test, type Fx } from './support/fx.js'
import type { Page } from '@playwright/test'
import { settleAnimations } from './support/settle-animations.js'
import { openDraft } from './support/approvals.js'

async function start(page: Page, fx: Fx, hash = '#/today') {
  await fx.seed({ demo: { ambient: 'Always' } })
  await page.goto('/?demo' + hash)
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
}

const shot = async (page: Page, name: string) => { await settleAnimations(page); await page.screenshot({ path: test.info().outputPath(`${name}.png`) }) }
const side = (page: Page) => page.getByRole('complementary', { name: 'Sidebar' })
const header = (page: Page) => page.getByRole('banner')
const hash = (page: Page) => page.evaluate(() => location.hash)
const palette = (page: Page) => page.getByRole('dialog', { name: 'Search' })
const paletteInput = (page: Page) => palette(page).getByRole('combobox')
/** The open tooltip with this text (one that is closing can still be in the page for a moment). */
const tip = (page: Page, text: string | RegExp) => page.getByRole('tooltip').filter({ hasText: text })
const composer = (page: Page) => page.getByRole('textbox', { name: /^(Ask|Message) Inhouse$/ })

test('Palette: open a task and a settings page, run New task, Escape gives focus back; ⌘K, ⌘⇧O and ⌘\\ work while typing', async ({ fx, page }) => {
  await start(page, fx)

  // ⌘K opens it with the search field focused; filter to one chat and open it with Enter.
  await page.keyboard.press('ControlOrMeta+k')
  await expect(palette(page)).toBeVisible()
  await expect(paletteInput(page)).toBeFocused()
  // It opens on All: Actions, Pages and Recent tasks; the settings pages join in once you type.
  await expect(palette(page).locator('[cmdk-group-heading]')).toHaveText(['Actions', 'Pages', 'Recent tasks'])
  await paletteInput(page).fill('refunds jump')
  await expect(palette(page).getByRole('option')).toHaveCount(1)
  await expect(palette(page).getByRole('option', { name: 'Why did refunds jump?' })).toHaveAttribute('aria-selected', 'true')
  await shot(page, 'palette-chat-filter')
  await page.keyboard.press('Enter')
  await expect(palette(page)).toHaveCount(0)
  await expect.poll(() => hash(page)).toBe('#/chats/refunds')
  await expect(header(page)).toContainText('Why did refunds jump?')

  // Again, to a settings page, moving with the arrows: the first match is picked, ArrowDown and ArrowUp come back to it.
  await page.keyboard.press('ControlOrMeta+k')
  await paletteInput(page).fill('members')
  const members = palette(page).getByRole('option', { name: 'Members' })
  await expect(members).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowUp')
  await expect(members).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Enter')
  await expect.poll(() => hash(page)).toBe('#/settings/team-members')
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Members')

  // A page is still found by the name it had: each earlier name leads to its renamed page.
  for (const [old, now] of [['always allowed', 'Auto-approvals'], ['budget', 'Spending'], ['access', 'Data and privacy'], ['audit log', 'Change history'], ['slack', 'Notifications']] as const) {
    await page.keyboard.press('ControlOrMeta+k')
    await paletteInput(page).fill(old)
    await expect(palette(page).getByRole('option', { name: now })).toBeVisible()
    await page.keyboard.press('Escape')
  }

  // Run New Task from its Actions: its shortcut shows as one chip per key.
  await page.keyboard.press('ControlOrMeta+k')
  await paletteInput(page).fill('new task')
  await expect(palette(page).getByRole('option', { name: /New Task/ }).locator('kbd')).toHaveText([/⇧|Ctrl/, /⌘|Shift/, 'O'])
  await page.keyboard.press('Enter')
  await expect.poll(() => hash(page)).toBe('#/chats/new')
  await expect(header(page)).toContainText('New Task')

  // The visible entry (U-11): Search in the sidebar's head, where New chat was. Escape closes the palette and focus goes back to it.
  const search = side(page).getByRole('button', { name: 'Search', exact: true })
  await expect(search).toHaveAttribute('aria-keyshortcuts', /Meta\+K|Control\+K/)
  await search.click()
  await expect(palette(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(palette(page)).toHaveCount(0)
  await expect(search).toBeFocused()

  // ⌘K works while typing; Escape puts focus back in the field, with the draft kept.
  await composer(page).fill('half a question')
  await page.keyboard.press('ControlOrMeta+k')
  await expect(palette(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(composer(page)).toBeFocused()
  await expect(composer(page)).toHaveValue('half a question')

  // ⌘⇧O works while typing too (U-11: a chat focuses its composer), and the draft waits for when that chat opens again.
  await page.goto('/?demo#/chats/refunds')
  await composer(page).fill('typing here')
  await page.keyboard.press('ControlOrMeta+Shift+O')
  await expect.poll(() => hash(page)).toBe('#/chats/new')
  // New Task has a draft of its own: what was left in it above, never the other chat's.
  await expect(composer(page)).toHaveValue('half a question')
  await page.goto('/?demo#/chats/refunds')
  await expect(composer(page)).toHaveValue('typing here')
})

test('Sidebar (U-11): New task is the first row, above Today, and selected on a blank new task; Search is in the head; the rail has New task first', async ({ fx, page }) => {
  await start(page, fx)
  // By the elements themselves (a row's text starts with its icon's ligature name): Search, New chat, Today, in that order.
  const order = await side(page).getByRole('button').evaluateAll(els => ({
    search: els.findIndex(e => e.getAttribute('aria-label') === 'Search'),
    newChat: els.findIndex(e => e.hasAttribute('data-new-chat')),
    today: els.findIndex(e => (e.textContent ?? '').includes('Today')),
  }))
  expect(order.newChat, 'New Task is a sidebar row').toBeGreaterThanOrEqual(0)
  expect(order.search, 'Search comes before New Task (the head)').toBeLessThan(order.newChat)
  expect(order.newChat).toBeLessThan(order.today)
  const row = side(page).locator('[data-new-chat]')
  await expect(row).toContainText(/⌘\s*⇧\s*O|Ctrl\+Shift\+O/)
  await row.click()
  await expect.poll(() => hash(page)).toBe('#/chats/new')
  await expect(row).toHaveAttribute('aria-current', 'page')
  await shot(page, 'sidebar-new-chat-first')
  // The rail: New chat, then Search.
  await page.getByRole('button', { name: 'Sidebar', exact: true }).click()
  const rail = await side(page).getByRole('button').evaluateAll(els => ({ newChat: els.findIndex(e => e.hasAttribute('data-new-chat')), search: els.findIndex(e => e.getAttribute('aria-label') === 'Search') }))
  expect(rail.newChat).toBeGreaterThanOrEqual(0)
  expect(rail.newChat).toBeLessThan(rail.search)
})

test('Palette over the problem panel: Escape closes only the palette; the palette search ignores internal ids', async ({ fx, page }) => {
  // The panel opens from a drafted fix's About row on Approvals (Today's cards turn over in place instead).
  await start(page, fx, '#/approvals')
  await (await openDraft(page, 'Amazon paid out $1,240 less than expected')).locator('[data-about]').click()
  const panel = page.getByRole('dialog').filter({ hasText: 'Amazon paid out $1,240' })
  await expect(panel).toBeVisible()
  await page.keyboard.press('ControlOrMeta+k')
  await expect(palette(page)).toBeVisible()
  await expect(paletteInput(page)).toBeFocused()
  // Words that are only in an item's internal value find nothing; a hidden keyword finds Thinking modes (Models).
  await paletteInput(page).fill('chat refunds')
  await expect(palette(page).getByText('No pages, tasks, settings or actions match.')).toBeVisible()
  await paletteInput(page).fill('thinking')
  await expect(palette(page).getByRole('option').first()).toHaveAttribute('data-value', 'settings:team-modes')
  await page.keyboard.press('Escape')
  await expect(palette(page)).toHaveCount(0)
  await expect(panel).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
})

test('Sidebar: Tab from a chat row reaches its menu trigger, a cut title shows in full, the account name starts with its text', async ({ fx, page }) => {
  await start(page, fx)
  const toggle = page.getByRole('button', { name: 'Sidebar', exact: true })
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(toggle).toHaveAttribute('aria-controls', 'sidebar')
  await expect(side(page)).toHaveAttribute('id', 'sidebar')

  const row = side(page).locator('[data-chat-row]').first()
  const open = row.locator('[data-chat-open]')
  await open.focus()
  await page.keyboard.press('Tab')
  const trigger = row.locator('[aria-haspopup="menu"]')
  await expect(trigger).toBeFocused()
  await expect(trigger).toHaveCSS('opacity', '1')

  // A short title gets no tooltip. One that fits at rest but runs under the trigger on hover gets one.
  const t = open.locator('.ellipsis')
  await t.evaluate(e => { e.textContent = 'Refunds' })
  await page.mouse.move(720, 450)
  // Radix dispatches `tooltip.open` on the document once the open delay has passed, even when the row declines to open
  // because the title isn't cut. Wait for that event (no clock, no fixed wait), then one frame for React's commit.
  // Wrapped in an object: evaluateHandle would otherwise wait for the promise itself.
  const delayPassed = await page.evaluateHandle(() => ({ done: new Promise<void>(r => document.addEventListener('tooltip.open', () => r(), { once: true })) }))
  await open.hover()
  await delayPassed.evaluate(o => o.done)
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => r(null))))
  await expect(page.getByRole('tooltip')).toHaveCount(0)
  // A fresh page for the cut title, so no tooltip state from the hover above (or the earlier Tab) carries over.
  await page.reload()
  await t.evaluate(e => { e.textContent = 'Refunds' })
  const cutAtRest = await t.evaluate(e => {
    const menu = e.closest('[data-chat-row]')!.querySelector<HTMLElement>('[aria-haspopup="menu"]')!
    const room = menu.getBoundingClientRect().left - e.getBoundingClientRect().left
    const text = () => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect().width }
    // Grow the title until it is just past the trigger's left edge, still inside its own box.
    let s = 'Refunds'
    while (text() <= room + 1 && s.length < 200) { s += ' x'; e.textContent = s }
    return e.scrollWidth > e.clientWidth
  })
  expect(cutAtRest).toBe(false)
  await page.mouse.move(720, 450)
  await open.hover()
  await expect(page.getByRole('tooltip')).toBeVisible()

  const account = side(page).getByRole('button', { name: /account and settings/i })
  // Its visible text: the name, without the icon's ligature after it.
  const visible = (await account.innerText()).split('\n')[0].trim()
  expect(visible).toBe('Sam Mercer')
  await expect(account).toHaveAccessibleName(new RegExp('^' + visible.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
})

test('Sidebar: collapse to the rail, move through it by its tooltips, stay collapsed after a reload, expand with the shortcut', async ({ fx, page }) => {
  await start(page, fx)
  // The waiting count is read with Approvals' name, never instead of it.
  await expect(side(page).getByRole('button', { name: /^Approvals/ })).toHaveAccessibleName(/^Approvals, \d+ waiting$/)
  const collapse = page.getByRole('button', { name: 'Sidebar', exact: true })
  await collapse.hover()
  await expect(tip(page, /Collapse sidebar\s*(⌘\\|Ctrl\+\\)/)).toBeVisible()
  await collapse.click()
  // The column narrows over a quarter of a second (the split's data-side-moving in index.css), so this waits for the rail's width.
  await expect.poll(async () => (await side(page).boundingBox())!.width).toBeLessThan(80)
  await expect(page.getByRole('button', { name: 'Sidebar', exact: true })).toHaveAttribute('aria-expanded', 'false')
  await expect(side(page).getByText('Recent Tasks')).toHaveCount(0)
  await shot(page, 'sidebar-rail')

  // Each rail item is named in a tooltip; the waiting count stays in Approvals' name and shows as a dot.
  const approvals = side(page).getByRole('button', { name: /^Approvals/ })
  await expect(approvals).toHaveAccessibleName(/^Approvals, \d+ waiting$/)
  // Off the rail first: a one-step move from one item to the next stays inside Radix's tooltip grace area.
  const away = () => page.mouse.move(720, 450)
  await away()
  await approvals.hover()
  await expect(tip(page, /^Approvals$/)).toBeVisible()
  await approvals.click()
  await expect.poll(() => hash(page)).toBe('#/approvals')
  await expect(approvals).toHaveAttribute('aria-current', 'page')
  // Usage left the rail for the account menu; Plugins takes its place in this check.
  const tools = side(page).getByRole('button', { name: 'Plugins' })
  // Radix can skip the first move onto a trigger right after another tooltip closed; move again until it opens.
  await expect(async () => {
    await away()
    await tools.hover()
    await expect(tip(page, /^Plugins$/)).toBeVisible({ timeout: 1500 })
  }).toPass()
  await tools.click()
  await expect.poll(() => hash(page)).toBe('#/tools')
  await expect(side(page).getByRole('button', { name: 'Usage' })).toHaveCount(0)
  // The account avatar opens the account menu from the rail.
  await side(page).getByRole('button', { name: /account and settings/i }).click()
  await expect(page.getByRole('menu', { name: 'Account' })).toBeVisible()
  await page.keyboard.press('Escape')

  await page.reload()
  await expect(page.getByRole('button', { name: 'Sidebar', exact: true })).toHaveAttribute('aria-expanded', 'false')
  expect((await side(page).boundingBox())!.width).toBeLessThan(80)

  await page.locator('main').focus()
  await page.keyboard.press('ControlOrMeta+\\')
  await expect(page.getByRole('button', { name: 'Sidebar', exact: true })).toHaveAttribute('aria-expanded', 'true')
  await expect(side(page).getByText('Recent Tasks')).toBeVisible()
  await page.reload()
  await expect(page.getByRole('button', { name: 'Sidebar', exact: true })).toHaveAttribute('aria-expanded', 'true')
})

test('Sidebar: Recent Tasks folds from the keyboard, says so, and stays folded after a reload', async ({ fx, page }) => {
  await start(page, fx)
  const heading = side(page).getByRole('button', { name: /^Recent Tasks/ })
  const rows = side(page).getByRole('group', { name: 'Recent Tasks' }).locator('[data-chat-row]')
  const seeAll = side(page).getByRole('button', { name: 'See all' })
  await expect(heading).toHaveAttribute('aria-expanded', 'true')
  await expect(rows.first()).toBeVisible()
  await heading.focus()
  await page.keyboard.press('Enter')
  await expect(heading).toHaveAttribute('aria-expanded', 'false')
  await expect(rows).toHaveCount(0)
  await expect(seeAll).toHaveCount(0)
  await expect(heading).toContainText(/\d+ needs? you/)
  await page.reload()
  await expect(heading).toHaveAttribute('aria-expanded', 'false')
  await expect(rows).toHaveCount(0)
  await heading.focus()
  await page.keyboard.press('Space')
  await expect(heading).toHaveAttribute('aria-expanded', 'true')
  await expect(rows.first()).toBeVisible()
  await expect(seeAll).toBeVisible()
})

test('Sidebar: its edge shows a line on hover and drags, takes the keys, keeps its width after a reload; Home makes the rail, which has no handle', async ({ fx, page }) => {
  await start(page, fx)
  const handle = page.getByRole('separator', { name: 'Resize sidebar' })
  const width = async () => Math.round((await side(page).boundingBox())!.width)
  expect(await width()).toBe(252)
  // The split's handle (react-resizable-panels): it names the pane before it and says where it is, as a share of the split.
  await expect(handle).toHaveAttribute('aria-controls', 'sidebar-pane')
  await expect(handle).toHaveAttribute('aria-valuenow', /^\d+(\.\d+)?$/)
  const box = (await handle.boundingBox())!
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  // The line on the edge shows only on hover, with the resize cursor.
  const lineColour = () => handle.evaluate(el => getComputedStyle(el, '::after').backgroundColor)
  expect(await lineColour()).toBe('rgba(0, 0, 0, 0)')
  await page.mouse.move(x, y)
  await expect.poll(lineColour).not.toBe('rgba(0, 0, 0, 0)')
  expect(await page.evaluate(() => getComputedStyle(document.body).cursor)).toBe('ew-resize')
  // A drag 60px right widens the sidebar by 60px, and the page's column narrows with it.
  const column = page.locator('[data-page-column]')
  const columnBefore = (await column.boundingBox())!.width
  await page.mouse.down()
  await page.mouse.move(x + 60, y, { steps: 5 })
  await page.mouse.up()
  expect(await width()).toBe(312)
  expect(Math.round(columnBefore - (await column.boundingBox())!.width)).toBe(60)
  // Past its widest it stops there.
  await page.mouse.move(x + 60, y)
  await page.mouse.down()
  await page.mouse.move(x + 700, y, { steps: 5 })
  await page.mouse.up()
  expect(await width()).toBe(420)
  // From the keyboard: an arrow moves it a twentieth of the window (72px at 1440), End is its widest.
  await handle.focus()
  const at = Number(await handle.getAttribute('aria-valuenow'))
  await page.keyboard.press('ArrowLeft')
  await expect.poll(width).toBe(348)
  expect(Number(await handle.getAttribute('aria-valuenow'))).toBeLessThan(at)
  await page.keyboard.press('End')
  await expect.poll(width).toBe(420)
  await page.keyboard.press('ArrowLeft')
  await expect.poll(width).toBe(348)
  await shot(page, 'sidebar-resized')

  // Kept, and drawn at that width from the first frame: no ease from the default as the page opens.
  await page.reload()
  await expect(page.getByRole('separator', { name: 'Resize sidebar' })).toBeVisible()
  expect(await width()).toBe(348)
  // Home on the handle makes the rail, as the button does; the rail has no handle, and expanding brings back the width.
  await page.getByRole('separator', { name: 'Resize sidebar' }).focus()
  await page.keyboard.press('Home')
  await expect.poll(width).toBeLessThan(80)
  await expect(page.getByRole('button', { name: 'Sidebar', exact: true })).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByRole('separator', { name: 'Resize sidebar' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Sidebar', exact: true }).click()
  await expect.poll(width).toBe(348)
  // The button's collapse eases the split's panes, and lands on the rail.
  await page.getByRole('button', { name: 'Sidebar', exact: true }).click()
  await expect.poll(width).toBeLessThan(80)
  await page.reload()
  await expect(page.getByRole('button', { name: 'Sidebar', exact: true })).toHaveAttribute('aria-expanded', 'false')
  expect(await width()).toBeLessThan(80)
})

test('Sidebar: with reduced motion the page opens with its columns in place, never eased there', async ({ fx, page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  // Each transition a pane starts: a frame drawn inside one shows the sidebar narrower than it is.
  await page.addInitScript(() => {
    const eased: string[] = []
    ;(window as unknown as { __eased: string[] }).__eased = eased
    document.addEventListener('transitionrun', e => { if (e.target instanceof Element && e.target.matches('[data-panel]')) eased.push(`${e.target.id} ${e.propertyName}`) })
  })
  await start(page, fx)
  await expect.poll(async () => (await side(page).boundingBox())!.width).toBe(252)
  expect(await page.evaluate(() => (window as unknown as { __eased: string[] }).__eased)).toEqual([])
})

test('Notifications: one read by clicking it drops the count in the bell, Mark all as read shows the empty state', async ({ fx, page }) => {
  await start(page, fx)
  const bell = side(page).getByRole('button', { name: /^Notifications/ })
  // The count badge sits on the bell's corner, beside the button (its name already says the count).
  const badge = bell.locator('xpath=..').locator('[data-count-badge]')
  // Unread: Klaviyo, the drafts line, two approval notices (the demo catch-up's PR 1) and a question that waits.
  await expect(bell).toHaveAccessibleName('Notifications, 5 unread')
  await expect(badge).toHaveText('5')
  await bell.click()
  const pop = page.getByRole('dialog', { name: 'Notifications' })
  await expect(pop.getByText('Unread')).toHaveCount(5)
  await pop.getByRole('button', { name: /drafts are waiting for your approval/ }).click()
  await expect.poll(() => hash(page)).toBe('#/approvals')
  await expect(bell).toHaveAccessibleName('Notifications, 4 unread')
  await expect(badge).toHaveText('4')

  await bell.click()
  await expect(pop.getByText('Unread')).toHaveCount(4)
  await pop.getByRole('button', { name: 'Mark all as read' }).click()
  // Nothing unread, but the drafts line still says something is waiting, so "all caught up" doesn't show above it (L11).
  await expect(pop.getByText("You're all caught up")).toHaveCount(0)
  await expect(pop.getByRole('button', { name: 'Mark all as read' })).toHaveCount(0)
  await expect(bell).toHaveAccessibleName('Notifications')
  await expect(badge).toHaveCount(0)
  await shot(page, 'notifications-caught-up')
  await page.keyboard.press('Escape')
  await page.reload()
  await expect(side(page).getByRole('button', { name: /^Notifications/ })).toHaveAccessibleName('Notifications')
})

test('Sidebar sections: one list of five pages; the palette finds Usage', async ({ fx, page }) => {
  await start(page, fx)
  const nav = side(page).getByRole('navigation', { name: 'Main' })
  // Each row's label as shown: the icon ligatures (`.ms`), the words only a screen reader hears and the Approvals count left out.
  const names = (where: ReturnType<typeof side>) => where.getByRole('button').evaluateAll(els => els.map(e => {
    const c = e.cloneNode(true) as HTMLElement
    c.querySelectorAll('.ms, .sr-only').forEach(i => i.remove())
    return (c.textContent ?? '').replace(/\d+$/, '').trim()
  }))
  await expect(nav).toBeVisible()
  expect(await names(nav)).toEqual(['Today', 'Approvals', 'Library', 'Routines', 'Plugins'])
  // The palette lists Usage.
  await page.keyboard.press('ControlOrMeta+k')
  await paletteInput(page).fill('usage')
  await expect(palette(page).getByRole('option', { name: 'Usage' })).toBeVisible()
  await page.keyboard.press('Escape')
  await shot(page, 'sidebar-sections')
})

test('Plugins switches between Tools and Skills, each at its address with the keyboard on the switch; Approvals is one page and Activity opens from the account menu', async ({ fx, page }) => {
  await start(page, fx)
  const main = page.getByRole('main')
  const row = (name: RegExp) => side(page).getByRole('navigation', { name: 'Main' }).getByRole('button', { name })
  const view = (name: RegExp) => main.getByRole('radio', { name, checked: true })
  const title = main.getByRole('heading', { level: 1 })

  await row(/^Plugins$/).click()
  await expect(title).toHaveText('Connectors')
  await expect(view(/^Connectors$/)).toBeVisible()
  await expect.poll(() => hash(page)).toBe('#/tools')
  const at = await main.getByRole('radiogroup', { name: 'Show plugins' }).boundingBox()
  await main.getByRole('radio', { name: 'Skills', exact: true }).click()
  await expect(view(/^Skills$/)).toBeVisible()
  await expect(title).toHaveText('Skills')
  await expect(page).toHaveTitle('Skills · Inhouse')
  await expect.poll(() => hash(page)).toBe('#/skills')
  await expect(row(/^Plugins$/)).toHaveAttribute('aria-current', 'page')
  // The switch stays under the pointer, though the two pages' descriptions differ in length.
  await expect.poll(async () => main.getByRole('radiogroup', { name: 'Show plugins' }).boundingBox()).toEqual(at)
  // The arrow keys go on working from the page they opened.
  await expect(view(/^Skills$/)).toBeFocused()
  await page.keyboard.press('ArrowLeft')
  await expect.poll(() => hash(page)).toBe('#/tools')
  await expect(view(/^Connectors$/)).toBeFocused()

  // Skills has no second switch: its list is grouped by what each skill is for.
  await page.keyboard.press('ArrowRight')
  await expect(view(/^Skills$/)).toBeFocused()
  await expect(main.getByRole('radio')).toHaveCount(3)
  await expect(main.getByRole('heading', { level: 2 })).toHaveText([/^Made by your team/, /^Store and data/, /^Inhouse/, /^Ideas for/])

  // Approvals is one page; Activity opens from the account menu, at its own address.
  await row(/^Approvals/).click()
  await expect(title).toHaveText('Approvals')
  await expect(main.getByRole('radio')).toHaveCount(0)
  await side(page).getByRole('button', { name: /account and settings/i }).click()
  await page.getByRole('menu', { name: 'Account' }).getByRole('menuitem', { name: 'Activity', exact: true }).click()
  await expect(title).toHaveText('Activity')
  await expect.poll(() => hash(page)).toBe('#/activity')
  await expect(main.getByRole('searchbox', { name: 'Search activity' })).toBeVisible()
  await expect(row(/^Approvals/)).not.toHaveAttribute('aria-current', 'page')
  // Back walks the pages, and a page opened from the sidebar still puts focus on its title.
  await page.goBack()
  await expect(title).toHaveText('Approvals')
  await row(/^Plugins$/).click()
  await expect(title).toBeFocused()

  // The palette finds both views by the item's name, and Connectors by the name it had.
  await page.keyboard.press('ControlOrMeta+k')
  await paletteInput(page).fill('plugins')
  await expect(palette(page).getByRole('option', { name: 'Connectors', exact: true })).toBeVisible()
  await expect(palette(page).getByRole('option', { name: 'Skills', exact: true })).toBeVisible()
  await paletteInput(page).fill('tools')
  await expect(palette(page).getByRole('option', { name: 'Connectors', exact: true })).toBeVisible()
})
