// Stage 1 M2-J (M2 acceptance; N11, N12, N15, N19; P6 acceptance 1, 2, 3, 6, 9): M2's write path driven from the
// screens on the test build, each action seeded through the egress's own `actions` handler (the test-fakes hook's
// `action` op in `tool` mode: the outbox's `request`, the hub's accounts copied into D1, BrandAgent's send task) and every
// answer, removal and resolve made by a person on Approvals or Settings. Effects are read from the hub's fake
// Shopify write store (the hook's `state`), each traced to its action by a tag no other request carries. It would fail if:
//  - Allow once didn't go out at once (no hold, no countdown, no Undo), or sent more than one tag;
//  - an action could be allowed while the agent is paused;
//  - Always allow didn't skip the next card (the next action asked again), or a removed permission still covered the next one;
//  - an unclear send (the store hangs past every deadline) didn't come back as "Needs a check", was sent again by the
//    system, or the person couldn't settle it;
//  - another member could see the card, answer it or open the chat it belongs to.
// The send runs on BrandAgent's alarm: the specs wait for it with web-first assertions and polls, never a fixed sleep. Writes stay off in deployable builds: only the hook turns the operation on
// (N2), and it is turned off again after each case. The phone layout of the same cards is real/actions-ui.spec.ts's; these
// scenarios prove the server's behaviour through the screens, so they run on the desktop project only.
import type { APIRequestContext, Page } from '@playwright/test'
import { expect, test } from '../support/test-build/index.js'
import { open, signInAs } from '../support/clients/real.js'
import type { Who } from '../support/clients/real.js'
import { actor, call, expectConflict, me } from '../api/kit.ts'
import type { Actor } from '../api/kit.ts'
import { createChat } from '../api/chat-kit.ts'
import { hook, hubCall, release, requestAction, setCeiling } from '../api/fakes-kit.ts'
import { SHOPIFY_READ } from '../support/test-build/shopify-read.ts'
import { openRequest, said } from '../support/approvals.js'

const OPERATION = 'shopify.order.tag_add'
/** One of the fake write store's orders (test/upstreams/shopify/write/server.ts). */
const ORDER = 'gid://shopify/Order/9002'
/** Another of the fake store's orders, for a second action on a permission's own tag. */
const OTHER_ORDER = 'gid://shopify/Order/9001'
const TITLE = 'Add a tag to order 9002'
const dana = actor('memberA')
const leo = actor('memberB')
const admin = actor('admin')

const run = Date.now().toString(36)
let n = 0
/** A tag no other request carries: the store's log names it, so each effect is traced to its action. */
const newTag = () => `m2j-${run}-${++n}`

interface StoreWrite { operation: string; variables: { id0?: string; tags?: string[] }; outcome: string }
async function writesOf(request: APIRequestContext, tag: string): Promise<StoreWrite[]> {
  const r = await hook(request, { op: 'state' })
  expect(r.status, r.text).toBe(200)
  return (r.json.shopifyWrite as { writes: StoreWrite[] }).writes.filter(w => w.variables.tags?.includes(tag))
}

/** The fake write store's answer to the next tag writes (the hook's `set` op, hub/testing/fakes.ts). */
async function storeFault(request: APIRequestContext, fault: 'succeed' | 'timeout') {
  const r = await hook(request, { op: 'set', shopifyWrite: { faults: { [OPERATION]: fault } } })
  expect(r.status, r.text).toBe(200)
}

interface Row { id: string; state: string; verdict: string; grant_id: string | null; send_at_ms: number | null }
/**
 * The agent's write call through the egress handler, for Dana (and her chat, when given). `waiting` makes a card;
 * `approved` is a send under a permission (no card to answer).
 */
async function propose(request: APIRequestContext, tag: string, expected: 'waiting' | 'approved', chatId?: string, order = ORDER): Promise<Row> {
  const { memberId } = await me(request, dana)
  const r = await requestAction(request, { memberId, ...(chatId ? { chatId } : {}) }, OPERATION, { orderIds: [order], tags: [tag] })
  expect(r?.outcome, JSON.stringify(r)).toBe(expected)
  return r.action as Row
}

