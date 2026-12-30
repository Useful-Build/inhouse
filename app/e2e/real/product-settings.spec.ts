// The product's Settings on the test build (the product bundle, a signed-in Admin): what it leaves out because nothing reads
// it yet, where Pause and the Brand name live, and where a link to a page the product doesn't have lands. It would fail if
// the product showed Language, Text size or Two-step sign-in again, kept Who approves what reachable by a
// link, lost the Pause button from the General page, or showed an empty brand name (the sidebar's subtitle, the Settings
// menu's and the Brand name row come from the seeded `b:name` setting).
import { expect, test } from '../support/test-build/index.js'
import type { Page } from '@playwright/test'
import { open, signInAs } from '../support/clients/real.js'
import { SEED_SETTINGS } from '../../server/seed/brand.ts'

const BRAND = String(SEED_SETTINGS.find(([, key]) => key === 'b:name')![2])
const phone = (w: number | undefined) => (w ?? 1440) < 600
/** A settings row (or one of a table's), by its title. */
const rowOf = (page: Page, title: string) => page.getByRole('main').locator(`[data-setting="${title}"]`)

test('Account and Data and privacy leave out Language, Text size and Inhouse team access', async ({ page, context }) => {
  await signInAs(context, 'admin')
  const main = page.getByRole('main')
  await open(page, 'admin', '#/settings/you-general')
  await expect(page.getByRole('heading', { level: 1, name: 'Account', exact: true })).toBeVisible()
  await expect(main.getByRole('heading', { level: 2, name: 'Theme', exact: true })).toBeVisible()
  for (const hidden of ['Language', 'Text size']) await expect(main.getByText(hidden, { exact: true })).toHaveCount(0)
  await open(page, 'admin', '#/settings/team-data')
  await expect(page.getByRole('heading', { level: 1, name: 'Data and privacy', exact: true })).toBeVisible()
  await expect(main.getByRole('button', { name: 'Export data', exact: true })).toBeVisible()
  // One door: no support access row on the product either.
  await expect(main.getByText('Inhouse team access', { exact: true })).toHaveCount(0)
})

test('General shows the seeded brand name', async ({ page, context }) => {
  await signInAs(context, 'admin')
  const main = page.getByRole('main')
  // The page's address before it was called General: it still opens it.
  await open(page, 'admin', '#/settings/team-agent')
  await expect(page.getByRole('heading', { level: 1, name: 'General', exact: true })).toBeVisible()
  await expect(main.getByText('Brand name', { exact: true })).toBeVisible()
  // A phone reads a team page as text; a desktop Admin edits it in a field.
  if (phone(page.viewportSize()?.width)) await expect(rowOf(page, 'Brand name').getByText(BRAND, { exact: true })).toBeVisible()
  else {
    await expect(main.getByRole('textbox', { name: 'Brand name', exact: true })).toHaveValue(BRAND)
    await expect(page.getByRole('navigation', { name: 'Settings' }).getByRole('group', { name: BRAND })).toBeVisible()
    // The sidebar is its icon rail beside Settings; on any other page it names the brand.
    await open(page, 'admin', '#/approvals')
    await expect(page.getByRole('complementary', { name: 'Sidebar' }).getByText(BRAND, { exact: true })).toBeVisible()
  }
})

test('General holds Pause Inhouse', async ({ page, context }) => {
  await signInAs(context, 'admin')
  await open(page, 'admin', '#/settings/team-general')
  await expect(page.getByRole('heading', { level: 1, name: 'General', exact: true })).toBeVisible()
  // The product's view is pinned to Act: the button is offered. no-stages.spec.ts clicks it.
  await expect(page.getByRole('main').getByRole('button', { name: 'Pause Inhouse', exact: true })).toBeEnabled()
})

test("A link to team-approvals lands on Account and says the page doesn't exist", async ({ page, context }) => {
  await signInAs(context, 'admin')
  await open(page, 'admin', '#/settings/team-approvals')
  await expect(page.getByRole('heading', { level: 1, name: 'Account', exact: true })).toBeVisible()
  await expect(page.locator('[data-toast]').filter({ hasText: "That page doesn't exist. You're on Account." })).toBeVisible()
})

