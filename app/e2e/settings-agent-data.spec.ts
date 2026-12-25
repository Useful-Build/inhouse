// Settings > Inhouse agent, Data and privacy and Audit log (desktop: on a phone these team pages are read-only, see
// settings-pages-phone.spec.ts). Each control does what it says; the picks the app keeps survive a reload and Reset demo
// clears them. The audit log's download is checked in sample-data.spec.ts.
import { readFileSync } from 'node:fs'
import { expect, test, type Fx } from './support/fx.js'
import type { Page } from '@playwright/test'

async function start(page: Page, fx: Fx, hash: string) {
  await fx.seed({})
  await page.goto('/?demo' + hash)
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
}

const main = (page: Page) => page.getByRole('main')
const toast = (page: Page, text: string) => page.locator('[data-toast]').filter({ hasText: text })
const goTo = (page: Page, tab: string) => page.evaluate(t => { location.hash = `#/settings/${t}` }, tab)
const h1 = (page: Page, name: string) => page.getByRole('heading', { level: 1, name, exact: true })
const combo = (page: Page, name: string) => main(page).getByRole('combobox', { name, exact: true })

/** Reset demo (Act and Normal come back, Today opens). */
async function resetDemo(page: Page) {
  await page.getByRole('button', { name: /Demo switches/ }).click()
  const switches = page.getByRole('dialog', { name: 'Demo switches' })
  await switches.getByRole('button', { name: 'Reset demo' }).click()
  await expect(page.getByRole('heading', { level: 1 }).first()).toContainText('things need you today')
  await page.getByRole('button', { name: 'Close demo switches' }).click()
}

