// Whose settings the Settings menu holds, on the test build: an Admin's menu has their own pages and every workspace page; a
// Member's has their own pages and one that reads about the workspace. A Member is never offered a page they can't change.
// It would fail if a Member's menu offered a workspace page or lost About this workspace, or if an Admin's lost a workspace
// page or gained the Member's one. The server's refusals are e2e/api/matrix.spec.ts.
import { expect, test } from '../support/test-build/index.js'
import { open, people, signInAs } from '../support/clients/real.js'
import { SEED_SETTINGS } from '../../server/seed/brand.ts'

const BRAND = String(SEED_SETTINGS.find(([, key]) => key === 'b:name')![2])
const OWN_PAGES = ['Account', 'Auto-approvals']
const WORKSPACE_PAGES = ['General', 'Members', 'Models', 'Web access', 'Notifications', 'Spending', 'Data and privacy', 'Change history']
const ABOUT = 'About this workspace'
const phone = (w: number | undefined) => (w ?? 1440) < 600

test("A Member's Settings menu has their own pages and About this workspace, and no workspace page", async ({ page, context }) => {
  await signInAs(context, 'dana')
  // On a phone the menu is the Settings screen itself; on desktop it sits beside a page.
  await open(page, 'dana', phone(page.viewportSize()?.width) ? '#/settings' : '#/settings/you-general')
  const nav = page.getByRole('navigation', { name: 'Settings' })
  await expect(nav.getByRole('group', { name: people.dana.name }).getByRole('button')).toHaveText(OWN_PAGES.map(name => new RegExp(`${name}$`)))
  await expect(nav.getByRole('group', { name: BRAND }).getByRole('button')).toHaveText([new RegExp(`${ABOUT}$`)])
  for (const name of WORKSPACE_PAGES) await expect(nav.getByRole('button', { name, exact: true })).toHaveCount(0)
})

test("An Admin's Settings menu has their own pages and every workspace page", async ({ page, context }) => {
  await signInAs(context, 'admin')
  await open(page, 'admin', phone(page.viewportSize()?.width) ? '#/settings' : '#/settings/you-general')
  const nav = page.getByRole('navigation', { name: 'Settings' })
  await expect(nav.getByRole('group', { name: people.admin.name }).getByRole('button')).toHaveText(OWN_PAGES.map(name => new RegExp(`${name}$`)))
  await expect(nav.getByRole('group', { name: BRAND })).toContainText('admins only')
  await expect(nav.getByRole('group', { name: BRAND }).getByRole('button')).toHaveText(WORKSPACE_PAGES.map(name => new RegExp(`${name}$`)))
  await expect(nav.getByRole('button', { name: ABOUT, exact: true })).toHaveCount(0)
})