interface Card { id: string; rev: number; state: string; lapsed?: string; serverNow: { ms: number } }
async function cardAs(request: APIRequestContext, who: Actor, id: string): Promise<Card> {
  const r = await call(request, who, 'GET', `/api/actions/${id}`)
  expect(r.status, r.text).toBe(200)
  return r.json as Card
}
/** Polls the card on the server until it reaches `state` (the send runs on BrandAgent's alarm). */
const serverState = (request: APIRequestContext, id: string, state: string) =>
  expect.poll(async () => (await cardAs(request, dana, id)).state, { timeout: 60_000, intervals: [500], message: `action ${id} reaches ${state}` }).toBe(state)

/** No permission left behind (an admin sees and removes every one). */
async function removePermissions(request: APIRequestContext) {
  const list = await call(request, admin, 'GET', '/api/permissions')
  expect(list.status, list.text).toBe(200)
  for (const p of list.json.items as { id: string; rev: number; can: { remove: boolean } }[]) {
    if (!p.can.remove) continue
    const r = await call(request, admin, 'POST', `/api/permissions/${p.id}/remove`, { json: { ifRev: p.rev } })
    expect([200, 404], r.text).toContain(r.status)
  }
}

const cardOf = (page: Page, tag: string) => page.locator('[data-action-card]').filter({ hasText: `Tag: ${tag}` })
const answers = (card: ReturnType<typeof cardOf>) => card.locator('[data-card-actions] button')
/**
 * An ask card's three answers, in any order: the server may put Always allow first (`nudgeAlways`, once the person has
 * allowed this kind of action before), so the order isn't the scenario's to fix.
 */
const expectAskAnswers = (card: ReturnType<typeof cardOf>) =>
  expect.poll(async () => (await answers(card).allTextContents()).sort(), { message: 'the card offers Allow once, Always allow and No' })
    .toEqual(['Allow once', 'Always allow', 'Change something', 'No'])
const toast = (page: Page, text: string) => page.locator('[data-toast]').filter({ hasText: text })

async function signedIn(page: Page, who: Who, hash: string) {
  await signInAs(page.context(), who)
  await open(page, who, hash)
}

test.beforeEach(async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 1440) < 600, 'server behaviour through the screens: the desktop project only (the phone layout is actions-ui.spec.ts)')
})

// The hub's Shopify account answers a read first: its client-credentials grant gives it the connect date M2-D's sync
// copies into D1 on the first request (N9: an action's generation). A killed run may have left the operation on.
test.beforeAll(async ({ request }) => {
  expect((await hubCall(request, SHOPIFY_READ.method, SHOPIFY_READ.name, SHOPIFY_READ.args)).ok).toBe(true)
})
test.beforeEach(async ({ request }) => {
  await removePermissions(request)
  await storeFault(request, 'succeed')
  await setCeiling(request, OPERATION, true)
})
// The test build's server is shared: the operation off again, the store answering normally, no permission and no pause
// left behind.
test.afterEach(async ({ request }) => {
  await setCeiling(request, OPERATION, false)
  await storeFault(request, 'succeed')
  await removePermissions(request)
  const resumed = await call(request, admin, 'POST', '/api/resume', { json: {} })
  expect(resumed.status, resumed.text).toBe(200)
})

