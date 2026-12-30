// Settings > General, Web access, Data and privacy and Change history (desktop: on a phone these team pages are read-only,
// see settings-pages-phone.spec.ts). Each control does what it says; the picks the app keeps survive a reload and Reset
// demo clears them. The change history's download is checked in sample-data.spec.ts.
import { readFileSync } from 'node:fs'
import { expect, test, type Fx } from './support/fx.js'
import type { Page } from '@playwright/test'
import { main, toast, goTo, resetDemo, savedMark } from './support/settings.js'

async function start(page: Page, fx: Fx, hash: string) {
  await fx.seed({})
  await page.goto('/?demo' + hash)
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
}

const h1 = (page: Page, name: string) => page.getByRole('heading', { level: 1, name, exact: true })
const combo = (page: Page, name: string) => main(page).getByRole('combobox', { name, exact: true })

test('General: the brand name is saved, survives a reload and Reset demo clears it', async ({ fx, page }) => {
  // The page's old address still opens it.
  await start(page, fx, '#/settings/team-agent')
  await expect(page).toHaveURL(/#\/settings\/team-general$/)
  await expect(h1(page, 'General')).toBeVisible()
  const brand = main(page).getByRole('textbox', { name: 'Brand name', exact: true })
  await expect(brand).toHaveValue('Northline Outdoor')
  await brand.fill('Northline Trail')
  await brand.press('Enter')
  await expect(savedMark(page, 'Brand name')).toBeVisible()

  await page.reload()
  await expect(brand).toHaveValue('Northline Trail')

  // Memory is under Plugins, so nothing here opens it.
  await expect(main(page).getByText(/memory/i)).toHaveCount(0)

  await resetDemo(page)
  await goTo(page, 'team-general')
  await expect(brand).toHaveValue('Northline Outdoor')
})

test('Inhouse agent: Which websites it can read switches between the list and any public website, survives a reload and Reset demo clears it', async ({ fx, page }) => {
  await start(page, fx, '#/settings/team-web')
  const reach = main(page).getByRole('radiogroup', { name: 'Websites Inhouse may open', exact: true })
  const listed = reach.getByRole('radio', { name: 'Only websites you list' }), any = reach.getByRole('radio', { name: 'Any public website' })
  await expect(listed).toBeChecked()
  // The list belongs to its own choice: with any website allowed there is nothing to list.
  await expect(main(page).getByRole('textbox', { name: 'Add a website', exact: true })).toBeVisible()
  await any.click()
  await expect(any).toBeChecked()
  await expect(main(page).getByRole('textbox', { name: 'Add a website', exact: true })).toHaveCount(0)
  await page.reload()
  await expect(any).toBeChecked()
  await resetDemo(page)
  await goTo(page, 'team-web')
  await expect(listed).toBeChecked()
})

test('Data and privacy: retention is saved and asks before it shortens, survives a reload and Reset demo clears it; Export downloads a sample and delete answers', async ({ fx, page }) => {
  await start(page, fx, '#/settings/team-data')
  await expect(h1(page, 'Data and privacy')).toBeVisible()
  await expect(combo(page, 'Tasks: 12 months')).toBeVisible()
  await expect(combo(page, 'Activity: 12 months')).toBeVisible()
  // One door: there is no support access to give, so no Inhouse team access switch.
  await expect(main(page).getByText('Inhouse team access', { exact: true })).toHaveCount(0)

  await combo(page, 'Tasks: 12 months').click()
  await expect(page.getByRole('listbox', { name: 'Tasks' }).getByRole('option')).toHaveText([/^3 months(\s*check)?$/, /^6 months(\s*check)?$/, /^12 months(\s*check)?$/, /^24 months(\s*check)?$/, /^Until deleted(\s*check)?$/])
  // Shorter deletes what's older for good, so it asks first; Cancel leaves the setting as it was.
  await page.getByRole('option', { name: '6 months' }).click()
  const shorter = page.getByRole('dialog', { name: 'Delete tasks older than 6 months?', exact: true })
  await expect(shorter).toContainText("The next nightly cleanup deletes every task older than 6 months, for the whole team. This can't be undone.")
  await shorter.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(shorter).toHaveCount(0)
  await expect(combo(page, 'Tasks: 12 months')).toBeVisible()
  await combo(page, 'Tasks: 12 months').click()
  await page.getByRole('option', { name: '6 months' }).click()
  await shorter.getByRole('button', { name: 'Delete older tasks', exact: true }).click()
  await expect(combo(page, 'Tasks: 6 months')).toBeVisible()
  // Longer deletes nothing, so it's saved at once.
  await combo(page, 'Activity: 12 months').click()
  await page.getByRole('option', { name: 'Until deleted' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(combo(page, 'Activity: Until deleted')).toBeVisible()
  // The change history's own retention is a fact, not a choice: a line says it, and only the two above can be picked.
  await expect(main(page).getByText('Deleted tasks and files stay in the trash for 30 days. The change history is always kept for 12 months.', { exact: true })).toBeVisible()
  await expect(main(page).getByRole('combobox')).toHaveCount(2)

  await page.reload()
  await expect(combo(page, 'Tasks: 6 months')).toBeVisible()
  await expect(combo(page, 'Activity: Until deleted')).toBeVisible()

  // Export downloads the demo's invented sample, in the product export's shape, and changes nothing.
  const [file] = await Promise.all([page.waitForEvent('download'), main(page).getByRole('button', { name: 'Export data', exact: true }).click()])
  expect(file.suggestedFilename()).toMatch(/^inhouse-export-\d{4}-\d{2}-\d{2}\.ndjson$/)
  const sample = readFileSync(await file.path(), 'utf8').trimEnd().split('\n').map(l => JSON.parse(l) as Record<string, unknown>)
  expect(sample[0]).toMatchObject({ format: 1, kind: 'brand', sample: true })
  expect(sample.at(-1)).toMatchObject({ end: true })
  await expect(toast(page, 'Sample export downloaded. The demo uses invented data.')).toBeVisible()
  await expect(h1(page, 'Data and privacy')).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)

  // Deleting is Inhouse support's: the button says who to write to, with nothing here that deletes or sends.
  await main(page).getByRole('button', { name: 'Ask support', exact: true }).click()
  const remove = page.getByRole('dialog', { name: 'Delete this workspace?', exact: true })
  await expect(remove).toContainText("Only Inhouse support can do this, so it can't happen by mistake. Write to wasim@usefulbuild.com from your work email")
  await expect(remove.getByRole('button')).toHaveText(['Cancel', 'Copy the address'])
  await remove.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(remove).toHaveCount(0)

  await resetDemo(page)
  await goTo(page, 'team-data')
  await expect(combo(page, 'Tasks: 12 months')).toBeVisible()
  await expect(combo(page, 'Activity: 12 months')).toBeVisible()
})

test('Audit log: pausing the agent adds a row at the top that survives a reload, and Resume takes it away', async ({ fx, page }) => {
  await start(page, fx, '#/settings/team-audit')
  await expect(h1(page, 'Change history')).toBeVisible()
  const rows = main(page).locator('[data-setting]')
  const paused = main(page).getByText('Sam Mercer paused Inhouse', { exact: true })
  const seeded = main(page).getByText('Sam Mercer changed an approval rule', { exact: true })
  await expect(seeded).toBeVisible()
  await expect(paused).toHaveCount(0)

  // Pause from General: the history gets a row above the seeded ones.
  await goTo(page, 'team-general')
  await main(page).getByRole('button', { name: 'Pause Inhouse', exact: true }).click()
  await expect(page.getByRole('status', { name: 'Inhouse agent is paused' })).toBeVisible()
  await goTo(page, 'team-audit')
  await expect(paused).toBeVisible()
  await expect(rows.first()).toContainText('Sam Mercer paused Inhouse')
  await expect(rows.first()).toContainText('Tasks, routines and jobs stopped')
  await expect(rows.first()).toContainText(/Today, \d{1,2}:\d{2}\s?[AP]M/)

  await page.reload()
  await expect(paused).toBeVisible()

  // Resume: the row goes, the seeded rows stay.
  await goTo(page, 'team-general')
  await main(page).getByRole('button', { name: 'Resume Inhouse', exact: true }).click()
  await expect(toast(page, 'Your Inhouse agent is running again')).toBeVisible()
  await goTo(page, 'team-audit')
  await expect(paused).toHaveCount(0)
  await expect(seeded).toBeVisible()
})
