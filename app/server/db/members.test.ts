// The member rules of p2-design section 7 against the real migrations. Ways they can fail, written down first:
//  1. an invite binds twice, or to a second identity (the same email with another subject takes the member over);
//  2. a removed member gets in on the next call; a re-invite hands the old id to a new identity, or a new id to the
//     same identity;
//  3. two first sign-ins at once both bind;
//  4. some sequence of role changes and removals leaves no active Admin;
//  5. a change applies while its audit line fails (not one transaction);
//  6. a sign-in yields a service principal, or an old row of the retired `inhouse` kind blocks the same person (or
//     takes the place of their invite);
//  7. pseudonymising loses the id or edits the audit log, or keeps the Access subject (the same identity, invited again,
//     would then be refused as removed instead of binding the new invite);
//  8. an invite, re-invite, role change or removal lands after its caller stopped being an active Admin (demoted or
//     removed once the route had let the request through), or its refusal reads as another rule's.
import { fc, test } from '@fast-check/vitest'
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { SYSTEM_MEMBER_ID } from './ids.ts'
import { memberStore } from './members.ts'
import { stmt, type Stmt } from './sql.ts'
import { openStores } from './stores.ts'
import { retiredKindRow } from '../testing/retired-kind.ts'
import { at, brokenAudit, lastLineId, linesSince, person, reqId, reset, snapshot } from './test-support.ts'

const db = env.DB
const stores = openStores(env)
const broken = openStores(env, brokenAudit)
const T = 1_800_000_000_000
const signIn = (subject: string, email: string) => stores.members.resolvePerson({ subject, email, requestId: reqId(), nowMs: T })
const row = (id: string) => db.prepare('SELECT * FROM members WHERE id = ?').bind(id).first<{ status: string; subject: string | null; role: string; rev: number }>()
const activeAdmins = async () => (await db.prepare("SELECT COUNT(*) AS n FROM members WHERE kind = 'person' AND role = 'admin' AND status = 'active'").first<number>('n'))!

let u = 0
const uniq = () => `${++u}-${Math.random().toString(36).slice(2, 7)}`

beforeEach(() => reset(db))

describe('sign-in binding (failures 1, 2, 6)', () => {
  it('binds an invite to the first subject once; the same email with another subject is not_invited', async () => {
    const email = `a${uniq()}@example.test`
    const admin = await person(stores, { email: `admin-${email}`, subject: `sa-${email}`, role: 'admin' })
    await stores.members.invite({ name: 'Ada Example', email, role: 'member' }, at(admin))
    const first = await signIn(`s1-${email}`, email)
    expect('ok' in first).toBe(true)
    // The bind is said (the request path tells the open Members pages); a later sign-in binds nothing.
    expect(first).toMatchObject({ bound: true })
    const again = await signIn(`s1-${email}`, email)
    expect(again).toEqual({ ok: { ...('ok' in first ? first.ok : {}), requestId: expect.any(String) } })
    expect(await signIn(`s2-${email}`, email)).toEqual({ refused: 'not_invited' })
  })

  it('refuses a removed member on the next call', async () => {
    const email = `b${uniq()}@example.test`
    const admin = await person(stores, { email, subject: `s-${email}`, role: 'admin' })
    const id = await person(stores, { email: `x${email}`, subject: `sx-${email}`, role: 'member' })
    const r = await row(id)
    expect(await stores.members.remove({ id, ifRev: r!.rev }, at(admin))).toMatchObject({ ok: { status: 'removed' } })
    expect(await signIn(`sx-${email}`, `x${email}`)).toEqual({ refused: 'removed' })
  })

  it('re-invite: the same subject gets its id back; a different subject gets a new id and the old stays removed', async () => {
    const email = `c${uniq()}@example.test`
    const admin = await person(stores, { email: `admin-${email}`, subject: `sa-${email}`, role: 'admin' })
    const id = await person(stores, { email, subject: `s1-${email}`, role: 'member' })
    const remove = async (mid: string) => stores.members.remove({ id: mid, ifRev: (await row(mid))!.rev }, at(admin))

    await remove(id)
    expect(await stores.members.invite({ name: 'Cy Example', email, role: 'admin' }, at(admin))).toMatchObject({ ok: { id, status: 'invited', role: 'admin' }, reinvited: true })
    expect(await signIn(`s1-${email}`, email)).toMatchObject({ ok: { memberId: id, role: 'admin' }, bound: true })

    await remove(id)
    await stores.members.invite({ name: 'Cy Example', email, role: 'member' }, at(admin))
    const other = await signIn(`s2-${email}`, email)
    if (!('ok' in other)) throw new Error('expected ok')
    expect(other.bound).toBe(true)
    expect(other.ok.memberId).not.toBe(id)
    expect(await row(id)).toMatchObject({ status: 'removed', subject: `s1-${email}` })
    // The old identity is refused (its row is removed); it never reaches the new id.
    expect(await signIn(`s1-${email}`, email)).toEqual({ refused: 'removed' })
    const bound = (await linesSince(db, 0)).filter(l => l.action === 'member.bound' && l.target_id === other.ok.memberId)
    expect(bound.map(l => JSON.parse(l.args_json))).toEqual([{ memberId: other.ok.memberId, replaces: id }])
  })

  it('a person whose subject sits on an old `inhouse` row binds an Admin invite, and the old row stays as it was', async () => {
    const email = `d${uniq()}@example.test`
    const subject = `si-${email}`
    const old = await retiredKindRow(db, { subject, email, nowMs: T - 1 })
    const kept = await row(old)
    // With no invite the old row lets nobody in.
    expect(await signIn(subject, email)).toEqual({ refused: 'not_invited' })
    const admin = await person(stores, { email: `admin-${email}`, subject: `sa-${email}`, role: 'admin' })
    const invited = await stores.members.invite({ name: 'Di Example', email, role: 'admin' }, at(admin))
    if (!('ok' in invited)) throw new Error('invite refused')
    const bound = await signIn(subject, email)
    expect(bound).toEqual({ ok: { kind: 'person', memberId: invited.ok.id, role: 'admin', subject, requestId: expect.any(String) }, bound: true })
    expect(await signIn(subject, email)).toMatchObject({ ok: { memberId: invited.ok.id } })
    expect(await row(old)).toEqual(kept)
    // The members list holds the person once and never the old row.
    const listed = (await stores.members.list({ limit: 100, afterId: null })).items.map(m => m.id)
    expect(listed).toContain(invited.ok.id)
    expect(listed).not.toContain(old)
  })
})

