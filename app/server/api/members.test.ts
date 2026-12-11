// Routes 3 to 6 against the real migrations. Ways they can fail, written down first:
//  1. a body or query that breaks its schema reaches the data layer (no ifRev, a bad role, an extra field, a bad cursor);
//  2. two writes with the same ifRev both apply; a conflict comes back without the current record;
//  3. the log gains a line for a refused or conflicting write, or none for one that applied; the actor isn't a member id;
//  4. paging skips or repeats a member, or leaves out a removed one (history names them), or shows it as open;
//  5. a second invite for an open email goes through;
//  6. a write whose caller was demoted or removed after the route let it through lands, or answers anything but 403.
import { fc, test } from '@fast-check/vitest'
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MemberRecordSchema } from '../../shared/contract/members.ts'
import { pageOf } from '../../shared/contract/paging.ts'
import { openStores } from '../db/stores.ts'
import { ctx, lastLineId, linesSince, person, personPrincipal, reset } from '../db/test-support.ts'
import { changeMemberRole, inviteMember, listMembers, removeMember } from './members.ts'
import { recordingAgent } from '../testing/brand-agent/recording-agent.ts'

const db = env.DB
const stores = openStores(env)
let u = 0
const uniq = () => `${++u}-${Math.random().toString(36).slice(2, 7)}`
let admin: string

beforeEach(async () => {
  await reset(db)
  admin = await person(stores, { email: `adm-${uniq()}@example.test`, subject: `sadm-${uniq()}`, role: 'admin' })
})

const as = () => personPrincipal(admin, 'admin')
const json = async (r: Promise<Response>) => {
  const res = await r
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}
const invite = (body: unknown) => json(inviteMember(ctx(stores, as(), { method: 'POST', path: '/api/members/invites', body }).c))
const role = (id: string, body: unknown) => json(changeMemberRole(ctx(stores, as(), { method: 'PUT', path: `/api/members/${id}/role`, params: { id }, body }).c))
// The handler tells the BrandAgent after its batch, so it gets an env (a recording stand-in here), and a hub that holds
// no connections (a removed member's own are registry.test.ts's).
const noConnections = { listConnections: async () => ({ ok: true, value: [] }) }
const envOf = (agent: ReturnType<typeof recordingAgent>) => ({ ...agent.env, HUB_CONNECT: noConnections }) as unknown as Parameters<typeof removeMember>[0]['env']
const remove = (id: string, query: string, agent = recordingAgent()) =>
  json(removeMember({ ...ctx(stores, as(), { method: 'DELETE', path: `/api/members/${id}${query}`, params: { id } }).c, env: envOf(agent) }))
const rev = async (id: string) => (await stores.members.get(id))!.rev

describe('input (failure 1)', () => {
  it('refuses bodies and queries that break their schema with 400 invalid', async () => {
    const bad = { status: 400, body: { error: { code: 'invalid' } } }
    expect(await invite({ name: 'No Email', role: 'member' })).toEqual(bad)
    expect(await invite({ name: 'X', email: 'x@example.test', role: 'owner' })).toEqual(bad)
    expect(await invite({ name: 'X', email: 'x@example.test', role: 'member', extra: true })).toEqual(bad)
    expect(await role(admin, { role: 'member' })).toEqual(bad)
    expect(await remove(admin, '')).toEqual(bad)
    expect(await remove(admin, '?ifRev=abc')).toEqual(bad)
    expect(await remove(admin, '?ifRev=')).toEqual(bad)
    expect(await remove(admin, '?ifRev=1&ifRev=2')).toEqual(bad)
    expect(await json(listMembers(ctx(stores, as(), { path: '/api/members?cursor=***' }).c))).toEqual(bad)
    expect(await json(listMembers(ctx(stores, as(), { path: '/api/members?limit=101' }).c))).toEqual(bad)
    expect(await json(listMembers(ctx(stores, as(), { path: '/api/members?other=1' }).c))).toEqual(bad)
  })
  it('a missing title is null; an unknown member is 404', async () => {
    const r = await invite({ name: 'Tia Example', email: `T${uniq()}@Example.test`, role: 'member' })
    expect(r.status).toBe(201)
    expect(MemberRecordSchema.parse(r.body)).toMatchObject({ title: null, status: 'invited', rev: 1 })
    expect((r.body.email as string)).toBe((r.body.email as string).toLowerCase())
    expect((await role('m_nobody', { role: 'admin', ifRev: 1 })).status).toBe(404)
    expect((await remove('not-an-id', '?ifRev=1')).status).toBe(404)
  })
})

