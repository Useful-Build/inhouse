// The limits on what Inhouse may do, on the test build: Shopify's Permissions, where an old "Actions and limits" link lands,
// and Settings > Notifications, on what sending alerts to a channel gives. It would fail if:
//  - an admin couldn't let an action ask first or block it and set its limits from the page (the test build turns editing
//    on), the page didn't show the new values after the save, lowering a limit didn't say that auto-approvals end, or
//    blocking one didn't ask first;
//  - a member was offered a level or a limit to change, or the server took their change;
//  - sending alerts to a channel while posting is on didn't say, before the save, that Inhouse may also post there without
//    asking up to the effective daily limit, or the page didn't then say a standing permission exists, with a way to
//    Auto-approvals where it is removed;
//  - the page showed a row for a connected tool's writes (they have none here: each tool's own page has them);
//  - any of these screens failed axe (WCAG 2.1 A and AA) in light or dark, or scrolled sideways.
import type { APIRequestContext, Page } from '@playwright/test'
import { expect, test } from '../support/test-build/index.js'
import { SHOPIFY_READ } from '../support/test-build/shopify-read.ts'
import { open, signInAs } from '../support/clients/real.js'
import type { Who } from '../support/clients/real.js'
import { actor, call, expectError } from '../api/kit.ts'
import { CHANNEL, ensureDisconnected, fakeReset, freshConnect, hook, hubCall, setListedChannels } from '../api/fakes-kit.ts'
import { checkBothThemes } from '../support/checks.js'

const OP = 'shopify.draft_order.create'
const TITLE = 'Create draft orders'
const POST = 'slack.channel.post'

const phone = (page: Page) => (page.viewportSize()?.width ?? 1440) < 600
const main = (page: Page) => page.getByRole('main')
const rowOf = (page: Page, op: string) => main(page).locator(`[data-ability="${op}"]`)
/** One of the action's three levels. */
const level = (page: Page, name: 'Always allow' | 'Ask first' | 'Block') =>
  rowOf(page, OP).getByRole('radiogroup', { name: `Permission for ${TITLE}` }).getByRole('radio', { name, exact: true })

async function ceiling(request: APIRequestContext, operation: string, enabled: boolean, perDayMax = 50) {
  const r = await hook(request, { op: 'ceiling', operation, enabled, perDayMax })
  expect(r.status, r.text).toBe(200)
}

async function signedIn(page: Page, context: Parameters<typeof signInAs>[0], who: Who, hash: string) {
  await signInAs(context, who)
  await open(page, who, hash)
}

