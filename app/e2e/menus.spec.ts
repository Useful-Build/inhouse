// Every dropdown and menu list fits its content: no sideways scroll, and every check mark sits inside the list's box.
// Runs at 1440 and 390. Screenshots go to VERIFY_DIR (or e2e-artifacts/).
import { expect, fxFor, test } from './support/fx.js'
import type { Locator, Page } from '@playwright/test'
import { atRest } from './states.js'
import { settleAnimations } from './support/settle-animations.js'

const OUT = process.env.VERIFY_DIR ?? 'e2e-artifacts'
/** Each Settings page, its title and how many dropdowns it has on a computer. Theme is three pictures there, and a dropdown on a phone. */
const PAGES: readonly { id: string; title: string; dropdowns: number }[] = [
  { id: 'you-general', title: 'Account', dropdowns: 0 },
  { id: 'you-permissions', title: 'Auto-approvals', dropdowns: 0 },
  { id: 'team-general', title: 'General', dropdowns: 1 },
  // Everyone's role but Sam's: the only admin's isn't a choice.
  { id: 'team-members', title: 'Members', dropdowns: 3 },
  { id: 'team-modes', title: 'Models', dropdowns: 11 },
  { id: 'team-web', title: 'Web access', dropdowns: 0 },
  { id: 'team-slack', title: 'Notifications', dropdowns: 2 },
  { id: 'team-spend', title: 'Spending', dropdowns: 1 },
  { id: 'team-data', title: 'Data and privacy', dropdowns: 2 },
  { id: 'team-audit', title: 'Change history', dropdowns: 0 },
]

async function start(page: Page, hash: string) {
  await fxFor(page, undefined).seed({ demo: { ambient: 'Always' } })
  await page.goto('/?demo' + hash)
}

/** The list does not scroll sideways, stays inside the window, and every check mark is inside its box. */
async function fits(list: Locator, what: string) {
  const r = await list.evaluate(el => {
    const b = el.getBoundingClientRect()
    const marks = [...el.querySelectorAll('.ms')].filter(m => m.textContent === 'check')
      // A long menu scrolls: bring each mark into view first, so only a mark that overflows its row counts.
      .map(m => { m.scrollIntoView({ block: 'nearest', inline: 'nearest' }); return m.getBoundingClientRect() }).filter(r => r.width > 0)
    return {
      over: el.scrollWidth - el.clientWidth, left: b.left, right: b.right, vw: document.documentElement.clientWidth,
      marksOut: marks.filter(m => m.left < b.left || m.right > b.right || m.top < b.top || m.bottom > b.bottom).length,
      // A dropdown scrolls inside its viewport; a menu scrolls itself.
      scrolls: (s => s.scrollHeight > s.clientHeight)(el.querySelector('[data-radix-select-viewport]') ?? el),
      wide: [...el.querySelectorAll('*')].filter(c => c.getBoundingClientRect().right > b.right + 0.5).slice(0, 3).map(c => `${c.tagName}.${c.className} ${Math.round(c.getBoundingClientRect().right - b.right)}px`),
    }
  })
  expect(r.over, `${what}: scrollWidth - clientWidth, wide children: ${r.wide.join(', ')}`).toBeLessThanOrEqual(0)
  expect(r.marksOut, `${what}: check marks outside the list`).toBe(0)
  expect(r.left, `${what}: left edge`).toBeGreaterThanOrEqual(0)
  expect(r.right, `${what}: right edge`).toBeLessThanOrEqual(r.vw)
  return r
}

async function openSettingsMenu(page: Page, phone: boolean) {
  const side = page.getByRole('complementary', { name: 'Sidebar' })
  if (phone) await page.getByRole('button', { name: 'Menu' }).click()
  await side.getByRole('button', { name: /account and settings/i }).click()
}

// Headless Chromium hides scrollbars by default. Show them, like a Mac with a mouse, or a scrollbar bug can't appear.
test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'], args: ['--disable-features=OverlayScrollbar,FluentOverlayScrollbar'] } })

