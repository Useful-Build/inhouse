// The states of the sidebar, in the order STATES lists them.
import { expect } from '@playwright/test'
import type { UiState } from './states.js'
import { pointerAway } from './support/pointer.js'

export const SIDEBAR_STATES: UiState[] = [
  {
    // The demo pins nothing, so one task is pinned first: both headings then show folded.
    name: 'act-sidebar-folded', scenario: 'Normal', hash: '#/approvals', ready: 'One at a time', a11y: true,
    act: async page => {
      // The phone keeps the sidebar in a drawer; on desktop it is always there.
      const menu = page.getByRole('button', { name: 'Menu' })
      if (await menu.isVisible()) await menu.click()
      const bar = page.getByRole('complementary', { name: 'Sidebar' })
      const row = bar.locator('[data-chat-row]').first()
      await row.hover()
      await row.getByRole('button', { name: 'Task actions' }).click()
      await page.getByRole('menu', { name: 'Task actions' }).getByRole('menuitem', { name: 'Pin', exact: true }).click()
      // The toast times out by itself, so a shot could catch it or not.
      await page.locator('[data-toast]').getByRole('button', { name: 'Dismiss' }).click()
      await bar.getByRole('button', { name: /^Pinned/ }).click()
      const recent = bar.getByRole('button', { name: /^Recent Tasks/ })
      await recent.click()
      await expect(recent).toContainText(/New answer.*\d+ needs? you/)
      await pointerAway(page)
    },
  },
]
