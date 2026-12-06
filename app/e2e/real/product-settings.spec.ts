// The product's Settings on the test build (the product bundle, a signed-in Admin): what it leaves out because nothing reads
// it yet, where Pause and the Brand name live, and where a link to a page the product doesn't have lands. It would fail if
// the product showed Language, Text size or Two-step sign-in again, kept Who approves what or Run limits reachable by a
// link, lost the Pause button from the Spending cap page, or showed an empty brand name (the sidebar's subtitle and the
// Brand name row come from the seeded `b:name` setting).
import { expect, test } from '../support/test-build/index.js'
import type { Page } from '@playwright/test'
import { open, signInAs } from '../support/clients/real.js'
import { SEED_SETTINGS } from '../../server/seed/brand.ts'

const BRAND = String(SEED_SETTINGS.find(([, key]) => key === 'b:name')![2])
/** The test build's brand is seeded with web search on (a brand seeded since S-42; an older one with no row reads off). */
const SEARCH_SEEDED = SEED_SETTINGS.find(([, key]) => key === 't:websearch')?.[2] === true
const phone = (w: number | undefined) => (w ?? 1440) < 600

test('General and Data and access leave out Language, Text size, Two-step sign-in and Inhouse team access', async ({ page, context }) => {
  await signInAs(context, 'admin')
  const main = page.getByRole('main')
  await open(page, 'admin', '#/settings/you-general')
  await expect(page.getByRole('heading', { level: 1, name: 'General', exact: true })).toBeVisible()
  await expect(main.getByText('Theme', { exact: true })).toBeVisible()
  for (const hidden of ['Language', 'Text size']) await expect(main.getByText(hidden, { exact: true })).toHaveCount(0)
  await open(page, 'admin', '#/settings/team-data')
  await expect(page.getByRole('heading', { level: 1, name: 'Data and access', exact: true })).toBeVisible()
  await expect(main.getByText('Your team', { exact: true })).toBeVisible()
  // One door: no support access row on the product either.
  for (const hidden of ['Inhouse team access', 'Two-step sign-in']) await expect(main.getByText(hidden, { exact: true })).toHaveCount(0)
})

test('The Inhouse agent page shows the seeded brand name and leaves out Tone and Signs emails as', async ({ page, context }) => {
  await signInAs(context, 'admin')
  const main = page.getByRole('main')
  await open(page, 'admin', '#/settings/team-agent')
  await expect(page.getByRole('heading', { level: 1, name: 'Inhouse agent', exact: true })).toBeVisible()
  await expect(main.getByText('Brand name', { exact: true })).toBeVisible()
  // A phone reads a team page as text; a desktop Admin edits it in a field.
  if (phone(page.viewportSize()?.width)) await expect(main.getByText(BRAND, { exact: true })).toBeVisible()
  else {
    await expect(main.getByRole('textbox', { name: 'Brand name', exact: true })).toHaveValue(BRAND)
    await expect(page.getByRole('complementary', { name: 'Sidebar' }).getByText(BRAND, { exact: true })).toBeVisible()
  }
  for (const hidden of ['Tone', 'Signs emails as']) await expect(main.getByText(hidden, { exact: true })).toHaveCount(0)
})

test('Spending cap holds Pause Inhouse agent, and the menu has no Who approves what, Run limits or Notifications', async ({ page, context }) => {
  await signInAs(context, 'admin')
  await open(page, 'admin', '#/settings/team-spend')
  await expect(page.getByRole('heading', { level: 1, name: 'Spending cap', exact: true })).toBeVisible()
  // The product's view is pinned to Act: the button is offered. no-stages.spec.ts clicks it.
  await expect(page.getByRole('main').getByRole('button', { name: 'Pause Inhouse agent', exact: true })).toBeEnabled()
  if (phone(page.viewportSize()?.width)) await page.getByRole('button', { name: 'Back to settings' }).click()
  const nav = page.getByRole('navigation', { name: 'Settings' })
  await expect(nav.getByRole('button', { name: 'Spending cap', exact: true })).toBeVisible()
  for (const gone of ['Who approves what', 'Run limits', 'Notifications']) await expect(nav.getByRole('button', { name: gone, exact: true })).toHaveCount(0)
})