describe('invites (failure 5)', () => {
  it('an open email is 409 already_member, also for an invite racing it', async () => {
    const email = `dup-${uniq()}@example.test`
    const results = await Promise.all([1, 2, 3].map(() => invite({ name: 'Dup Example', email, role: 'member' })))
    expect(results.filter(r => r.status === 201)).toHaveLength(1)
    expect(results.filter(r => r.status === 409).map(r => r.body)).toEqual([
      { error: { code: 'conflict', reason: 'already_member' } }, { error: { code: 'conflict', reason: 'already_member' } },
    ])
  })
})

describe('a caller no longer an Admin (failure 6)', () => {
  it('invite, role change and removal answer 403 forbidden, write no line and never tell the BrandAgent', async () => {
    const stale = await person(stores, { email: `st-${uniq()}@example.test`, subject: `sst-${uniq()}`, role: 'admin' })
    const id = await person(stores, { email: `t-${uniq()}@example.test`, subject: `st-${uniq()}`, role: 'member' })
    expect((await role(stale, { role: 'member', ifRev: await rev(stale) })).status).toBe(200)
    // Its principal still says Admin: the route let it through before the demotion committed.
    const p = personPrincipal(stale, 'admin')
    const agent = recordingAgent()
    const mark = await lastLineId(db)
    const forbidden = { status: 403, body: { error: { code: 'forbidden' } } }
    expect(await json(inviteMember(ctx(stores, p, { method: 'POST', path: '/api/members/invites', body: { name: 'New Example', email: `n-${uniq()}@example.test`, role: 'admin' } }).c))).toEqual(forbidden)
    expect(await json(changeMemberRole(ctx(stores, p, { method: 'PUT', path: `/api/members/${id}/role`, params: { id }, body: { role: 'admin', ifRev: await rev(id) } }).c))).toEqual(forbidden)
    expect(await json(removeMember({ ...ctx(stores, p, { method: 'DELETE', path: `/api/members/${id}?ifRev=${await rev(id)}`, params: { id } }).c, env: envOf(agent) }))).toEqual(forbidden)
    expect(await linesSince(db, mark)).toEqual([])
    expect(agent.calls).toEqual([])
    expect(await stores.members.get(id)).toMatchObject({ role: 'member', status: 'active' })
  })
})

describe('ifRev (failure 2)', () => {
  it('two role changes with the same ifRev: one applies, the other gets the current record', async () => {
    const id = await person(stores, { email: `r-${uniq()}@example.test`, subject: `sr-${uniq()}`, role: 'member' })
    const ifRev = await rev(id)
    const first = await role(id, { role: 'admin', ifRev })
    expect(first).toMatchObject({ status: 200, body: { role: 'admin', rev: ifRev + 1 } })
    expect(await role(id, { role: 'member', ifRev })).toEqual({ status: 409, body: { error: { code: 'conflict', current: first.body } } })
    expect(await remove(id, `?ifRev=${ifRev}`)).toEqual({ status: 409, body: { error: { code: 'conflict', current: first.body } } })
  })
  it('the last Admin is 409 last_admin', async () => {
    expect(await role(admin, { role: 'member', ifRev: await rev(admin) })).toEqual({ status: 409, body: { error: { code: 'conflict', reason: 'last_admin' } } })
    expect(await remove(admin, `?ifRev=${await rev(admin)}`)).toEqual({ status: 409, body: { error: { code: 'conflict', reason: 'last_admin' } } })
  })
})

