// Stage 1 M3-C on the test build: Settings > Actions and limits, and the Slack notifications page's disclosure,
// on desktop and phone. It would fail if:
//  - an admin couldn't switch an action on or off and set its limits from the page (the test build turns editing on),
//    the page didn't show the new values after the save, lowering a limit didn't warn that Always allow ends, or turning
//    one off didn't ask first;
//  - a member found the page in the menu;
//  - marking a channel for alerts while posting is on didn't say, before the save, that it lets the agent post there
//    without asking up to the effective daily limit, or the alerts channel's row didn't then say a standing permission
//    exists, with a way to Auto-approvals where it is removed;
//  - the page showed a row or a switch for a connected tool's writes (they have none: one-door slice 4);
//  - any of these screens failed axe (WCAG 2.1 A and AA) in light or dark, or scrolled sideways.
import AxeBuilder from '@axe-core/playwright'
import type { APIRequestContext, Page } from '@playwright/test'
import { expect, test } from '../support/test-build/index.js'
import { open, signInAs } from '../support/clients/real.js'
import type { Who } from '../support/clients/real.js'
import { actor, call } from '../api/kit.ts'
import { CHANNEL, ensureDisconnected, fakeReset, freshConnect, hook, setListedChannels } from '../api/fakes-kit.ts'

const OP = 'shopify.draft_order.create'
const TITLE = 'Create draft orders'
const POST = 'slack.channel.post'

const phone = (page: Page) => (page.viewportSize()?.width ?? 1440) < 600
const main = (page: Page) => page.getByRole('main')
const rowOf = (page: Page, op: string) => main(page).locator(`[data-ceiling="${op}"]`)

async function ceiling(request: APIRequestContext, operation: string, enabled: boolean, perDayMax = 50) {
  const r = await hook(request, { op: 'ceiling', operation, enabled, perDayMax })
  expect(r.status, r.text).toBe(200)
}

/** axe on the page as it is, then the same in dark; a named screenshot of each for the run's artifacts. */
async function checkBothThemes(page: Page, name: string) {
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme })
    if (scheme === 'dark') await expect(page.locator('html')).toHaveClass(/\bdark\b/)
    else await expect(page.locator('html')).not.toHaveClass(/\bdark\b/)
    // Radix and the toasts animate in; axe reads colours mid-animation as low contrast (as a11y.spec.ts waits).
    await page.waitForFunction(() => document.getAnimations().every(a => a.playState !== 'running' || !(a.timeline instanceof DocumentTimeline) || a.effect?.getTiming().iterations === Infinity))
    const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
    expect(violations.map(v => `${v.id}: ${v.nodes.map(n => n.target.join(' ')).join(', ')}`), `${name} ${scheme}`).toEqual([])
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), `${name} ${scheme} scrolls sideways`).toBe(true)
    await page.screenshot({ path: test.info().outputPath(`${name}-${scheme}.png`), fullPage: true })
  }
  await page.emulateMedia({ colorScheme: 'light' })
}

async function signedIn(page: Page, context: Parameters<typeof signInAs>[0], who: Who, hash: string) {
  await signInAs(context, who)
  await open(page, who, hash)
}