// Web access and the two spend fields (Spending page). An Admin changes them on a computer, a Member never reaches them,
// and the job budget field holds the $100 ceiling and the $0.25 start hold. It would fail if an Admin's choice didn't save
// or come back after a reload, a Member got a control, or the job budget saved a value outside $0.25 to $100.
/**
 * The PUT a settings change sends (route 10). The page shows a change at once, before the server has it, so a test waits
 * for this answer before it reloads or moves on, never for the page alone.
 */
const savedBrand = (page: Page, key: string) =>
  page.waitForResponse(r => r.request().method() === 'PUT' && decodeURIComponent(new URL(r.url()).pathname) === `/api/settings/brand/${key}`)
    .then(r => { expect(r.status(), key).toBe(200) })

test('An Admin turns Search the web off and lets no website be opened, and both stay after a reload', async ({ page, context }) => {
  test.skip(phone(page.viewportSize()?.width), 'a phone reads team settings as text')
  await signInAs(context, 'admin')
  const main = page.getByRole('main')
  await open(page, 'admin', '#/settings/team-web')
  const search = main.getByRole('switch', { name: 'Search the web', exact: true })
  const reach = main.getByRole('radiogroup', { name: 'Websites Inhouse may open', exact: true })
  const listed = reach.getByRole('radio', { name: 'Only websites you list', exact: true })
  const none = reach.getByRole('radio', { name: 'None', exact: true })
  const sites = main.getByRole('list', { name: 'Listed websites', exact: true })
  // The seeded brand: search as the seed stored it (on), reading on and only what's listed (the defaults, never seeded). The
  // test build runs this project on its own fresh D1, and every api spec puts back what it changed, so the seed is what's
  // here. The listed websites sit under the choice that uses them.
  await expect(search).toBeChecked()
  await expect(listed).toBeChecked()
  await expect(sites).toContainText('example.com')
  try {
    await Promise.all([savedBrand(page, 't:websearch'), search.click()])
    await expect(search).not.toBeChecked()
    await Promise.all([savedBrand(page, 't:webfetch_on'), none.click()])
    await expect(none).toBeChecked()
    // With nothing to open there is no list to keep.
    await expect(sites).toHaveCount(0)
    await page.reload()
    await expect(search).not.toBeChecked()
    await expect(none).toBeChecked()
    await expect(listed).not.toBeChecked()
  } finally {
    if (!(await search.isChecked())) await Promise.all([savedBrand(page, 't:websearch'), search.click()])
    if (!(await listed.isChecked())) await Promise.all([savedBrand(page, 't:webfetch_on'), listed.click()])
    await expect(search).toBeChecked()
    await expect(listed).toBeChecked()
    await expect(sites).toContainText('example.com')
  }
})

test('An Admin sets the job budget between $0.25 and $100 next to the one Monthly spending limit', async ({ page, context }) => {
  test.skip(phone(page.viewportSize()?.width), 'a phone reads team settings as text')
  await signInAs(context, 'admin')
  const main = page.getByRole('main')
  await open(page, 'admin', '#/settings/team-spend')
  await expect(main.getByRole('textbox', { name: 'Monthly limit', exact: true })).toHaveCount(1)
  const JOB = 'Limit for one background job'
  const job = main.getByRole('textbox', { name: JOB, exact: true })
  await expect(job).toHaveValue('$25')
  let moved = false
  try {
    for (const over of ['$150', '0.10']) {
      await job.fill(over)
      await job.press('Enter')
      await expect(main.getByText('Enter an amount from $0.25 to $100.', { exact: true })).toBeVisible()
    }
    await job.fill('60')
    // "Saved" shows in the row for a moment once the server has it, so it is watched for from before the save.
    await Promise.all([savedBrand(page, 's:job_cap'), expect(rowOf(page, JOB).locator('[data-saved]')).toBeVisible(), job.press('Enter')])
    moved = true
    await expect(job).toHaveValue('$60')
    await page.reload()
    await expect(job).toHaveValue('$60')
  } finally {
    // Put back only what was saved (an unchanged value sends no PUT to wait for).
    if (moved) {
      await job.fill('$25')
      await Promise.all([savedBrand(page, 's:job_cap'), job.press('Enter')])
      await expect(job).toHaveValue('$25')
    }
  }
})

