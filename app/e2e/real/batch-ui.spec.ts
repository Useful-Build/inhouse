// On the test build: a 250-item batch card, seeded through the test-fakes hook (the outbox's own
// `request` as Dana, a member, in a chat of hers), read in full and approved from the screen, on desktop and phone, in
// both themes. It would fail if:
//  - Approvals didn't show the batch titled by what it does ("Add tags to 250 orders": each call has a tag of its own),
//    one quiet line ("One approval covers all 250"), 3 rows, "and 247 more" with "Show all 250" and "Approve all 250";
//  - "Show all 250" didn't list all 250 items in order, paged in from route 125 as the list scrolls;
//  - an approval covered anything but the count and totals the sheet showed: here 3 items join the batch while the sheet
//    is open, the approval still covers the 250 shown (the server's `upTo` and totals), and the 3 wait on a new card;
//  - the approved 250 didn't all go out (the fake store's log) or the card didn't settle on "Sent. 250 of 250 went out";
//  - "Stop the rest" on a second batch, pressed while it goes out, didn't show or press, claimed any item after it, lost what had
//    gone, or gave the card a count other than the store's; or anyone but its asker and approver could stop it by the route;
//  - any screen failed axe (WCAG 2.1 A and AA) in light or dark, or scrolled sideways.
// Seeding: with no permission, the first 5 calls in the chat are waiting single cards; every call after them joins the
// chat's one collecting batch (N22, a 6th waiting card). The ceiling is set only through the hook and turned off again
// after (and before, in case a killed run left it on); the cards this spec leaves waiting are answered No at the end.
import type { APIRequestContext, Locator, Page } from '@playwright/test'
import { expect, test } from '../support/test-build/index.js'
import { open, signInAs } from '../support/clients/real.js'
import { actor, call, expectError, me } from '../api/kit.ts'
import { createChat } from '../api/chat-kit.ts'
import { hook, hubCall, requestAction, setCeiling } from '../api/fakes-kit.ts'
import { SHOPIFY_READ } from '../support/test-build/shopify-read.ts'
import { openRequest, said } from '../support/approvals.js'
import { checkBothThemes } from '../support/checks.js'

const TAG_ADD = 'shopify.order.tag_add'
const dana = actor('memberA')
const phone = (page: Page) => (page.viewportSize()?.width ?? 1440) < 600
test.describe.configure({ mode: 'serial' })

let danaId = ''
let chatId = ''
let batchId = ''
let prefix = ''
let stopChatId = ''
/** Call `k`'s arguments: one of the fake store's orders (9001 to 9003) and a tag of its own, so no two share a payload. */
const callArgs = (k: number) => ({ orderIds: [`gid://shopify/Order/${9001 + (k % 3)}`], tags: [`${prefix}-${k}`] })

interface Card { id: string; rev: number; state: string; result?: string; batch?: { itemCount: number; totals: { records: number; units: number }; failedCount?: number; notRunCount?: number } }
const danasCard = async (request: APIRequestContext, id: string): Promise<Card> => {
  const r = await call(request, dana, 'GET', `/api/actions/${id}`)
  expect(r.status, r.text).toBe(200)
  return r.json as Card
}
const danaCards = async (request: APIRequestContext, q: string): Promise<Card[]> => {
  const r = await call(request, dana, 'GET', `/api/actions?${q}`)
  expect(r.status, r.text).toBe(200)
  return r.json.items as Card[]
}
const setFault = async (request: APIRequestContext, to: 'succeed' | 'timeout') => {
  const r = await hook(request, { op: 'set', shopifyWrite: { faults: { [TAG_ADD]: to } } })
  expect(r.status, r.text).toBe(200)
}
/** How many of this spec's writes the fake store made, or took and never answered. */
const writesOf = async (request: APIRequestContext, outcome: 'succeed' | 'timeout' = 'succeed'): Promise<number> => {
  const r = await hook(request, { op: 'state' })
  expect(r.status, r.text).toBe(200)
  return (r.json.shopifyWrite as { writes: { variables: { tags?: string[] }; outcome: string }[] }).writes.filter(w => w.outcome === outcome && w.variables.tags?.some(t => t.startsWith(`${prefix}-`))).length
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  danaId = (await me(request, dana)).memberId
  await setCeiling(request, TAG_ADD, false)
  expect((await hubCall(request, SHOPIFY_READ.method, SHOPIFY_READ.name, SHOPIFY_READ.args)).ok).toBe(true)
  await setFault(request, 'succeed')
  const r = await hook(request, { op: 'ceiling', operation: TAG_ADD, enabled: true, perDayMax: 200, room: true, unitsMax: 100, bulkThreshold: 5, batchMax: 500 })
  expect(r.status, r.text).toBe(200)
  // No permission of Dana's left (another spec's), so every call asks.
  for (const p of (await call(request, dana, 'GET', '/api/permissions')).json.items as { id: string; rev: number; operation: string; can: { remove: boolean } }[]) {
    if (p.operation === TAG_ADD && p.can.remove) await call(request, dana, 'POST', `/api/permissions/${p.id}/remove`, { json: { ifRev: p.rev } })
  }
  prefix = `m3u-${test.info().project.name}-${Date.now().toString(36)}`
  chatId = await createChat(request, dana)
  for (let k = 1; k <= 255; k++) {
    const res = await requestAction(request, { memberId: danaId, chatId }, TAG_ADD, callArgs(k))
    expect(res.outcome, `call ${k}: ${JSON.stringify(res)}`).toBe(k <= 5 ? 'waiting' : 'collected')
    if (k > 5) batchId ||= res.action.id
  }
})

