// Stage 1 M3-U on the test build: a 450-item batch card, seeded through the test-fakes hook (the outbox's own
// `request` as Dana, a member, in a chat of hers), read in full and approved from the screen, on desktop and phone, in
// both themes. It would fail if:
//  - Approvals didn't show the batch titled by what it does ("Add tags to 450 orders": each call has a tag of its own),
//    one quiet line ("One approval covers all 450"), 2 rows, "and 448 more" with "See all 450" and "Approve all 450";
//  - "See all 450" didn't list all 450 items in order, paged in from route 125 as the list scrolls;
//  - an approval covered anything but the count and totals the sheet showed: here 3 items join the batch while the sheet
//    is open, the approval still covers the 450 shown (the server's `upTo` and totals), and the 3 wait on a new card;
//  - the approved 450 didn't all go out (the fake store's log) or the card didn't settle on "Sent. 450 of 450 went out";
//  - "Stop the rest" on a second batch, pressed while it goes out, didn't show or press, sent any item after it, lost what had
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

interface Card { id: string; rev: number; state: string; result?: string; batch?: { itemCount: number; totals: { records: number; units: number } } }
const danaCards = async (request: APIRequestContext, q: string): Promise<Card[]> => {
  const r = await call(request, dana, 'GET', `/api/actions?${q}`)
  expect(r.status, r.text).toBe(200)
  return r.json.items as Card[]
}
const setFault = async (request: APIRequestContext, to: 'succeed' | 'throttle') => {
  const r = await hook(request, { op: 'set', shopifyWrite: { faults: { [TAG_ADD]: to } } })
  expect(r.status, r.text).toBe(200)
}
/** This spec's writes the fake store made. */
const writesOf = async (request: APIRequestContext): Promise<number> => {
  const r = await hook(request, { op: 'state' })
  expect(r.status, r.text).toBe(200)
  return (r.json.shopifyWrite as { writes: { variables: { tags?: string[] }; outcome: string }[] }).writes.filter(w => w.outcome === 'succeed' && w.variables.tags?.some(t => t.startsWith(`${prefix}-`))).length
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
  for (let k = 1; k <= 455; k++) {
    const res = await requestAction(request, { memberId: danaId, chatId }, TAG_ADD, callArgs(k))
    expect(res.outcome, `call ${k}: ${JSON.stringify(res)}`).toBe(k <= 5 ? 'waiting' : 'collected')
    if (k > 5) batchId ||= res.action.id
  }
})

test.afterAll(async ({ request }) => {
  // Every card this spec left waiting is answered No (a batch with the totals it holds), so no later spec finds one.
  for (const c of (await Promise.all([chatId, stopChatId].filter(id => id !== '').map(id => danaCards(request, `states=waiting&chatId=${id}`)))).flat()) {
    const covers = c.batch ? { upTo: c.batch.itemCount, totals: { records: c.batch.totals.records, units: c.batch.totals.units } } : {}
    await call(request, dana, 'POST', `/api/actions/${c.id}/answer`, { json: { choice: 'deny', ifRev: c.rev, ...covers } })
  }
  await setFault(request, 'succeed')
  await setCeiling(request, TAG_ADD, false)
})

/** Scrolls the full list to its end until every row is read (it reads 100 more each time its end shows). */
async function readAll(sheet: Locator, n: number) {
  const list = sheet.locator('[data-sheet-list]')
  await expect.poll(async () => { await list.evaluate(el => { el.scrollTop = el.scrollHeight }); return sheet.locator('[data-item]').count() }, { timeout: 30_000 }).toBe(n)
}
const batchCard = (page: Page) => page.locator(`[data-action-id="${batchId}"]`)

test('Approvals shows the 450-item batch: what it does, 2 rows, See all and Approve all', async ({ page, context }) => {
  await signInAs(context, 'dana')
  await open(page, 'dana', '#/approvals')
  const card = batchCard(page)
  await openRequest(page, card)
  await expect(card.getByRole('heading', { name: 'Add tags to 450 orders' })).toBeVisible()
  await expect(card.locator('[data-card-tool]')).toHaveText('Shopify')
  await expect(card.locator('[data-card-kicker]')).toHaveText('One approval covers all 450')
  const rows = card.locator('[data-card-rows] [data-row]')
  await expect(rows).toHaveCount(2)
  // Stage 1 M3 card details: the order's own name, its customer and total from the fake store, the change under them.
  await expect(rows.first()).toHaveText(`#9001Alex Mooreadd “${prefix}-6”$642.10`)
  await expect(card.locator('[data-card-more]')).toHaveText('and 448 moreSee all 450')
  await expect(card.locator('[data-card-actions] button')).toHaveText(['Approve all 450', 'Change something', 'No'])
  await card.scrollIntoViewIfNeeded()
  await checkBothThemes(page, `batch-approvals-${phone(page) ? 'phone' : 'desktop'}`, { fullPage: false })
})

