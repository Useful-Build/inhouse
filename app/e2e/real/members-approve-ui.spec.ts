// Stage 2 S-40 on the test build: an Admin marks one tool connected by address "members can approve" (`t:mcp_member_approve`)
// on the tool's own page, and Dana, a Member, approves her own write to that tool from its exact card, while her write to
// another connected tool waits for an admin. Two connections on the modern MCP fixture's open address (`notes_write`), made and
// removed by the test. It would fail if:
//  - the Admin's switch doesn't save the mark, or it doesn't hold after a reload, or turning it off doesn't take it off;
//  - Dana's write to the marked tool isn't a card she can approve (Approve and No), or once approved it doesn't go out;
//  - Dana's write to the unmarked tool offers her anything but Withdraw, or the server lets her approve it;
//  - a mark removed while her card waits still lets her approve it, or leaves it with nobody to answer it (it must go to
//    the admins, and an admin's OK sends it);
//  - Dana (a Member) can change the mark, or her refused try changes it or leaves an audit line; the Admin's change isn't
//    in the audit log as theirs (read from the log itself);
//  - (desktop) any state fails axe (WCAG 2.1 A and AA) or scrolls sideways, in light or dark.
// No ceiling row or switch stands in for an OK (one-door slice 4); the mark is cleared after, and the test build runs one
// spec file at a time.
import AxeBuilder from '@axe-core/playwright'
import type { APIRequestContext, Page } from '@playwright/test'
import { expect, test } from '../support/test-build/index.js'
import { open, signInAs } from '../support/clients/real.js'
import { actor, call, me, putSetting } from '../api/kit.ts'
import { createChat } from '../api/chat-kit.ts'
import { hook } from '../api/fakes-kit.ts'
import { HOSTS } from '../../test/upstreams/mcp/wire.ts'
import { openRequest } from '../support/approvals.js'

const admin = actor('admin')
const dana = actor('memberA')
const OPEN = `https://${HOSTS.modern}/open/mcp`
const KEY = 't:mcp_member_approve'
const phone = (page: Page) => (page.viewportSize()?.width ?? 1440) < 600
const unique = (p: string) => `${p}${crypto.randomUUID().replaceAll('-', '').slice(0, 14)}`
/** Approvals is on the tool page's Permissions tab. */
const permissionsTab = (page: Page) => page.getByRole('main').getByRole('tab', { name: 'Permissions' }).click()

let danaId = ''
let danaChat = ''

const mark = async (request: APIRequestContext, value: string | null) => {
  const r = await putSetting(request, admin, 'brand', KEY, value)
  expect(r.status, r.text).toBe(200)
}
const markNow = async (request: APIRequestContext) => {
  const r = await call(request, admin, 'GET', '/api/settings/brand')
  expect(r.status, r.text).toBe(200)
  return (r.json.items as { key: string; value: unknown; updatedBy: string | null }[]).find(i => i.key === KEY) ?? null
}
interface AuditLine { id: number; actorId: string; what: string; detail: string }
/** The newest audit lines (`GET /api/audit`, newest first). */
const auditTop = async (request: APIRequestContext) => {
  const r = await call(request, admin, 'GET', '/api/audit?limit=50')
  expect(r.status, r.text).toBe(200)
  return r.json.items as AuditLine[]
}
const markLines = async (request: APIRequestContext, after: number) =>
  (await auditTop(request)).filter(l => l.id > after && l.what === 'changed a setting' && l.detail.startsWith('Members can use changes'))