test('Allow once goes out at once, one tag, with no countdown and no Undo; an old tab\'s Undo after the send is a conflict', async ({ page, request }) => {
  test.setTimeout(120_000)
  const tag = newTag()
  const row = await propose(request, tag, 'waiting')
  await signedIn(page, 'dana', '#/approvals')
  const card = cardOf(page, tag)
  await openRequest(page, card)
  await expectAskAnswers(card)
  await card.getByRole('button', { name: 'Allow once' }).click()
  await expect(said(page)).toContainText(`${TITLE}.`)
  await expect(card.getByRole('timer')).toHaveCount(0)
  await expect(card.getByRole('button', { name: /^Undo/ })).toHaveCount(0)

  // The send runs on the server's alarm at once; the card reads itself until it settles.
  await expect(card).toHaveAttribute('data-action-card', 'sent', { timeout: 60_000 })
  await expect(card).toContainText('Done')
  await expect(answers(card)).toHaveCount(0)
  const sent = await cardAs(request, dana, row.id)
  expect(await writesOf(request, tag)).toEqual([{ operation: OPERATION, variables: { tags: [tag], id0: ORDER }, outcome: 'succeed' }])
  // A tab from before the deploy may still post Undo (the route stays one release): a conflict with the card as it is,
  // and still one write.
  const undo = await call(request, dana, 'POST', `/api/actions/${row.id}/undo`, { json: { ifRev: sent.rev } })
  expect(undo.status, undo.text).toBe(409)
  expect(await writesOf(request, tag)).toHaveLength(1)
})

test('Always allow skips the next card: the next action is approved with no question and sent once', async ({ page, request }) => {
  test.setTimeout(120_000)
  const firstTag = newTag()
  await propose(request, firstTag, 'waiting')
  await signedIn(page, 'dana', '#/approvals')
  const first = cardOf(page, firstTag)
  await openRequest(page, first)
  await first.getByRole('button', { name: 'Always allow' }).click()
  await expect(toast(page, "Allowed. Your Inhouse agent won't ask next time.")).toBeVisible()
  await expect(first.getByRole('button', { name: /^Undo/ })).toHaveCount(0)
  await expect(first).toHaveAttribute('data-action-card', 'sent', { timeout: 60_000 })

  // The permission covers the first card's exact tag, so another tag still asks.
  const other = await propose(request, newTag(), 'waiting')
  // The next one on that tag (another order) runs under the permission: approved at once, no card to answer.
  const next = await propose(request, firstTag, 'approved', undefined, OTHER_ORDER)
  expect(next).toMatchObject({ verdict: 'run', state: 'approved' })
  expect(next.grant_id).toMatch(/^pg_/)
  // It goes out at once, so Approvals never has a card of it to answer.
  await serverState(request, next.id, 'sent')
  await page.reload()
  // The card still waiting shows the list is in, so no button on the next one means no card to answer.
  await expect(page.locator(`[data-action-id="${other.id}"]`)).toBeVisible()
  await expect(page.locator(`[data-action-id="${next.id}"]`).getByRole('button', { name: /^(Allow once|Always allow|No)$/ })).toHaveCount(0)
  expect((await call(request, dana, 'POST', `/api/actions/${other.id}/answer`, { json: { choice: 'deny', ifRev: 1 } })).status).toBe(200)
  // One write on the tag for each order: the first card's, then the next one's.
  expect(await writesOf(request, firstTag)).toEqual([
    expect.objectContaining({ outcome: 'succeed', variables: { tags: [firstTag], id0: ORDER } }),
    expect.objectContaining({ outcome: 'succeed', variables: { tags: [firstTag], id0: OTHER_ORDER } }),
  ])
})

