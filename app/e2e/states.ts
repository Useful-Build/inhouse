// The UI states the regression suite captures (visual.spec.ts) and scans (a11y.spec.ts).
// Every page, scenario and pop-up, plus the problem panel, the trace window, a Settings dropdown, the Library and See all,
// and the states only a click reaches: Today handled and all approved, Models' switches, a delete question, Select mode
// in the Library and All chats, the Library's file viewer and an open Help guide.
import { expect } from '@playwright/test'
import type { Page } from '@playwright/test'
import type { DemoSwitches, SavedDemo } from './support/fx.js'
import { mockClient, routeReady } from './support/clients/mock.js'
import { openTraceFrom } from './support/steps.js'
import { turnTo } from './support/today-ring.js'
import { draftRows, openDraft } from './support/approvals.js'
import { MANY_ROUTINES } from './support/many-routines.js'

export const THEMES = ['light', 'dark'] as const
export type Theme = (typeof THEMES)[number]

export type UiState = {
  name: string
  scenario: string
  hash: string
  /** Text that shows once the state is ready. */
  ready: string
  /** A second text waited for too, where the page has another part that loads on its own. */
  alsoReady?: string
  /** Runs before the page opens (a held request, for a loading state). */
  before?: (page: Page) => Promise<void>
  /** Opens a pop-up after the page loads. */
  act?: (page: Page) => Promise<void>
  /** Part of the a11y scan (main pages and main pop-ups). */
  a11y?: boolean
  /** Settings saved before the page opens (the demo's own, as `seedSaved` takes them). */
  settings?: Record<string, string>
  /** Anything else the demo saved before the page opens, as `seedSaved` takes it. */
  saved?: SavedDemo
  /** Shot at the page's whole height, though it has an `act` (a state without one always is). */
  whole?: boolean
  /** Demo-only switches the page is seeded with. */
  demo?: DemoSwitches
}

// Opens the sidebar drawer on a phone; on desktop the sidebar is always there.
async function sidebar(page: Page) {
  const menu = page.getByRole('button', { name: 'Menu' })
  if (await menu.isVisible()) await menu.click()
  return page.getByRole('complementary', { name: 'Sidebar' })
}

// The demo has no stages since decision A13 (option B), as the product: the `act-` names are the baselines' from before.
const page_ = (name: string, scenario: string, hash: string, ready: string, a11y = false): UiState =>
  ({ name, scenario, hash, ready, a11y })

/** Opens the mode picker. False on a phone, which keeps its modes in "+". */
async function openModes(page: Page): Promise<boolean> {
  if (await page.getByRole('button', { name: 'Menu' }).isVisible()) return false
  // Reduced motion, so the pill is where it belongs at once and a shot never catches it as glass.
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.getByRole('button', { name: 'Model: Smart', exact: true }).click()
  await expect(page.getByRole('radio', { name: 'Smart', exact: true })).toBeChecked()
  await pointerAway(page)
  return true
}

/**
 * A settled card leaves the thread for its turn's steps row: opens the newest folded row, where the card's title shows. Pressed
 * once every card has read its action and the chat rests at its end, so the row opens from the same place each time, and
 * it stays in view as its steps come in.
 */
const openFolded = (title: string) => async (page: Page) => {
  const row = page.getByRole('log', { name: 'Conversation' }).locator('[data-steps][data-folded]').last()
  await expect(row).toBeVisible()
  await page.waitForFunction(() => {
    const box = document.querySelector('[role=log]')!.closest('.overflow-auto')!
    return !box.querySelector(':is([data-action-card="loading"], [data-question="loading"])') && box.scrollHeight - box.scrollTop - box.clientHeight < 1
  })
  const button = row.getByRole('button', { name: /^Worked for/ })
  await button.click()
  await expect(row.locator('[data-fold-card]').filter({ hasText: title })).toBeVisible()
  await expect(button).toBeInViewport()
}

/**
 * A new chat asked for one of each chart type, with reduced motion so every chart is drawn in place, once the answer has
 * ended with its five drawn cards and the failed one.
 */
export async function chartsAnswered(page: Page) {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.getByRole('textbox', { name: 'Message Inhouse' }).fill('Show me one of each chart type')
  await page.keyboard.press('Enter')
  const log = page.getByRole('log', { name: 'Conversation' })
  await expect(log.locator('[data-md-chart][data-state="failed"]')).toBeVisible({ timeout: 30_000 })
  await expect(log).not.toHaveAttribute('aria-busy', 'true')
  await expect(log.locator('[data-md-chart][data-state="ready"]')).toHaveCount(5)
}

/** New Task's ideas have landed (on a computer: the fan's label row says which set; the phone keeps its stacked cards). */
async function ideasShown(page: Page, note: string) {
  if (page.viewportSize()!.width <= 760) return
  await expect(page.locator('main [data-pick-label]')).toContainText(note)
  await expect(page.locator('main [data-pick-card]').first()).toBeVisible()
}
/** A blank New Task in a scenario, shot once its ideas have landed. */
const newTask = (name: string, scenario: string, note: string): UiState => ({
  name, scenario, hash: '#/chats/new', ready: 'What should we work on today?', a11y: true,
  act: async page => { await ideasShown(page, note); await pointerAway(page) },
})

/** The Monday reorder list's sheet, opened from its row, with its last runs in. */
async function openReorderList(page: Page) {
  await page.locator('main').getByRole('button', { name: 'Monday reorder list', exact: true }).click()
  const sheet = page.getByRole('dialog', { name: 'Monday reorder list' })
  await expect(sheet.getByRole('list', { name: 'Last runs' })).toBeVisible()
  await pointerAway(page)
  return sheet
}