test.describe('Actions and limits', () => {
  test.beforeEach(async ({ request }) => { await ceiling(request, OP, false) })
  test.afterEach(async ({ request }) => { await ceiling(request, OP, false) })

  test('an admin switches an action on, sets its limits, and lowering one warns first', async ({ page, context }) => {
    await signedIn(page, context, 'admin', '#/settings/team-ceiling')
    await expect(page.getByRole('heading', { level: 1, name: 'Actions and limits', exact: true })).toBeVisible()
    const row = rowOf(page, OP)
    await expect(row).toContainText(TITLE)
    await expect(row).toContainText('Off')
    await checkBothThemes(page, 'ceiling-admin-off')

    // The switch saves at once.
    await row.getByRole('switch', { name: TITLE }).click()
    await expect(page.locator('[data-toast]').filter({ hasText: `${TITLE} is on.` })).toBeVisible()
    await expect(row.getByRole('switch', { name: TITLE })).toBeChecked()

    const edit = row.getByRole('button', { name: `Edit limits: ${TITLE}` })
    await edit.click()
    await expect(edit).toHaveAttribute('aria-controls', `ceiling-edit-${OP}`)
    const daily = row.getByRole('textbox', { name: /^Daily auto-approval limit/ })
    await expect(row.getByRole('button', { name: 'Save changes' })).toBeDisabled()
    // A value out of bounds names its error on the field, and Escape closes the editor with focus back on Edit.
    await daily.fill('0')
    await row.getByRole('button', { name: 'Save changes' }).click()
    await expect(daily).toHaveAttribute('aria-invalid', 'true')
    await expect(daily).toHaveAttribute('aria-describedby', new RegExp(`ceiling-${OP}-perDayMax-error`))
    await daily.press('Escape')
    await expect(daily).toHaveCount(0)
    await expect(edit).toBeFocused()
    await edit.click()
    await daily.fill('20')
    await checkBothThemes(page, 'ceiling-edit')
    await row.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.locator('[data-toast]').filter({ hasText: `Saved changes to ${TITLE}.` })).toBeVisible()
    await expect(daily).toHaveCount(0)
    await expect(edit).toBeFocused()
    await expect(row).toContainText('20 draft orders a day')

    // Lowering: the editor says what it ends before the save.
    await row.getByRole('button', { name: `Edit limits: ${TITLE}` }).click()
    await row.getByRole('textbox', { name: /^Daily auto-approval limit/ }).fill('10')
    // The note opens with its warning icon (a Material Symbols ligature, so its name is in the text), then the line.
    await expect(row.getByRole('note')).toHaveText(/^error\s*Lowering a limit or turning this off removes existing auto-approvals for this action\. People will be asked again\.$/)
    await row.getByRole('button', { name: 'Save changes' }).click()
    await expect(row).toContainText('10 draft orders a day')

    // Turning it off asks first.
    await row.getByRole('switch', { name: TITLE }).click()
    const off = `Turn off “${TITLE}”?`
    await page.getByRole('dialog', { name: off }).or(page.getByRole('alertdialog', { name: off })).getByRole('button', { name: 'Turn off' }).click()
    await expect(page.locator('[data-toast]').filter({ hasText: `${TITLE} is off.` })).toBeVisible()
  })

  test('an admin is offered the edit on every action, with no note that someone else sets them', async ({ page, context, request }) => {
    await ceiling(request, OP, true, 30)
    await signedIn(page, context, 'admin', '#/settings/team-ceiling')
    await expect(page.getByRole('heading', { level: 1, name: 'Actions and limits', exact: true })).toBeVisible()
    await expect(main(page).getByText('The Inhouse team sets these.', { exact: true })).toHaveCount(0)
    await expect(rowOf(page, OP)).toContainText('30 draft orders a day')
    await expect(rowOf(page, OP).getByRole('button', { name: `Edit limits: ${TITLE}` })).toBeVisible()
    await expect(rowOf(page, OP).getByRole('switch', { name: TITLE })).toBeChecked()
    // One-door slice 4: a connected tool's writes have no row and no switch on this page.
    await expect(rowOf(page, 'mcp.tool.call')).toHaveCount(0)
    await expect(main(page).getByText('Changes in connected tools', { exact: true })).toHaveCount(0)
    await checkBothThemes(page, 'ceiling-admin')
  })

  test('a member has no such page in the menu, and a link to it says why it is empty', async ({ page, context }) => {
    await signedIn(page, context, 'dana', '#/settings/team-ceiling')
    await expect(main(page).getByRole('note')).toHaveText('Only admins can view and change action limits. Ask an admin.')
    await open(page, 'dana', '#/settings/you-general')
    if (phone(page)) await page.getByRole('button', { name: 'Back to settings' }).click()
    const nav = page.getByRole('navigation', { name: 'Settings' })
    await expect(nav.getByRole('button', { name: 'Models', exact: true })).toBeVisible()
    await expect(nav.getByRole('button', { name: 'Actions and limits', exact: true })).toHaveCount(0)
  })
})

