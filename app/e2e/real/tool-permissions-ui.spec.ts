// The Permissions tab of a tool connected by address, on the test build (CI's `test-build`): through the real Worker, its
// access matrix, the test hub's SignIn objects and the modern MCP fixture's open address (no sign-in). The test connects
// its own `mcp:<unique>` tool through the API with the hub's defaults and removes it after. It would fail if:
//  - the tab doesn't group the tools as read-only and write/delete, or a row doesn't show the level the hub holds;
//  - an Admin's pick on one row isn't saved (read back from route 168), or the group's header doesn't turn Mixed;
//  - a group's pick doesn't set every tool in it, or Always allow on a write goes without the question first;
//  - a Member gets a level's menu, or can't read the levels, or the server lets a Member change one (route 169 is 403);
//  - the tab fails axe (WCAG 2.1 A and AA) or scrolls sideways, in light or dark.
import AxeBuilder from '@axe-core/playwright'
import type { APIRequestContext, Page } from '@playwright/test'
import { HOSTS } from '../../test/upstreams/mcp/wire.ts'
import { actor, call } from '../api/kit.ts'
import { open, signInAs } from '../support/clients/real.js'
import type { Who } from '../support/clients/real.js'
import { expect, test } from '../support/test-build/index.js'

const admin = actor('admin')
const dana = actor('memberA')
const OPEN = `https://${HOSTS.modern}/open/mcp`
const NO_ADDRESSES = { metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null }
const main = (page: Page) => page.getByRole('main')
const phone = (page: Page) => (page.viewportSize()?.width ?? 1440) < 600

type Tool = { name: string; defHash: string; mode: string; hidden: string | null; class: string }
const toolsOf = async (request: APIRequestContext, id: string): Promise<{ generation: number; rev: number; tools: Tool[] }> => {
  const r = await call(request, admin, 'GET', `/api/tools/connections/${id}/tools`)
  expect(r.status, r.text).toBe(200)
  return r.json as { generation: number; rev: number; tools: Tool[] }
}
const modes = async (request: APIRequestContext, id: string) => Object.fromEntries((await toolsOf(request, id)).tools.map(t => [t.name, t.mode]))

/** A live connection on the open address, its tools at the hub's defaults (the connect dialog's Confirm); its id. */
async function connect(request: APIRequestContext): Promise<string> {
  const slug = `perm${crypto.randomUUID().replaceAll('-', '').slice(0, 14)}`
  const id = `mcp:${slug}`
  const made = await call(request, admin, 'POST', '/api/tools/connections', { json: {
    slug, name: 'Notes desk', about: 'Team notes', binding: { transport: 'https', path: 'none', destinations: { mcp: OPEN, ...NO_ADDRESSES }, settings: {} },
  } })
  expect(made.status, made.text).toBe(201)
  const s = await toolsOf(request, id)
  const defaults = s.tools.filter(t => t.hidden === null).map(t => ({ name: t.name, defHash: t.defHash }))
  const applied = await call(request, admin, 'PUT', `/api/tools/connections/${id}/tools`, { json: { generation: s.generation, ifRev: s.rev, defaults } })
  expect(applied.status, applied.text).toBe(200)
  return id
}

async function signedIn(page: Page, context: Parameters<typeof signInAs>[0], who: Who, hash: string) {
  // A real load as the new person: a hash-only change would keep the app of the one before.
  await page.goto('about:blank')
  await signInAs(context, who)
  await open(page, who, hash)
  await main(page).getByRole('tab', { name: 'Permissions' }).click()
}

/** axe in light and dark, no sideways scroll, and a named screenshot of each for the run's artifacts. */
async function checkBothThemes(page: Page, name: string) {
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme })
    if (scheme === 'dark') await expect(page.locator('html')).toHaveClass(/\bdark\b/)
    else await expect(page.locator('html')).not.toHaveClass(/\bdark\b/)
    await page.waitForFunction(() => document.getAnimations().every(a => a.playState !== 'running' || !(a.timeline instanceof DocumentTimeline) || a.effect?.getTiming().iterations === Infinity))
    const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
    expect(violations.map(v => `${v.id}: ${v.nodes.map(n => n.target.join(' ')).join(', ')}`), `${name} ${scheme}`).toEqual([])
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), `${name} ${scheme} scrolls sideways`).toBe(true)
    await page.screenshot({ path: test.info().outputPath(`${name}-${scheme}.png`), fullPage: true })
  }
  await page.emulateMedia({ colorScheme: 'light' })
}