describe('concurrent first sign-ins (failure 3)', () => {
  test.prop([fc.integer({ min: 2, max: 6 }), fc.boolean()], { numRuns: 20 })('bind once', async (n, sameSubject) => {
    await reset(db)
    const email = `f${uniq()}@example.test`
    const admin = await person(stores, { email: `admin-${email}`, subject: `sa-${email}`, role: 'admin' })
    await stores.members.invite({ name: 'Fi Example', email, role: 'member' }, at(admin))
    const before = await lastLineId(db)
    const results = await Promise.all(Array.from({ length: n }, (_, i) => signIn(sameSubject ? `sf-${email}` : `sf${i}-${email}`, email)))
    const ok = results.filter(r => 'ok' in r)
    if (sameSubject) expect(ok).toHaveLength(n)
    else expect(ok).toHaveLength(1)
    expect(new Set(ok.map(r => ('ok' in r ? r.ok.memberId : '')))).toHaveProperty('size', 1)
    expect((await linesSince(db, before)).map(l => l.action)).toEqual(['member.bound'])
  })
})

describe('binding under any sequence (failures 1 and 2)', () => {
  type Op = { op: 'signIn'; who: number } | { op: 'remove' } | { op: 'reinvite' }
  const opArb: fc.Arbitrary<Op> = fc.oneof(
    fc.record({ op: fc.constant('signIn' as const), who: fc.integer({ min: 0, max: 2 }) }),
    fc.constant({ op: 'remove' as const }),
    fc.constant({ op: 'reinvite' as const }),
  )
  test.prop([fc.array(opArb, { minLength: 1, maxLength: 12 })], { numRuns: 30 })('an id never changes identity; one open row; removed is refused', async ops => {
    await reset(db)
    const email = `g${uniq()}@example.test`
    const admin = await person(stores, { email: `admin-${email}`, subject: `sa-${email}`, role: 'admin' })
    await stores.members.invite({ name: 'Gil Example', email, role: 'member' }, at(admin))
    const subjectOf = new Map<string, string>()
    for (const o of ops) {
      if (o.op === 'signIn') {
        const subject = `s${o.who}-${email}`
        const r = await signIn(subject, email)
        if ('ok' in r) {
          const seen = subjectOf.get(r.ok.memberId)
          expect(seen === undefined || seen === subject).toBe(true)
          subjectOf.set(r.ok.memberId, subject)
          expect((await row(r.ok.memberId))?.subject).toBe(subject)
        }
        const mine = await db.prepare("SELECT status FROM members WHERE kind = 'person' AND subject = ?").bind(subject).first<string>('status')
        if (mine === 'removed') expect(r).toEqual({ refused: 'removed' })
      } else if (o.op === 'remove') {
        const open = await db.prepare("SELECT id, rev FROM members WHERE email_norm = ? AND status IN ('invited', 'active')").bind(email).first<{ id: string; rev: number }>()
        if (open) expect(await stores.members.remove({ id: open.id, ifRev: open.rev }, at(admin))).toHaveProperty('ok')
      } else {
        await stores.members.invite({ name: 'Gil Example', email, role: 'member' }, at(admin))
      }
      const open = await db.prepare("SELECT COUNT(*) AS n FROM members WHERE email_norm = ? AND status IN ('invited', 'active')").bind(email).first<number>('n')
      expect(open).toBeLessThanOrEqual(1)
    }
  })
})

