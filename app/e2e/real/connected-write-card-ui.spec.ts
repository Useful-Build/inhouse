// S-39 on the test build: a big write on a tool connected by address (a 5,000-word draft with Persian and emoji joiners, and
// 150 tags: 152 values, about 28 KB), asked by Dana and answered by an admin from Approvals, on desktop and phone, in both
// themes. The connection is the modern MCP fixture's open address (`notes_write`, which takes any arguments), made and
// removed by the test. It would fail if:
//  - the card left out any value, or showed one other than what was asked (a value cut, a joiner escaped or stripped);
//  - the long draft wasn't folded behind "Show all", or was cut while folded (its text on the card must be the whole draft),
//    or "Show all" didn't show all of it in place;
//  - the card didn't say the text has joiner characters;
//  - (desktop) what reached the tool after the admin's Approve wasn't, byte for byte, what the card showed;
//  - any state failed axe (WCAG 2.1 A and AA) or scrolled sideways, in light or dark.
// No ceiling row or switch stands in for the admin's OK (one-door slice 4): the confirmed tool and the card decide.
import AxeBuilder from '@axe-core/playwright'
import type { APIRequestContext, Page } from '@playwright/test'
import { expect, test } from '../support/test-build/index.js'
import { open, signInAs } from '../support/clients/real.js'
import { actor, call, me } from '../api/kit.ts'
import { createChat } from '../api/chat-kit.ts'
import { hook } from '../api/fakes-kit.ts'
import { HOSTS } from '../../test/upstreams/mcp/wire.ts'
import { openRequest } from '../support/approvals.js'

const admin = actor('admin')
const dana = actor('memberA')
const OPEN = `https://${HOSTS.modern}/open/mcp`
const phone = (page: Page) => (page.viewportSize()?.width ?? 1440) < 600
const unique = () => `s39${crypto.randomUUID().replaceAll('-', '').slice(0, 18)}`

const ZWNJ = String.fromCodePoint(0x200c)
const ZWJ = String.fromCodePoint(0x200d)
/** The draft: plain words, a Persian word with a zero width non-joiner every 50 words and an emoji with a joiner every 77. */
const draft = (tag: string) => [tag, ...Array.from({ length: 5000 }, (_, k) => (k % 50 === 0 ? `می${ZWNJ}خواهم` : k % 77 === 0 ? `👩${ZWJ}💻` : 'word'))].join(' ')
const TAGS = Array.from({ length: 150 }, (_, k) => `tag-${k}`)

let danaId = ''
let danaChat = ''

/** A connection on the open address with `notes_write` confirmed as a write; its id. */
async function connect(request: APIRequestContext, slug: string): Promise<string> {
  const id = `mcp:${slug}`
  const made = await call(request, admin, 'POST', '/api/tools/connections', { json: {
    slug, name: 'Notes desk', about: 'Team notes',
    binding: { transport: 'https', path: 'none', destinations: { mcp: OPEN, metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null }, settings: {} },
  } })
  expect(made.status, made.text).toBe(201)
  const snap = await call(request, admin, 'GET', `/api/tools/connections/${id}/tools`)
  expect(snap.status, snap.text).toBe(200)
  const write = (snap.json.tools as { name: string; defHash: string }[]).find(t => t.name === 'notes_write')!
  const confirmed = await call(request, admin, 'PUT', `/api/tools/connections/${id}/tools`, { json: {
    generation: snap.json.generation, ifRev: snap.json.rev, tools: [{ name: 'notes_write', defHash: write.defHash, mode: 'write' }],
  } })
  expect(confirmed.status, confirmed.text).toBe(200)
  return id
}
/** What the fixture received for this test's draft. */
const writesOf = async (request: APIRequestContext, text: string) => {
  const r = await hook(request, { op: 'state' })
  expect(r.status, r.text).toBe(200)
  return ((r.json.fixtures as { modern: { writes: { tool: string; args: Record<string, unknown> }[] } }).modern.writes).filter(x => x.args.text === text)
}

async function checkBothThemes(page: Page, name: string) {
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme })
    if (scheme === 'dark') await expect(page.locator('html')).toHaveClass(/\bdark\b/)
    else await expect(page.locator('html')).not.toHaveClass(/\bdark\b/)
    await page.waitForFunction(() => document.getAnimations().every(a => a.playState !== 'running' || !(a.timeline instanceof DocumentTimeline) || a.effect?.getTiming().iterations === Infinity))
    const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
    expect(violations.map(v => `${v.id}: ${v.nodes.map(n => n.target.join(' ')).join(', ')}`), `${name} ${scheme}`).toEqual([])
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), `${name} ${scheme} scrolls sideways`).toBe(true)
    await page.screenshot({ path: test.info().outputPath(`${name}-${scheme}.png`) })
  }
  await page.emulateMedia({ colorScheme: 'light' })
}