test.afterAll(async ({ request }) => {
  // First, so nothing below that fails leaves the store not answering the next spec.
  await setFault(request, 'succeed')
  // Every card this spec left waiting is answered No (a batch with the totals it holds), so no later spec finds one.
  for (const c of (await Promise.all([chatId, stopChatId].filter(id => id !== '').map(id => danaCards(request, `states=waiting&chatId=${id}`)))).flat()) {
    const covers = c.batch ? { upTo: c.batch.itemCount, totals: { records: c.batch.totals.records, units: c.batch.totals.units } } : {}
    await call(request, dana, 'POST', `/api/actions/${c.id}/answer`, { json: { choice: 'deny', ifRev: c.rev, ...covers } })
  }
  await setCeiling(request, TAG_ADD, false)
})

/** Scrolls the full list to its end until every row is read (it reads 100 more each time its end shows). */
async function readAll(sheet: Locator, n: number) {
  const list = sheet.locator('[data-sheet-list]')
  await expect.poll(async () => { await list.evaluate(el => { el.scrollTop = el.scrollHeight }); return sheet.locator('[data-item]').count() }, { timeout: 30_000 }).toBe(n)
}
const batchCard = (page: Page) => page.locator(`[data-action-id="${batchId}"]`)

test('Approvals shows the 250-item batch: what it does, 3 rows, Show all and Approve all', async ({ page, context }) => {
  await signInAs(context, 'dana')
  await open(page, 'dana', '#/approvals')
  const card = batchCard(page)
  await openRequest(page, card)
  await expect(card.getByRole('heading', { name: 'Add tags to 250 orders' })).toBeVisible()
  await expect(card.locator('[data-card-tool]')).toHaveText('Shopify')
  await expect(card.locator('[data-card-kicker]')).toHaveText('One approval covers all 250')
  const rows = card.locator('[data-card-rows] [data-row]')
  const shown = phone(page) ? 2 : 3
  await expect(rows).toHaveCount(shown)
  // Stage 1 M3 card details: the order's own name, its customer and total from the fake store, the change under them.
  await expect(rows.first()).toHaveText(`#9001Alex Moore${phone(page) ? '' : ', '}add “${prefix}-6”$642.10`)
  await expect(card.locator('[data-card-more]')).toHaveText(phone(page) ? 'and 248 moreSee all 250' : 'and 247 moreShow all 250')
  await expect(card.locator('[data-card-actions] button')).toHaveText(['Approve all 250', 'Change something', 'No'])
  await card.scrollIntoViewIfNeeded()
  await checkBothThemes(page, `batch-approvals-${phone(page) ? 'phone' : 'desktop'}`, { fullPage: false })
})

test('See all reads the 250 in full; items joining while it is open go to a new card, and the approval covers the 250 shown', async ({ page, context, request }) => {
  test.setTimeout(300_000)
  await signInAs(context, 'dana')
  await open(page, 'dana', '#/approvals')
  const card = batchCard(page)
  await openRequest(page, card)
  await card.getByRole('button', { name: /^(See|Show) all 250: / }).click()
  const sheet = page.locator('[data-batch-sheet]')
  await expect(sheet).toBeVisible()
  const items = sheet.locator('[data-item]')
  await readAll(sheet, 250)
  await expect(items.first()).toContainText(`add “${prefix}-6”`)
  await expect(items.last()).toContainText(`add “${prefix}-255”`)
  await items.nth(220).scrollIntoViewIfNeeded()
  await checkBothThemes(page, `batch-sheet-${phone(page) ? 'phone' : 'desktop'}`, { fullPage: false })

  // Three more calls join the batch while the sheet is open: the card reads itself and the sheet says so, but its
  // Approve still names the 250 it showed.
  for (let k = 256; k <= 258; k++) expect((await requestAction(request, { memberId: danaId, chatId }, TAG_ADD, callArgs(k))).outcome).toBe('collected')
  await expect(sheet.locator('[data-more-arrived]')).toHaveText('3 more arrived while you looked. They wait for their own approval.', { timeout: 15_000 })
  await expect(sheet.locator('[data-item]')).toHaveCount(250)
  await sheet.getByRole('button', { name: 'Approve all 250' }).click()
  await expect(said(page)).toContainText('Add tags to 250 orders.')
  await expect(card).toHaveAttribute('data-action-card', /approved|sending|sent/)
  await expect(card.locator('[data-left-over]')).toContainText('3 more arrived while you looked.')

  // The server took exactly what was shown: 250 approved, and the 3 on a new waiting card of their own.
  const answered = (await call(request, dana, 'GET', `/api/actions/${batchId}`)).json as Card
  expect(answered.batch).toMatchObject({ itemCount: 250, totals: { records: 250, units: 250 } })
  const rest = (await danaCards(request, `states=waiting&chatId=${chatId}`)).filter(c => c.batch)
  expect(rest.map(c => c.batch!.itemCount)).toEqual([3])

  // All 250 go out at once, in passes; the card reads itself until it settles.
  await expect.poll(() => writesOf(request), { timeout: 180_000, intervals: [2_000] }).toBe(250)
  await expect(card).toHaveAttribute('data-action-card', 'sent', { timeout: 60_000 })
  await expect(card).toContainText('Sent. 250 of 250 went out')
})