describe('the last Admin (failure 4)', () => {
  type Op = { op: 'demote' | 'promote' | 'remove'; who: number; stale: boolean }
  const opArb = fc.record({ op: fc.constantFrom('demote' as const, 'promote' as const, 'remove' as const), who: fc.integer({ min: 0, max: 2 }), stale: fc.boolean() })
  const activeAdminIds = async () => (await db.prepare("SELECT id FROM members WHERE kind = 'person' AND role = 'admin' AND status = 'active' ORDER BY id").all<{ id: string }>()).results.map(r => r.id)
  it('no sequence of role changes and removals (in turn or at once) leaves zero active Admins', async () => {
    const actedBy = new Set<number>()
    await fc.assert(fc.asyncProperty(
      fc.array(fc.constantFrom('member' as const, 'admin' as const), { minLength: 3, maxLength: 3 }),
      fc.array(opArb, { minLength: 1, maxLength: 15 }),
      fc.boolean(),
      async (roles, ops, together) => {
        await reset(db)
        const k = uniq()
        const team = roles.map(r => r)
        team[0] = 'admin'
        const ids: string[] = []
        for (const [i, role] of team.entries()) ids.push(await person(stores, { email: `h${i}-${k}@example.test`, subject: `sh${i}-${k}`, role }))
        const run = async (o: Op, n: number) => {
          const admins = await activeAdminIds()
          expect(admins.length).toBeGreaterThan(0)
          const caller = admins[n % admins.length]!
          const r = (await row(ids[o.who]))!
          const ifRev = o.stale ? r.rev - 1 : r.rev
          const res = o.op === 'remove'
            ? await stores.members.remove({ id: ids[o.who], ifRev }, at(caller))
            : await stores.members.changeRole({ id: ids[o.who], role: o.op === 'promote' ? 'admin' : 'member', ifRev }, at(caller))
          if ('ok' in res) actedBy.add(ids.indexOf(caller))
          return res
        }
        if (together) await Promise.all(ops.map((o, i) => run(o, i)))
        else for (const [i, o] of ops.entries()) {
          await run(o, i)
          expect(await activeAdmins()).toBeGreaterThanOrEqual(1)
        }
        expect(await activeAdmins()).toBeGreaterThanOrEqual(1)
      },
    ), { numRuns: 40 })
    expect(actedBy.size).toBeGreaterThan(1)
  })

  it('two Admins demoting each other at once leave one', async () => {
    const k = uniq()
    const a = await person(stores, { email: `i1-${k}@example.test`, subject: `si1-${k}`, role: 'admin' })
    const b = await person(stores, { email: `i2-${k}@example.test`, subject: `si2-${k}`, role: 'admin' })
    const [ra, rb] = await Promise.all([
      stores.members.changeRole({ id: a, role: 'member', ifRev: (await row(a))!.rev }, at(b)),
      stores.members.changeRole({ id: b, role: 'member', ifRev: (await row(b))!.rev }, at(a)),
    ])
    expect([ra, rb].filter(r => 'ok' in r)).toHaveLength(1)
    // The second to land is refused as its caller: the first just made them a Member.
    expect([ra, rb].filter(r => 'refused' in r && r.refused === 'not_admin')).toHaveLength(1)
    expect(await activeAdmins()).toBe(1)
  })
})

