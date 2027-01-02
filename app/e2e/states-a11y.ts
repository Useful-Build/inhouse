// Dialogs, menus and side sheets that only a11y.spec.ts scans. Not in STATES: visual.spec.ts takes a picture of every
// state there, and these need the scan only.
import { expect } from '@playwright/test'
import type { Page } from '@playwright/test'
import { chartsAnswered, type UiState } from './states.js'
import { pickPlace, placeButton } from './support/library.js'
import { dock, turnTo } from './support/today-ring.js'

/** A state on one page whose pop-up `act` opens. `ready` holds no count or demo figure: the demo's rows change. */
const popUp = (name: string, hash: string, ready: string, act: (page: Page) => Promise<void>, scenario = 'Normal'): UiState =>
  ({ name, scenario, hash, ready, act })

const dialog = (page: Page, name: string | RegExp) => page.getByRole('dialog', { name })

export const A11Y_STATES: UiState[] = [
  popUp('pop-search', '#/today', 'Good morning, Sam.', async page => {
    await page.keyboard.press('ControlOrMeta+k')
    await expect(dialog(page, 'Search').getByRole('combobox')).toBeFocused()
  }),
  popUp('pop-today-why', '#/today', 'things need you today.', async page => {
    // The card flips to ask why: reduced motion, so it is read on its back, not on the way round.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await turnTo(page, 'Paid orders still not shipped')
    await dock(page).getByRole('button', { name: 'Not a problem', exact: true }).click()
    await expect(page.getByRole('heading', { name: "Why isn't this a problem?" })).toBeFocused()
  }, 'Busy morning'),
  popUp('pop-check-rules', '#/routines', 'Routines', async page => {
    await page.locator('main').getByRole('button', { name: 'Morning check', exact: true }).click()
    await page.locator('[data-check-rules]').click()
    await expect(dialog(page, 'Rules for the check')).toBeVisible()
  }),
  popUp('pop-activity-sheet', '#/activity', 'Activity', async page => {
    await page.locator('main [data-activity-row]').first().click()
    await expect(page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true })).toBeVisible()
  }),
  popUp('pop-results-proof', '#/results', 'Money on your records', async page => {
    await page.locator('main [data-results-figure] button').first().click()
    await expect(page.locator('[data-results-proof]')).toBeVisible()
  }),
  popUp('pop-library-folders', '#/library', 'Show all', async page => {
    await placeButton(page).click()
    await expect(page.getByRole('menu', { name: 'Where files came from' })).toBeVisible()
  }),
  popUp('pop-library-file-menu', '#/library', 'Show all', async page => {
    await page.locator('main').getByRole('button', { name: /^Actions for / }).first().focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('menu', { name: 'File actions' })).toBeVisible()
  }),
  popUp('pop-library-delete', '#/library', 'Show all', async page => {
    await page.locator('main').getByRole('button', { name: 'Select', exact: true }).click()
    await page.locator('main [data-file]').first().click()
    await page.getByRole('toolbar', { name: 'Selected files' }).getByRole('button', { name: 'Delete' }).click()
    await expect(dialog(page, 'Delete files')).toBeVisible()
  }),
  popUp('pop-library-deleted', '#/library', 'Show all', async page => {
    await pickPlace(page, 'Recently deleted')
    await expect(page.getByRole('menu')).toHaveCount(0)
  }),
  popUp('pop-task-menu', '#/chats/all', 'Select', async page => {
    await page.locator('main [data-chat-row]').first().getByRole('button', { name: 'Task actions' }).focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('menu', { name: 'Task actions' })).toBeVisible()
  }),
  popUp('pop-composer-tools', '#/chats/stuck', 'Worked for', async page => {
    await page.getByRole('textbox', { name: 'Message Inhouse' }).click()
    await page.locator('[data-composer-tools]').click()
    await expect(page.getByRole('menu')).toBeVisible()
  }),
  popUp('pop-chart-window', '#/chats/new', 'What should we work on today?', async page => {
    await chartsAnswered(page)
    await page.getByRole('log', { name: 'Conversation' }).getByRole('button', { name: 'Enlarge' }).first().click()
    await expect(page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true })).toBeVisible()
  }),
  popUp('pop-invite', '#/settings/team-members', 'Invite someone', async page => {
    await page.locator('main').getByRole('button', { name: 'Invite someone', exact: true }).click()
    await expect(dialog(page, 'Invite someone')).toBeVisible()
  }),
  popUp('pop-disconnect', '#/tools/mcp:larkdesk', 'Larkdesk', async page => {
    await page.locator('main').getByRole('button', { name: 'Disconnect', exact: true }).click()
    await expect(dialog(page, 'Disconnect Larkdesk')).toBeVisible()
  }),
  popUp('pop-skill-delete', '#/skills/stuck-order-nudge', 'Runs in', async page => {
    await page.getByRole('button', { name: 'Delete skill' }).click()
    await expect(dialog(page, 'Delete skill')).toBeVisible()
  }),
  popUp('pop-memory-reject', '#/memory', 'Waiting for you', async page => {
    await page.getByRole('button', { name: /^(Reject|Keep it): / }).first().click()
    await expect(page.getByRole('dialog')).toBeVisible()
  }),
]