for (const width of [1440, 390]) {
  const phone = width < 600
  test.describe(`${width}px`, () => {
    test.use({ viewport: { width, height: phone ? 844 : 900 } })
    // Phones have overlay scrollbars (no width), so hide them here.
    if (phone) test.beforeEach(({ page }) => page.addInitScript(() => addEventListener('DOMContentLoaded', () => {
      const st = document.createElement('style'); st.textContent = '*::-webkit-scrollbar { display: none }'; document.head.append(st)
    })))
    const shot = async (page: Page, name: string) => { await atRest(page); await page.screenshot({ path: `${OUT}/${name}-${width}.png` }) }

    test('Settings: every dropdown list fits, across all pages', async ({ page }) => {
      test.setTimeout(180_000)
      await start(page, '#/settings/you-general')
      let opened = 0, widest = 0, widestPage = '', widestIdx = 0
      for (const { id, title, dropdowns } of PAGES) {
        await page.evaluate(h => { location.hash = h }, `#/settings/${id}`)
        await expect(page.getByRole('heading', { level: 1, name: title, exact: true })).toBeVisible()
        await atRest(page)
        const buttons = page.locator('main [role="combobox"]')
        // Team settings are read-only text on a phone (D4): not one dropdown there.
        const n = phone ? (id === 'you-general' ? 1 : 0) : dropdowns
        await expect(buttons, `${id}: dropdowns`).toHaveCount(n)
        for (let i = 0; i < n; i++) {
          const b = buttons.nth(i)
          await expect(b).toBeEnabled()
          await b.scrollIntoViewIfNeeded()
          await b.click()
          const list = page.getByRole('listbox')
          await expect(list).toHaveCount(1)
          await atRest(page) // the list grows into place
          await fits(list, `${id} dropdown ${i} (${await b.getAttribute('aria-label')})`)
          opened++
          const w = await list.evaluate(el => el.getBoundingClientRect().width)
          if (w > widest) { widest = w; widestPage = id; widestIdx = i }
          await page.keyboard.press('Escape')
          await expect(list).toHaveCount(0)
        }
      }
      expect(opened, 'dropdowns opened').toBe(phone ? 1 : 20)
      test.info().annotations.push({ type: 'dropdowns opened', description: String(opened) })
      test.info().annotations.push({ type: 'widest', description: `${widestPage} #${widestIdx} ${Math.round(widest)}px` })

      // Screenshots: a short one, the longest one with its scrollbar, and the widest.
      // The short list is on a team page, which has no dropdowns on a phone (D4): desktop only.
      if (!phone) {
        await page.evaluate(() => { location.hash = '#/settings/team-spend' })
        await page.getByRole('combobox', { name: /^Alert/ }).click()
        await shot(page, 'dropdown-short')
        await page.keyboard.press('Escape')
      } else {
        await page.evaluate(() => { location.hash = '#/settings/team-spend' })
        await expect(page.getByRole('combobox')).toHaveCount(0)
        await expect(page.getByText('Alert', { exact: true })).toBeVisible()
      }
      // The longest list is a team setting, so on a phone the one dropdown left, Theme, stands for the rows' size.
      await page.evaluate(h => { location.hash = h }, `#/settings/${phone ? 'you-general' : 'team-general'}`)
      await page.getByRole('combobox', { name: phone ? /^Theme/ : /^Time zone/ }).click()
      await atRest(page)
      // A computer's rows are smaller; a phone's stay easy to tap.
      await expect(page.getByRole('option').first()).toHaveCSS('min-height', phone ? '36px' : '32px')
      const longest = await fits(page.getByRole('listbox'), 'the longest list')
      if (!phone) expect(longest.scrolls, 'time zone list scrolls vertically').toBe(true)
      await shot(page, 'dropdown-longest')
      await page.keyboard.press('Escape')
      await page.evaluate(h => { location.hash = h }, `#/settings/${widestPage}`)
      await page.locator('main [role="combobox"]:not([disabled])').nth(widestIdx).click()
      await shot(page, 'dropdown-widest')
    })

    test('Today, account menu, composer menus and message menu fit', async ({ page }) => {
      test.setTimeout(120_000)
      await start(page, '#/today')
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible()

      // On a phone the composer is slim: Tools read and Model live inside "+" (Attach), so only that one opens.
      const composerMenus = phone ? [['Attach', 'attach']] as const : [['Attach', 'attach'], ['Tools read', 'tools'], ['Model', 'model']] as const
      for (const [label, name] of composerMenus) {
        // Today's composer opens (and shows its tools) once the field has focus.
        if (!phone) await page.getByRole('textbox', { name: 'Ask Inhouse' }).focus()
        await page.getByRole('button', { name: new RegExp(`^${label}`) }).click()
        const menu = name === 'model' ? page.getByRole('dialog', { name: 'Model', exact: true }) : page.getByRole('menu')
        await expect(menu).toHaveCount(1)
        await fits(menu, `composer ${name} menu`)
        if (name === 'model') await shot(page, 'model-menu')
        await page.keyboard.press('Escape')
        await page.mouse.click(5, 5)
        await expect(menu).toHaveCount(0)
      }

      await openSettingsMenu(page, phone)
      const account = page.getByRole('menu', { name: 'Account' })
      await expect(account).toBeVisible()
      await fits(account.locator('..'), 'account menu')
      await shot(page, 'account-menu')
      await page.keyboard.press('Escape')
      await page.mouse.click(width - 5, 5)

      await page.evaluate(() => { location.hash = '#/chats/refunds' })
      // The message's own row, hovered the way a person reaches it, then a plain click (no `force`: the click must find
      // the button visible, still and uncovered).
      const message = page.locator('[data-chat-msg]').filter({ has: page.getByRole('button', { name: 'More', exact: true }) }).first()
      await message.hover()
      await settleAnimations(page)
      await message.getByRole('button', { name: 'More', exact: true }).click()
      await fits(page.getByRole('menu', { name: 'Message actions' }), 'message actions menu')
    })
  })
}