// All Admins are equal: any Admin invites, promotes, demotes and removes another, and only the last active Admin is kept.
describe('one Admin over another', () => {
  const by = (actor: string) => {
    const p = personPrincipal(actor, 'admin')
    return {
      invite: (body: unknown) => json(inviteMember(ctx(stores, p, { method: 'POST', path: '/api/members/invites', body }).c)),
      role: (id: string, body: unknown) => json(changeMemberRole(ctx(stores, p, { method: 'PUT', path: `/api/members/${id}/role`, params: { id }, body }).c)),
      remove: (id: string, ifRev: number) =>
        json(removeMember({ ...ctx(stores, p, { method: 'DELETE', path: `/api/members/${id}?ifRev=${ifRev}`, params: { id } }).c, env: envOf(recordingAgent()) })),
    }
  }
  const lines = async (since: number) => (await linesSince(db, since)).map(l => [l.actor_id, l.action, JSON.parse(l.args_json)])

  it('an Admin invites an Admin, and another Admin promotes, demotes and removes an Admin, each with its one line', async () => {
    const before = await lastLineId(db)
    const invited = await by(admin).invite({ name: 'Ada Example', email: `ada-${uniq()}@example.test`, role: 'admin' })
    expect(invited).toMatchObject({ status: 201, body: { role: 'admin', status: 'invited' } })
    const second = await person(stores, { email: `adm2-${uniq()}@example.test`, subject: `sadm2-${uniq()}`, role: 'admin' })
    const since = await lastLineId(db)
    const demoted = await by(second).role(admin, { role: 'member', ifRev: await rev(admin) })
    expect(demoted).toMatchObject({ status: 200, body: { role: 'member' } })
    expect(await by(second).role(admin, { role: 'admin', ifRev: await rev(admin) })).toMatchObject({ status: 200, body: { role: 'admin' } })
    expect(await by(admin).remove(second, await rev(second))).toMatchObject({ status: 200, body: { status: 'removed' } })
    const id = invited.body.id as string
    expect((await lines(before)).slice(0, 1)).toEqual([[admin, 'member.invited', { memberId: id, role: 'admin' }]])
    expect(await lines(since)).toEqual([
      [second, 'member.role_changed', { memberId: admin, from: 'admin', to: 'member' }],
      [second, 'member.role_changed', { memberId: admin, from: 'member', to: 'admin' }],
      [admin, 'member.removed', { memberId: second }],
    ])
  })
  it('the last active Admin is refused on demote and remove, by any Admin, and nothing is written', async () => {
    const second = await person(stores, { email: `adm3-${uniq()}@example.test`, subject: `sadm3-${uniq()}`, role: 'admin' })
    expect(await by(admin).remove(second, await rev(second))).toMatchObject({ status: 200 })
    // An invited Admin who never signed in isn't another active Admin.
    expect((await by(admin).invite({ name: 'Ina Example', email: `ina-${uniq()}@example.test`, role: 'admin' })).status).toBe(201)
    const before = await lastLineId(db)
    const ifRev = await rev(admin)
    const last = { status: 409, body: { error: { code: 'conflict', reason: 'last_admin' } } }
    expect(await by(admin).role(admin, { role: 'member', ifRev })).toEqual(last)
    expect(await by(admin).remove(admin, ifRev)).toEqual(last)
    expect(await linesSince(db, before)).toEqual([])
    expect(await stores.members.get(admin)).toMatchObject({ role: 'admin', status: 'active', rev: ifRev })
  })
})

describe('one write, one line (failure 3)', () => {
  type Op = { op: 'invite'; email: number } | { op: 'role'; who: number; to: 'member' | 'admin'; stale: boolean } | { op: 'remove'; who: number; stale: boolean }
  const opArb: fc.Arbitrary<Op> = fc.oneof(
    fc.record({ op: fc.constant('invite' as const), email: fc.integer({ min: 0, max: 3 }) }),
    fc.record({ op: fc.constant('role' as const), who: fc.integer({ min: 0, max: 3 }), to: fc.constantFrom('member' as const, 'admin' as const), stale: fc.boolean() }),
    fc.record({ op: fc.constant('remove' as const), who: fc.integer({ min: 0, max: 3 }), stale: fc.boolean() }),
  )
  test.prop([fc.array(opArb, { minLength: 1, maxLength: 12 })], { numRuns: 40 })('the log grows by one line per change that applied, none otherwise', async ops => {
    const k = uniq()
    const emails = [0, 1, 2, 3].map(i => `w${i}-${k}@example.test`)
    for (const o of ops) {
      const before = await lastLineId(db)
      let changed: boolean
      if (o.op === 'invite') {
        const r = await invite({ name: 'Wes Example', email: emails[o.email], role: 'member' })
        changed = r.status === 201
      } else {
        const target = await db.prepare("SELECT id, rev, role FROM members WHERE email_norm = ? AND status IN ('invited', 'active')").bind(emails[o.who]).first<{ id: string; rev: number; role: string }>()
        const id = target?.id ?? admin
        const was = (await stores.members.get(id))!
        const r = o.op === 'role' ? await role(id, { role: o.to, ifRev: was.rev + (o.stale ? 1 : 0) }) : await remove(id, `?ifRev=${was.rev + (o.stale ? 1 : 0)}`)
        // A role change to the role it already has answers 200 with no change and no line.
        changed = r.status === 200 && !(o.op === 'role' && was.role === o.to)
      }
      const lines = await linesSince(db, before)
      expect(lines).toHaveLength(changed ? 1 : 0)
      for (const l of lines) expect(l.actor_id).toBe(admin)
    }
  })
})

