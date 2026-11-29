// Stage 1 M4-L (N49) on the test build: trusting and untrusting a connection through the real Worker, its access
// matrix and the test hub's SignIn objects. Each test prepares and removes its own `mcp:<unique>` connection.
// Ways it can fail:
//  - a flip doesn't bump `rev` (`policyRev`), doesn't persist in `GET /api/tools/connections/:id` or `/api/tools`, or
//    leaves no `connection.trusted` audit line;
//  - a Member or an Admin can flip trust (403 expected, nothing changed);
//  - a stale `ifRev` succeeds or omits `{ current }`;
//  - a mutated D1 row (`tool_connections.trusted`) overrides the hub's authority.
import type { APIRequestContext } from '@playwright/test'
import { expect, test } from '@playwright/test'
import { HOSTS } from '../../test/upstreams/mcp/wire.ts'
import { auditAfter, auditMax, writeSql } from './db.ts'
import { actor, call, expectConflict, expectError, me } from './kit.ts'

// Read once, by truthiness as the inline checks had it (the sandbox workflow greps specs for the negated form).
const remote = Boolean(process.env.E2E_TEST_BUILD_REMOTE)

const inhouse = actor('inhouse')
const admin = actor('admin')
const member = actor('memberA')

const unique = () => `e2et${crypto.randomUUID().replaceAll('-', '').slice(0, 19)}`
const open = `https://${HOSTS.modern}/open/mcp`

async function prepare(request: APIRequestContext, slug: string) {
  const r = await call(request, inhouse, 'POST', '/api/tools/connections', {
    json: {
      slug, name: 'Trust desk', about: 'Audit trust flips', adminMaySignIn: false,
      binding: { transport: 'https', path: 'none', destinations: { mcp: open, metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null }, settings: {} },
    },
  })
  expect(r.status, r.text).toBe(201)
  return r.json as Record<string, any>
}

async function remove(request: APIRequestContext, id: string) {
  const r = await call(request, inhouse, 'DELETE', `/api/tools/connections/${id}`)
  expect([200, 404], r.text).toContain(r.status)
}

test('Inhouse flips trusted true/false (bumps rev, updates reads, writes audit line); stale ifRev answers 409', async ({ request }) => {
  const slug = unique()
  const id = `mcp:${slug}`
  const inhouseId = (await me(request, inhouse)).memberId as string
  const made = await prepare(request, slug)
  try {
    expect(made).toMatchObject({ id, trusted: false, rev: 1 })
    const mark = remote ? 0 : auditMax()

    const on = await call(request, inhouse, 'PUT', `/api/tools/connections/${id}/trusted`, { json: { trusted: true, ifRev: 1 } })
    expect(on.status, on.text).toBe(200)
    expect(on.json).toEqual({ trusted: true, rev: 2 })

    const read = await call(request, admin, 'GET', `/api/tools/connections/${id}`)
    expect(read.status, read.text).toBe(200)
    expect(read.json).toMatchObject({ id, trusted: true, rev: 2 })

    const page = await call(request, member, 'GET', '/api/tools')
    expect(page.status, page.text).toBe(200)
    expect(page.json.details[id]?.connection).toMatchObject({ id, trusted: true })

    // Stale ifRev is refused 409 with `current`.
    const current = expectConflict(await call(request, inhouse, 'PUT', `/api/tools/connections/${id}/trusted`, { json: { trusted: false, ifRev: 1 } }))
    expect(current).toMatchObject({ id, trusted: true, rev: 2 })

    const off = await call(request, inhouse, 'PUT', `/api/tools/connections/${id}/trusted`, { json: { trusted: false, ifRev: 2 } })
    expect(off.status, off.text).toBe(200)
    expect(off.json).toEqual({ trusted: false, rev: 3 })

    if (!remote) {
      const lines = auditAfter(mark).filter(l => l.target_id === id).map(l => ({ action: l.action, actor: l.actor_id, args: JSON.parse(l.args_json) }))
      expect(lines).toEqual([
        { action: 'connection.trusted', actor: inhouseId, args: { accountId: id, trusted: true, policyRev: 2 } },
        { action: 'connection.trusted', actor: inhouseId, args: { accountId: id, trusted: false, policyRev: 3 } },
      ])
    }
  } finally {
    await remove(request, id)
  }
})

test('Member and Admin cannot flip trust (403, zero side effects)', async ({ request }) => {
  const slug = unique()
  const id = `mcp:${slug}`
  const made = await prepare(request, slug)
  try {
    const mark = remote ? 0 : auditMax()
    for (const [who, reason] of [[member, undefined], [admin, 'admin_read_only']] as const) {
      expectError(await call(request, who, 'PUT', `/api/tools/connections/${id}/trusted`, { json: { trusted: true, ifRev: made.rev } }), 403, 'forbidden', reason)
    }
    const read = await call(request, inhouse, 'GET', `/api/tools/connections/${id}`)
    expect(read.status, read.text).toBe(200)
    expect(read.json).toMatchObject({ id, trusted: false, rev: made.rev })
    if (!remote) {
      expect(auditAfter(mark).filter(l => l.target_id === id)).toEqual([])
    }
  } finally {
    await remove(request, id)
  }
})

test('the hub is the authority on trust even if the D1 copy is tampered with (local D1)', async ({ request }) => {
  const slug = unique()
  const id = `mcp:${slug}`
  await prepare(request, slug)
  try {
    // Flip D1 copy behind the hub's back to trusted=1 (skipped automatically on remote test build via writeSql).
    writeSql('UPDATE tool_connections SET trusted = 1, policy_rev = 1 WHERE account_id = ?', id)
    // Hub still says trusted: false, rev: 1; /api/tools syncs D1 back to false and reads from the hub.
    const page = await call(request, member, 'GET', '/api/tools')
    expect(page.status, page.text).toBe(200)
    expect(page.json.details[id]?.connection).toMatchObject({ id, trusted: false })
  } finally {
    await remove(request, id)
  }
})