test('See all reads the 450 in full; items joining while it is open go to a new card, and the approval covers the 450 shown', async ({ page, context, request }) => {
  test.setTimeout(300_000)
  await signInAs(context, 'dana')
  await open(page, 'dana', '#/approvals')
  const card = batchCard(page)
  await openRequest(page, card)
  await card.getByRole('button', { name: /^See all 450: / }).click()
  const sheet = page.locator('[data-batch-sheet]')
  await expect(sheet).toBeVisible()
  const items = sheet.locator('[data-item]')
  await readAll(sheet, 450)
  await expect(items.first()).toContainText(`add “${prefix}-6”`)
  await expect(items.last()).toContainText(`add “${prefix}-455”`)
  await items.nth(220).scrollIntoViewIfNeeded()
  await checkBothThemes(page, `batch-sheet-${phone(page) ? 'phone' : 'desktop'}`, { fullPage: false })

  // Three more calls join the batch while the sheet is open: the card reads itself and the sheet says so, but its
  // Approve still names the 450 it showed.
  for (let k = 456; k <= 458; k++) expect((await requestAction(request, { memberId: danaId, chatId }, TAG_ADD, callArgs(k))).outcome).toBe('collected')
  await expect(sheet.locator('[data-more-arrived]')).toHaveText('3 more arrived while you looked. They wait for their own approval.', { timeout: 15_000 })
  await expect(sheet.locator('[data-item]')).toHaveCount(450)
  await sheet.getByRole('button', { name: 'Approve all 450' }).click()
  await expect(said(page)).toContainText('Add tags to 450 orders.')
  await expect(card).toHaveAttribute('data-action-card', /approved|sending|sent/)
  await expect(card.locator('[data-left-over]')).toContainText('3 more arrived while you looked.')

  // The server took exactly what was shown: 450 approved, and the 3 on a new waiting card of their own.
  const answered = (await call(request, dana, 'GET', `/api/actions/${batchId}`)).json as Card
  expect(answered.batch).toMatchObject({ itemCount: 450, totals: { records: 450, units: 450 } })
  const rest = (await danaCards(request, `states=waiting&chatId=${chatId}`)).filter(c => c.batch)
  expect(rest.map(c => c.batch!.itemCount)).toEqual([3])

  // All 450 go out at once, in passes; the card reads itself until it settles.
  await expect.poll(() => writesOf(request), { timeout: 180_000, intervals: [2_000] }).toBe(450)
  await expect(card).toHaveAttribute('data-action-card', 'sent', { timeout: 60_000 })
  await expect(card).toContainText('Sent. 450 of 450 went out')
})

test('Stop the rest: what went out stays, nothing more goes, and the card counts what the store has', async ({ page, context, request }) => {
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
  // Some of it goes out, then the store takes no more for now: it stays on its way for as long as the press needs.
  await expect.poll(() => writesOf(request), { timeout: 60_000, intervals: [100] }).toBeGreaterThan(0)
  await setFault(request, 'throttle')
  const stop = card.getByRole('button', { name: 'Stop the rest' })
  await expect(stop).toBeEnabled({ timeout: 30_000 })
  await expect(card.locator('[data-card-caption]')).toHaveText('What already went out stays. The rest doesn’t go out.')

  // An Admin who neither asked nor approved is refused, and a member who can't see it isn't told it exists.
  const now = (await call(request, dana, 'GET', `/api/actions/${id}`)).json as Card
  expectError(await call(request, actor('admin'), 'POST', `/api/actions/${id}/stop`, { json: { ifRev: now.rev } }), 403, 'forbidden', 'not_owner')
  expectError(await call(request, actor('memberB'), 'POST', `/api/actions/${id}/stop`, { json: { ifRev: now.rev } }), 404, 'not_found')

  await stop.click()
  await expect(page.locator('[data-toast]').filter({ hasText: 'Stopped. What already went out stays.' })).toBeVisible()
  await expect(card).toHaveAttribute('data-action-card', 'sent', { timeout: 60_000 })
  await expect(stop).toHaveCount(0)
  // The store takes writes again, and gets none: every item has ended.
  await setFault(request, 'succeed')
  const sent = await writesOf(request)
  expect(sent).toBeGreaterThan(0)
  expect(sent).toBeLessThan(200)
  await expect(card).toContainText(`Sent. ${sent} of 200 went out; someone stopped the rest. ${200 - sent} didn’t run.`)
  const items = [0, 100].map(after => call(request, dana, 'GET', `/api/actions/${id}/items?after=${after}`))
  const states = (await Promise.all(items)).flatMap(r => (r.json.items as { state: string }[]).map(i => i.state))
  expect([states.length, states.filter(s => s === 'sent').length, states.filter(s => s === 'withdrawn').length]).toEqual([200, sent, 200 - sent])
})