test.beforeAll(async ({ request }) => {
  danaId = (await me(request, dana)).memberId
  danaChat = await createChat(request, dana)
})

test('a big connected write: the admin\'s card shows every value, folds the draft behind Show all, notes the joiners, and sends exactly that', async ({ page, context, request }) => {
  const slug = unique()
  const id = await connect(request, slug)
  const text = draft(slug)
  const args = { folder: 'ops', text, tags: TAGS }
  try {
    const r = await hook(request, { op: 'action', as: { memberId: danaId, chatId: danaChat }, operation: 'mcp.tool.call', tool: `${slug}_notes_write`, args })
    expect(r.status, r.text).toBe(200)
    expect(r.json.result).toMatchObject({ outcome: 'waiting', action: { guardrail: 'unreviewed', approver_kind: 'admins' } })
    const actionId = r.json.result.action.id as string
    const title = 'Notes write in Notes desk'

    await signInAs(context, 'admin')
    await open(page, 'admin', '#/approvals')
    const card = page.locator(`[data-action-id="${actionId}"]`)
    await openRequest(page, card)
    await expect(card.getByRole('heading', { name: title })).toBeVisible()
    // The card shows 8 rows and "Show 144 more", which opens the side panel with every value, in order, by name, whole: the
    // folder, the draft (joiners and all) and each of the 150 tags. The panel lists the first 40, and "Show all 152 details"
    // shows the rest in place. Approve and No are in the panel too.
    const all = [['Folder', 'ops'], ['Text', text], ...TAGS.map((t, k) => [`tags[${k}]`, t])]
    await expect(card.locator('[data-arg]')).toHaveCount(8)
    await card.getByRole('button', { name: /^Show 144 more/ }).click()
    const panel = page.locator('[data-card-sheet]')
    const rows = panel.locator('[data-arg]')
    const read = () => rows.evaluateAll(els => els.map(e => [e.querySelector('[data-arg-label]')?.textContent, e.querySelector('[data-arg-value]')?.textContent]))
    await expect(rows).toHaveCount(40)
    expect(await read()).toEqual(all.slice(0, 40))
    await panel.getByRole('button', { name: `Show all ${all.length} details` }).click()
    await expect(rows).toHaveCount(all.length)
    expect(await read()).toEqual(all)
    await expect(panel.locator('[data-sheet-actions] button')).toHaveText(['Approve', 'Change something', 'No'])
    await expect(card.locator('[data-card-joiners]')).toHaveText('Some of this text has joiner characters, as Persian, Arabic, Hindi and emoji use. They go out exactly as shown.')
    // The draft is folded: clamped on screen, its whole text in the panel, and "Show all" under it.
    const value = panel.locator('[data-arg-value]').nth(1)
    await expect(value).toHaveAttribute('data-arg-folded', '')
    expect(await value.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true)
    await checkBothThemes(page, `connected-write-folded-${phone(page) ? 'phone' : 'desktop'}`)
    await panel.getByRole('button', { name: 'Show all of Text' }).click()
    await expect(value).not.toHaveAttribute('data-arg-folded')
    // The same button stays, as Show less, and keeps the focus.
    const less = panel.getByRole('button', { name: 'Show less of Text' })
    await expect(less).toHaveAttribute('aria-expanded', 'true')
    await expect(less).toBeFocused()
    expect(await value.evaluate(el => el.scrollHeight <= el.clientHeight + 1)).toBe(true)
    await expect(value).toHaveText(text)
    await checkBothThemes(page, `connected-write-open-${phone(page) ? 'phone' : 'desktop'}`)

    if (phone(page)) {
      // The phone checks the card; the desktop run sends it. The asker takes hers back so nothing is left waiting.
      const c = await call(request, dana, 'GET', `/api/actions/${actionId}`)
      expect((await call(request, dana, 'POST', `/api/actions/${actionId}/withdraw`, { json: { ifRev: c.json.rev } })).status).toBe(200)
      return
    }
    // The panel is still open over the card: Approve there, as the person would.
    await panel.locator('[data-sheet-actions]').getByRole('button', { name: 'Approve', exact: true }).click()
    await expect.poll(async () => (await call(request, admin, 'GET', `/api/actions/${actionId}`)).json.state, { timeout: 45_000, intervals: [500] }).toBe('sent')
    // What reached the tool is what the card showed, byte for byte.
    const sent = await writesOf(request, text)
    expect(sent).toHaveLength(1)
    expect(JSON.stringify(sent[0]!.args)).toBe(JSON.stringify(args))
  } finally {
    expect([200, 404]).toContain((await call(request, admin, 'DELETE', `/api/tools/connections/${id}`)).status)
  }
})