test('A Member who follows a link to a workspace page reads about the workspace instead, with no control', async ({ page, context }) => {
  await signInAs(context, 'dana')
  const main = page.getByRole('main')
  for (const tab of ['team-general', 'team-members', 'team-modes', 'team-web', 'team-slack', 'team-spend', 'team-data', 'team-audit']) {
    // A new load each time: a link opened from outside the app.
    await page.goto('about:blank')
    await open(page, 'dana', `#/settings/${tab}`)
    await expect(page.getByRole('heading', { level: 1, name: 'About this workspace', exact: true }), tab).toBeVisible()
    await expect(page, tab).toHaveURL(/#\/settings\/team-about$/)
  }
  // What they can read of the settings: the facts, and who is on the team.
  await expect(rowOf(page, 'Websites it may open')).toContainText('Only the ones your admins listed')
  await expect(rowOf(page, 'Tasks are kept for')).toContainText('12 months')
  await expect(rowOf(page, 'Sam Mercer')).toContainText('Admin')
  const content = main.locator('[data-settings-content]')
  for (const role of ['switch', 'textbox', 'combobox', 'radio'] as const) await expect(content.getByRole(role), role).toHaveCount(0)
  // A phone has its Back to the menu there.
  await expect(content.getByRole('button')).toHaveCount(phone(page.viewportSize()?.width) ? 1 : 0)
})

// An Admin adds and removes websites in a list. A pasted link shows the name it adds, and a name the agent can never reach is
// refused under the field, with no request sent. It would fail if an Admin couldn't save the list, if a link added its path,
// or if a refusal only showed as a toast.
test('An Admin adds and removes websites in the list, and a pasted link adds only the site', async ({ page, context }) => {
  test.skip(phone(page.viewportSize()?.width), 'a phone reads team settings as text')
  await signInAs(context, 'admin')
  const main = page.getByRole('main')
  await open(page, 'admin', '#/settings/team-web')
  const sites = main.locator('[data-websites]')
  const field = sites.getByRole('textbox', { name: 'Add a website', exact: true })
  const saved = () => page.waitForResponse(r => r.request().method() === 'PUT' && decodeURIComponent(new URL(r.url()).pathname).endsWith('/t:webfetch')).then(r => { expect(r.status()).toBe(200) })
  // The seeded brand has a list saved: only that website.
  await expect(sites).toContainText('example.com')
  try {
    // www. is kept as pasted (the server and runner match hosts exactly), so this link has none.
    await field.fill('https://Docs.example.com/wholesale/catalog?x=1')
    await expect(sites).toContainText('Adds docs.example.com')
    await Promise.all([saved(), sites.getByRole('button', { name: 'Add', exact: true }).click()])
    await expect(sites.getByRole('button', { name: 'Remove docs.example.com', exact: true })).toBeVisible()
    await page.reload()
    await expect(sites).toContainText('docs.example.com')
    // A name the agent can never reach is refused under the field, with no request sent.
    await field.fill('https://erp.local/login')
    await expect(sites).toContainText('erp.local is a name inside a network')
    await expect(sites.getByRole('button', { name: 'Add', exact: true })).toBeDisabled()
  } finally {
    // Put the seeded list back.
    const remove = sites.getByRole('button', { name: 'Remove docs.example.com', exact: true })
    if (await remove.count()) await Promise.all([saved(), remove.click()])
    await expect(sites.getByRole('button', { name: 'Remove docs.example.com', exact: true })).toHaveCount(0)
    await expect(sites).toContainText('example.com')
  }
})
