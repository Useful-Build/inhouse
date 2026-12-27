// The composer's "Tools read in this chat" on the test build: a tool connected by address is listed beside the built-in
// tools while it is live and not paused, with the Tools page's mark (its initials), and a send names the connections
// switched off in the menu. Each test prepares its own `mcp:<unique>` key connection through the API (as an Admin) and removes it;
// its live state is set at the browser on route C's real answer, as tool-page-ui.spec.ts does (a key connection can't go
// live on the test build without a server of its own). The send is answered at the browser too: the build has no
// container turns. It would fail if:
//  - the menu lists only the built-in tools (a connection by address is missing);
//  - a paused connection is listed;
//  - a connection draws an image by its key (a broken one: it has no logo file by its key);
//  - a send made with a connection switched off doesn't name it in `connectionsOff`, or names a built-in tool there.
import type { APIRequestContext, Page } from '@playwright/test'
import { HOSTS } from '../../test/upstreams/mcp/wire.ts'
import { actor, call } from '../api/kit.ts'
import { createChat } from '../api/chat-kit.ts'
import { open, signInAs } from '../support/clients/real.js'
import { expect, test } from '../support/test-build/index.js'

const phone = (page: Page) => (page.viewportSize()?.width ?? 1440) < 600
const HELPDESK = `https://${HOSTS.helpdesk}/mcp`
const NO_ADDRESSES = { metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null }
const admin = actor('admin')
const made: string[] = []

test.beforeEach(({ page }) => {
  test.skip(phone(page), 'a phone keeps the tools in "+"; the menu\'s rows are the same component')
})
test.afterEach(async ({ request, context }) => {
  for (const p of context.pages()) await p.unrouteAll({ behavior: 'ignoreErrors' })
  for (const id of made.splice(0)) {
    const r = await call(request, admin, 'DELETE', `/api/tools/connections/${id}`)
    expect([200, 404], r.text).toContain(r.status)
  }
})

/** An Admin prepares a key connection (everyone's): its id and name. */
async function prepare(request: APIRequestContext): Promise<{ id: string; name: string }> {
  const name = `Desk Ops ${crypto.randomUUID().replaceAll('-', '').slice(0, 10)}`
  const slug = name.toLowerCase().replaceAll(/[^a-z0-9]/g, '')
  const r = await call(request, admin, 'POST', '/api/tools/connections', { json: {
    slug, name, about: 'Tickets and customers',
    binding: { transport: 'https', path: 'key', destinations: { mcp: HELPDESK, ...NO_ADDRESSES }, key: { header: 'X-Api-Key', prefix: '' }, settings: {} },
  } })
  expect(r.status, r.text).toBe(201)
  made.push(`mcp:${slug}`)
  return { id: `mcp:${slug}`, name }
}

/** Route C's real answer with these connections live, and `paused` (one of them) paused, set at the browser. */
async function asRead(page: Page, ids: string[], paused?: string) {
  await page.route('**/api/tools', async route => {
    if (route.request().method() !== 'GET') { await route.fallback(); return }
    const answer = await route.fetch()
    const body = await answer.json() as { details: Record<string, { paused?: boolean; connection?: Record<string, unknown> }> }
    for (const id of ids) {
      const d = body.details[id]!
      body.details[id] = { ...d, paused: id === paused, connection: { ...d.connection, state: 'live' } }
    }
    await route.fulfill({ response: answer, json: body })
  })
}

const chip = (page: Page) => page.locator('[data-composer]').getByRole('button', { name: /Tools read in this task/ })

test('a live connection is in the menu with its initials and no image; switched off, the send names it and no built-in tool', async ({ page, context, request }) => {
  const { id, name } = await prepare(request)
  await asRead(page, [id])
  const chatId = await createChat(request, actor('memberA'), undefined, 'Composer tools')
  const sent: unknown[] = []
  await page.route(`**/api/chats/${chatId}/turns`, route => {
    if (route.request().method() !== 'POST') return route.fallback()
    sent.push(route.request().postDataJSON())
    return route.fulfill({ status: 503, json: { error: 'unavailable' } })
  })
  await signInAs(context, 'dana')
  await open(page, 'dana', `#/chats/${chatId}`)
  await chip(page).click()
  const row = page.getByRole('menuitemcheckbox', { name })
  await expect(row).toBeChecked()
  await expect(row.locator('img')).toHaveCount(0)
  await expect(row.getByText('DO', { exact: true })).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('composer-tools-connection.png') })
  await row.click()
  await expect(row).not.toBeChecked()
  await page.keyboard.press('Escape')

  const composer = page.locator('[data-composer]')
  await composer.getByRole('textbox').fill('Any open tickets?')
  await composer.locator('[data-composer-send]').click()
  await expect.poll(() => sent.length).toBe(1)
  expect((sent[0] as { connectionsOff?: string[] }).connectionsOff).toEqual([id])
})

test('on Today too; a paused connection is not listed', async ({ page, context, request }) => {
  const { id, name } = await prepare(request)
  // A second connection stays live: with no tool to read, the composer has no tools stack to open.
  const other = await prepare(request)
  await asRead(page, [id, other.id])
  await signInAs(context, 'dana')
  await open(page, 'dana', '#/today')
  // Today's composer shows its tools stack once it opens (the field has focus).
  await page.locator('[data-composer]').getByRole('textbox').focus()
  await chip(page).click()
  await expect(page.getByRole('menuitemcheckbox', { name })).toBeChecked()
  await page.keyboard.press('Escape')

  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await asRead(page, [id, other.id], id)
  await page.reload()
  await page.locator('[data-composer]').getByRole('textbox').focus()
  await chip(page).click()
  await expect(page.getByRole('menuitemcheckbox', { name: other.name })).toBeChecked()
  await expect(page.getByRole('menuitemcheckbox', { name })).toHaveCount(0)
})
