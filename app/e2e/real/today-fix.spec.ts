// A problem fixed from Today, and a change asked for on an approval card, on the test build (routes 57, 122 and 179 and the
// page are the real ones). It would fail if:
//  - pressing a stopped fix's button didn't claim it and open the presser's own task;
//  - a card whose change no Admin has allowed offered to try it, or didn't say who to ask;
//  - a card whose change needs a permission the store hasn't given offered to try it, or named it only after a press;
//  - a fix whose agent answered with nothing to change read as stopped, or could be started from its card;
//  - a teammate's open Today didn't say who has it without a reload, or linked to the task;
//  - a whole fix's card couldn't be approved from the page with its count, didn't follow its steps to where they stopped, or
//    its unclear step couldn't be settled there;
//  - a fix that stopped halfway read as done or handled on anyone's Today, or its counts there weren't its card's;
//  - a change asked for didn't reach the server with the No, or the card didn't say it was sent back with the note.
// Seeding: the open fix (stopped, started by Leo) and its card are rows in the local D1, since no request makes a problem
// without a check's run. What the task's own turn does isn't looked at: it needs a container (e2e/api covers it).
import type { APIRequestContext, Page } from '@playwright/test'
import { expect, test } from '../support/test-build/index.js'
import { open, signInAs } from '../support/clients/real.js'
import { checkedStore } from '../support/clients/checked-store.js'
import { actor, call, me } from '../api/kit.ts'
import { writeSql } from '../api/db.ts'
import { needsLocalD1 } from '../api/watch-kit.ts'
import { fakeSet, hook, hubCall, requestAction, setCeiling, type FakeSwitches } from '../api/fakes-kit.ts'
import { createChat } from '../api/chat-kit.ts'
import { SHOPIFY_READ } from '../support/test-build/shopify-read.ts'
import { dock, frontCard, turnTo } from '../support/today-ring.js'
import { cardPanel, openRequest } from '../support/approvals.js'

const dana = actor('memberA')
const ITEM = 'p_e2eFixFromTodayAAAAAAA'
const SLOT = 'e2e-fix-from-today'
const TITLE = 'A variant is oversold'
const TAG_ADD = 'shopify.order.tag_add'
const TAG_REMOVE = 'shopify.order.tag_remove'
const STOP = 'shopify.product.stop_overselling'
/** The front card's note, its words alone: its icon is drawn from a word too. */
const noteWords = (page: Page) => frontCard(page).locator('[data-fix-note] > span').last()