test('an Admin sets one tool and a whole group from the Permissions tab; a Member reads the levels and can change none', async ({ page, context, request }) => {
  test.skip(phone(page), 'Desktop is the product (decision 0031).')
  const id = await connect(request)
  try {
    await signedIn(page, context, 'admin', `#/tools/${id}`)
    const reads = page.locator('[data-permission-group="read"]')
    const writes = page.locator('[data-permission-group="write"]')
    await expect(reads.getByRole('heading', { level: 2 })).toContainText('Read-only tools')
    await expect(writes.getByRole('heading', { level: 2 })).toContainText('Write/delete tools')
    await expect(reads.locator('[data-permission="notes_read"]')).toHaveAttribute('data-level', 'allow')
    await expect(writes.locator('[data-permission="notes_write"]')).toBeVisible()
    await expect(reads).toHaveAttribute('data-level', 'allow')
    await checkBothThemes(page, 'tool-permissions-admin')

    // One tool: notes_read to Needs approval. Saved as Ask each time, and the group turns Mixed.
    await reads.getByRole('button', { name: 'Permission for Notes read: Always allow' }).click()
    await expect(page.getByRole('menuitemradio')).toHaveCount(3)
    await expect(page.getByRole('menuitemradio', { name: /^Needs approval/ })).toContainText('Your Inhouse agent asks before each use')
    await checkBothThemes(page, 'tool-permissions-menu')
    await page.getByRole('menuitemradio', { name: /^Needs approval/ }).click()
    await expect(page.locator('[data-toast]').filter({ hasText: 'Notes read needs approval.' })).toBeVisible()
    await expect(reads.locator('[data-permission="notes_read"]')).toHaveAttribute('data-level', 'approve')
    await expect(reads).toHaveAttribute('data-level', 'mixed')
    await expect(reads.getByRole('button', { name: 'Permission for every read-only tool: Mixed' })).toBeVisible()
    expect((await modes(request, id)).notes_read).toBe('ask')
    await expect(page.getByRole('menu')).toHaveCount(0)

    // The read-only group, back to Always allow in one go: reads run as reads, so nothing to confirm.
    await reads.getByRole('button', { name: 'Permission for every read-only tool: Mixed' }).click()
    await page.getByRole('menuitemradio', { name: /^Always allow/ }).click()
    await expect(reads).toHaveAttribute('data-level', 'allow')
    // The group's menu has closed (its exit animation done) before the next one opens, so only one menu's items show.
    await expect(page.getByRole('menu')).toHaveCount(0)
    const readNames = await reads.locator('[data-permission]').evaluateAll(els => els.map(e => e.getAttribute('data-permission')!))
    // The page shows a group's new level as soon as it's picked, before its save lands: the server is polled until it
    // says the same, never read once.
    await expect.poll(async () => { const m = await modes(request, id); return readNames.filter(n => m[n] !== 'read') }).toEqual([])

    // The write/delete group to Always allow: it asks first, then every write in it runs without a card.
    const writeGroup = writes.getByRole('button', { name: /^Permission for every write\/delete tool: / })
    await writeGroup.click()
    await page.getByRole('menuitemradio', { name: /^Always allow/ }).click()
    const confirm = page.getByRole('dialog', { name: /^Always allow / })
    await expect(confirm).toContainText('Each use goes out at once')
    await confirm.getByRole('button', { name: 'Always allow', exact: true }).click()
    await expect(writes).toHaveAttribute('data-level', 'allow')
    await expect.poll(async () => (await modes(request, id)).notes_write).toBe('write')

    // A Member reads the same levels, with no menu; the server refuses a Member's change.
    await signedIn(page, context, 'dana', `#/tools/${id}`)
    await expect(page.getByText(/^An admin chooses when your Inhouse agent can use each tool in/)).toBeVisible()
    await expect(reads.locator('[data-permission="notes_read"]')).toHaveAttribute('data-level', 'allow')
    await expect(writes.locator('[data-permission="notes_write"]')).toContainText('Always allow')
    await expect(main(page).locator('[aria-haspopup="menu"]')).toHaveCount(0)
    await checkBothThemes(page, 'tool-permissions-member')
    const s = await toolsOf(request, id)
    const w = s.tools.find(t => t.name === 'notes_write')!
    const refused = await call(request, dana, 'PUT', `/api/tools/connections/${id}/tools`, { json: { generation: s.generation, ifRev: s.rev, tools: [{ name: w.name, defHash: w.defHash, mode: 'off' }] } })
    expect(refused.status, refused.text).toBe(403)
    expect((await modes(request, id)).notes_write).toBe('write')
  } finally {
    const r = await call(request, admin, 'DELETE', `/api/tools/connections/${id}`)
    expect([200, 404], r.text).toContain(r.status)
  }
})