for (const tab of ['team-approvals', 'team-limits', 'you-notif']) {
  test(`A link to ${tab} lands on General and says the page doesn't exist`, async ({ page, context }) => {
    await signInAs(context, 'admin')
    await open(page, 'admin', `#/settings/${tab}`)
    await expect(page.getByRole('heading', { level: 1, name: 'General', exact: true })).toBeVisible()
    await expect(page.locator('[data-toast]').filter({ hasText: "That page doesn't exist. You're on General." })).toBeVisible()
  })
}

// The web switches (Inhouse agent page) and the two spend fields (Spending cap page). An Admin changes them on a
// computer, a Member reads them as text, and the job budget field holds the $100 ceiling and the $0.25 start hold. It
// would fail if an Admin's switch didn't save or come back after a reload, a Member got a control, an Admin got a
// control over which websites it may open, or the job budget saved a value outside $0.25 to $100.
/**
 * The PUT a settings change sends (route 10). The page shows a change at once, before the server has it, so a test waits
 * for this answer before it reloads or moves on, never for the page alone.
 */
const savedBrand = (page: Page, key: string) =>
  page.waitForResponse(r => r.request().method() === 'PUT' && decodeURIComponent(new URL(r.url()).pathname) === `/api/settings/brand/${key}`)
    .then(r => { expect(r.status(), key).toBe(200) })

test('An Admin flips Search the web and Read web pages, and they stay after a reload', async ({ page, context }) => {
  test.skip(phone(page.viewportSize()?.width), 'a phone reads team settings as text')
  await signInAs(context, 'admin')
  const main = page.getByRole('main')
  await open(page, 'admin', '#/settings/team-agent')
  const search = main.getByRole('switch', { name: 'Search the web', exact: true })
  const read = main.getByRole('switch', { name: 'Read web pages', exact: true })
  // The seeded brand: search as the seed stored it (on), reading on (the default, never seeded). The test build runs this
  // project on its own fresh D1, and every api spec puts back what it changed, so the seed is what's here. The websites it
  // may read are a list below them (no field: Add is its own row).
  expect(SEARCH_SEEDED, 'the seed stores search on').toBe(true)
  await expect(search).toBeChecked()
  await expect(read).toBeChecked()
  await expect(main.getByRole('region', { name: 'Websites it may read', exact: true })).toContainText('example.com')
  try {
    await Promise.all([savedBrand(page, 't:websearch'), search.click()])
    await expect(search).not.toBeChecked()
    await Promise.all([savedBrand(page, 't:webfetch_on'), read.click()])
    await expect(read).not.toBeChecked()
    await page.reload()
    await expect(search).not.toBeChecked()
    await expect(read).not.toBeChecked()
  } finally {
    if (!(await search.isChecked())) await Promise.all([savedBrand(page, 't:websearch'), search.click()])
    if (!(await read.isChecked())) await Promise.all([savedBrand(page, 't:webfetch_on'), read.click()])
    await expect(search).toBeChecked()
    await expect(read).toBeChecked()
  }
})

