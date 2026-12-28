// Ship spec for open tools (docs/history/2026-12-07-open-tools-and-chat-fixes.md, decision 0033): Shopify's tool list, a
// connected tool's level on its Permissions tab (Always allow, Ask first or Block) and its Members mark, the
// connect dialog with Who uses it, and a routine the agent made, on from the start, that the person turns off in one
// click. Real people on the TEST BUILD (`build=test`): the product Worker, the test hub, the recorded Shopify and the
// MCP fixtures (test/upstreams/mcp). Desktop 1440x900. Each test is titled `S<n>: ...` (the card before its clip).
//
// What runs where. No scenario runs a turn, so none needs a container. S4's routine is saved as `routine_create` saves one
// (on, the creator's own words) straight into the local D1, so it skips on a deployed test build
// (E2E_TEST_BUILD_REMOTE); the agent's own refusal to turn a routine on or run it while off is proven by
// server/mcp/tools/routines/tools.test.ts. Each test makes and removes its own
// connections and routine; nothing reads another test's leftovers.
//
// Run (the ship workflow with build=test, or the local test build):
//   SHIP=1 BASE_URL=... TEST_ISSUER_PRIVATE_JWK_FILE=... npx playwright test e2e/ship/open-tools.spec.ts --project=ship-desktop
import type { APIRequestContext, Page } from '@playwright/test'
import { HOSTS } from '../../test/upstreams/mcp/wire.ts'
import { writeSql } from '../api/db.ts'
import { hubCall, readTools } from '../api/fakes-kit.ts'
import { actor, call } from '../api/kit.ts'
import { memberIdOf, needsLocalD1, retireRoutines, routineId, routineRow, trackRoutine } from '../api/watch-kit.ts'
import { open, signInAs } from '../support/clients/real.js'
import type { Who } from '../support/clients/real.js'
import { settleAnimations } from '../support/settle-animations.js'
import { expect, test } from '../support/test-build/index.js'

const admin = actor('admin')
const dana = actor('memberA')
const OPEN = `https://${HOSTS.modern}/open/mcp`
const main = (page: Page) => page.getByRole('main')
const uid = () => crypto.randomUUID().replaceAll('-', '').slice(0, 8)
/** As the connect page makes a slug from a name (shared/catalog.ts `slugOfName`), written out: a spec doesn't import what it checks. */
const slugOf = (name: string) => name.toLowerCase().replaceAll(/[^a-z0-9]/g, '').slice(0, 24)

/** Waits for finite animations to end, then attaches a screenshot named by the item. */
async function shot(page: Page, name: string) {
  await settleAnimations(page)
  await test.info().attach(name, { body: await page.screenshot(), contentType: 'image/png' })
}

/** A real load as `who`: away first, so a hash-only change can't keep the app of the one before. */
async function openAs(page: Page, context: Parameters<typeof signInAs>[0], who: Who, hash: string) {
  await page.goto('about:blank')
  await signInAs(context, who)
  await open(page, who, hash)
}

/** The connections each test made, removed after it. */
const made: string[] = []
test.afterEach(async ({ request, context }) => {
  // A removal tells an open page its tools changed: unrouted first, so a read still out when the context closes is dropped.
  for (const p of context.pages()) await p.unrouteAll({ behavior: 'ignoreErrors' })
  for (const id of made.splice(0)) {
    const r = await call(request, admin, 'DELETE', `/api/tools/connections/${id}`)
    expect([200, 404], r.text).toContain(r.status)
  }
})

/** A brand-wide connection on the open fixture, its write tool set to Ask each time, as an Admin's API calls make it. */
async function connectNotes(request: APIRequestContext, name: string): Promise<string> {
  const slug = slugOf(name)
  const id = `mcp:${slug}`
  const r = await call(request, admin, 'POST', '/api/tools/connections', { json: {
    slug, name, about: 'Team notes',
    binding: { transport: 'https', path: 'none', destinations: { mcp: OPEN, metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null }, settings: {} },
  } })
  expect(r.status, r.text).toBe(201)
  made.push(id)
  const snap = await call(request, admin, 'GET', `/api/tools/connections/${id}/tools`)
  expect(snap.status, snap.text).toBe(200)
  const tools = (snap.json.tools as { name: string; defHash: string }[]).map(t => ({ name: t.name, defHash: t.defHash, mode: t.name === 'notes_write' ? 'ask' : 'read' }))
  const confirmed = await call(request, admin, 'PUT', `/api/tools/connections/${id}/tools`, { json: { generation: snap.json.generation, ifRev: snap.json.rev, tools } })
  expect(confirmed.status, confirmed.text).toBe(200)
  return id
}

