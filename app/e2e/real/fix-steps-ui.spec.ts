// A whole fix's one card when things go wrong around it, on the test build (the outbox, BrandAgent's own sends, the hub's fake
// store and the notes fixture are the real path). Two changes in Shopify with a write to a connected tool between them, asked
// for in a fix's task through the test-fakes hook. It would fail if:
//  - a second Admin's late yes was taken, sent a step again or was refused without saying why; or the asker's open page didn't
//    follow the first Admin's answer to the end without a reload;
//  - a page that lost its connection claimed an outcome it never heard; a tool disconnected after the yes still got its step, or
//    the card didn't say why; a step the store never answered for wasn't a person's to settle, or settling it ran the rest.
// Seeding: the fix's task is a row in the local D1 (a closed fix keeps its task's rules), since no request makes one without a
// check's run. A sender that stops halfway can't be made here: server/outbox/group/run.test.ts and group.property.test.ts do.
import type { APIRequestContext, Browser, BrowserContext, Page } from '@playwright/test'
import { appOrigin, expect, test } from '../support/test-build/index.js'
import { open, signInAs } from '../support/clients/real.js'
import { SHOPIFY_READ } from '../support/test-build/shopify-read.ts'
import { actor, call, me, mint, withNewAdmin } from '../api/kit.ts'
import type { Actor } from '../api/kit.ts'
import { createChat } from '../api/chat-kit.ts'
import { writeSql } from '../api/db.ts'
import { hook, hubCall, setCeiling } from '../api/fakes-kit.ts'
import { needsLocalD1 } from '../api/watch-kit.ts'
import { HOSTS } from '../../test/upstreams/mcp/wire.ts'
import { openRequest } from '../support/approvals.js'

const admin = actor('admin')
const TAG_ADD = 'shopify.order.tag_add'
const NOTES = `https://${HOSTS.modern}/open/mcp`

/** What this run's changes carry (the tag, the note's text and the connection's name), so no other spec's writes are counted. */
let mark = ''
let connection = ''

const fault = async (request: APIRequestContext, kind: 'succeed' | 'timeout') => {
  const r = await hook(request, { op: 'set', shopifyWrite: { faults: { [TAG_ADD]: kind } } })
  expect(r.status, r.text).toBe(200)
}
const disconnect = async (request: APIRequestContext) => (await call(request, admin, 'DELETE', `/api/tools/connections/${connection}`)).status

test.beforeEach(async ({ request }) => {
  needsLocalD1()
  mark = `fx${crypto.randomUUID().replaceAll('-', '').slice(0, 14)}`
  connection = `mcp:${mark}`
  // The store's connect date reaches D1 with the first request after a read.
  expect((await hubCall(request, SHOPIFY_READ.method, SHOPIFY_READ.name, SHOPIFY_READ.args)).ok).toBe(true)
  await setCeiling(request, TAG_ADD, true, 10_000, { room: true })
  const made = await call(request, admin, 'POST', '/api/tools/connections', { json: {
    slug: mark, name: 'Notes desk', about: 'Team notes',
    binding: { transport: 'https', path: 'none', destinations: { mcp: NOTES, metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null }, settings: {} },
  } })
  expect(made.status, made.text).toBe(201)
  const snap = await call(request, admin, 'GET', `/api/tools/connections/${connection}/tools`)
  expect(snap.status, snap.text).toBe(200)
  const write = (snap.json.tools as { name: string; defHash: string }[]).find(t => t.name === 'notes_write')!
  const confirmed = await call(request, admin, 'PUT', `/api/tools/connections/${connection}/tools`, { json: {
    generation: snap.json.generation, ifRev: snap.json.rev, tools: [{ name: 'notes_write', defHash: write.defHash, mode: 'write' }],
  } })
  expect(confirmed.status, confirmed.text).toBe(200)
})
test.afterEach(async ({ request }) => {
  await fault(request, 'succeed')
  await setCeiling(request, TAG_ADD, false)
  writeSql('DELETE FROM today_fixes WHERE id = ?', `fx_${mark}`)
  expect([200, 404]).toContain(await disconnect(request))
})