describe('paging (failure 4)', () => {
  test.prop([fc.integer({ min: 0, max: 12 }), fc.integer({ min: 1, max: 5 }), fc.integer({ min: 0, max: 3 })], { numRuns: 15 })('every person row once, in id order, removed ones with their status', async (n, limit, removedCount) => {
    await reset(db)
    admin = await person(stores, { email: `padm-${uniq()}@example.test`, subject: `spadm-${uniq()}`, role: 'admin' })
    const ids = [admin]
    for (let i = 0; i < n; i++) ids.push((await invite({ name: 'Pip Example', email: `p${i}-${uniq()}@example.test`, role: 'member' })).body.id as string)
    const removedIds = ids.slice(1, 1 + removedCount)
    for (const id of removedIds) await remove(id, `?ifRev=${await rev(id)}`)
    // Every person row the database holds (earlier runs' rows are removed by reset()), with its status.
    const rows = (await db.prepare("SELECT id, status FROM members WHERE kind = 'person' ORDER BY id").all<{ id: string; status: string }>()).results
    const want = rows.map(r => r.id)
    expect(want).toEqual(expect.arrayContaining(ids))
    const statusOf = new Map<string, string>()
    const seen: string[] = []
    let cursor: string | null = null
    for (let pages = 0; pages < 10_000; pages++) {
      const r = await json(listMembers(ctx(stores, as(), { path: `/api/members?limit=${limit}${cursor ? `&cursor=${cursor}` : ''}` }).c))
      const page = pageOf(MemberRecordSchema).parse(r.body)
      expect(page.items.length).toBeLessThanOrEqual(limit)
      seen.push(...page.items.map(m => m.id))
      for (const m of page.items) statusOf.set(m.id, m.status)
      cursor = page.nextCursor
      if (!cursor) break
    }
    expect(seen).toEqual(want)
    for (const r of rows) expect(statusOf.get(r.id)).toBe(r.status)
    for (const id of removedIds) expect(statusOf.get(id)).toBe('removed')
  })
})

// The call site. Ways it can fail: the BrandAgent hears before the batch committed (a
// removal the object fences but D1 refused), hears of a refused removal, or a lost call turns a done removal into an error.
describe('the BrandAgent hears of a removal (P3 4.10)', () => {
  const statusOf = async (id: string) => (await db.prepare('SELECT status FROM members WHERE id = ?').bind(id).first<string>('status'))
  it('after the batch, once, with the member id; a refused removal says nothing', async () => {
    const id = await person(stores, { email: `rm-${uniq()}@example.test`, subject: `srm-${uniq()}`, role: 'member' })
    const seen: (string | null)[] = []
    const agent = recordingAgent({ onCall: async () => { seen.push(await statusOf(id)) } })
    expect((await remove(id, '?ifRev=99', agent)).status).toBe(409)
    expect(agent.calls).toEqual([])
    expect((await remove(id, `?ifRev=${await rev(id)}`, agent)).status).toBe(200)
    expect(agent.calls).toEqual([{ method: 'onMemberRemoved', args: [id] }])
    expect(seen, 'D1 already said removed when the object was told').toEqual(['removed'])
  })
  it('a lost call still answers the removal (the sweep repairs it)', async () => {
    const id = await person(stores, { email: `rl-${uniq()}@example.test`, subject: `srl-${uniq()}`, role: 'member' })
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const r = await remove(id, `?ifRev=${await rev(id)}`, recordingAgent({ fails: true }))
    expect(r.status).toBe(200)
    expect(await statusOf(id)).toBe('removed')
    expect(err).toHaveBeenCalledWith(expect.objectContaining({ event: 'authority_call_lost', call: 'onMemberRemoved' }))
    err.mockRestore()
  })
})
