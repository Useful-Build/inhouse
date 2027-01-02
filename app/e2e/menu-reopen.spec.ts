// A menu closes with a short fade. Pressed again inside it, the menu must open: it would fail if the menu that's still fading
// took the press on its own button for a press outside, and closed what that press had just opened. One menu of each kind:
// a card's, a row's, a picker and one that opens upward (a Settings row's is in settings-side-by-side.spec.ts). It would
// also fail if an open menu stopped closing on a press elsewhere, on another menu's button included.
import type { Locator, Page } from '@playwright/test'
import { expect, test } from './support/fx.js'
import { main } from './support/settings.js'

// The composer's mode picker opens as a pop-up, the others as menus.
const LIST = ':is([data-slot="dropdown-menu-content"], [data-slot="popover-content"])'
const menu = (page: Page) => page.locator(LIST)

/** A long fade, so the second press always lands inside it. */
const slowFade = (page: Page) => page.evaluate(list => {
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(`${list}[data-state="closed"] { animation-duration: 20s !important }`)
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
}, LIST)

const MENUS: readonly { name: string; hash: string; button: (page: Page) => Locator }[] = [
  { name: 'a connector card', hash: '#/tools', button: page => main(page).getByRole('button', { name: /^More for / }).first() },
  { name: 'a routine', hash: '#/routines', button: page => main(page).getByRole('button', { name: /^Actions for / }).first() },
  { name: 'the composer model picker', hash: '#/today', button: page => page.getByRole('button', { name: /^Model: / }) },
  { name: 'the account menu', hash: '#/today', button: page => page.getByRole('button', { name: /account and settings$/ }) },
]

for (const { name, hash, button } of MENUS) {
  test(`The menu of ${name} opens when it is pressed again while it fades out`, async ({ fx, page }) => {
    await fx.seed({})
    await fx.open(hash)
    await slowFade(page)
    const more = button(page)
    await more.click()
    await expect(menu(page)).toHaveAttribute('data-state', 'open')
    await page.keyboard.press('Escape')
    await expect(menu(page)).toHaveAttribute('data-state', 'closed')
    await more.click()
    await expect(menu(page)).toHaveAttribute('data-state', 'open')
    await expect(more).toHaveAttribute('aria-expanded', 'true')
    // Its own button still closes it.
    await more.click()
    await expect(menu(page)).toHaveAttribute('data-state', 'closed')
  })
}

test("An open menu closes on a press outside it, and on another menu's button, which opens its own", async ({ fx, page }) => {
  await fx.seed({})
  await fx.open('#/settings/team-members')
  const [dana, leo] = ['Dana Kim', 'Leo Park'].map(n => main(page).getByRole('button', { name: `More for ${n}`, exact: true }))
  // Leo's first: his list opens downward, so Dana's button above it stays in reach.
  await leo!.click()
  await expect(leo!).toHaveAttribute('aria-expanded', 'true')
  await dana!.click()
  await expect(leo!).toHaveAttribute('aria-expanded', 'false')
  await expect(dana!).toHaveAttribute('aria-expanded', 'true')
  await page.getByRole('heading', { level: 1 }).click()
  await expect(dana!).toHaveAttribute('aria-expanded', 'false')
})