describe('the caller is still an active Admin when the write lands (failure 8)', () => {
  it('a demoted or removed Admin, a Member or an unknown id: every member write is not_admin and changes nothing', async () => {
    const k = uniq()
    const keep = await person(stores, { email: `m0-${k}@example.test`, subject: `sm0-${k}`, role: 'admin' })
    const demoted = await person(stores, { email: `m1-${k}@example.test`, subject: `sm1-${k}`, role: 'admin' })
    const removed = await person(stores, { email: `m2-${k}@example.test`, subject: `sm2-${k}`, role: 'admin' })
    const target = await person(stores, { email: `m3-${k}@example.test`, subject: `sm3-${k}`, role: 'member' })
    const gone = await person(stores, { email: `m4-${k}@example.test`, subject: `sm4-${k}`, role: 'member' })
    expect(await stores.members.remove({ id: gone, ifRev: (await row(gone))!.rev }, at(keep))).toHaveProperty('ok')
    // Each request passed the route as an Admin; another Admin's change committed before its write.
    expect(await stores.members.changeRole({ id: demoted, role: 'member', ifRev: (await row(demoted))!.rev }, at(keep))).toHaveProperty('ok')
    expect(await stores.members.remove({ id: removed, ifRev: (await row(removed))!.rev }, at(keep))).toHaveProperty('ok')
    const rev = (await row(target))!.rev
    for (const caller of [demoted, removed, target, 'm_nobody']) {
      const before = await snapshot(db)
      const writes: [string, Promise<unknown>][] = [
        ['invite', stores.members.invite({ name: 'New Example', email: `m9-${k}@example.test`, role: 'admin' }, at(caller))],
        ['re-invite', stores.members.invite({ name: 'Back Example', email: `m4-${k}@example.test`, role: 'admin' }, at(caller))],
        ['promote', stores.members.changeRole({ id: target, role: 'admin', ifRev: rev }, at(caller))],
        // The caller's own refusal comes before a stale ifRev or a missing member.
        ['promote, stale', stores.members.changeRole({ id: target, role: 'admin', ifRev: rev + 5 }, at(caller))],
        ['remove', stores.members.remove({ id: target, ifRev: rev }, at(caller))],
        ['remove, no such member', stores.members.remove({ id: 'm_nobody2', ifRev: 1 }, at(caller))],
      ]
      for (const [name, w] of writes) expect(await w, `${caller} ${name}`).toEqual({ refused: 'not_admin' })
      expect(await snapshot(db), caller).toEqual(before)
    }
    // The Admin still in place does each.
    expect(await stores.members.changeRole({ id: target, role: 'admin', ifRev: rev }, at(keep))).toMatchObject({ ok: { role: 'admin' } })
    expect(await stores.members.invite({ name: 'Back Example', email: `m4-${k}@example.test`, role: 'member' }, at(keep))).toMatchObject({ ok: { id: gone }, reinvited: true })
    expect(await stores.members.invite({ name: 'New Example', email: `m9-${k}@example.test`, role: 'member' }, at(keep))).toMatchObject({ reinvited: false })
    expect(await stores.members.remove({ id: target, ifRev: rev + 1 }, at(keep))).toMatchObject({ ok: { status: 'removed' } })
  })
})

describe('one transaction: a failed audit line takes the change with it (failure 5)', () => {
  it('for every member write', async () => {
    const k = uniq()
    const admin = await person(stores, { email: `j0-${k}@example.test`, subject: `sj0-${k}`, role: 'admin' })
    const other = await person(stores, { email: `j1-${k}@example.test`, subject: `sj1-${k}`, role: 'admin' })
    await stores.members.invite({ name: 'Jo Example', email: `j2-${k}@example.test`, role: 'member' }, at(admin))
    const removed = await person(stores, { email: `j3-${k}@example.test`, subject: `sj3-${k}`, role: 'member' })
    await stores.members.remove({ id: removed, ifRev: (await row(removed))!.rev }, at(admin))
    const reinvitedSame = await person(stores, { email: `j4-${k}@example.test`, subject: `sj4-${k}`, role: 'member' })
    await stores.members.remove({ id: reinvitedSame, ifRev: (await row(reinvitedSame))!.rev }, at(admin))
    await stores.members.invite({ name: 'Jo Example', email: `j4-${k}@example.test`, role: 'member' }, at(admin))
    const rev = async (id: string) => (await row(id))!.rev

    const writes: [string, () => Promise<unknown>][] = [
      ['invite', () => broken.members.invite({ name: 'New Example', email: `j9-${k}@example.test`, role: 'member' }, at(admin))],
      ['reinvite', () => broken.members.invite({ name: 'Re Example', email: `j3-${k}@example.test`, role: 'member' }, at(admin))],
      ['bind', () => broken.members.resolvePerson({ subject: `sj2-${k}`, email: `j2-${k}@example.test`, requestId: reqId(), nowMs: T })],
      ['restore', () => broken.members.resolvePerson({ subject: `sj4-${k}`, email: `j4-${k}@example.test`, requestId: reqId(), nowMs: T })],
      ['bind a new identity', () => broken.members.resolvePerson({ subject: `sj4b-${k}`, email: `j4-${k}@example.test`, requestId: reqId(), nowMs: T })],
      ['role change', async () => broken.members.changeRole({ id: other, role: 'member', ifRev: await rev(other) }, at(admin))],
      ['removal', async () => broken.members.remove({ id: other, ifRev: await rev(other) }, at(admin))],
      ['rename', async () => broken.settings.write({ owner: other, scope: 'personal', key: 'g:name', value: 'Renamed Example', ifRev: await rev(other) }, at(other))],
    ]
    for (const [name, w] of writes) {
      const before = await snapshot(db)
      await expect(w(), name).rejects.toThrow()
      expect(await snapshot(db), name).toEqual(before)
    }
  })
})