// A short window: the lowest dropdown on each Settings page, scrolled to the bottom, opens where it stays fully visible
// (inside the window and inside the page's own scroll area). A window too short for it below its button opens it upward.
test.describe('1440x700', () => {
  test.use({ viewport: { width: 1440, height: 700 } })
  test('Settings: the lowest dropdown on every page stays fully visible', async ({ page }) => {
    test.setTimeout(120_000)
    await start(page, '#/settings/you-general')
    /** Opens `b` and checks its list is inside the window and the page's scroll area, on the side given. */
    const opensWhole = async (b: Locator, id: string, on?: 'top') => {
      // Taken before it opens: an open list hides the page behind it, so a role finds no button then.
      const button = await b.elementHandle()
      await b.click()
      const list = page.getByRole('listbox')
      await expect(list).toHaveCount(1)
      if (on) await expect(list).toHaveAttribute('data-side', on)
      await atRest(page)
      const r = await list.evaluate((el, btn) => {
        const l = el.getBoundingClientRect()
        let area = { top: 0, bottom: window.innerHeight }
        for (let p = (btn as HTMLElement).parentElement; p; p = p.parentElement) if (['auto', 'scroll'].includes(getComputedStyle(p).overflowY)) { const a = p.getBoundingClientRect(); area = { top: Math.max(0, a.top), bottom: Math.min(window.innerHeight, a.bottom) }; break }
        return { top: l.top, bottom: l.bottom, area }
      }, button)
      expect(r.top, `${id}: list top inside its area`).toBeGreaterThanOrEqual(r.area.top - 1)
      expect(r.bottom, `${id}: list bottom inside its area`).toBeLessThanOrEqual(r.area.bottom + 1)
      if (id === 'team-general') await shotAs(page, 'settings-lowest-dropdown-1440x700')
      await page.keyboard.press('Escape')
      await expect(list).toHaveCount(0)
    }
    for (const { id, title, dropdowns } of PAGES.filter(p => p.dropdowns > 0)) {
      await page.evaluate(h => { location.hash = h }, `#/settings/${id}`)
      await expect(page.getByRole('heading', { level: 1, name: title, exact: true })).toBeVisible()
      await atRest(page)
      const buttons = page.locator('main [role="combobox"]:not([disabled])')
      await expect(buttons, `${id}: dropdowns`).toHaveCount(dropdowns)
      const b = buttons.last()
      // Scroll the page's own area to the very bottom, so the lowest dropdown is as low as it gets.
      await b.evaluate(el => { for (let p = el.parentElement; p; p = p.parentElement) if (['auto', 'scroll'].includes(getComputedStyle(p).overflowY)) { p.scrollTop = p.scrollHeight; break } })
      await opensWhole(b, id)
    }
    // Every page has room below its last dropdown at this height, so a shorter window shows the other direction: Alert,
    // under the spend bar and the limit, sits near its foot.
    await page.setViewportSize({ width: 1440, height: 500 })
    await page.evaluate(() => { location.hash = '#/settings/team-spend' })
    const alert = page.getByRole('combobox', { name: /^Alert/ })
    await expect(page.locator('[data-spend-bar]')).toBeVisible()
    await alert.evaluate(el => { for (let p = el.parentElement; p; p = p.parentElement) if (['auto', 'scroll'].includes(getComputedStyle(p).overflowY)) { p.scrollTop = 0; break } })
    await expect(alert).toBeInViewport({ ratio: 1 })
    await opensWhole(alert, 'Alert in a short window', 'top')
  })
})