test('S1: Shopify\'s tool page lists every read and change with its state; an Admin sets each change\'s level, a Member reads the same rows', async ({ page, context, request }) => {
  // Shopify is usable as a brand's is once the hub has read the store, so its reads show On.
  const read = await hubCall(request, 'callTool', 'orders_search', { first: 1 })
  expect(read.ok, `the store answers a read: ${JSON.stringify(read.error ?? null)}`).toBe(true)
  expect((await readTools(request)).connected, 'Shopify shows as connected').toContain('shopify')

  await openAs(page, context, 'admin', '#/tools/shopify')
  const permissions = () => main(page).getByRole('tab', { name: 'Permissions', exact: true }).click()
  await permissions()
  const showAll = () => main(page).getByRole('button', { name: 'Show all 12', exact: true }).click()
  await showAll()
  const rows = main(page).locator('[data-ability]')
  await expect(rows).toHaveCount(18)
  for (const [key, title] of [['orders_search', 'Find orders'], ['products_search', 'Find products'], ['inventory_levels_get', 'Check stock']]) {
    await expect(main(page).locator(`[data-ability="${key}"]`)).toContainText(title)
    await expect(main(page).locator(`[data-ability="${key}"]`).getByRole('radio', { name: 'Always allow', checked: true })).toBeVisible()
    await expect(main(page).locator(`[data-ability="${key}"]`).getByRole('radio', { name: 'Block' })).toBeDisabled()
  }
  // Each of the twelve changes has its own level and a way to its limits.
  await expect(rows.getByRole('button', { name: /^Show limits for / })).toHaveCount(12)
  await expect(main(page).getByRole('radiogroup', { name: 'Permission for Add tags to orders', exact: true })).toBeVisible()
  await rows.getByRole('button', { name: 'Show limits for Add tags to orders' }).click()
  await expect(main(page).getByRole('button', { name: 'Edit limits: Add tags to orders' })).toBeVisible()
  await shot(page, 'S1-shopify-admin')

  await openAs(page, context, 'dana', '#/tools/shopify')
  await permissions()
  await showAll()
  await expect(rows).toHaveCount(18)
  await expect(main(page).getByRole('radiogroup')).toHaveCount(0)
  await expect(main(page).getByRole('button', { name: /^Edit limits/ })).toHaveCount(0)
  await expect(main(page).locator('[data-ability="shopify.order.tag_add"]')).toContainText(/Ask first|Block/)
  await shot(page, 'S1-shopify-member')
})

test('S2: a connected tool\'s Permissions tab sets each action to Always allow, Ask first or Block, and an Admin decides whether Members can use its changes', async ({ page, context, request }) => {
  const name = `Notes desk ${uid()}`
  const id = await connectNotes(request, name)

  await openAs(page, context, 'admin', `#/tools/${id}`)
  await expect(main(page).getByRole('heading', { level: 1, name })).toBeVisible()
  await main(page).getByRole('tab', { name: 'Permissions' }).click()
  // The read is Always allow; the write is at Ask first, where the Admin left it.
  await expect(page.locator('[data-permission="notes_search"]')).toHaveAttribute('data-level', 'allow')
  const write = page.locator('[data-permission="notes_write"]')
  await expect(write).toHaveAttribute('data-level', 'approve')
  const members = page.locator('[data-members-approve]')
  await expect(members).toHaveAttribute('data-members-approve', 'off')
  await expect(members.getByRole('switch', { name: `Members can use changes in ${name}` })).not.toBeChecked()
  await shot(page, 'S2-tool-ask')

  // Always allow runs it without a card, so it asks first and says what that means.
  await expect(write.getByRole('radio', { name: 'Ask first', exact: true })).toBeChecked()
  await write.getByRole('radio', { name: 'Always allow', exact: true }).click()
  const confirm = page.getByRole('dialog', { name: /^Always allow / }).or(page.getByRole('alertdialog', { name: /^Always allow / }))
  await expect(confirm).toContainText('Each use goes out at once')
  await shot(page, 'S2-turn-on')
  await confirm.getByRole('button', { name: 'Always allow', exact: true }).click()
  await expect(write).toHaveAttribute('data-level', 'allow')
  // The hub holds it: the stored mode is a write that runs without a card.
  await expect.poll(async () => {
    const r = await call(request, admin, 'GET', `/api/tools/connections/${id}/tools`)
    return (r.json.tools as { name: string; mode: string }[]).find(t => t.name === 'notes_write')?.mode
  }, { message: 'notes_write is stored as On' }).toBe('write')

  // A Member sees the tool with nothing to switch, and the plain words for how their changes go.
  await openAs(page, context, 'dana', `#/tools/${id}`)
  await expect(main(page).getByRole('heading', { level: 1, name })).toBeVisible()
  await main(page).getByRole('tab', { name: 'Permissions' }).click()
  await expect(members).toContainText("Your changes work as an admin's do.")
  await expect(main(page).getByRole('radiogroup')).toHaveCount(0)
  await expect(main(page).getByRole('switch')).toHaveCount(0)
  await expect(write).toHaveAttribute('data-level', 'allow')
  await shot(page, 'S2-tool-member')
})