/** The old "Actions and limits" address, which opens Shopify's page on its Permissions. */
async function openPermissions(page: Page, context: Parameters<typeof signInAs>[0], who: Who) {
  await signedIn(page, context, who, '#/settings/team-ceiling')
  await expect(page.getByRole('heading', { level: 1, name: 'Shopify', exact: true })).toBeVisible()
  await expect(page).toHaveURL(/#\/tools\/shopify$/)
  await expect(page.getByRole('tab', { name: /^Permissions/ })).toHaveAttribute('aria-selected', 'true')
}

test.describe('Actions and limits', () => {
  // Until its first read Shopify isn't connected, and each row says so in place of its level.
  test.beforeAll(async ({ request }) => {
    expect((await hubCall(request, SHOPIFY_READ.method, SHOPIFY_READ.name, SHOPIFY_READ.args)).ok).toBe(true)
  })
  test.beforeEach(async ({ request }) => { await ceiling(request, OP, false) })
  test.afterEach(async ({ request }) => { await ceiling(request, OP, false) })

  test('an admin switches an action on, sets its limits, and lowering one warns first', async ({ page, context }) => {
    await openPermissions(page, context, 'admin')
    const row = rowOf(page, OP)
    await expect(row).toContainText(TITLE)
    await expect(level(page, 'Block')).toBeChecked()
    await checkBothThemes(page, 'ceiling-admin-off')

    // The level saves at once.
    await level(page, 'Ask first').click()
    await expect(page.locator('[data-toast]').filter({ hasText: `${TITLE} asks first.` })).toBeVisible()
    await expect(level(page, 'Ask first')).toBeChecked()

    await row.getByRole('button', { name: `Show limits for ${TITLE}` }).click()
    const edit = row.getByRole('button', { name: `Edit limits: ${TITLE}` })
    await edit.click()
    const daily = row.getByRole('textbox', { name: /^Daily auto-approval limit/ })
    const save = row.getByRole('button', { name: 'Save limits' })
    await expect(save).toBeDisabled()
    // A value out of bounds names its error on the field, and Escape closes the form with focus back on Edit.
    await daily.fill('0')
    await save.click()
    await expect(daily).toHaveAttribute('aria-invalid', 'true')
    await expect(daily).toHaveAttribute('aria-describedby', new RegExp(`limit-${OP}-perDayMax-error`))
    await daily.press('Escape')
    await expect(daily).toHaveCount(0)
    await expect(edit).toBeFocused()
    await edit.click()
    await daily.fill('20')
    await checkBothThemes(page, 'ceiling-edit')
    await save.click()
    await expect(page.locator('[data-toast]').filter({ hasText: `Saved the limits for ${TITLE}.` })).toBeVisible()
    await expect(daily).toHaveCount(0)
    await expect(edit).toBeFocused()
    await expect(row).toContainText('20 draft orders a day')

    // Lowering: the form says what it ends before the save.
    await edit.click()
    await daily.fill('10')
    await expect(row.getByRole('note')).toHaveText('Lowering a limit ends the auto-approvals under it. People are asked again.')
    await save.click()
    await expect(row).toContainText('10 draft orders a day')

    // Blocking it asks first.
    await level(page, 'Block').click()
    const block = `Block "${TITLE}"?`
    await page.getByRole('dialog', { name: block }).or(page.getByRole('alertdialog', { name: block })).getByRole('button', { name: 'Block', exact: true }).click()
    await expect(page.locator('[data-toast]').filter({ hasText: `${TITLE} is blocked.` })).toBeVisible()
    await expect(level(page, 'Block')).toBeChecked()
  })

  test('a connected tool\'s writes have no row on the page', async ({ page, context }) => {
    await openPermissions(page, context, 'admin')
    await expect(rowOf(page, OP)).toBeVisible()
    // Every action shown, so a row that shouldn't be there can't hide behind the fold.
    await main(page).getByRole('button', { name: /^Show all \d+$/ }).click()
    await expect(main(page).getByRole('button', { name: 'Show fewer' })).toBeVisible()
    await expect(rowOf(page, 'mcp.tool.call')).toHaveCount(0)
    await expect(main(page).getByText('Changes in connected tools', { exact: true })).toHaveCount(0)
  })

  test('a member reads the levels and limits with no way to change them, and the server refuses their change', async ({ page, context, request }) => {
    await openPermissions(page, context, 'dana')
    const row = rowOf(page, OP)
    await expect(row).toContainText('Block')
    await expect(main(page).getByRole('radiogroup')).toHaveCount(0)
    await expect(main(page).getByText(/^An admin chooses these\./)).toBeVisible()
    await row.getByRole('button', { name: `Show limits for ${TITLE}` }).click()
    await expect(row).toContainText('50 draft orders a day')
    await expect(row.getByRole('button', { name: `Edit limits: ${TITLE}` })).toHaveCount(0)
    await expect(row.getByRole('textbox')).toHaveCount(0)

    type Limits = { operation: string; rev: number | null; enabled: boolean; perDayMax: number; unitsMax: number; bulkThreshold: number; batchMax: number }
    const read = async () => {
      const r = await call(request, actor('admin'), 'GET', '/api/ceiling')
      expect(r.status, r.text).toBe(200)
      return (r.json.items as Limits[]).find(i => i.operation === OP)!
    }
    const { rev, perDayMax, unitsMax, bulkThreshold, batchMax } = await read()
    const json = { enabled: true, perDayMax, unitsMax, bulkThreshold, batchMax, ifRev: rev }
    expectError(await call(request, actor('memberA'), 'PUT', `/api/ceiling/${OP}`, { json }), 403, 'forbidden')
    expect(await read()).toMatchObject({ enabled: false, rev })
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

  /** Asks for #ops-alerts in the Alerts row, and returns the question that comes before the save. */
  async function pickOpsAlerts(page: Page) {
    await main(page).getByRole('combobox', { name: 'Alerts: Off', exact: true }).click()
    await page.getByRole('option', { name: '#ops-alerts', exact: true }).click()
    return page.getByRole('dialog', { name: 'Send alerts to #ops-alerts?' })
  }

  test('while posting is off it says "once posting is switched on" and shows no limit', async ({ page, context, request }) => {
    await ceiling(request, POST, false)
    await signedIn(page, context, 'admin', '#/settings/team-slack')
    await expect(page.getByRole('heading', { level: 1, name: 'Notifications', exact: true })).toBeVisible()
    await expect(main(page).locator('[data-setting="Alerts"]')).toBeVisible()
    await expect(main(page)).not.toContainText(/up to \d+/)
    // Settings is read-only on a phone (a team setting is changed on a computer), so there is no question to read there.
    if (phone(page)) return
    const ask = await pickOpsAlerts(page)
    await expect(ask).toContainText('Inhouse can also post there without asking once posting to Slack is turned on.')
    await expect(ask).not.toContainText(/\d+ messages a day/)
    await checkBothThemes(page, 'slack-posting-off')
    await ask.getByRole('button', { name: 'Cancel' }).click()
    await expect(main(page).getByRole('combobox', { name: 'Alerts: Off', exact: true })).toBeVisible()
  })

  test('an admin is told before the mark that it lets the agent post without asking, and the row then shows the standing permission', async ({ page, context, request }) => {
    // Settings is read-only on a phone (a team setting is changed on a computer), so the phone reads the result only.
    await ceiling(request, POST, true, 30)
    await signedIn(page, context, 'admin', '#/settings/team-slack')
    if (!phone(page)) {
      const ask = await pickOpsAlerts(page)
      await expect(ask).toContainText('Everyone in #ops-alerts can read them. Inhouse can also post there without asking, up to 30 messages a day. You can turn that off right after.')
      await checkBothThemes(page, 'slack-mark-ask')
      await ask.getByRole('button', { name: 'Send alerts there' }).click()
    } else {
      // The same mark, saved as an admin would on a computer (route 75).
      const cur = await call(request, actor('admin'), 'GET', '/api/notify/channels')
      const r = await call(request, actor('admin'), 'PUT', '/api/notify/channels', { json: { channelIds: [CHANNEL.opsAlerts, CHANNEL.general], alertsChannelId: CHANNEL.opsAlerts, ifRev: cur.json.rev } })
      expect(r.status, r.text).toBe(200)
      await page.reload()
    }
    const standing = main(page).locator('[data-setting="Post there without asking"]')
    await expect(standing).toContainText('Inhouse can also send its own messages to #ops-alerts, up to 30 a day.')
    await checkBothThemes(page, 'slack-standing-permission')
    const held = async () => (await call(request, actor('admin'), 'GET', '/api/notify/channels')).json.channels.find((c: { alerts: boolean }) => c.alerts).permission !== undefined
    if (phone(page)) return expect(standing).toContainText('On')
    // Turned off and on where it stands: the channel keeps its alerts, and the server holds what the switch shows.
    const post = standing.getByRole('switch', { name: 'Post there without asking' })
    await expect(post).toBeChecked()
    await post.click()
    await expect(standing).toContainText('Inhouse asks before it sends its own messages to #ops-alerts, unless someone chose Always allow.')
    await expect(post).not.toBeChecked()
    expect(await held()).toBe(false)
    await expect(main(page).getByRole('combobox', { name: 'Alerts: #ops-alerts', exact: true })).toBeVisible()
    await page.reload()
    await expect(post).not.toBeChecked()
    await post.click()
    await expect(standing).toContainText('Inhouse can also send its own messages to #ops-alerts, up to 30 a day.')
    await expect(post).toBeChecked()
    expect(await held()).toBe(true)
    await page.evaluate(() => { location.hash = '#/settings/you-permissions' })
    await expect(page.getByRole('heading', { level: 1, name: 'Auto-approvals', exact: true })).toBeVisible()
    await expect(main(page).locator('[data-permission]').filter({ hasText: 'Post messages to Slack' })).toContainText('#ops-alerts')
  })

  test("Slack's page lists the channels to everyone, and only an admin can change them or the posting limit", async ({ page, context, request }) => {
    await ceiling(request, POST, true, 30)
    await signedIn(page, context, 'admin', '#/tools/slack')
    const posting = main(page).locator('[data-slack-posting]')
    await expect(posting).toContainText('#ops-alerts')
    await expect(posting.getByRole('switch', { name: 'Post messages to Slack' })).toBeChecked()
    await posting.getByRole('button', { name: 'Show limits for Post messages to Slack' }).click()
    await expect(posting.getByRole('button', { name: 'Edit limits: Post messages to Slack' })).toBeVisible()
    await expect(posting.getByRole('button', { name: 'Remove #ops-alerts from posting' })).toBeVisible()
    await checkBothThemes(page, 'slack-posting')

    // Another person's page: a hash change alone would keep the admin's app.
    await page.goto('about:blank')
    await signedIn(page, context, 'dana', '#/tools/slack')
    await expect(posting).toContainText('#ops-alerts')
    await expect(posting.getByRole('switch')).toHaveCount(0)
    await expect(posting.getByRole('button')).toHaveCount(0)
  })
})