/** The fix `who` asks for in a fix's task of theirs, waiting on one card: tag an order, write a note, tag another order. */
async function propose(request: APIRequestContext, who: Actor): Promise<string> {
  const { memberId } = await me(request, who)
  const chatId = await createChat(request, who)
  const at = Date.now()
  writeSql("INSERT INTO today_fixes (id, kind, item_id, chat_id, started_by, started_at_ms, closed_at_ms, outcome) VALUES (?, 'oversold', ?, ?, ?, ?, ?, 'replaced')", `fx_${mark}`, `p_${mark}`, chatId, memberId, at, at)
  const tag = (order: number) => ({ tool: 'shopify_order_tag_add', args: { orderIds: [`gid://shopify/Order/${order}`], tags: [mark] } })
  const steps = [tag(9001), { tool: `${mark}_notes_write`, args: { folder: 'ops', text: mark } }, tag(9002)]
  const asked = await hook(request, { op: 'action', as: { memberId, chatId }, operation: 'mcp.tool.call', tool: 'propose_fix', args: { steps } })
  expect(asked.json?.result?.outcome, asked.text).toBe('waiting')
  return asked.json.result.action.id as string
}
/** Everything the two tools were sent of this fix, whatever they answered. */
async function received(request: APIRequestContext): Promise<{ orders: string[]; notes: number }> {
  const r = await hook(request, { op: 'state' })
  expect(r.status, r.text).toBe(200)
  const store = r.json.shopifyWrite as { writes: { variables: { id0?: string; tags?: string[] } }[] }
  const notes = r.json.fixtures as { modern: { writes: { args: { text?: unknown } }[] } }
  return {
    orders: store.writes.filter(w => w.variables.tags?.includes(mark)).map(w => w.variables.id0!.split('/').at(-1)!),
    notes: notes.modern.writes.filter(w => w.args.text === mark).length,
  }
}
const cardOf = (page: Page, id: string) => page.locator(`[data-action-id="${id}"]`)
const words = (page: Page, id: string) => cardOf(page, id).locator('[data-step-word]')

/** Runs `run` in a browser of its own, signed in by `sign`. */
async function inBrowser<T>(browser: Browser, sign: (c: BrowserContext) => Promise<void>, run: (page: Page) => Promise<T>): Promise<T> {
  const context = await browser.newContext()
  try {
    await sign(context)
    return await run(await context.newPage())
  } finally {
    await context.close()
  }
}
/** Has each page of the context say when its live socket opened: a change made before that is told to no one. */
const watchSocket = (context: BrowserContext) => context.addInitScript(() => {
  const Native = window.WebSocket
  window.WebSocket = class extends Native {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols)
      this.addEventListener('open', () => { (window as unknown as { liveOpen?: true }).liveOpen = true })
    }
  }
})

test("two Admins on one card: the first yes runs it, the asker's page follows by itself, and the late yes is refused in words and sends nothing", async ({ page, context, browser, request }) => {
  test.setTimeout(120_000)
  const id = await propose(request, actor('memberA'))
  await withNewAdmin(request, 'late-yes', async second => {
    await watchSocket(context)
    await signInAs(context, 'dana')
    await open(page, 'dana', '#/approvals')
    await openRequest(page, cardOf(page, id))
    await expect(cardOf(page, id).locator('[data-card-kicker]')).toHaveText('Waiting for an admin')
    await expect(cardOf(page, id).locator('[data-card-actions] button')).toHaveText(['Withdraw'])
    await page.waitForFunction(() => (window as unknown as { liveOpen?: true }).liveOpen === true)
    // Gone after any reload.
    await page.evaluate(() => { (window as unknown as { sameLoad?: true }).sameLoad = true })

    await inBrowser(browser, async c => c.setExtraHTTPHeaders({ 'Cf-Access-Jwt-Assertion': await mint(second) }), async late => {
      await late.goto(`${appOrigin()}/#/approvals`)
      const yes = (p: Page) => cardOf(p, id).getByRole('button', { name: 'Approve all 3 steps' })
      await openRequest(late, cardOf(late, id))
      await expect(yes(late)).toBeEnabled()
      // The second Admin's page hears nothing more of the card until their own answer is in.
      let hear!: () => void
      const heard = new Promise<void>(r => { hear = r })
      await late.route(url => url.pathname.startsWith('/api/actions'), async route => {
        if (route.request().method() === 'GET') await heard
        await route.continue()
      })
      const answered = (p: Page) => p.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith(`/api/actions/${id}/answer`))

      await inBrowser(browser, c => signInAs(c, 'admin'), async first => {
        await open(first, 'admin', '#/approvals')
        await openRequest(first, cardOf(first, id))
        const taken = answered(first)
        await yes(first).click()
        expect((await taken).status()).toBe(200)
        const refused = answered(late)
        await yes(late).click()
        expect((await refused).status()).toBe(409)
        await expect(cardOf(late, id).getByRole('alert')).toHaveText('This changed before your answer arrived. Here it is now.')
        await expect(yes(late)).toHaveCount(0)
        hear()
        for (const p of [first, late, page]) {
          await expect(cardOf(p, id)).toHaveAttribute('data-action-card', 'sent', { timeout: 45_000 })
          await expect(words(p, id)).toHaveText([/Done$/, /Done$/, /Done$/])
          await expect(cardOf(p, id)).toContainText('All 3 steps are done.')
        }
      })
      await late.unrouteAll({ behavior: 'ignoreErrors' })
    })
    await expect(cardOf(page, id).getByRole('button', { name: /^Withdraw/ })).toHaveCount(0)
    expect(await page.evaluate(() => (window as unknown as { sameLoad?: true }).sameLoad), 'the page was never loaded again').toBe(true)
  })
  expect(await received(request)).toEqual({ orders: ['9001', '9002'], notes: 1 })
})