test('An Admin sets the job budget between $0.25 and $100 next to the one Monthly cap', async ({ page, context }) => {
  test.skip(phone(page.viewportSize()?.width), 'a phone reads team settings as text')
  await signInAs(context, 'admin')
  const main = page.getByRole('main')
  await open(page, 'admin', '#/settings/team-spend')
  await expect(main.getByRole('textbox', { name: 'Monthly cap', exact: true })).toHaveCount(1)
  const job = main.getByRole('textbox', { name: 'Job budget', exact: true })
  await expect(job).toHaveValue('$25')
  let moved = false
  try {
    for (const over of ['$150', '0.10']) {
      await job.fill(over)
      await job.press('Enter')
      await expect(main.getByText('Enter an amount from $0.25 to $100.', { exact: true })).toBeVisible()
    }
    await job.fill('60')
    await Promise.all([savedBrand(page, 's:job_cap'), job.press('Enter')])
    moved = true
    await expect(job).toHaveValue('$60')
    await expect(page.locator('[data-toast]').filter({ hasText: 'Saved' })).toBeVisible()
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

test('A Member reads the web switches and both spend fields as text, with no control', async ({ page, context }) => {
  await signInAs(context, 'dana')
  const main = page.getByRole('main')
  await open(page, 'dana', '#/settings/team-agent')
  await expect(page.getByRole('heading', { level: 1, name: 'Inhouse agent', exact: true })).toBeVisible()
  for (const name of ['Search the web', 'Read web pages']) {
    await expect(main.getByText(name, { exact: true })).toBeVisible()
    await expect(main.getByRole('switch', { name, exact: true })).toHaveCount(0)
  }
  await open(page, 'dana', '#/settings/team-spend')
  await expect(page.getByRole('heading', { level: 1, name: 'Spending cap', exact: true })).toBeVisible()
  await expect(main.getByText('Job budget', { exact: true })).toBeVisible()
  await expect(main.getByText('$25', { exact: true })).toBeVisible()
  for (const name of ['Monthly cap', 'Job budget']) await expect(main.getByRole('textbox', { name, exact: true })).toHaveCount(0)
})

// A2 (Stage 2, mockup 2B): an Admin adds and removes websites in a list. A pasted link shows the name it adds, a name the agent
// can never reach is refused under the field, and only the Inhouse team can save the mode that opens every public website, so
// the list is always what decides. It would fail if an Admin couldn't save the list (Inhouse-only before A2), if a link added
// its path, or if a refusal only showed as a toast.
test('An Admin adds and removes websites in the list, and a pasted link adds only the site', async ({ page, context }) => {
  test.skip(phone(page.viewportSize()?.width), 'a phone reads team settings as text')
  await signInAs(context, 'admin')
  const main = page.getByRole('main')
  await open(page, 'admin', '#/settings/team-agent')
  const sites = main.getByRole('region', { name: 'Websites it may read', exact: true })
  const field = sites.getByRole('textbox', { name: 'Add a website', exact: true })
  const saved = () => page.waitForResponse(r => r.request().method() === 'PUT' && decodeURIComponent(new URL(r.url()).pathname).endsWith('/t:webfetch')).then(r => { expect(r.status()).toBe(200) })
  // The seeded brand has a list saved: only that website.
  await expect(sites).toContainText('example.com')
  try {
    // www. is kept as pasted (the server and runner match hosts exactly), so this link has none.
    await field.fill('https://Docs.example.com/wholesale/catalog?x=1')
    await expect(sites).toContainText('Adds docs.example.com')
    await Promise.all([saved(), sites.getByRole('button', { name: 'Add website', exact: true }).click()])
    await expect(sites.getByRole('button', { name: 'Remove docs.example.com', exact: true })).toBeVisible()
    await page.reload()
    await expect(sites).toContainText('docs.example.com')
    // A name the agent can never reach is refused under the field, with no request sent.
    await field.fill('https://erp.local/login')
    await expect(sites).toContainText('erp.local is a name inside a network')
    await expect(sites.getByRole('button', { name: 'Add website', exact: true })).toBeDisabled()
  } finally {
    // Put the seeded list back.
    const remove = sites.getByRole('button', { name: 'Remove docs.example.com', exact: true })
    if (await remove.count()) await Promise.all([saved(), remove.click()])
    await expect(sites.getByRole('button', { name: 'Remove docs.example.com', exact: true })).toHaveCount(0)
    await expect(sites).toContainText('example.com')
  }
})