/** A live connection on the open address with `notes_write` set to `mode` (Always allow, or Needs approval); its id. */
async function connect(request: APIRequestContext, slug: string, name: string, mode: 'write' | 'ask' = 'write'): Promise<string> {
  const id = `mcp:${slug}`
  const made = await call(request, admin, 'POST', '/api/tools/connections', { json: {
    slug, name, about: 'Team notes',
    binding: { transport: 'https', path: 'none', destinations: { mcp: OPEN, metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null }, settings: {} },
  } })
  expect(made.status, made.text).toBe(201)
  const snap = await call(request, admin, 'GET', `/api/tools/connections/${id}/tools`)
  expect(snap.status, snap.text).toBe(200)
  const write = (snap.json.tools as { name: string; defHash: string }[]).find(t => t.name === 'notes_write')!
  const confirmed = await call(request, admin, 'PUT', `/api/tools/connections/${id}/tools`, { json: {
    generation: snap.json.generation, ifRev: snap.json.rev, tools: [{ name: 'notes_write', defHash: write.defHash, mode }],
  } })
  expect(confirmed.status, confirmed.text).toBe(200)
  return id
}
const remove = async (request: APIRequestContext, id: string) => {
  expect([200, 404]).toContain((await call(request, admin, 'DELETE', `/api/tools/connections/${id}`)).status)
}
/** Dana's write to this connection, through the real egress and outbox; the stored action. */
async function danaWrites(request: APIRequestContext, slug: string, text: string) {
  const r = await hook(request, { op: 'action', as: { memberId: danaId, chatId: danaChat }, operation: 'mcp.tool.call', tool: `${slug}_notes_write`, args: { folder: 'ops', text } })
  expect(r.status, r.text).toBe(200)
  expect(r.json.result.outcome).toBe('waiting')
  return r.json.result.action as { id: string; rev: number; approver_kind: 'person' | 'admins'; guardrail: string }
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
    await page.screenshot({ path: test.info().outputPath(`${name}-${scheme}.png`), fullPage: true })
  }
  await page.emulateMedia({ colorScheme: 'light' })
}

test.beforeAll(async ({ request }) => {
  danaId = (await me(request, dana)).memberId
  danaChat = await createChat(request, dana)
})
test.afterAll(async ({ request }) => {
  await mark(request, null)
})

test("the Admin's switch on the tool's page saves the mark, holds after a reload, and takes it off again", async ({ page, context, request }) => {
  test.skip(phone(page), 'An admin setting: the desktop run changes it; the phone run reads it in the next test.')
  const slug = unique('mark')
  const id = await connect(request, slug, 'Notes desk')
  try {
    await mark(request, null)
    await signInAs(context, 'admin')
    await open(page, 'admin', `#/tools/${id}`)
    await permissionsTab(page)
    const row = page.locator('[data-members-approve]')
    const sw = row.getByRole('switch', { name: 'Members can use changes in Notes desk' })
    await expect(row).toHaveAttribute('data-members-approve', 'off')
    await expect(sw).not.toBeChecked()
    await checkBothThemes(page, 'members-approve-admin-off')
    // A Member can't set it (route 10 is an Admin's): refused, nothing changed, no audit line.
    const top = (await auditTop(request))[0]?.id ?? 0
    const tried = await putSetting(request, dana, 'brand', KEY, id)
    expect(tried.status, tried.text).toBe(403)
    expect((await markNow(request))?.value ?? null).toBeNull()
    expect(await markLines(request, top)).toEqual([])
    await sw.click()
    await expect(page.locator('[data-toast]').filter({ hasText: 'Members can use changes in Notes desk.' })).toBeVisible()
    await expect.poll(async () => (await markNow(request))?.value).toBe(id)
    // In the audit log as the Admin's own change, naming the tool.
    const adminId = (await me(request, admin)).memberId
    expect((await markLines(request, top)).map(l => ({ actorId: l.actorId, detail: l.detail }))).toEqual([{ actorId: adminId, detail: `Members can use changes: ${id}` }])
    await page.reload()
    await permissionsTab(page)
    await expect(row).toHaveAttribute('data-members-approve', 'on')
    await expect(sw).toBeChecked()
    await checkBothThemes(page, 'members-approve-admin-on')
    await sw.click()
    await expect.poll(async () => (await markNow(request))?.value ?? null).toBeNull()
    await page.reload()
    await permissionsTab(page)
    await expect(sw).not.toBeChecked()
  } finally {
    await mark(request, null)
    await remove(request, id)
  }
})