test('S3: Tools, Connect a tool: paste an address, pick who uses it, connect with the defaults, and a tool for only you is listed only to you', async ({ page, context }) => {
  await openAs(page, context, 'admin', '#/tools')
  await main(page).getByRole('button', { name: 'Add by address' }).click()
  await expect(page.getByRole('dialog', { name: 'Connect a tool by address' })).toBeVisible()

  // Step 1: the address, and who uses it (Whole team by default).
  await page.getByRole('textbox', { name: 'Address', exact: true }).fill(OPEN)
  const who = page.getByRole('group', { name: 'Who uses it' })
  await expect(who.getByRole('radio', { name: 'Whole team', exact: true })).toBeChecked()
  await who.getByRole('radio', { name: 'Just me', exact: true }).click()
  await expect(page.locator('[data-step="address"]')).toContainText('Only your tasks and routines can use it.')
  await shot(page, 'S3-address')
  await page.getByRole('dialog').getByRole('button', { name: 'Check the address', exact: true }).click()

  // Step 2: it answers with no sign-in. Named before it is saved, so the run never meets a name taken before.
  const signin = page.locator('[data-step="signin"]')
  await expect(signin).toContainText('answers with no sign-in')
  const name = `My notes ${uid()}`
  // A personal connection's slug is the name's letters (20 at most) and 4 random characters, so its row is found by that start.
  const row = `[data-mcp-row^="mcp:${slugOf(name).slice(0, 20)}"]`
  await signin.getByRole('button', { name: 'Edit name' }).click()
  await page.getByLabel('Name', { exact: true }).fill(name)
  await page.getByRole('button', { name: 'Continue to the tools' }).click()

  // Step 3: a first connect takes the defaults with no review: Connected says what each kind of tool is set to.
  const connected = page.locator('[data-step="connected"]')
  await expect(connected).toHaveAttribute('data-state', 'now')
  await expect(connected.locator('[data-row="read"]')).toContainText('2 tools read')
  await expect(connected).not.toContainText('for the whole team')
  await shot(page, 'S3-connected')

  // Step 4: connected, and its page says only you use it.
  await page.getByRole('dialog').getByRole('button', { name: 'Review each tool' }).click()
  await expect(main(page).getByRole('heading', { level: 1, name })).toBeVisible()
  await main(page).getByRole('tab', { name: 'Overview' }).click()
  await expect(main(page)).toContainText('Only you')
  await shot(page, 'S3-connected-page')

  // The Tools list marks it "Only you"; Dana's list doesn't have it at all.
  await main(page).getByRole('button', { name: 'Connectors', exact: true }).click()
  await expect(page.locator(row)).toHaveCount(1)
  const id = (await page.locator(row).getAttribute('data-mcp-row'))!
  expect(id).toMatch(new RegExp(`^mcp:${slugOf(name).slice(0, 20)}[a-z0-9]{4}$`))
  made.push(id)
  await expect(page.locator(`[data-mcp-row="${id}"] [data-only-you]`)).toHaveText('Only you')
  await shot(page, 'S3-tools-list-admin')
  await openAs(page, context, 'dana', '#/tools')
  await expect(main(page).getByRole('radio', { name: 'Connectors', exact: true, checked: true })).toBeVisible()
  await expect(page.locator(row)).toHaveCount(0)
})

test.describe('a routine the agent made', () => {
  test.afterAll(() => { retireRoutines() })

  test('S4: a routine the agent made is on on the Routines page, and the person turns it off in one click', async ({ page, context, request }) => {
    needsLocalD1()
    // Saved as routine_create saves it: an agent routine, on, the creator's own words.
    const danaId = await memberIdOf(request, dana)
    const id = routineId()
    const name = `Morning stock check ${uid()}`
    const now = Date.now()
    writeSql(
      `INSERT INTO routines (id, origin, kind, name, instruction, prompt_ref, days_mask, hour, minute, missed, catch_up_within_min, need, enabled, creator_id, instruction_by, checked_until_ms, created_at_ms, updated_at_ms, rev)
       VALUES (?, 'team', 'agent', ?, ?, NULL, 127, 7, 0, 'skip', 360, 0, 1, ?, ?, ?, ?, ?, 1)`,
      id, name, 'Every morning at 7, list the products under 10 in stock.', danaId, danaId, now, now, now,
    )
    trackRoutine(id)

    await openAs(page, context, 'dana', '#/routines')
    // The row says it's on; its switch is in the routine's sheet.
    await expect(main(page).getByRole('listitem').filter({ has: main(page).getByRole('button', { name, exact: true }) }).locator('[data-routine-status]')).toHaveText('On')
    await main(page).getByRole('button', { name, exact: true }).click()
    const sw = page.getByRole('dialog', { name }).getByRole('switch', { name: `${name} on or off` })
    await expect(sw).toBeVisible()
    await expect(sw).toBeChecked()
    await shot(page, 'S4-routine-on')

    await sw.click()
    await expect(sw).not.toBeChecked()
    await expect.poll(() => routineRow(id)?.enabled, { message: 'the routine is stored off' }).toBe(0)
    // It holds after a reload (the sheet's own link opens it again): the server's word, not the page's.
    await page.reload()
    await expect(page.getByRole('dialog', { name }).getByRole('switch', { name: `${name} on or off` })).not.toBeChecked()
    await shot(page, 'S4-routine-off')
  })
})
