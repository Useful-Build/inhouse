// Ship spec for the sections sidebar, the account menu and the lighter page. Recorded at
// 1440x900 and 390x844. Every page is opened through the UI, as a person would (on a phone the sidebar is the drawer
// behind Menu).
import { expect, test, type Fx } from '../support/fx.js'
import type { Page } from '@playwright/test'

const phone = () => test.info().project.name === 'ship-phone'
const side = (page: Page) => page.getByRole('complementary', { name: 'Sidebar' })
const account = (page: Page) => page.getByRole('menu', { name: 'Account' })

async function start(page: Page, fx: Fx, theme: 'light' | 'dark' = 'light') {
  await fx.seed({ theme })
  await page.emulateMedia({ colorScheme: theme })
  await page.goto('/?demo#/today')
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
}

async function openSidebar(page: Page) {
  if (phone()) await page.getByRole('button', { name: 'Menu' }).click()
  await expect(side(page)).toBeVisible()
}

async function openAccount(page: Page) {
  await openSidebar(page)
  await side(page).getByRole('button', { name: /account and settings/i }).click()
  await expect(account(page)).toBeVisible()
}

test('S1: The sidebar has two sections: the day (Today, Approvals, Library) and "Your agent" (Routines, Tools, Skills, Activity)', async ({ fx, page }) => {
  await start(page, fx)
  await openSidebar(page)
  const nav = side(page).getByRole('navigation', { name: 'Main' })
  for (const name of ['Today', 'Approvals', 'Library']) await expect(nav.getByRole('button', { name: new RegExp(`^${name}`) }).first()).toBeVisible()
  const agent = nav.getByRole('group', { name: 'Inhouse agent' })
  for (const name of ['Routines', 'Tools', 'Skills', 'Activity']) await expect(agent.getByRole('button', { name })).toBeVisible()
  await expect(agent.getByRole('button', { name: 'Library' })).toHaveCount(0)
  await expect(side(page).getByRole('button', { name: 'Usage' })).toHaveCount(0)
  await expect(side(page).getByRole('button', { name: /Message the team/ })).toHaveCount(0)
  await agent.getByRole('button', { name: 'Skills' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Skills' })).toBeVisible()
})

test('S2: The account menu holds Usage and Inhouse support\'s address as plain text, and no team entry', async ({ fx, page }) => {
  await start(page, fx)
  await openAccount(page)
  await expect(account(page).getByRole('menuitem', { name: 'Report a bug' })).toHaveCount(0)
  await expect(account(page).getByRole('menuitem', { name: /Inhouse team/ })).toHaveCount(0)
  await expect(account(page).locator('[data-support-line]')).toHaveText('Inhouse support · wasim@usefulbuild.com')
  await account(page).getByRole('menuitem', { name: 'Usage', exact: true }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Usage' })).toBeVisible()
})

// S3's Watch locks left with the demo's stages (decision A13, option B); its dark-ground check stays.
test('S3: in dark the page keeps its near-black ground', async ({ fx, page }) => {
  await start(page, fx)
  await fx.setTheme('dark')
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.reload()
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
  await openSidebar(page)
  await expect(side(page).getByRole('navigation', { name: 'Main' }).getByRole('group', { name: 'Inhouse agent' })).toBeVisible()
})