test('a permission removed on Auto-approvals no longer covers its tag: the next action asks again', async ({ page, request }) => {
  test.setTimeout(120_000)
  // A permission, made from a card (that card goes out at once).
  const firstTag = newTag()
  await propose(request, firstTag, 'waiting')
  await signedIn(page, 'dana', '#/approvals')
  const first = cardOf(page, firstTag)
  await openRequest(page, first)
  await first.getByRole('button', { name: 'Always allow' }).click()
  await expect(first).toHaveAttribute('data-action-card', 'sent', { timeout: 60_000 })

  await open(page, 'dana', '#/settings/you-permissions')
  const rows = page.locator('[data-permission]').filter({ hasText: 'Shopify' })
  await expect(rows).toHaveCount(1)
  // The row names the tag the permission covers.
  await expect(rows.first()).toContainText(`tag “${firstTag}”`)
  await rows.first().getByRole('button', { name: /^Remove: / }).click()
  const ask = page.getByRole('dialog', { name: 'Remove this auto-approval?' }).or(page.getByRole('alertdialog', { name: 'Remove this auto-approval?' }))
  await ask.getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(toast(page, 'Auto-approval removed. Your Inhouse agent will ask before doing this again.')).toBeVisible()

  // The next action on that tag (another order) makes a card again, and nothing of it reached the store.
  const row = await propose(request, firstTag, 'waiting', undefined, OTHER_ORDER)
  await open(page, 'dana', '#/approvals')
  const card = page.locator(`[data-action-id="${row.id}"]`)
  await openRequest(page, card)
  await expectAskAnswers(card)
  expect(await writesOf(request, firstTag)).toEqual([expect.objectContaining({ outcome: 'succeed', variables: { tags: [firstTag], id0: ORDER } })])
  // Cleaned up: Dana says no.
  await card.getByRole('button', { name: 'No', exact: true }).click()
  await expect(card).toContainText('You said no. Nothing went out.')
})

test('while the agent is paused nothing can be allowed, and the card says so; after Resume it still waits', async ({ page, request }) => {
  test.setTimeout(120_000)
  const tag = newTag()
  const row = await propose(request, tag, 'waiting')
  await signedIn(page, 'dana', '#/approvals')
  const card = cardOf(page, tag)
  await openRequest(page, card)
  await expectAskAnswers(card)
  // The admin pauses the agent through the real route.
  const paused = await call(request, admin, 'POST', '/api/pause', { json: {} })
  expect(paused.status, paused.text).toBe(200)

  // Allowing it while paused is refused, and the card says so.
  await card.getByRole('button', { name: 'Allow once' }).click()
  await expect(card.getByRole('alert')).toBeVisible()
  await expect(card).toHaveAttribute('data-action-card', 'waiting')
  expect((await cardAs(request, dana, row.id)).state).toBe('waiting')

  const resumed = await call(request, admin, 'POST', '/api/resume', { json: {} })
  expect(resumed.status, resumed.text).toBe(200)
  // Resuming sends nothing on its own: the card still waits, with nothing sent.
  expect((await cardAs(request, dana, row.id)).state).toBe('waiting')
  expect(await writesOf(request, tag)).toEqual([])
  await page.reload()
  await openRequest(page, cardOf(page, tag))
  await expect(cardOf(page, tag)).toHaveAttribute('data-action-card', 'waiting')
  await cardOf(page, tag).getByRole('button', { name: 'No', exact: true }).click()
  await expect(cardOf(page, tag)).toContainText('You said no. Nothing went out.')
})

test('an unclear send needs a check: the system never sends it again, and the person settles it', async ({ page, request }) => {
  // The hub's 15 s limit and the card's own re-reads.
  test.setTimeout(150_000)
  const tag = newTag()
  const row = await propose(request, tag, 'waiting')
  // The store takes the write and never answers: the hub's deadline passes and it can't say whether it went out
  // (`sent: 'unknown'`), so the dispatcher records "Needs a check". The afterEach puts the store back.
  await storeFault(request, 'timeout')
  await signedIn(page, 'dana', '#/approvals')
  const card = cardOf(page, tag)
  await openRequest(page, card)
  await card.getByRole('button', { name: 'Allow once' }).click()
  await expect(card).toHaveAttribute('data-action-card', 'needs_check', { timeout: 90_000 })
  await expect(card).toContainText('Needs a check')
  await expect(answers(card)).toHaveText(['It went out', "It didn't go out"])
  // The store answers normally from here, so a second send would land as a second write in its log.
  await storeFault(request, 'succeed')
  expect(await writesOf(request, tag)).toEqual([expect.objectContaining({ outcome: 'timeout' })])

  // A scheduler pass now (route 67, the alarm's own body). It runs only the tasks already due, so it proves nothing on its
  // own; the proof that nothing sent it again is the store's log, which still holds the one write, here and at the end.
  const alarm = await call(request, release, 'POST', '/api/ops/alarm', { json: {} })
  expect(alarm.status, alarm.text).toBe(200)
  const c = await cardAs(request, dana, row.id)
  expect(c.state).toBe('needs_check')
  expect(await writesOf(request, tag)).toHaveLength(1)
  // Another member can't settle it (they can't see it).
  expect((await call(request, leo, 'POST', `/api/actions/${row.id}/resolve`, { json: { outcome: 'failed', ifRev: c.rev } })).status).toBe(404)

  // The person who allowed it settles it.
  await openRequest(page, card)
  await card.getByRole('button', { name: `It went out: ${TITLE}` }).click()
  await expect(card).toHaveAttribute('data-action-card', 'sent')
  await expect(answers(card)).toHaveCount(0)
  // Settled once: another answer, at the card's current rev, is refused with the card as it is.
  const settled = await cardAs(request, dana, row.id)
  expect(settled.state).toBe('sent')
  expect(expectConflict(await call(request, dana, 'POST', `/api/actions/${row.id}/resolve`, { json: { outcome: 'failed', ifRev: settled.rev } })))
    .toMatchObject({ id: row.id, rev: settled.rev, state: 'sent' })
  expect(await writesOf(request, tag)).toHaveLength(1)
})