test('Stop the rest: what went out stays, what is left never goes, and the card counts what the store has', async ({ page, context, request }) => {
  test.setTimeout(300_000)
  prefix = `${prefix}-stop`
  stopChatId = await createChat(request, dana)
  let id = ''
  for (let k = 1; k <= 205; k++) {
    const res = await requestAction(request, { memberId: danaId, chatId: stopChatId }, TAG_ADD, callArgs(k))
    expect(res.outcome, `call ${k}: ${JSON.stringify(res)}`).toBe(k <= 5 ? 'waiting' : 'collected')
    if (k > 5) id ||= res.action.id
  }
  await signInAs(context, 'dana')
  await open(page, 'dana', '#/approvals')
  const card = page.locator(`[data-action-id="${id}"]`)
  await openRequest(page, card)
  await expect(card.getByRole('button', { name: 'Stop the rest' })).toHaveCount(0)
  await card.getByRole('button', { name: 'Approve all 200' }).click()
  await expect.poll(() => writesOf(request), { timeout: 60_000, intervals: [100] }).toBeGreaterThan(0)

  // An Admin who neither asked nor approved is refused, and a member who can't see it isn't told it exists.
  const now = await danasCard(request, id)
  expect(now.state).toBe('sending')
  expectError(await call(request, actor('admin'), 'POST', `/api/actions/${id}/stop`, { json: { ifRev: now.rev } }), 403, 'forbidden', 'not_owner')
  expectError(await call(request, actor('memberB'), 'POST', `/api/actions/${id}/stop`, { json: { ifRev: now.rev } }), 404, 'not_found')

  const stop = card.getByRole('button', { name: 'Stop the rest' })
  await expect(stop).toBeEnabled({ timeout: 30_000 })
  await expect(card.locator('[data-card-caption]')).toHaveText('What’s out or on its way stays. The rest doesn’t go out.')
  // The store takes the next one and never answers: it's on its way until the hub gives up on it, so the press lands meanwhile.
  await setFault(request, 'timeout')
  await expect.poll(() => writesOf(request, 'timeout'), { timeout: 30_000, intervals: [100] }).toBe(1)
  await stop.click()
  // This page says it in its own line, never as a toast.
  const finishing = 'The rest is stopped. What’s already on its way still finishes.'
  await expect(said(page)).toContainText(`Add tags to 200 orders. ${finishing}`)
  await expect(card.locator('[data-card-outcome]')).toContainText(finishing)
  await expect(card.locator('[data-card-kicker]')).toHaveText('Stopped')
  await expect(stop).toHaveCount(0)
  // The store takes writes again, and gets none of what was left.
  await setFault(request, 'succeed')

  // Nobody can say whether that one went out, so a person does, in the full list.
  await expect(card).toHaveAttribute('data-action-card', 'needs_check', { timeout: 60_000 })
  await card.getByRole('button', { name: 'Check each change' }).click()
  const sheet = page.locator('[data-batch-sheet]')
  await readAll(sheet, 200)
  await sheet.locator('[data-item-state="needs_check"]').getByRole('button', { name: /^It didn't go out/ }).click()

  const sent = await writesOf(request)
  expect(sent).toBeGreaterThan(0)
  expect(sent).toBeLessThan(199)
  expect(await writesOf(request, 'timeout')).toBe(1)
  await expect(said(page)).toContainText(`Add tags to 200 orders. Sent. ${sent} of 200 went out; someone stopped the rest. 1 didn’t go out. ${199 - sent} didn’t run.`)
  expect(await danasCard(request, id)).toMatchObject({ state: 'sent', batch: { itemCount: 200, failedCount: 1, notRunCount: 199 - sent } })
})