test.describe('a fix from Today', () => {
  const clean = () => {
    writeSql('DELETE FROM today_fixes WHERE item_id = ?', ITEM)
    writeSql('DELETE FROM today_aside WHERE item_id = ?', ITEM)
    writeSql('DELETE FROM today_items WHERE id = ?', ITEM)
    writeSql('DELETE FROM routine_slots WHERE slot_key = ?', SLOT)
  }
  test.beforeEach(async ({ request }) => {
    needsLocalD1()
    clean()
    await setCeiling(request, STOP, false)
    // What the button can do is read from D1. Any request for a change first copies the hub's connect date and write store
    // there, once a read has made the connection; this one is then refused, so it leaves no card.
    expect((await hubCall(request, SHOPIFY_READ.method, SHOPIFY_READ.name, SHOPIFY_READ.args)).ok).toBe(true)
    const { memberId } = await me(request, dana)
    expect(await requestAction(request, { memberId }, STOP, { variantId: 'gid://shopify/ProductVariant/7215' })).toMatchObject({ outcome: 'refused', reason: 'over_ceiling' })
    // Long enough ago that the shown run is still whichever the build's own check made.
    const ms = Date.now() - 2 * 86_400_000
    const day = new Date(ms).toISOString().slice(0, 10)
    const leo = (await me(request, actor('memberB'))).memberId
    writeSql(
      `INSERT INTO routine_slots (slot_key, routine_id, kind, local_date, tz, due_at_ms, deadline_ms, state, chat_id, client_key, prompt_text, submit_json, routine_rev, creator_id, claimed_at_ms, ended_at_ms, run_id, outcome, result_text)
       VALUES (?, 'routine-morning-check', 'manual', ?, 'America/New_York', ?, ?, 'ended', 'rc_e2eFixFromToday', 'e2e-fix-from-today', 'x', '{}', 1, ?, ?, ?, 'r_e2eFixFromToday', 'done', 'found')`,
      SLOT, day, ms, ms + 600_000, leo, ms, ms + 60_000)
    const item = {
      id: ITEM, key: 'oversold', sev: '#b23c22', area: 'Stock', title: TITLE, sub: 'One SKU below zero', cost: null, costNote: '', next: 'Stop selling the SKU',
      found: [], sources: [], since: null, foundAt: { iso: new Date(ms).toISOString(), ms }, routineRun: 'r_e2eFixFromToday',
    }
    writeSql('INSERT INTO today_items (id, key, local_date, slot_key, claimed_at_ms, run_id, item_json, created_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', ITEM, 'oversold', day, SLOT, ms, 'r_e2eFixFromToday', JSON.stringify(item), ms)
    const chat = await createChat(request, actor('memberB'))
    writeSql('INSERT INTO today_fixes (id, kind, item_id, chat_id, started_by, started_at_ms) VALUES (?, ?, ?, ?, ?, ?)', `fx_${ITEM.slice(2)}`, 'oversold', ITEM, chat, leo, ms)
  })
  /**
   * What the store's owner gives the write app, and the hub knowing it: each change asked for here reads its card's facts
   * from the store, where the first finds the hub's token ended and the second gets a new grant. Both are declined.
   */
  let withheld = false
  const withhold = async (request: APIRequestContext, scopes: NonNullable<NonNullable<FakeSwitches['shopifyWrite']>['withhold']>) => {
    withheld = true
    await fakeSet(request, { shopifyWrite: { withhold: scopes } })
    const as = { memberId: (await me(request, dana)).memberId, chatId: await createChat(request, dana) }
    for (const variant of [7001, 7002]) {
      const asked = await requestAction(request, as, STOP, { variantId: `gid://shopify/ProductVariant/${variant}` })
      expect(asked.outcome, JSON.stringify(asked)).toBe('waiting')
      expect((await call(request, dana, 'POST', `/api/actions/${asked.action.id}/answer`, { json: { choice: 'deny', ifRev: asked.action.rev } })).status).toBe(200)
    }
    withheld = scopes.length > 0
  }
  test.afterEach(async ({ request }) => {
    clean()
    try {
      // Before the ceiling goes: the hub learns what the store gives from changes asked for.
      if (withheld) await withhold(request, [])
    } finally {
      await setCeiling(request, STOP, false)
    }
  })

  test('a whole fix: one yes for its steps, each says what came of it, and the unclear one is settled on the card', async ({ page, context, request }) => {
    const { memberId } = await me(request, dana)
    const chatId = await createChat(request, dana)
    // Steps are asked for on one card only in a fix's own task.
    writeSql('UPDATE today_fixes SET chat_id = ?, started_by = ? WHERE item_id = ?', chatId, memberId, ITEM)
    await setCeiling(request, STOP, true)
    await setCeiling(request, TAG_ADD, true, 10_000, { room: true })
    const fault = async (kind: 'succeed' | 'broken_body') => {
      const r = await hook(request, { op: 'set', shopifyWrite: { faults: { [TAG_ADD]: kind } } })
      expect(r.status, r.text).toBe(200)
    }
    try {
      const tag = `whole-${Date.now().toString(36)}`
      const steps = [
        { tool: 'shopify_product_stop_overselling', args: { variantId: 'gid://shopify/ProductVariant/7003' } },
        ...[9001, 9002].map(n => ({ tool: 'shopify_order_tag_add', args: { orderIds: [`gid://shopify/Order/${n}`], tags: [tag] } })),
      ]
      const asked = await hook(request, { op: 'action', as: { memberId, chatId }, operation: 'mcp.tool.call', tool: 'propose_fix', args: { steps } })
      expect(asked.json?.result?.outcome, asked.text).toBe('waiting')
      const { id } = asked.json.result.action as { id: string }
      // The first tag's answer from the store can't be read, so whether it went out isn't clear.
      await fault('broken_body')

      await signInAs(context, 'dana')
      await open(page, 'dana', '#/approvals')
      const card = page.locator(`[data-action-id="${id}"]`)
      await openRequest(page, card)
      await expect(card.locator('[data-step]')).toHaveCount(3)
      await expect(card.locator('[data-card-actions] button')).toHaveText(['Approve all 3 steps', 'Change something', 'No'])
      await card.getByRole('button', { name: /^Show all 3 steps: / }).click()
      await expect(cardPanel(page).locator('[data-step="2"] [data-step-details]')).toContainText(tag)
      await cardPanel(page).getByRole('button', { name: 'Approve all 3 steps' }).click()

      await expect(card).toHaveAttribute('data-action-card', 'needs_check', { timeout: 45_000 })
      await expect(card.locator('[data-step-word]')).toHaveText([/Done$/, /Needs a check$/, /Didn't run$/])
      await expect(card.locator('[data-card-kicker]')).toHaveText('Stopped at step 2')
      // It didn't go as approved, so it's back in the list.
      await openRequest(page, card)
      await card.locator('[data-step="2"]').getByRole('button', { name: /^It didn't go out/ }).click()
      await expect(card.locator('[data-step="2"] [data-step-word]')).toHaveText(/Failed$/)
      await expect(card).toContainText('1 of 3 steps is done. 1 failed. 1 didn’t run.')
      const stored = await call(request, dana, 'GET', `/api/actions/${id}`)
      expect(stored.json).toMatchObject({ state: 'failed', steps: { counts: { done: 1, failed: 1, unclear: 0, notRun: 1 } } })
      // The step behind it never reached the store.
      const store = (await hook(request, { op: 'state' })).json.shopifyWrite as { writes: { variables: { tags?: string[] } }[] }
      expect(store.writes.filter(w => w.variables.tags?.includes(tag))).toHaveLength(1)
    } finally {
      await fault('succeed')
      await setCeiling(request, TAG_ADD, false)
    }
  })

  test('a step the store refuses: the ones behind it never run, and the card and everyone\'s Today count it alike, never as handled', async ({ page, context, browser, request }) => {
    const { memberId } = await me(request, dana)
    const chatId = await createChat(request, dana)
    writeSql('UPDATE today_fixes SET chat_id = ?, started_by = ? WHERE item_id = ?', chatId, memberId, ITEM)
    const removals = async (enabled: boolean) => {
      const r = await hook(request, { op: 'ceiling', operation: TAG_REMOVE, enabled, perDayMax: 100, room: true })
      expect(r.status, r.text).toBe(200)
    }
    const fault = async (kind: 'succeed' | 'refuse') => {
      const r = await hook(request, { op: 'set', shopifyWrite: { faults: { [TAG_ADD]: kind } } })
      expect(r.status, r.text).toBe(200)
    }
    const theirs = await browser.newContext()
    try {
      await removals(true)
      await setCeiling(request, TAG_ADD, true, 10_000, { room: true })
      await fault('refuse')
      const tag = `partly-${Date.now().toString(36)}`
      const change = (tool: string, order: number) => ({ tool, args: { orderIds: [`gid://shopify/Order/${order}`], tags: [tag] } })
      const steps = [change('shopify_order_tag_remove', 9001), change('shopify_order_tag_add', 9001), change('shopify_order_tag_add', 9002)]
      const asked = await hook(request, { op: 'action', as: { memberId, chatId }, operation: 'mcp.tool.call', tool: 'propose_fix', args: { steps } })
      expect(asked.json?.result?.outcome, asked.text).toBe('waiting')

      // A teammate has Today open all along.
      await signInAs(theirs, 'leo')
      const leo = await theirs.newPage()
      await checkedStore(leo)
      await open(leo, 'leo', '#/today')
      await turnTo(leo, TITLE)
      await expect(frontCard(leo).locator('[data-fix-note]')).toContainText("Dana Kim is on it. It's waiting for their answer.")

      await signInAs(context, 'dana')
      await checkedStore(page)
      await open(page, 'dana', '#/approvals')
      const card = page.locator(`[data-action-id="${asked.json.result.action.id as string}"]`)
      await openRequest(page, card)
      await card.getByRole('button', { name: 'Approve all 3 steps' }).click()
      await expect(card).toHaveAttribute('data-action-card', 'failed', { timeout: 45_000 })
      await expect(card.locator('[data-card-kicker]')).toHaveText('Stopped at step 2')
      await expect(card.locator('[data-step-word]')).toHaveText([/Done$/, /Failed$/, /Didn't run$/])
      await expect(card.locator('[data-step-why]')).toHaveText(['It didn’t go out.', 'A step before it didn’t finish, so this one didn’t run.'])
      await expect(card).toContainText('1 of 3 steps is done. 1 failed. 1 didn’t run.')

      await page.evaluate(() => { location.hash = '#/today' })
      await turnTo(page, TITLE)
      for (const p of [page, leo]) {
        await expect(frontCard(p)).toHaveAttribute('aria-label', TITLE)
        await expect(frontCard(p).locator('[data-fix-note]')).toContainText('1 of 3 done. 1 didn’t go out, 1 didn’t run.', { timeout: 20_000 })
        await expect(p.getByRole('tab', { name: /^To do/ })).toHaveAttribute('aria-selected', 'true')
      }
      const today = await call(request, dana, 'GET', '/api/today')
      expect(today.json.fixes[ITEM].result.verdict).toBe('partly')
      expect((today.json.fixed as { cardId: string }[]).map(f => f.cardId)).not.toContain(ITEM)
      const store = (await hook(request, { op: 'state' })).json.shopifyWrite as { writes: { operation: string; variables: { tags?: string[] } }[] }
      expect(store.writes.filter(w => w.variables.tags?.includes(tag)).map(w => w.operation)).toEqual([TAG_REMOVE, TAG_ADD])
      await leo.unrouteAll({ behavior: 'ignoreErrors' })
      await page.unrouteAll({ behavior: 'ignoreErrors' })
    } finally {
      await theirs.close()
      await fault('succeed')
      await setCeiling(request, TAG_ADD, false)
      await removals(false)
    }
  })

  test("a permission the store hasn't given is named on the card before anyone presses, to a Member and an Admin; once it's given, the button is back", async ({ page, context, browser, request }) => {
    await setCeiling(request, STOP, true)
    const start = (p: Page) => dock(p).getByRole('button', { name: 'Try again' })
    const theirs = await browser.newContext()
    try {
      await signInAs(context, 'dana')
      await checkedStore(page)
      await open(page, 'dana', '#/today')
      await turnTo(page, TITLE)
      await expect(start(page)).toBeVisible()

      await withhold(request, ['write_products'])
      // Nothing tells the page what changed in Shopify, so it's read again.
      await page.reload()
      await turnTo(page, TITLE)
      await expect(noteWords(page)).toHaveText(/ Ask .+ to add the write_products permission to Inhouse’s write app in Shopify and approve it for the store\.$/)
      await expect(start(page)).toHaveCount(0)

      await signInAs(theirs, 'admin')
      const sam = await theirs.newPage()
      await checkedStore(sam)
      await open(sam, 'admin', '#/today')
      await turnTo(sam, TITLE)
      await expect(noteWords(sam)).toHaveText(/ Add the write_products permission to Inhouse’s write app in Shopify and approve it for the store\.$/)
      await expect(dock(sam).getByRole('button', { name: 'Open Shopify' })).toBeVisible()
      await expect(start(sam)).toHaveCount(0)
      await sam.unrouteAll({ behavior: 'ignoreErrors' })

      await withhold(request, [])
      await page.reload()
      await turnTo(page, TITLE)
      await expect(start(page)).toBeVisible()
      await page.unrouteAll({ behavior: 'ignoreErrors' })
    } finally {
      await theirs.close()
    }
  })

  test('a fix whose agent answered with nothing to change: no failure for its starter or a teammate, and the task is its starter\'s', async ({ page, context, browser, request }) => {
    await setCeiling(request, STOP, true)
    writeSql('UPDATE today_fixes SET answered_at_ms = ? WHERE item_id = ?', Date.now(), ITEM)
    await signInAs(context, 'dana')
    await checkedStore(page)
    await open(page, 'dana', '#/today')
    await turnTo(page, TITLE)
    await expect(noteWords(page)).toHaveText(/^\S.* started this\. Your Inhouse agent answered in their task\. Nothing was changed\.$/)
    await expect(dock(page).getByRole('button', { name: /^(Try again|Stop overselling|Open task)$/ })).toHaveCount(0)
    await expect(dock(page).getByRole('button', { name: 'Not a problem' })).toBeVisible()
    const theirs = await browser.newContext()
    try {
      await signInAs(theirs, 'leo')
      const leo = await theirs.newPage()
      await checkedStore(leo)
      await open(leo, 'leo', '#/today')
      await turnTo(leo, TITLE)
      await expect(noteWords(leo)).toHaveText('Your Inhouse agent answered in its task. Nothing was changed.')
      await expect(dock(leo).getByRole('button', { name: 'Open task' })).toBeVisible()
      await expect(dock(leo).getByRole('button', { name: 'Try again' })).toHaveCount(0)
      await leo.unrouteAll({ behavior: 'ignoreErrors' })
    } finally {
      await theirs.close()
    }
    await page.unrouteAll({ behavior: 'ignoreErrors' })
  })

  test("a teammate's stopped fix is started again by someone else, who gets their own task; the teammate sees who has it, live", async ({ page, context, browser, request }) => {
    await signInAs(context, 'dana')
    await checkedStore(page)
    await open(page, 'dana', '#/today')
    await turnTo(page, TITLE)
    await expect(frontCard(page).locator('[data-fix-note]')).toContainText('started this. It stopped without proposing a change.')
    await expect(dock(page).getByRole('button', { name: 'Open task' })).toHaveCount(0)
    // No Admin has allowed the change yet: Dana, a Member, is told who to ask and can't start it.
    await expect(frontCard(page).locator('[data-fix-note]')).toContainText(/Ask .+ to allow “Stop overselling” in Plugins > Connectors > Shopify > Permissions\./)
    await expect(dock(page).getByRole('button', { name: 'Try again' })).toHaveCount(0)
    await setCeiling(request, STOP, true)
    // The test's switch sends no notice, so the page is read again.
    await page.reload()
    await turnTo(page, TITLE)
    await expect(frontCard(page).locator('[data-fix-note]')).not.toContainText('to allow')

    const theirs = await browser.newContext()
    try {
      await signInAs(theirs, 'leo')
      const leo = await theirs.newPage()
      await checkedStore(leo)
      await open(leo, 'leo', '#/today')
      await turnTo(leo, TITLE)
      await expect(dock(leo).getByRole('button', { name: 'Open task' })).toBeVisible()

      await dock(page).getByRole('button', { name: 'Try again' }).click()
      await expect(page).toHaveURL(/#\/chats\/c_/)
      // No reload on Leo's page: the write's own notice brings it, and the task is Dana's alone.
      await expect(leo.locator('main [data-finding]').filter({ hasText: TITLE }).locator('[data-fix-note]')).toContainText(/Dana Kim (is on it|started this)\./)
      await expect(dock(leo).getByRole('button', { name: 'Open task' })).toHaveCount(0)
      await leo.unrouteAll({ behavior: 'ignoreErrors' })
    } finally {
      await theirs.close()
    }
    await page.unrouteAll({ behavior: 'ignoreErrors' })
  })
})

test('Change something: the words go with the No, nothing goes out, and the card says it was sent back', async ({ page, context, request }) => {
  expect((await hubCall(request, SHOPIFY_READ.method, SHOPIFY_READ.name, SHOPIFY_READ.args)).ok).toBe(true)
  await setCeiling(request, TAG_ADD, true, 10_000, { room: true })
  try {
    const tag = `change-${Date.now().toString(36)}`
    const { memberId } = await me(request, dana)
    const asked = await requestAction(request, { memberId, chatId: await createChat(request, dana) }, TAG_ADD, { orderIds: ['gid://shopify/Order/9001'], tags: [tag] })
    expect(asked.outcome, JSON.stringify(asked)).toBe('waiting')
    await signInAs(context, 'dana')
    await open(page, 'dana', '#/approvals')
    const card = page.locator('[data-action-card]').filter({ hasText: `Tag: ${tag}` })
    await openRequest(page, card)
    await card.getByRole('button', { name: 'Change something' }).click()
    await card.getByRole('textbox', { name: 'What should change?' }).fill('Use the wholesale tag')
    await card.getByRole('button', { name: 'Send change' }).click()
    await expect(card.locator('[data-card-kicker]')).toHaveText('Sent back')
    await expect(card).toContainText('You sent it back for a change. Nothing went out.')
    await expect(card.locator('[data-card-change]')).toContainText('Use the wholesale tag')
    // The card shows the answer at the press, before the server has it.
    await expect.poll(async () => (await call(request, dana, 'GET', `/api/actions/${asked.action.id}`)).json).toMatchObject({ state: 'denied', changeNote: 'Use the wholesale tag' })
    const writes = (await hook(request, { op: 'state' })).json.shopifyWrite as { writes: { variables: { tags?: string[] } }[] }
    expect(writes.writes.filter(w => w.variables.tags?.includes(tag))).toEqual([])
  } finally {
    await setCeiling(request, TAG_ADD, false)
  }
})