describe('pseudonymise (failure 7)', () => {
  it('keeps the id, drops the name, title, email and photo, and leaves the audit log as it was', async () => {
    const k = uniq()
    const admin = await person(stores, { email: `k0-${k}@example.test`, subject: `sk0-${k}`, role: 'admin' })
    const id = await person(stores, { email: `k1-${k}@example.test`, subject: `sk1-${k}`, role: 'member', name: 'Kay Example' })
    const lines = await linesSince(db, 0)
    expect(await stores.members.pseudonymise(id, at(admin))).toMatchObject({ ok: { id, name: 'Former member', email: null, title: null, photo: null, status: 'removed' } })
    expect(await linesSince(db, 0)).toEqual(lines)
    expect(await stores.members.pseudonymise(admin, at(admin))).toEqual({ refused: 'last_admin' })
    expect(await stores.members.profile(id)).toEqual({ name: 'Former member', email: null, photoKey: null })
    const listed = []
    for (let after: string | null = null, page = await stores.members.list({ limit: 100, afterId: null }); ; page = await stores.members.list({ limit: 100, afterId: after })) {
      listed.push(...page.items)
      if (page.lastId === null) break
      after = page.lastId
    }
    expect(listed.find(m => m.id === id)).toMatchObject({ name: 'Former member', status: 'removed', email: null })
  })

  it('clears the subject: the same identity, invited again, binds to the new invite', async () => {
    const k = uniq()
    const admin = await person(stores, { email: `l0-${k}@example.test`, subject: `sl0-${k}`, role: 'admin' })
    const email = `l1-${k}@example.test`
    const old = await person(stores, { email, subject: `sl1-${k}`, role: 'member' })
    expect(await stores.members.pseudonymise(old, at(admin))).toHaveProperty('ok')
    expect((await row(old))!.subject).toBeNull()
    const again = await stores.members.invite({ name: 'Lou Example', email, role: 'member' }, at(admin))
    if (!('ok' in again)) throw new Error('expected an invite')
    expect(again.ok.id).not.toBe(old)
    expect(await signIn(`sl1-${k}`, email)).toMatchObject({ ok: { memberId: again.ok.id } })
    expect(await row(old)).toMatchObject({ status: 'removed', subject: null })
  })
})

describe('an invite that loses the unique index (P8a P-auth)', () => {
  // The refusal reads the D1 error under StoreUnavailableError (its cause): the wrapper's own message no longer quotes
  // what D1 said, so a check on that message would turn this into a 503. The audit hook swaps the audit line for a
  // second open row with the same email, so the batch fails on the partial unique index the way a concurrent invite would.
  it('is refused as already_member, not a storage failure', async () => {
    const email = `race${uniq()}@example.test`
    const rival = (): Stmt => stmt(
      `INSERT INTO members (id, kind, role, status, name, title, email_norm, created_at_ms, invited_by, req_id)
       VALUES (?, 'person', 'member', 'invited', 'Other Example', NULL, ?, ?, ?, ?)`,
      `m_rival${uniq().replace(/[^a-z0-9]/g, '')}`, email, T, SYSTEM_MEMBER_ID, reqId(),
    )
    const admin = await person(stores, { email: `admin-${email}`, subject: `sa-${email}`, role: 'admin' })
    const store = memberStore({ db, hook: rival })
    expect(await store.invite({ name: 'Gi Example', email, role: 'member' }, at(admin))).toEqual({ refused: 'already_member' })
  })
})