test("another member can't see the card, answer it or open the chat it belongs to", async ({ page, request }) => {
  const title = `M2-J chat ${run}`
  const chatId = await createChat(request, dana, undefined, title)
  const tag = newTag()
  const row = await propose(request, tag, 'waiting', chatId)

  // Leo: no card on Approvals, his chat list doesn't hold the chat, and its address shows nothing of it.
  const listed = page.waitForResponse(r => new URL(r.url()).pathname === '/api/actions' && r.request().method() === 'GET')
  const chats = page.waitForResponse(r => new URL(r.url()).pathname === '/api/chats' && r.request().method() === 'GET')
  await signedIn(page, 'leo', '#/approvals')
  expect((await listed).status()).toBe(200)
  const list = await chats
  expect(list.status()).toBe(200)
  expect(((await list.json()) as { items: { id: string }[] }).items.map(c => c.id)).not.toContain(chatId)
  await expect(page.getByRole('heading', { level: 1, name: 'Approvals' })).toBeVisible()
  await expect(cardOf(page, tag)).toHaveCount(0)
  await open(page, 'leo', `#/chats/${chatId}`)
  await expect(page.locator('[data-composer]')).toBeVisible()
  await expect(page.getByText(title)).toHaveCount(0)
  await expect(page.locator('[data-action-card]')).toHaveCount(0)
  // Nor through the API: the card and its answer are not found for him.
  expect((await call(request, leo, 'GET', `/api/actions/${row.id}`)).status).toBe(404)
  expect((await call(request, leo, 'POST', `/api/actions/${row.id}/answer`, { json: { choice: 'once', ifRev: 1 } })).status).toBe(404)
  expect((await call(request, leo, 'GET', `/api/chats/${chatId}`)).status).toBe(404)
  expect((await cardAs(request, dana, row.id)).state).toBe('waiting')

  // Dana: the card, with a way into her chat. A fresh load, so nothing of Leo's session stays in the page's memory (a
  // goto that changes only the hash would keep the app, and his chat list, as they were).
  await page.goto('about:blank')
  await signedIn(page, 'dana', '#/approvals')
  const card = cardOf(page, tag)
  await openRequest(page, card)
  await expectAskAnswers(card)
  await card.getByRole('button', { name: `Open the task: ${TITLE}` }).click()
  await expect(page).toHaveURL(new RegExp(`#/chats/${chatId}$`))
  await expect(page.getByText(title).first()).toBeVisible()
  // Cleaned up: Dana says no; nothing went out.
  const c = await cardAs(request, dana, row.id)
  const denied = await call(request, dana, 'POST', `/api/actions/${row.id}/answer`, { json: { choice: 'deny', ifRev: c.rev } })
  expect(denied.status, denied.text).toBe(200)
  expect(await writesOf(request, tag)).toEqual([])
})