test('A dropdown grows out of its button, and appears at once with reduced motion', async ({ page }) => {
  await start(page, '#/settings/team-general')
  const list = page.getByRole('listbox', { name: 'Time zone' })
  const open = async () => {
    await page.getByRole('combobox', { name: /^Time zone/ }).click()
    return list.evaluate(el => { const s = getComputedStyle(el); return { name: s.animationName, ms: parseFloat(s.animationDuration) * 1000 } })
  }
  expect(await open()).toEqual({ name: 'enter', ms: 120 })
  await page.keyboard.press('Escape')
  await expect(list).toHaveCount(0)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  expect((await open()).ms).toBeLessThan(1)
})

const shotAs = async (page: Page, name: string) => { await atRest(page); await page.screenshot({ path: `${OUT}/${name}.png` }) }

// A short window: the notifications pop-up stays inside the window (16px clear of its foot), its header stays put, and
// its list scrolls under the header to the last notification.
test.describe('1440x560', () => {
  test.use({ viewport: { width: 1440, height: 560 } })
  test('Notifications: the pop-up fits a short window and its list scrolls under the header', async ({ page }) => {
    await start(page, '#/today')
    await page.getByRole('button', { name: 'Notifications' }).click()
    const pop = page.getByRole('dialog', { name: 'Notifications' })
    const header = pop.getByRole('heading', { name: 'Notifications' })
    await expect(pop.getByText('Mark all as read')).toBeVisible()
    await shotAs(page, 'notifications-1440x560')
    const box = await pop.evaluate(el => ({ bottom: el.getBoundingClientRect().bottom, vh: window.innerHeight }))
    expect(box.bottom, 'the pop-up ends 16px above the window\'s foot').toBeLessThanOrEqual(box.vh - 16 + 0.5)
    const headerTop = (await header.boundingBox())!.y
    // Scrolled to its end, the list shows its last line whole, inside the list's own box.
    const r = await pop.locator('[data-notices-scroll]').evaluate(el => {
      el.scrollTop = el.scrollHeight
      const box = el.getBoundingClientRect(), last = [...el.querySelectorAll('button')].at(-1)!.getBoundingClientRect()
      return { scrolls: el.scrollHeight > el.clientHeight, top: last.top - box.top, under: last.bottom - box.bottom }
    })
    expect(r.scrolls, 'the list scrolls in a short window').toBe(true)
    expect(r.top, 'the last line starts inside the list').toBeGreaterThanOrEqual(-1)
    expect(r.under, 'the last line ends inside the list').toBeLessThanOrEqual(1)
    expect((await header.boundingBox())!.y, 'the header stays put while the list scrolls').toBe(headerTop)
    await shotAs(page, 'notifications-1440x560-end')
  })
  test('Notifications: a keyboard focus ring on a line draws whole inside the scrolling list', async ({ page }) => {
    await start(page, '#/today')
    await page.getByRole('button', { name: 'Notifications' }).click()
    const list = page.getByRole('dialog', { name: 'Notifications' }).locator('[data-notices-scroll]')
    await expect(list.getByRole('button').first()).toBeVisible()
    // Tab from Mark all as read onto the first line, which sits on the list's top edge.
    await expect.poll(async () => { await page.keyboard.press('Tab'); return list.evaluate(el => el.contains(document.activeElement)) }, { message: 'focus reaches a line' }).toBe(true)
    const r = await list.evaluate(el => {
      const f = document.activeElement as HTMLElement, s = getComputedStyle(f), b = f.getBoundingClientRect(), box = el.getBoundingClientRect()
      // The ring's outer edge: the outline's offset plus its width past the border box.
      const out = parseFloat(s.outlineOffset) + parseFloat(s.outlineWidth)
      return { ring: f.matches(':focus-visible') && s.outlineStyle !== 'none', top: b.top - out - box.top, left: b.left - out - box.left, right: box.right - (b.right + out), bottom: box.bottom - (b.bottom + out) }
    })
    expect(r.ring, 'the line shows a focus ring').toBe(true)
    for (const side of ['top', 'left', 'right', 'bottom'] as const) expect(r[side], `the ring's ${side} edge is inside the list`).toBeGreaterThanOrEqual(-0.5)
  })
})
