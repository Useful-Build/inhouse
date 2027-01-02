// The Library's charts, as the regression suite captures and scans them: part of `STATES` (states.ts).
import { expect } from '@playwright/test'
import type { Page } from '@playwright/test'
import type { UiState } from './states.js'

/** As `pointerAway` (states.ts), which this file can't import: that one imports this. */
const pointerAway = (page: Page) => page.mouse.move(page.viewportSize()!.width - 1, 0)

export const LIBRARY_CHARTS: UiState[] = [
  {
    // The Charts tab: each tile is its chart.
    name: 'act-library-charts', scenario: 'Normal', hash: '#/library', ready: 'Show all 38', a11y: true,
    act: async page => {
      await page.getByRole('radiogroup', { name: 'File type' }).getByRole('radio', { name: /^Charts/ }).click()
      await expect(page.locator('main [data-tile] [data-chart] svg')).toHaveCount(2)
      await pointerAway(page)
    },
  },
  {
    // A chart file opened: the card a task draws beside its facts, with its own two buttons.
    name: 'act-library-chart-viewer', scenario: 'Normal', hash: '#/library/r-revenue-chart', ready: 'Every day beat last week', a11y: true,
    before: page => page.emulateMedia({ reducedMotion: 'reduce' }),
    act: async page => {
      const viewer = page.getByRole('dialog', { name: 'File: Revenue by day' })
      await expect(viewer.locator('[data-md-chart] [data-chart] svg')).toBeVisible()
      await expect(viewer.getByRole('button', { name: 'Save as PNG' })).toBeVisible()
      await pointerAway(page)
    },
  },
  {
    // A routine's report scrolled to the files it saved: its chart is the last row, by its title.
    name: 'act-routine-report-chart-file', scenario: 'Normal', hash: '#/routines/routine-weekly-numbers-report/runs/rc_weekly-numbers-report-0', ready: 'Every day beat last week', a11y: true,
    before: page => page.emulateMedia({ reducedMotion: 'reduce' }),
    act: async page => {
      const sheet = page.getByRole('dialog', { name: 'Weekly numbers report' })
      await expect(sheet.locator('[data-md-chart]')).toHaveAttribute('data-state', 'ready')
      const row = sheet.locator('[data-run-file]').filter({ hasText: 'Chart, from this report' })
      await row.scrollIntoViewIfNeeded()
      await expect(row.getByRole('button', { name: 'Open Revenue by day' })).toBeInViewport({ ratio: 1 })
      await pointerAway(page)
    },
  },
]