test('Inhouse agent: the brand name is saved, survives a reload and Reset demo clears it; its links open Team memory and Skills', async ({ fx, page }) => {
  await start(page, fx, '#/settings/team-agent')
  await expect(h1(page, 'Inhouse agent')).toBeVisible()
  const brand = main(page).getByRole('textbox', { name: 'Brand name', exact: true })
  await expect(brand).toHaveValue('Northline Outdoor')
  await brand.fill('Northline Trail')
  await expect(toast(page, 'Saved')).toBeVisible()

  await page.reload()
  await expect(brand).toHaveValue('Northline Trail')

  // Open team memory goes to Team memory; Open skills goes to the Skills page.
  await main(page).getByRole('button', { name: 'Open team memory', exact: true }).click()
  await expect(h1(page, 'Team memory')).toBeVisible()
  await expect(page).toHaveURL(/#\/settings\/team-memory$/)
  await goTo(page, 'team-agent')
  await main(page).getByRole('button', { name: 'Open skills', exact: true }).click()
  await expect(main(page).getByRole('radio', { name: 'Skills', exact: true, checked: true })).toBeVisible()
  await expect(page).toHaveURL(/#\/skills$/)

  await resetDemo(page)
  await goTo(page, 'team-agent')
  await expect(brand).toHaveValue('Northline Outdoor')
})

test('Inhouse agent: Which websites it can read switches between the list and any public website, survives a reload and Reset demo clears it', async ({ fx, page }) => {
  await start(page, fx, '#/settings/team-agent')
  await expect(combo(page, 'Which websites it can read: Only the listed websites')).toBeVisible()
  await combo(page, 'Which websites it can read: Only the listed websites').click()
  await page.getByRole('option', { name: 'Any public website' }).click()
  await expect(combo(page, 'Which websites it can read: Any public website')).toBeVisible()
  await page.reload()
  await expect(combo(page, 'Which websites it can read: Any public website')).toBeVisible()
  await resetDemo(page)
  await goTo(page, 'team-agent')
  await expect(combo(page, 'Which websites it can read: Only the listed websites')).toBeVisible()
})

test('Data and privacy: retention is saved, survive a reload and Reset demo clears them; Next cleanup shows; Export downloads a sample and delete answers', async ({ fx, page }) => {
  await start(page, fx, '#/settings/team-data')
  await expect(h1(page, 'Data and privacy')).toBeVisible()
  await expect(combo(page, 'Tasks: 12 months')).toBeVisible()
  await expect(combo(page, 'Activity history: 12 months')).toBeVisible()
  // One door: there is no support access to give, so no Inhouse team access switch.
  await expect(main(page).getByText('Inhouse team access', { exact: true })).toHaveCount(0)

  await combo(page, 'Tasks: 12 months').click()
  await expect(page.getByRole('listbox', { name: 'Tasks' }).getByRole('option')).toHaveText([/^3 months(\s*check)?$/, /^6 months(\s*check)?$/, /^12 months(\s*check)?$/, /^24 months(\s*check)?$/, /^Until deleted(\s*check)?$/])
  await page.getByRole('option', { name: '6 months' }).click()
  await expect(combo(page, 'Tasks: 6 months')).toBeVisible()
  await combo(page, 'Activity history: 12 months').click()
  await page.getByRole('option', { name: 'Until deleted' }).click()
  await expect(combo(page, 'Activity history: Until deleted')).toBeVisible()
  // The audit log's own retention is a fact, not a choice: its row shows 12 months as text.
  // The row: the innermost block holding its label and the 12 months (no styling classes), not the card around every row.
  // (Its line says "12 months" too, so the row is the block holding the value itself, not just the words.)
  const audit = main(page).locator('div').filter({ has: page.getByText('Audit log', { exact: true }) }).filter({ has: page.getByText('12 months', { exact: true }) }).last()
  await expect(audit).not.toContainText('Tasks')
  await expect(audit).toContainText('Record of changes to settings, rules and members. Always kept for 12 months.')
  await expect(audit.getByText('12 months', { exact: true })).toBeVisible()
  await expect(audit.getByRole('combobox')).toHaveCount(0)

  await page.reload()
  await expect(combo(page, 'Tasks: 6 months')).toBeVisible()
  await expect(combo(page, 'Activity history: Until deleted')).toBeVisible()

  // Next cleanup says when the nightly cleanup runs next (03:30 UTC, in the brand's time).
  await expect(main(page).getByText('Next cleanup', { exact: true })).toBeVisible()
  await expect(main(page).getByText(/^(Today|[A-Z][a-z]{2}, .+) at \d{1,2}:\d{2}\s?[AP]M$/)).toBeVisible()

  // Export downloads the demo's invented sample, in the product export's shape, and changes nothing.
  const [file] = await Promise.all([page.waitForEvent('download'), main(page).getByRole('button', { name: 'Export data', exact: true }).click()])
  expect(file.suggestedFilename()).toMatch(/^inhouse-export-\d{4}-\d{2}-\d{2}\.ndjson$/)
  const sample = readFileSync(await file.path(), 'utf8').trimEnd().split('\n').map(l => JSON.parse(l) as Record<string, unknown>)
  expect(sample[0]).toMatchObject({ format: 1, kind: 'brand', sample: true })
  expect(sample.at(-1)).toMatchObject({ end: true })
  await expect(toast(page, 'Sample export downloaded. The demo uses invented data.')).toBeVisible()
  await expect(h1(page, 'Data and privacy')).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)

  // Deleting is Inhouse support's: the row names them and their address as plain text, with nothing to send.
  await expect(main(page)).toContainText('Email Inhouse support at wasim@usefulbuild.com to request deletion.')
  await expect(main(page).getByText('Inhouse support · wasim@usefulbuild.com', { exact: true })).toBeVisible()
  await expect(main(page).getByRole('button', { name: 'Ask the team' })).toHaveCount(0)

  await resetDemo(page)
  await goTo(page, 'team-data')
  await expect(combo(page, 'Tasks: 12 months')).toBeVisible()
  await expect(combo(page, 'Activity history: 12 months')).toBeVisible()
})

test('Audit log: pausing the agent adds a row at the top that survives a reload, and Resume takes it away', async ({ fx, page }) => {
  await start(page, fx, '#/settings/team-audit')
  await expect(h1(page, 'Audit log')).toBeVisible()
  const paused = main(page).getByText('Sam Mercer paused your Inhouse agent', { exact: true })
  const seeded = main(page).getByText('Sam Mercer changed an approval rule', { exact: true })
  await expect(seeded).toBeVisible()
  await expect(paused).toHaveCount(0)

  // Pause from Spending limits: the log gets a row above the seeded one.
  await goTo(page, 'team-spend')
  await main(page).getByRole('button', { name: 'Pause Inhouse agent', exact: true }).click()
  await expect(page.getByRole('status', { name: 'Inhouse agent is paused' })).toBeVisible()
  await goTo(page, 'team-audit')
  await expect(paused).toBeVisible()
  await expect(main(page).getByText(/^Tasks, routines and jobs stopped\s·\s/)).toBeVisible()
  const top = async (loc: typeof paused) => (await loc.boundingBox())!.y
  expect(await top(paused)).toBeLessThan(await top(seeded))

  await page.reload()
  await expect(paused).toBeVisible()

  // Resume: the row goes, the seeded rows stay.
  await goTo(page, 'team-spend')
  await main(page).getByRole('button', { name: 'Resume Inhouse agent', exact: true }).click()
  await expect(toast(page, 'Your Inhouse agent is running again')).toBeVisible()
  await goTo(page, 'team-audit')
  await expect(paused).toHaveCount(0)
  await expect(seeded).toBeVisible()
})
