// The Routines page's long lists and a run's chart. Ways it could break: the 21st team routine shows with no press, or
// can't be reached; Deleted opens by itself, can't be opened from the keyboard, or doesn't say whether it's open; Show all
// drops the focus; a report's chart shows as its source text instead of a drawing.
import { expect, test } from './support/fx.js'
import { DELETED_ROUTINES, FIRST_DELETED_HIDDEN, MANY_ROUTINES, TEAM_ROUTINES } from './support/many-routines.js'

test('Routines: 20 team routines show, then Show all; Deleted opens by keyboard to its latest 10, then Show all', async ({ fx, page }) => {
  await fx.seedSaved({ scenario: 'Normal' }, MANY_ROUTINES)
  await page.goto('/?demo#/routines')
  const team = page.getByRole('region', { name: 'Team Routines' })
  const rows = team.locator('[data-routine-open]')
  await expect(rows).toHaveCount(20)
  await team.getByRole('button', { name: `Show all ${TEAM_ROUTINES}`, exact: true }).press('Enter')
  await expect(rows).toHaveCount(TEAM_ROUTINES)
  await expect(rows.nth(20)).toBeFocused()
  await expect(team.locator('[data-show-more]')).toHaveCount(0)

  const gone = page.getByRole('region', { name: `Deleted ${DELETED_ROUTINES}` })
  const fold = gone.getByRole('button', { name: `Deleted ${DELETED_ROUTINES}`, exact: true })
  const deleted = gone.locator('[data-deleted-routine]')
  await expect(fold).toHaveAttribute('aria-expanded', 'false')
  await expect(deleted).toHaveCount(0)
  await fold.press('Enter')
  await expect(fold).toHaveAttribute('aria-expanded', 'true')
  await expect(deleted).toHaveCount(10)
  await expect(gone.getByText("They don't run. Restore one within 30 days.")).toBeVisible()
  await gone.getByRole('button', { name: `Show all ${DELETED_ROUTINES}`, exact: true }).press('Enter')
  await expect(deleted).toHaveCount(DELETED_ROUTINES)
  await expect(gone.getByRole('button', { name: `Restore ${FIRST_DELETED_HIDDEN}`, exact: true })).toBeFocused()
  await fold.press('Space')
  await expect(fold).toHaveAttribute('aria-expanded', 'false')
  await expect(deleted).toHaveCount(0)

  // A click anywhere on the heading's row opens it too, and a restored routine joins the team's list.
  await gone.getByRole('heading', { level: 2 }).locator('xpath=..').click()
  await gone.getByRole('button', { name: `Restore ${FIRST_DELETED_HIDDEN}`, exact: true }).click()
  await expect(team.getByRole('button', { name: FIRST_DELETED_HIDDEN, exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: `Deleted ${DELETED_ROUTINES - 1}`, exact: true })).toBeVisible()
})

test("Routines: a run's report draws its chart, with its numbers in Table", async ({ fx, page }) => {
  await fx.seed({ scenario: 'Normal' })
  await page.goto('/?demo#/routines/routine-weekly-numbers-report/runs/rc_weekly-numbers-report-0')
  const report = page.getByRole('dialog', { name: 'Weekly numbers report' }).locator('[data-run-report]')
  const chart = report.getByRole('figure', { name: 'Every day beat last week' })
  await expect(chart).toHaveAttribute('data-state', 'ready')
  await expect(chart.locator('[data-chart-area] svg').first()).toBeVisible()
  await expect(report).not.toContainText('type: bar')
  await chart.getByRole('radio', { name: 'Table' }).click()
  await expect(chart.locator('[data-chart-table]')).toContainText('$9,840')
})