test('the page goes offline and the tool is disconnected mid-fix: the page claims no outcome, and a reload says what ran, what never will and what to check', async ({ page, context, request }) => {
  test.setTimeout(120_000)
  const id = await propose(request, admin)
  // The store takes the first tag and never answers, so step 1 is out until the hub gives up on it.
  await fault(request, 'timeout')
  await signInAs(context, 'admin')
  await open(page, 'admin', '#/approvals')
  await openRequest(page, cardOf(page, id))
  await cardOf(page, id).getByRole('button', { name: 'Approve all 3 steps' }).click()
  await expect(words(page, id)).toHaveText([/Going out now$/, /Waiting its turn$/, /Waiting its turn$/])

  await context.setOffline(true)
  expect(await disconnect(request)).toBe(200)
  const stored = async () => (await call(request, admin, 'GET', `/api/actions/${id}`)).json as { state: string }
  await expect.poll(async () => (await stored()).state, { timeout: 45_000 }).toBe('needs_check')
  await expect(words(page, id)).toHaveText([/Going out now$/, /Waiting its turn$/, /Waiting its turn$/])
  await expect(cardOf(page, id)).toContainText('The steps are running, one at a time.')

  await context.setOffline(false)
  await page.reload()
  const card = cardOf(page, id)
  await openRequest(page, card)
  await expect(card.locator('[data-card-kicker]')).toHaveText('Stopped at step 1')
  await expect(words(page, id)).toHaveText([/Needs a check$/, /Didn't run$/, /Didn't run$/])
  await expect(card).toContainText('0 of 3 steps are done. 1 needs a check. 2 didn’t run.')
  await expect(card.locator('[data-step-why]')).toHaveText([
    'It isn’t clear whether this went out. Check in the tool, then say whether it did.',
    ...Array<string>(2).fill('The tool’s connection changed, so this change didn’t run. Ask the agent to try it again.'),
  ])
  await fault(request, 'succeed')
  await card.locator('[data-step="1"]').getByRole('button', { name: /^It went out/ }).click()
  await expect(words(page, id)).toHaveText([/Done$/, /Didn't run$/, /Didn't run$/])
  await expect(card).toContainText('1 of 3 steps is done. 2 didn’t run.')
  expect(await stored()).toMatchObject({ state: 'failed', steps: { counts: { done: 1, failed: 0, unclear: 0, notRun: 2 } } })
  expect(await received(request)).toEqual({ orders: ['9001'], notes: 0 })
})

test('a page that was offline mid-fix says so, and once back its card catches up with no reload', async ({ page, context, request }) => {
  test.setTimeout(150_000)
  const id = await propose(request, admin)
  await fault(request, 'timeout')
  await watchSocket(context)
  await signInAs(context, 'admin')
  await open(page, 'admin', '#/approvals')
  await page.waitForFunction(() => (window as unknown as { liveOpen?: true }).liveOpen === true)
  await page.evaluate(() => { (window as unknown as { sameLoad?: true }).sameLoad = true })
  const line = page.locator('[data-offline-line]')
  await expect(line).toHaveText('')
  await cardOf(page, id).getByRole('button', { name: 'Approve all 3 steps' }).click()
  await expect(words(page, id)).toHaveText([/Going out now$/, /Waiting its turn$/, /Waiting its turn$/])

  await context.setOffline(true)
  // Past the grace before the page says so.
  await expect(line).toHaveText("You're offline. This page shows what it last read.", { timeout: 15_000 })
  expect(await disconnect(request)).toBe(200)
  const stored = async () => ((await call(request, admin, 'GET', `/api/actions/${id}`)).json as { state: string }).state
  await expect.poll(stored, { timeout: 45_000 }).toBe('needs_check')
  await expect(words(page, id)).toHaveText([/Going out now$/, /Waiting its turn$/, /Waiting its turn$/])

  await context.setOffline(false)
  await expect(line).toHaveText('', { timeout: 45_000 })
  await expect(cardOf(page, id).locator('[data-card-kicker]')).toHaveText('Stopped at step 1', { timeout: 45_000 })
  await expect(words(page, id)).toHaveText([/Needs a check$/, /Didn't run$/, /Didn't run$/])
  expect(await page.evaluate(() => (window as unknown as { sameLoad?: true }).sameLoad), 'the page was never loaded again').toBe(true)
  await fault(request, 'succeed')
})