export const STATES: UiState[] = [
  page_('act-activity', 'Normal', '#/activity', 'Activity', true),
  page_('act-routines', 'Normal', '#/routines', 'Routines', true),
  page_('act-tools', 'Normal', '#/tools', 'Store and shipping', true),
  {
    name: 'act-tools-checked', scenario: 'Normal', hash: '#/tools', ready: 'Store and shipping', a11y: true,
    act: async page => {
      await page.getByRole('button', { name: 'Check for updates', exact: true }).click()
      await expect(page.locator('[data-updates=done]')).toContainText('Checked 3 connectors just now')
      await toTop(page)
      await pointerAway(page)
    },
  },
  page_('act-tool-shopify', 'Normal', '#/tools/shopify', 'On its own', true),
  {
    name: 'act-tool-shopify-permissions', scenario: 'Normal', hash: '#/tools/shopify', ready: 'On its own', a11y: true,
    act: async page => {
      await page.locator('main').getByRole('tab', { name: 'Permissions', exact: true }).click()
      // Fourteen reads, and the first six of the twenty-four changes until Show all.
      await expect(page.locator('main [data-ability]')).toHaveCount(20)
      await toTop(page)
      await pointerAway(page)
    },
  },
  page_('act-tool-disconnected', 'Tool disconnected', '#/tools/gorgias', "Gorgias's sign-in ended"),
  page_('act-skills', 'Normal', '#/skills', 'Ideas for Shopify brands', true),
  page_('act-usage', 'Normal', '#/usage', 'Breakdown', true),
  page_('act-results', 'Normal', '#/results', 'Money on your records', true),
  page_('act-usage-cap', 'Cap reached', '#/usage', '$250.00'),
  {
    // One day of data is one bar on the month's axis, never a block across the chart.
    name: 'act-usage-one-day', scenario: 'Normal', hash: '#/usage', ready: 'Breakdown',
    demo: { oneDayMonth: true },
  },
  // Ready with its last row: this computer's dictation is asked for after the rest of the page.
  page_('act-settings-general', 'Normal', '#/settings/you-general', 'Your voice stays on this computer.', true),
  page_('act-settings-memory', 'Normal', '#/memory', 'Waiting for you', true),
  page_('act-memory-you', 'Normal', '#/memory/you', 'Learn from my tasks', true),
  page_('act-settings-audit', 'Normal', '#/settings/team-audit', 'changed an approval rule'),
  page_('act-settings-data', 'Normal', '#/settings/team-data', 'Where it lives'),
  page_('act-first-day', 'First day', '#/today', "Let's get your Inhouse agent ready."),
  // Today redesign, build 1: day one with the checklist hidden, the quiet day's figures, and a check that didn't finish.
  page_('act-setup-hidden', 'Setup hidden', '#/today', 'Finish setup', true),
  page_('act-quiet-day', 'Quiet day', '#/today', 'None need you.', true),
  page_('act-check-failed', 'Check failed', '#/today', 'Run the check now', true),
  page_('act-loading', 'Loading', '#/today', 'Good morning'),
  // Today's scenes with no finding cards (TodayScene.dc.html): a check running, every card set aside, checks paused and
  // the load error. Day one, the quiet day and the stopped check are the states above.
  page_('act-today-checking', 'Checking now', '#/today', 'Reading your connected tools', true),
  page_('act-today-handled', 'All handled', '#/today', 'You handled all 6 cards today', true),
  page_('act-today-paused', 'Store disconnected', '#/today', 'Checks Paused', true),
  page_('act-today-error', "Couldn't load", '#/today', "Couldn't load today's cards", true),
  page_('act-cap-today', 'Cap reached', '#/today', 'Spending limit reached.'),
  page_('act-today', 'Normal', '#/today', '3 things need you today.', true),
  // The ring of cards as the approved board draws it: six cards, and the morning whose Stripe read failed.
  page_('act-today-busy', 'Busy morning', '#/today', '6 things need you today.', true),
  page_('act-today-partly', 'Partly checked', '#/today', "wasn't read at", true),
  // The low stock card in front: its stock to today, then dashed to the day it's gone.
  { ...page_('act-today-stock', 'Busy morning', '#/today', '6 things need you today.', true),
    act: async page => { await turnTo(page, 'Canvas Day Pack runs out Nov 20'); await pointerAway(page); await expect(page.locator('[data-front] [data-card-chart] svg')).toBeVisible(); await atRest(page) } },
  {
    // Ask Inhouse from the dock: the card rides in the opened composer, and the page lifts to make room.
    name: 'act-today-ask', scenario: 'Busy morning', hash: '#/today', ready: '6 things need you today.', a11y: true,
    act: async page => {
      // Reduced motion, so the ring is at its smaller size at once: shrinking over time, the browser keeps text it drew on
      // the way, and the dock's letters came out one of two ways.
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.getByRole('toolbar', { name: 'Card actions' }).getByRole('button', { name: 'Ask Inhouse', exact: true }).click()
      await expect(page.getByRole('textbox', { name: 'Ask Inhouse' })).toBeFocused()
      await expect(page.locator('[data-ring-hint]')).toHaveCSS('height', '0px')
      await atRest(page)
    },
  },
  {
    // The mode picker as it opens: the plain pill on Smart, with its line.
    name: 'pop-mode-picker', scenario: 'Busy morning', hash: '#/today', ready: '6 things need you today.', a11y: true,
    act: async page => { await openModes(page) },
  },
  {
    name: 'pop-mode-picker-expert', scenario: 'Busy morning', hash: '#/today', ready: '6 things need you today.', a11y: true,
    act: async page => {
      if (!await openModes(page)) return
      await page.getByRole('radio', { name: 'Expert', exact: true }).click()
      await expect(page.getByRole('button', { name: 'Model: Expert', exact: true })).toBeVisible()
      await pointerAway(page)
    },
  },
  // Questions across the page, then every card one height, two to a row.
  page_('act-approvals', 'Normal', '#/approvals', 'One at a time', true),
  {
    // A refund with more rows than its card shows: all of them in its panel, where it's approved.
    name: 'pop-approvals-show-all', scenario: 'Normal', hash: '#/approvals', ready: 'One at a time', a11y: true,
    act: async page => {
      const refund = page.locator('[data-action-card]').filter({ has: page.getByRole('heading', { name: /^Refund \$238/ }) })
      // A phone draws the card in full and keeps its own button for the rest.
      const all = refund.getByRole('button', { name: /^Show (all )?\d+/ })
      if (await all.count() === 0) return
      await all.evaluate(el => (el as HTMLElement).focus({ preventScroll: true }))
      await page.keyboard.press('Enter')
      const panel = page.locator('[data-card-sheet]')
      await expect(panel.getByRole('button', { name: 'Approve', exact: true })).toBeVisible()
      await expect(panel.locator('[data-sheet-footer][inert]')).toHaveCount(0)
    },
  },
  // Nothing waits: one line and the way back to Today.
  page_('act-approvals-empty', 'Quiet day', '#/approvals', 'Nothing is waiting for you.', true),
  // Ready once the list's own button shows: the files load after the rest of the page.
  page_('act-library', 'Normal', '#/library', 'Show all 36', true),
  // The Library with nothing in it yet, and while it loads.
  page_('act-library-first-day', 'First day', '#/library', 'No files yet', true),
  page_('act-library-loading', 'Loading', '#/library', 'All files', true),
  page_('act-chat-stuck', 'Normal', '#/chats/stuck', '3 orders · $556', true),
  page_('act-chats-all', 'Normal', '#/chats/all', 'Kestrel delivery times', true),
  // A 450-change batch card in its chat, and its full list.
  page_('act-chat-batch', 'Normal', '#/chats/vip-tags', 'and 448 more', true),
  // Stage 1 PR 2 (demo long jobs, helpers and web steps).
  // The job card and the chat's messages are read apart, so each job state waits for the card and the last message.
  { ...page_('act-chat-job-running', 'Normal', '#/chats/catalog-audit', 'Working on a long job', true), alsoReady: 'Moving through bottles, packs and accessories next' },
  { ...page_('act-chat-job-finished', 'Normal', '#/chats/seasonal-restock', 'Ran for 18 min.', true), alsoReady: 'All 9 low-cover SKUs are checked' },
  { ...page_('act-chat-job-budget', 'Normal', '#/chats/ad-spend-audit', 'It reached the most one job may spend', true), alsoReady: 'Finished Meta Ads prospecting cohorts' },
  page_('act-chat-web', 'Normal', '#/chats/competitor-prices', 'Cairn Insulated Bottle sits right in the middle', true),
  {
    name: 'pop-batch-sheet', scenario: 'Normal', hash: '#/chats/vip-tags', ready: 'and 448 more', a11y: true,
    act: async page => {
      // The chat behind the sheet has settled first (no scroller moved for 3 frames), so the shot's background is the same
      // every run; then the sheet opens from the keyboard with a focus that doesn't scroll (a click would scroll the chat
      // by however far the button sits under the composer).
      await page.evaluate(() => new Promise<void>((resolve, reject) => {
        const scrollers = () => [...document.querySelectorAll<HTMLElement>('*')].filter(e => e.scrollHeight > e.clientHeight && /auto|scroll/.test(getComputedStyle(e).overflowY))
        const measure = () => scrollers().map(e => e.scrollTop).join(',')
        let prev = measure()
        let same = 0
        let frames = 0
        const tick = () => {
          const now = measure()
          same = now === prev ? same + 1 : 0
          prev = now
          if (same >= 3) return resolve()
          if (++frames > 240) return reject(new Error(`The chat behind the sheet never settled (last ${now})`))
          requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
      }))
      await page.getByRole('button', { name: /^See all 450: / }).evaluate(el => (el as HTMLElement).focus({ preventScroll: true }))
      await page.keyboard.press('Enter')
      const sheet = page.getByRole('dialog', { name: 'Tag 450 orders as “VIP”' })
      await expect(sheet.locator('[data-item]').first()).toBeVisible()
      await expect(sheet.getByRole('button', { name: 'Approve all 450' })).toBeVisible()
      // The list reads more as it scrolls: wait until the first page is in and nothing is loading.
      await expect(sheet.getByRole('status')).toHaveCount(0)
    },
  },
  {
    name: 'pop-notifications', scenario: 'Normal', hash: '#/today', ready: 'Good morning, Sam.', a11y: true,
    act: async page => {
      await page.getByRole('button', { name: 'Notifications' }).click()
      await expect(page.getByText('Mark all as read')).toBeVisible()
    },
  },
  {
    name: 'pop-account', scenario: 'Normal', hash: '#/today', ready: 'Good morning, Sam.', a11y: true,
    act: async page => {
      await (await sidebar(page)).getByRole('button', { name: 'Settings' }).click()
      await expect(page.getByRole('menu').getByText('sam@northline.example', { exact: true })).toBeVisible()
      await expect(page.getByRole('menu').getByText('Admin', { exact: true })).toBeVisible()
    },
  },
  {
    name: 'chat-empty', scenario: 'Normal', hash: '#/today', ready: 'Good morning, Sam.', a11y: true,
    act: async page => {
      await (await sidebar(page)).getByRole('button', { name: 'New Task' }).click()
      await expect(page.getByText('What should we work on today?')).toBeVisible()
      await ideasShown(page, 'Picked from your tools this week')
      // Off the sidebar's New Task row, so its hover keys don't show.
      await pointerAway(page)
    },
  },
  {
    // The chart card (chart.tsx) and the stacked bars' Table view, at the window's height. Every card in its Chart view is
    // visual.spec.ts's act-chat-charts-all.
    name: 'act-chat-charts', scenario: 'Normal', hash: '#/chats/new', ready: 'What should we work on today?', a11y: true,
    act: async page => {
      await chartsAnswered(page)
      const log = page.getByRole('log', { name: 'Conversation' })
      await log.locator('[data-md-chart]').filter({ hasText: 'Orders fell 18% after Nov 28' }).getByRole('radio', { name: 'Table' }).click()
      await expect(log.locator('[data-chart-table]')).toBeVisible()
      await pointerAway(page)
    },
  },
  // New Task's other states on a computer (the approved board's NewTask3-*): each from its own scenario.
  newTask('chat-empty-starter', 'First check due', 'Your own picks come after the first check'),
  newTask('chat-empty-shopify', 'Shopify only', 'Questions for your store'),
  newTask('chat-empty-none', 'First day', 'No tools needed for these'),
  newTask('chat-empty-unreadable', 'Tools unreadable', 'These work without them'),
  {
    // Paused where an Admin pauses it (Settings > General), then a blank New Task.
    ...newTask('chat-empty-paused', 'Normal', 'Picked from your tools this week'),
    hash: '#/settings/team-general', ready: 'Pause Inhouse',
    act: async page => {
      await page.locator('main').getByRole('button', { name: 'Pause Inhouse', exact: true }).click()
      await page.getByRole('button', { name: 'Dismiss' }).first().click()
      await page.evaluate(() => { location.hash = '#/chats/new' })
      await ideasShown(page, 'Picked from your tools this week')
      await expect(page.locator('[data-chat-notice]')).toBeVisible()
      await expect(page.locator('main [data-pick-hint]')).toHaveText('The ideas come back when an Admin resumes the agent.')
      await pointerAway(page)
    },
  },
  {
    name: 'pop-problem-panel', scenario: 'Normal', hash: '#/approvals', ready: 'One at a time', a11y: true,
    act: async page => {
      // The payout's post to #ops-alerts in Slack, from its draft's About line on Approvals.
      await (await openDraft(page, 'Amazon paid out $1,240 less than expected')).locator('[data-about]').click()
      await expect(page.getByRole('dialog').getByRole('button', { name: 'Approve and post' })).toBeVisible()
    },
  },
  {
    name: 'pop-trace', scenario: 'Normal', hash: '#/chats/stuck', ready: '3 orders · $556', a11y: true,
    act: async page => {
      await openTraceFrom(page.locator('main').getByRole('button', { name: /^Worked for 9s/ }).last())
      await expect(page.getByRole('dialog', { name: /What your Inhouse agent did/ })).toContainText('9.4s')
    },
  },
  {
    // Today once every draft is approved and sent: every card muted (text-done). The approvals are made on the
    // Approvals page under a paused clock, which then runs past the sends (at once, on an app timer) and their notices,
    // so no toast or "going out" line is left to race the screenshot.
    name: 'act-today-approved', scenario: 'Normal', hash: '#/approvals', ready: 'One at a time', a11y: true,
    act: async page => {
      // A fixed, believable stamp on every run: the demo clock reads 8:00 AM plus the time since the demo started
      // (saved at the first load). The page clock is set back to that moment and held, so every approval says
      // "8:00 AM" however long the run took; it moves only by runFor below (the sends), then runs again.
      const started = await mockClient(page).demoStartedAt()
      expect(typeof started).toBe('number')
      await page.clock.install({ time: started })
      await page.clock.pauseAt(started + 20_000)
      for (let n = await draftRows(page).count(); n > 0; n--) {
        await draftRows(page).first().getByRole('button', { name: /^Approve/ }).click()
        await expect(draftRows(page)).toHaveCount(n - 1)
        // Past the moment the cards take no answer after they moved.
        await page.clock.runFor(600)
      }
      // The pointer leaves the last Approve before the clock runs: the list closes up under it, a "sent" notice can rise
      // under it, and a toast under the pointer pauses every countdown (src/shell/Toasts.tsx), so no notice would ever
      // leave however far the clock ran (run 46020352931: the pointer at 146,688, over a "sent" notice).
      await pointerAway(page)
      await page.clock.runFor(30_000)
      // Each "sent" notice starts its 3-second countdown in an effect once React has rendered it (src/shell/Toasts.tsx),
      // and React renders on a real task the paused clock doesn't step: when runFor above ends before that render, the
      // countdown waits on the paused clock and the notices stay for the shot (run 44956112491). Step on until they've gone.
      await expect.poll(async () => { await page.clock.runFor(1_000); return page.locator('[data-toast]').count() }, { message: 'every toast has left' }).toBe(0)
      await page.evaluate(() => { location.hash = '#/today' })
      // Every draft approved: what's left are the findings, to look at.
      await expect(page.getByRole('heading', { level: 1 })).toContainText('3 things need you today.')
      // No hover or focus left over from the last Approve click on the card now under the pointer.
      await pointerAway(page)
      await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur() })
      await atRest(page)
      // Timers run again (axe needs them); the approvals already carry their 8:00 AM stamp.
      await page.clock.resume()
    },
  },
  {
    // Models: every model but Smart turned off (an off switch in both themes), and Smart's locked switch with its reason
    // in a tooltip, reached by keyboard and fully shown.
    name: 'act-settings-models', scenario: 'Normal', hash: '#/settings/team-modes', ready: 'Models', a11y: true,
    act: async page => {
      // On a phone team settings are read-only text (D4): the shot is the page as it opens.
      if (await page.getByRole('button', { name: 'Menu' }).isVisible()) return
      for (const name of ['Expert', 'Fast']) {
        const other = page.getByRole('switch', { name, exact: true })
        await other.click()
        await expect(other).not.toBeChecked()
      }
      await pointerAway(page)
      await page.getByRole('combobox', { name: /^Thinking for Smart/ }).focus()
      await page.keyboard.press('Tab')
      await expect(page.getByRole('switch', { name: 'Smart', exact: true })).toBeFocused()
      await expect(page.getByRole('tooltip').filter({ hasText: 'One model has to stay on' }).first()).toBeVisible()
    },
  },
  {
    // Turning the default model off: the question asks which one takes over, over the page with every model on.
    name: 'pop-settings-default-model', scenario: 'Normal', hash: '#/settings/team-modes', ready: 'Models', a11y: true,
    act: async page => {
      // On a phone team settings are read-only text (D4).
      if (await page.getByRole('button', { name: 'Menu' }).isVisible()) return
      await page.getByRole('switch', { name: 'Smart', exact: true }).click()
      await expect(page.getByRole('dialog', { name: 'Turn off Smart?' }).getByRole('radio', { name: 'Fast', exact: true })).toBeChecked()
      await pointerAway(page)
    },
  },
  {
    // A delete question: the destructive button, from a routine's "···" menu.
    name: 'act-routine-delete', scenario: 'Normal', hash: '#/routines', ready: 'Routines', a11y: true,
    act: async page => {
      await page.locator('main').getByRole('button', { name: /^Actions for / }).first().click()
      await page.getByRole('menuitem', { name: 'Delete' }).click()
      await expect(page.getByRole('dialog', { name: 'Delete routine' }).getByRole('button', { name: 'Delete', exact: true })).toBeVisible()
      // The "···" menu closes when the question opens (it fades out behind the scrim): it must be gone, not left open.
      await expect(page.getByRole('menu')).toHaveCount(0)
    },
  },
  {
    // A deleted routine's own "···" menu, with Remove now, beside its Restore.
    name: 'act-routine-remove', scenario: 'Normal', hash: '#/routines', ready: 'Routines', a11y: true,
    act: async page => {
      const main = page.locator('main')
      const row = main.getByRole('listitem').filter({ hasText: 'Made by' }).first()
      const name = (await row.locator('[data-routine-open]').textContent())!
      await row.getByRole('button', { name: /^Actions for / }).click()
      await page.getByRole('menuitem', { name: 'Delete' }).click()
      await page.getByRole('dialog', { name: 'Delete routine' }).getByRole('button', { name: 'Delete', exact: true }).click()
      // The toast sits over the menu: close it first.
      await page.locator('[data-toast]').getByRole('button', { name: 'Dismiss' }).click()
      await expect(page.locator('[data-toast]')).toHaveCount(0)
      await main.getByRole('button', { name: 'Deleted 1', exact: true }).click()
      const gone = main.locator('[data-deleted-routine]').filter({ hasText: name })
      await expect(gone).toBeVisible()
      // The list opens over a moment and the page grows with it: a scroll made on the way rests wherever the growth had got to.
      await atRest(page)
      await gone.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
      await gone.getByRole('button', { name: `More for ${name}` }).click()
      await expect(page.getByRole('menuitem', { name: 'Remove now' })).toBeVisible()
    },
  },
  // A team with many routines: 20 show, then Show all, and Deleted is folded.
  { ...page_('act-routines-many', 'Normal', '#/routines', 'Show all 24'), saved: MANY_ROUTINES },
  {
    // The same page with Deleted opened: its latest 10, each with Restore, then Show all.
    name: 'act-routines-deleted-open', scenario: 'Normal', hash: '#/routines', ready: 'Show all 24', a11y: true, saved: MANY_ROUTINES, whole: true,
    act: async page => {
      await page.getByRole('button', { name: 'Deleted 12', exact: true }).click()
      await expect(page.locator('main [data-deleted-routine]')).toHaveCount(10)
      await pointerAway(page)
    },
  },
  {
    // A team routine's sheet as it opens: on, with its next run.
    name: 'act-routine-panel', scenario: 'Normal', hash: '#/routines', ready: 'Routines', a11y: true,
    act: async page => { await openReorderList(page) },
  },
  {
    // The same sheet switched off: it says it won't run.
    name: 'act-routine-panel-off', scenario: 'Normal', hash: '#/routines', ready: 'Routines', a11y: true,
    act: async page => {
      const sheet = await openReorderList(page)
      await sheet.getByRole('switch', { name: 'Monday reorder list on or off' }).click()
      await expect(sheet).toContainText("Off. It won't run until you turn it on.")
      await page.locator('[data-toast]').getByRole('button', { name: 'Dismiss' }).click()
      await expect(page.locator('[data-toast]')).toHaveCount(0)
      await pointerAway(page)
    },
  },
  {
    // A run's report with a chart in it, drawn in place.
    name: 'act-routine-report-chart', scenario: 'Normal', hash: '#/routines/routine-weekly-numbers-report/runs/rc_weekly-numbers-report-0', ready: 'Every day beat last week', a11y: true,
    before: page => page.emulateMedia({ reducedMotion: 'reduce' }),
    act: async page => {
      await expect(page.getByRole('dialog', { name: 'Weekly numbers report' }).locator('[data-md-chart]')).toHaveAttribute('data-state', 'ready')
      await pointerAway(page)
    },
  },
  {
    // The built-in check's sheet as it opens: "Reads" folded to one line (the read tools' logos and "1 off"), Last runs in view.
    name: 'act-routine-reads', scenario: 'Normal', hash: '#/routines', ready: 'Routines', a11y: true,
    settings: { 't:check_off': 'gorgias' },
    act: async page => {
      await page.locator('main').getByRole('button', { name: 'Morning check', exact: true }).click()
      const sheet = page.getByRole('dialog', { name: 'Morning check' })
      await expect(sheet.getByRole('button', { name: /^Reads\s*1 off$/ })).toHaveAttribute('aria-expanded', 'false')
      await expect(sheet.getByRole('list', { name: 'Last runs' })).toBeVisible()
    },
  },
  {
    // The same sheet with "Reads" opened: the store always read, then one tool switched off and one on.
    name: 'act-routine-reads-open', scenario: 'Normal', hash: '#/routines', ready: 'Routines', a11y: true,
    settings: { 't:check_off': 'gorgias' },
    act: async page => {
      await page.locator('main').getByRole('button', { name: 'Morning check', exact: true }).click()
      const sheet = page.getByRole('dialog', { name: 'Morning check' })
      await sheet.getByRole('button', { name: /^Reads\s*1 off$/ }).click()
      await expect(sheet.getByRole('list', { name: 'Tools this check reads' }).getByRole('switch', { name: 'Read Gorgias in this check' })).not.toBeChecked()
      await expect(sheet.getByRole('list', { name: 'Last runs' })).toBeVisible()
    },
  },
  {
    // A team routine's sheet with "What the agent was told" opened: the instruction as plain text, above Last runs.
    name: 'act-routine-instruction', scenario: 'Normal', hash: '#/routines', ready: 'Routines', a11y: true,
    act: async page => {
      await page.locator('main').getByRole('button', { name: 'Amazon payout check', exact: true }).click()
      const sheet = page.getByRole('dialog', { name: 'Amazon payout check' })
      await sheet.getByRole('button', { name: 'What the agent was told' }).click()
      await expect(sheet.getByRole('region', { name: 'What the agent was told: Amazon payout check' })).toBeVisible()
      await expect(sheet.getByRole('list', { name: 'Last runs' })).toBeVisible()
    },
  },
  {
    // Today's clear day with a tool switched off for the check: its row at the foot of the receipt, its checks not counted.
    name: 'act-quiet-day-off', scenario: 'Quiet day', hash: '#/today', ready: 'None need you.', a11y: true,
    settings: { 't:check_off': 'gorgias' },
    act: async page => {
      const off = page.locator('[data-receipt-off=gorgias]')
      await expect(off).toContainText('Off for this check')
      // The row is at the foot of the receipt, below the first screen: bring it into the shot.
      await off.scrollIntoViewIfNeeded()
      await pointerAway(page)
    },
  },
  {
    // Select mode in the Library: two files picked, the selection bar with its red Delete.
    name: 'act-library-select', scenario: 'Normal', hash: '#/library', ready: 'All files', a11y: true,
    act: async page => {
      await page.locator('main').getByRole('button', { name: 'Select', exact: true }).click()
      const files = page.locator('main [data-file]')
      await files.nth(0).click()
      await files.nth(1).click()
      await expect(page.getByRole('toolbar', { name: 'Selected files' })).toContainText('2 selected')
    },
  },
  {
    // The Library's file viewer (the lg window, 960px less 40px on a narrow screen), on the first file, with Close on screen.
    name: 'act-library-viewer', scenario: 'Normal', hash: '#/library', ready: 'All files', a11y: true,
    act: async page => {
      await page.locator('main [data-file]').first().click()
      const viewer = page.getByRole('dialog', { name: /^File: / })
      await expect(viewer.getByRole('button', { name: 'Close', exact: true })).toBeInViewport({ ratio: 1 })
      await pointerAway(page)
    },
  },
  {
    // Select mode in All chats: two chats picked (the selected row fill), the selection bar.
    name: 'act-chats-select', scenario: 'Normal', hash: '#/chats/all', ready: 'Kestrel delivery times', a11y: true,
    act: async page => {
      await page.locator('main').getByRole('button', { name: 'Select', exact: true }).click()
      const rows = page.locator('main [data-chat-open]')
      await rows.nth(0).click()
      await rows.nth(1).click()
      await expect(page.getByRole('toolbar', { name: 'Selected tasks' })).toContainText('2 selected')
    },
  },
  {
    // Help and guides with the first guide open in the accordion.
    name: 'pop-help-guide', scenario: 'Normal', hash: '#/today', ready: 'Good morning, Sam.', a11y: true,
    act: async page => {
      await (await sidebar(page)).getByRole('button', { name: 'Settings' }).click()
      await page.getByRole('menuitem', { name: 'Help and guides' }).click()
      const help = page.getByRole('dialog', { name: 'Help and guides' })
      await help.locator('[data-slot="accordion-trigger"]').first().click()
      const guide = help.locator('[data-slot="accordion-content"]').first()
      await expect(guide).toBeVisible()
      // The account menu that opened Help closes as Help opens, and the guide opens with a 200ms height animation.
      await expect(page.getByRole('menu')).toHaveCount(0)
      await atRest(page)
      // At rest the open guide shows all of its text: nothing clips it.
      expect(await guide.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(0)
    },
  },
  {
    name: 'pop-settings-dropdown', scenario: 'Normal', hash: '#/settings/team-spend', ready: 'spent in', a11y: true,
    act: async page => {
      // On a phone team settings are read-only text (D4).
      if (await page.getByRole('button', { name: 'Menu' }).isVisible()) return
      await page.locator('main [role="combobox"]:not([disabled])').first().click()
      await expect(page.getByRole('listbox')).toBeVisible()
    },
  },
  page_('act-approvals-first-day', 'First day', '#/approvals', 'Nothing is waiting for you.', true),
  page_('act-approvals-loading', 'Loading', '#/approvals', 'Reading your tools', true),
  // Tools > Slack as an Admin sees it on, and as someone who hasn't linked their account, with the picker open: a shared channel can't be picked.
  // Ready once the channels Inhouse posts in are read too: they push what's under them down.
  page_('act-channel-slack', 'Normal', '#/tools/slack', 'Add a channel to post in', true),
  {
    name: 'act-slack-link', scenario: 'Normal', hash: '#/tools/slack', ready: 'Add a channel to post in', a11y: true,
    act: async page => {
      await page.getByRole('button', { name: 'Unlink' }).click()
      await expect(page.getByRole('button', { name: 'Link Slack' })).toBeEnabled()
      await toTop(page)
      await pointerAway(page)
    },
  },
  {
    name: 'pop-slack-channels', scenario: 'Normal', hash: '#/tools/slack', ready: 'Add a channel to post in', a11y: true,
    act: async page => {
      await page.getByRole('button', { name: 'Add a channel', exact: true }).click()
      await expect(page.getByRole('menuitem', { name: '#supplier-kestrel' })).toBeVisible()
      await toTop(page)
    },
  },
  // The demo catch-up's PR 1: the ask cards in their chat (a Needs a check, Allow once and Always allow, Always allow
  // first), and Settings > Auto-approvals with the seeded permissions.
  page_('act-chat-order-tags', 'Normal', '#/chats/order-tags', 'Post to #ops-alerts in Slack', true),
  page_('act-settings-permissions', 'Normal', '#/settings/you-permissions', 'Your team', true),
  // A Shopify action's limits, the Notifications page, the chats for the other write
  // cards (a batch that partly went out, a draft order, a refused stock call with its reduction, an order note).
  // Approvals above now carries the two questions; the member's view is checked in src/agent/mock.questions-ceiling.test.ts.
  {
    // The limits' old Settings address opens them where they live now, with one action's being edited.
    name: 'act-settings-ceiling', scenario: 'Normal', hash: '#/settings/team-ceiling', ready: 'Add tags to orders', a11y: true,
    act: async page => {
      const row = page.locator('main [data-ability="shopify.order.tag_add"]')
      await row.getByRole('button', { name: 'Show limits for Add tags to orders' }).click()
      await row.getByRole('button', { name: 'Edit limits: Add tags to orders' }).click()
      const form = row.locator('form[data-limits-form]')
      await expect(form.getByRole('textbox').first()).toBeFocused()
      // The clicks scrolled as far as each needed: one place for the shot.
      await form.evaluate(el => el.scrollIntoView({ block: 'center' }))
      await pointerAway(page)
    },
  },
  // Ready with its two choices: the channels they offer are read after the page opens.
  page_('act-settings-slack', 'Normal', '#/settings/team-slack', 'Morning summary', true),
  // Stage 2 (A1, A2, A3; mockups 1B, 2B, 3A + 3C). A skill's page with the sharing switch (an admin reading Priya's private
  // skill), the question before sharing it, the Web access page with its websites list and a pasted link, and the
  // Spending page with the spend bar once a new limit is saved. On a phone team settings are text.
  // Ready with the instructions: they load after the rest of the page, and make it taller.
  page_('act-skill-sharing', 'Normal', '#/skills/return-reason-summary', 'A list of return reasons with counts', true),
  {
    name: 'act-skill-share-question', scenario: 'Normal', hash: '#/skills/return-reason-summary', ready: 'Share with the team', a11y: true,
    act: async page => {
      await page.getByRole('main').getByRole('switch', { name: 'Share Return reason summary with the whole team' }).click()
      await expect(page.getByRole('dialog', { name: 'Share "Return reason summary" with the team?' })).toBeVisible()
      await toTop(page)
    },
  },
  // A built-in skill's page shows no instructions. Then a person's skill while its instructions are being read (the
  // Instructions card and side rail are already there), and one with reference pages, on its instructions and on one of
  // them. Axe scans these two in skill-references.spec.ts.
  page_('act-skill-built-in', 'Normal', '#/skills/morning-check', 'Try asking', true),
  {
    name: 'act-skill-loading', scenario: 'Normal', hash: '#/skills/reorder-check', ready: 'Instructions',
    // The sample instructions are their own chunk: held, the page stays in its first layout.
    before: async page => { await page.route(/skill-bodies/, () => new Promise<void>(() => undefined)) },
  },
  page_('act-skill-references', 'Normal', '#/skills/reorder-check', 'Supplier terms'),
  {
    name: 'act-skill-reference-open', scenario: 'Normal', hash: '#/skills/reorder-check', ready: 'Supplier terms',
    act: async page => {
      // The pages are listed only once the instructions are in, so a click can't race them arriving.
      await page.getByRole('button', { name: 'Seasonal demand', exact: true }).click()
      await expect(page.getByRole('heading', { name: 'Outdoor packs' })).toBeVisible()
      await toTop(page)
      await pointerAway(page)
    },
  },
  {
    name: 'act-settings-websites', scenario: 'Normal', hash: '#/settings/team-web', ready: 'Websites Inhouse may open', a11y: true,
    settings: { 't:webfetch': 'northlineoutdoor.com\nups.com\nfedex.com\noutdoorretailer.com' },
    act: async page => {
      const field = page.getByRole('main').getByRole('textbox', { name: 'Add a website', exact: true })
      // An admin adds on a phone too (pick 2B). The host is added as pasted (the server matches hosts exactly).
      await field.fill('https://kestrelsupply.com/wholesale/catalog')
      const adds = page.getByRole('main').getByText('Adds kestrelsupply.com')
      await expect(adds).toBeVisible()
      // The line under the field is the state's point: keep it in the shot.
      await adds.scrollIntoViewIfNeeded()
    },
  },
  {
    name: 'act-settings-spend', scenario: 'Normal', hash: '#/settings/team-spend', ready: 'spent in', a11y: true,
    settings: { 's:cap': '$250' },
    act: async page => {
      const cap = page.getByRole('main').getByRole('textbox', { name: 'Monthly limit', exact: true })
      if (!(await cap.count())) return
      await cap.fill('$400')
      await cap.blur()
      await expect(page.getByRole('main').locator('[data-spend-bar]')).toContainText('$400 limit')
    },
  },
  // A change to a team rule, proposed in a task and waiting for the Admin there.
  page_('act-chat-team-rule', 'Normal', '#/chats/friday', 'Waiting for your approval', true),
  page_('act-chat-loyalty-tags', 'Normal', '#/chats/loyalty-tags', 'Sent. 447 of 450 went out. 3 didn’t go out.', true),
  // Both cards were sent, so they are steps of their turns now: each state opens the row to show its card there.
  { ...page_('act-chat-draft-orders', 'Normal', '#/chats/draft-orders', 'nothing is sent or charged', true), act: openFolded('Create a draft order of 12 items') },
  { ...page_('act-chat-stock-fixes', 'Normal', '#/chats/stock-fixes', 'it needs your exact approval', true), act: openFolded('Remove 40 units of stock from item 8012') },
  page_('act-chat-order-note', 'Normal', '#/chats/order-note', 'came from the order, not from you', true),
  // Stage 1 M4-U2b (D3: the demo shows what a brand's people see): the changed tool's page (one notice), one being set up, the card for a
  // write on an unreviewed tool in its chat, that chat's steps with a script's step opened, and what the demo says when it couldn't
  // read the tools connected by address. The Tools list above (act-tools) lists both tools.
  page_('act-tool-quillbay', 'Check failed', '#/tools/mcp:quillbay', "Quillbay's sign-in ended", true),
  {
    name: 'act-tool-quillbay-permissions', scenario: 'Check failed', hash: '#/tools/mcp:quillbay', ready: "Quillbay's sign-in ended", a11y: true,
    act: async page => {
      await page.locator('main').getByRole('tab', { name: 'Permissions', exact: true }).click()
      await expect(page.getByRole('button', { name: 'Show all 60', exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Show all 59', exact: true })).toBeVisible()
      await toTop(page)
      await pointerAway(page)
    },
  },
  ...([
    ['key', 'keyhaven.example', '#connect-key'],
    ['app', 'appvale.example', '[data-redirect-address]'],
    ['open', 'openmere.example', '[data-connected]'],
    ['refused', 'offline.quillbay.example', '[data-connect-notice]'],
  ] as const).map(([step, host, selector]): UiState => ({
    name: `pop-connect-${step}`, scenario: 'Normal', hash: '#/tools', ready: 'Store and shipping', a11y: true,
    act: async page => {
      await page.getByRole('button', { name: 'Add by address', exact: true }).click()
      await page.getByRole('textbox', { name: 'Address', exact: true }).fill(`https://${host}/mcp`)
      await page.getByRole('button', { name: 'Continue', exact: true }).click()
      if (step === 'open') await page.getByRole('button', { name: 'Connect Openmere', exact: true }).click()
      await expect(page.getByRole('dialog').locator(selector)).toBeVisible()
      await pointerAway(page)
    },
  })),
  page_('act-tool-larkdesk', 'Normal', '#/tools/mcp:larkdesk', '"Update a ticket" changed', true),
  page_('act-tool-ledgerline', 'Normal', '#/tools/mcp:ledgerline', "Ledgerline isn't connected yet", true),
  // Connected, with its tools left out of the agent's list (too many to check at once): the one notice and Choose actions.
  page_('act-tool-tidewell', 'Normal', '#/tools/mcp:tidewell', "Inhouse isn't using Tidewell yet", true),
  page_('act-chat-ticket-refund', 'Normal', '#/chats/ticket-refund', "hasn't reviewed this custom tool yet", true),
  {
    name: 'act-chat-ticket-refund-steps', scenario: 'Normal', hash: '#/chats/ticket-refund', ready: "hasn't reviewed this custom tool yet", a11y: true,
    act: async page => {
      await page.getByRole('log', { name: 'Conversation' }).locator('[data-steps] > button').click()
      await expect(page.getByRole('log', { name: 'Conversation' }).locator('[data-steps]')).toContainText('Worked through your data')
    },
  },
  page_('act-tool-disconnected-unreadable', 'Tool disconnected', '#/tools', "Couldn't load your custom tools."),
]

/**
 * Parks the pointer where it hovers nothing: the window's top right corner, over the page's top edge. Not 0,0: on
 * desktop that corner is inside the sidebar, whose rows wake (turn from quiet to ink) while the pointer is in it, so
 * every shot would show the woken sidebar instead of the resting one. A page's own pointer starts at 0,0 too.
 */
export async function pointerAway(page: Page) {
  await page.mouse.move(page.viewportSize()!.width - 1, 0)
}
/** The page back at its top: on one a little taller than the window, Playwright scrolls when it tries a click again, so its place would depend on timing. */
const toTop = (page: Page) => page.locator('main').evaluate(m => m.scrollTo({ top: 0 }))

/** What waits on the demo's Admin in Normal: the drafts, and the agent's cards and questions. */
const NORMAL_WAITING = 16

/**
 * The Approvals badge counts the drafts at once and the agent's cards and questions only after a lazy read, so a shot
 * could catch either number. Only Normal has cards and questions. A phone keeps the sidebar in a closed drawer.
 */
export async function approvalsCounted(page: Page, scenario: string) {
  if (scenario !== 'Normal' || page.viewportSize()!.width <= 760) return
  await expect(page.locator('#sidebar nav').getByText(`Approvals, ${NORMAL_WAITING} waiting`, { exact: true })).toHaveCount(1)
}

/** Opens a state from a clean demo: a fixed theme, no agent-mark animation, no dot sweep. */
export async function openState(page: Page, s: UiState, theme: Theme) {
  await page.emulateMedia({ colorScheme: theme })
  const client = mockClient(page)
  const stage = { scenario: s.scenario, theme, once: false, demo: s.demo }
  if (s.settings || s.saved) await client.seedSaved(stage, { ...s.saved, ...(s.settings ? { settings: s.settings } : {}) })
  else await client.seed(stage)
  if (s.before) await s.before(page)
  await client.open(s.hash)
  await expect(page.getByText(s.ready, { exact: false }).first()).toBeVisible()
  if (s.alsoReady) await expect(page.getByText(s.alsoReady, { exact: false }).first()).toBeVisible()
  await approvalsCounted(page, s.scenario)
  await pointerAway(page)
  if (s.act) await s.act(page)
  await routeReady(page)
  await fontsReady(page)
  await atRest(page)
}

/**
 * Every finite animation and transition has ended (a menu's fade-out, a guide's open height, a button's colour change
 * after a pick), so a shot never catches a frame on the way. The screenshot's `animations: 'disabled'` doesn't cover
 * them reliably. Infinite ones (a pulsing dot) are left to the screenshot, which stops them. Scroll-driven ones (ui-base's
 * `scroll-fade` edges run on a ScrollTimeline) follow the scroll position, not time, so they never end: they're skipped,
 * and every other spec's wait for finished animations skips them the same way.
 */
export async function atRest(page: Page) {
  await page.waitForFunction(() => document.getAnimations().every(a =>
    a.playState !== 'running' || !(a.timeline instanceof DocumentTimeline) || a.effect?.getComputedTiming().endTime === Infinity))
}

/** The self-hosted fonts (public/fonts) are loaded: Geist, Geist Mono and Material Symbols, so no shot has fallback glyphs or ligature text. */
const FONTS = ['14px Geist', '12px "Geist Mono"', '20px "Material Symbols Rounded"']
export async function fontsReady(page: Page) {
  await page.evaluate(async fonts => {
    await Promise.all(fonts.map(f => document.fonts.load(f, f.includes('Symbols') ? 'check' : 'Aa')))
    await document.fonts.ready
  }, FONTS)
  await page.waitForFunction(fonts => fonts.every(f => document.fonts.check(f)) && document.fonts.status === 'loaded', FONTS)
}