test.describe('Slack notifications: what marking a channel for alerts gives', () => {
  test.beforeAll(async ({ request }) => {
    await fakeReset(request)
    await freshConnect(request)
    await setListedChannels(request, [CHANNEL.opsAlerts, CHANNEL.general])
  })
  test.afterAll(async ({ request }) => {
    await ceiling(request, POST, false)
    // Taking the channels off the list ends the alerts channel's permission too (channel_unlisted).
    await setListedChannels(request, [])
    await ensureDisconnected(request)
    await fakeReset(request)
  })
  test.beforeEach(async ({ request }) => { await setListedChannels(request, [CHANNEL.opsAlerts, CHANNEL.general]) })

  test('while posting is off it says "once posting is switched on" and shows no limit', async ({ page, context, request }) => {
    await ceiling(request, POST, false)
    await signedIn(page, context, 'admin', '#/settings/team-slack')
    await expect(page.getByRole('heading', { level: 1, name: 'Slack notifications', exact: true })).toBeVisible()
    if (!phone(page)) {
      await expect(main(page).getByText('Where approvals, questions and issues are posted. Picking a channel turns on auto-approval once Slack posting is turned on.', { exact: true })).toBeVisible()
    }
    await expect(main(page)).not.toContainText(/\d+ messages a day/)
    await checkBothThemes(page, 'slack-posting-off')
  })

  test('an admin is told before the mark that it lets the agent post without asking, and the row then shows the standing permission', async ({ page, context, request }) => {
    // Settings is read-only on a phone (a team setting is changed on a computer), so the phone reads the result only.
    await ceiling(request, POST, true, 30)
    const disclosure = 'Where approvals, questions and issues are posted. Picking a channel also turns on auto-approval for up to 30 messages a day there.'
    await signedIn(page, context, 'admin', '#/settings/team-slack')
    if (!phone(page)) {
      await expect(main(page).getByText(disclosure, { exact: true })).toBeVisible()
      await main(page).getByRole('combobox', { name: 'Alerts channel: None', exact: true }).click()
      await page.getByRole('option', { name: '#ops-alerts', exact: true }).click()
      const ask = page.getByRole('dialog', { name: 'Set #ops-alerts as your alerts channel?' })
      await expect(ask).toContainText(disclosure)
      await checkBothThemes(page, 'slack-mark-ask')
      await ask.getByRole('button', { name: 'Set alerts channel' }).click()
    } else {
      // The same mark, saved as an admin would on a computer (route 75).
      const cur = await call(request, actor('admin'), 'GET', '/api/notify/channels')
      const r = await call(request, actor('admin'), 'PUT', '/api/notify/channels', { json: { channelIds: [CHANNEL.opsAlerts, CHANNEL.general], alertsChannelId: CHANNEL.opsAlerts, ifRev: cur.json.rev } })
      expect(r.status, r.text).toBe(200)
      await page.reload()
    }
    await expect(main(page).getByText('Alerts channel. Auto-approval is on: your Inhouse agent can post here without asking, up to 30 messages a day. Approvals, questions and issues also post here.', { exact: true })).toBeVisible()
    const go = main(page).getByRole('button', { name: 'Open auto-approvals to remove the auto-approval' })
    await expect(go).toBeVisible()
    await checkBothThemes(page, 'slack-standing-permission')
    await go.click()
    await expect(page.getByRole('heading', { level: 1, name: 'Auto-approvals', exact: true })).toBeVisible()
    await expect(main(page).locator('[data-permission]').filter({ hasText: 'Post messages to Slack' })).toContainText('#ops-alerts')
  })
})