test("Dana approves her own write to the marked tool from its card, and can't approve one to another tool", async ({ page, context, request }) => {
  const marked = unique('mkd')
  const other = unique('oth')
  // The marked tool asks each time (an On write on a marked tool runs on its switch, decision 0033, and shows no card); the other stays On, so a Member's write to it still cards for the admins.
  const markedId = await connect(request, marked, 'Notes desk', 'ask')
  const otherId = await connect(request, other, 'Ops desk')
  try {
    await mark(request, markedId)
    const mine = await danaWrites(request, marked, `marked ${marked}`)
    expect(mine).toMatchObject({ approver_kind: 'person', guardrail: 'unreviewed' })
    const theirs = await danaWrites(request, other, `other ${other}`)
    expect(theirs).toMatchObject({ approver_kind: 'admins', guardrail: 'unreviewed' })

    await signInAs(context, 'dana')
    // The tool's page says it in plain words, with no switch.
    await open(page, 'dana', `#/tools/${markedId}`)
    await permissionsTab(page)
    await expect(page.locator('[data-members-approve]')).toContainText('Your changes in Notes desk work as an admin set each tool: Always allow runs them, Needs approval shows you the card first.')
    await expect(page.locator('[data-members-approve]').getByRole('switch')).toHaveCount(0)

    await open(page, 'dana', '#/approvals')
    const cardOf = (id: string) => page.locator(`[data-action-id="${id}"]`)
    await openRequest(page, cardOf(mine.id))
    await expect(cardOf(mine.id).locator('[data-card-meta]')).toContainText('Notes deskNeeds your approval')
    await expect(cardOf(mine.id).locator('[data-card-actions] button')).toHaveText(['Approve', 'Change something', 'No'])
    await openRequest(page, cardOf(theirs.id))
    await expect(cardOf(theirs.id).locator('[data-card-meta]')).toContainText('Ops deskWaiting for an admin')
    await expect(cardOf(theirs.id).locator('[data-card-actions] button')).toHaveText(['Withdraw'])
    // The server refuses her Approve on the other tool's card, whatever the page shows.
    expect((await call(request, dana, 'POST', `/api/actions/${theirs.id}/answer`, { json: { choice: 'approve', ifRev: theirs.rev } })).status).toBe(403)
    if (!phone(page)) await checkBothThemes(page, 'members-approve-dana-cards')

    if (phone(page)) {
      // The desktop run sends it; the phone checks the cards, and Dana takes hers back so nothing is left waiting.
      for (const a of [mine, theirs]) {
        const c = await call(request, dana, 'GET', `/api/actions/${a.id}`)
        if (a === mine) expect((await call(request, dana, 'POST', `/api/actions/${a.id}/answer`, { json: { choice: 'deny', ifRev: c.json.rev } })).status).toBe(200)
        else expect((await call(request, dana, 'POST', `/api/actions/${a.id}/withdraw`, { json: { ifRev: c.json.rev } })).status).toBe(200)
      }
      return
    }
    await openRequest(page, cardOf(mine.id))
    await cardOf(mine.id).getByRole('button', { name: 'Approve', exact: true }).click()
    await expect.poll(async () => (await call(request, dana, 'GET', `/api/actions/${mine.id}`)).json.state, { timeout: 45_000, intervals: [500] }).toBe('sent')

    // The mark removed while her next card waits: the card goes to the admins in the same write, so her
    // Approve is refused, her card reads "Waiting for an admin" with Withdraw, and an admin's OK sends it.
    const next = await danaWrites(request, marked, `next ${marked}`)
    expect(next.approver_kind).toBe('person')
    await mark(request, null)
    expect((await call(request, dana, 'POST', `/api/actions/${next.id}/answer`, { json: { choice: 'approve', ifRev: next.rev + 1 } })).status).toBe(403)
    const handed = await call(request, dana, 'GET', `/api/actions/${next.id}`)
    expect(handed.json).toMatchObject({ state: 'waiting', approverKind: 'admins', rev: next.rev + 1 })
    await page.reload()
    await expect(cardOf(next.id).locator('[data-card-meta]')).toContainText('Notes deskWaiting for an admin')
    await expect(cardOf(next.id).locator('[data-card-actions] button')).toHaveText(['Withdraw'])
    expect((await call(request, admin, 'POST', `/api/actions/${next.id}/answer`, { json: { choice: 'approve', ifRev: handed.json.rev } })).status).toBe(200)
    await expect.poll(async () => (await call(request, dana, 'GET', `/api/actions/${next.id}`)).json.state, { timeout: 45_000, intervals: [500] }).toBe('sent')
    const c = await call(request, dana, 'GET', `/api/actions/${theirs.id}`)
    expect((await call(request, dana, 'POST', `/api/actions/${theirs.id}/withdraw`, { json: { ifRev: c.json.rev } })).status).toBe(200)
  } finally {
    await mark(request, null)
    await remove(request, markedId)
    await remove(request, otherId)
  }
})
