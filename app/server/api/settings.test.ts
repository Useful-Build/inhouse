// Routes 7 to 12 against the real migrations. Ways they can fail, written down first:
//  1. a key from one scope is accepted on another scope's route, or `p:`, `photo:`, `d:support` anywhere;
//  2. a personal setting is read or written without the owner check, or the check comes after the write;
//  3. two writes with the same ifRev both apply (two tabs); a reset to null then a set lets an old ifRev match again;
//  4. a value of a key that isn't audit-safe reaches the audit log (names, emails, long text), or a line misses its hash;
//  5. a write that applied writes no line, or a refused or conflicting write writes one; an actor that isn't a member id;
//  6. a failed audit line leaves the setting changed;
//  7. an approver that isn't a person, or a model or job id nobody knows, is written;
//  8. a demotion or removal that commits after the route let an Admin through still lets their brand or
//     technical write land;
//  9. the brand's list says images can be made when the image maker would refuse before sending, or the other way round.
import { fc, test } from '@fast-check/vitest'
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { SETTING_KEY_EXAMPLES, settingSpec } from '../../shared/contract/settings.ts'
import { settingRow } from '../../shared/contract/settings-table.ts'
import { objectGate } from '../auth/index.ts'
import type { AccessRow } from '../auth/matrix.ts'
import type { SettingScope } from '../../shared/contract/settings.ts'
import { redact } from '../db/audit.ts'
import type { ApiCtx } from '../db/handler-kit.ts'
import { openStores } from '../db/stores.ts'
import { imageUpstream, PreSendError } from '../egress/gateway.ts'
import { dayFrom } from '../images/day.ts'
import type { Stores } from '../db/stores.ts'
import { brokenAudit, ctx, lastLineId, linesSince, person, personPrincipal, reset, snapshot } from '../db/test-support.ts'
import { getBrandSettings, getPersonalSettings, getTechnicalSettings, putBrandSetting, putPersonalSetting, putTechnicalSetting } from './settings.ts'

const db = env.DB
const stores = openStores(env)
const HASH_KEY = (env as unknown as { AUDIT_HASH_KEY: string }).AUDIT_HASH_KEY
const PUT = { personal: putPersonalSetting, brand: putBrandSetting, technical: putTechnicalSetting }
const GET = { personal: getPersonalSettings, brand: (c: ApiCtx) => getBrandSettings({ ...c, env: {} }), technical: getTechnicalSettings }

let u = 0
const uniq = () => `${++u}-${Math.random().toString(36).slice(2, 7)}`
let admin: string
let member: string

beforeEach(async () => {
  await reset(db)
  const k = uniq()
  admin = await person(stores, { email: `adm-${k}@example.test`, subject: `sadm-${k}`, role: 'admin' })
  member = await person(stores, { email: `mem-${k}@example.test`, subject: `smem-${k}`, role: 'member' })
})

const put = (scope: SettingScope, key: string, body: unknown, who = admin, role: 'member' | 'admin' = 'admin', s: Stores = stores) => {
  const { c, objects } = ctx(s, personPrincipal(who, role), { method: 'PUT', path: `/api/settings/${scope}/${encodeURIComponent(key)}`, params: { key }, body })
  return { res: PUT[scope](c), objects }
}
const techPut = (key: string, body: unknown, s: Stores = stores) => put('technical', key, body, admin, 'admin', s)
const json = async (r: Response | Promise<Response>) => {
  const res = await r
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

describe('scopes (failure 1)', () => {
  const samples: Record<SettingScope, [string, unknown]> = { personal: ['g:theme', 'Dark'], brand: ['g:tz', 'Europe/Paris'], technical: ['stage', 'Act'] }
  it('refuses a key on any other scope with 404 wrong_scope', async () => {
    for (const route of ['personal', 'brand', 'technical'] as const) {
      for (const [scope, [key, value]] of Object.entries(samples)) {
        if (scope === route) continue
        expect(await json(put(route, key, { value, ifRev: 0 }).res)).toEqual({ status: 404, body: { error: { code: 'not_found', reason: 'wrong_scope' } } })
      }
    }
  })
  test.prop([fc.constantFrom('personal' as const, 'brand' as const, 'technical' as const), fc.oneof(fc.constant('d:support'), fc.stringMatching(/^(p|photo):[A-Za-z0-9_-]{1,10}$/))])(
    'refuses p:, photo: and d:support on every route', async (route, key) => {
      expect(await json(put(route, key, { value: 'admin', ifRev: 0 }).res)).toEqual({ status: 404, body: { error: { code: 'not_found', reason: 'wrong_scope' } } })
    },
  )
  it('refuses an unknown key, a model or job id nobody knows (failure 7) with 404', async () => {
    for (const key of ['nope', 'tm:gpt-x:on', 'l:unknownjob', 'r:daily']) expect((await json(techPut(key, { value: 'off', ifRev: 0 }).res)).status).toBe(404)
    expect((await json(techPut('tm:fable:on', { value: 'off', ifRev: 0 }).res)).status).toBe(200)
    expect((await json(techPut('l:returns', { value: true, ifRev: 0 }).res)).status).toBe(200)
  })
})

describe("a mode's model", () => {
  it('takes one of the three models or a reset, for a mode that exists; anything else, Haiku included, is refused and nothing is saved', async () => {
    let rev = 0
    for (const value of ['fable', 'opus', 'sonnet', null]) {
      const r = await json(techPut('tm:fable:model', { value, ifRev: rev }).res)
      expect(r, String(value)).toMatchObject({ status: 200, body: { value } })
      rev = r.body.rev as number
    }
    const before = await snapshot(db)
    for (const value of ['', 'haiku', 'gone', 'Fable', 'claude-fable-5-2', true]) expect((await json(techPut('tm:fable:model', { value, ifRev: rev }).res)).status, String(value)).toBe(400)
    for (const mode of ['gpt-x', 'haiku']) expect((await json(techPut(`tm:${mode}:model`, { value: 'opus', ifRev: 0 }).res)).status, mode).toBe(404)
    expect((await json(put('brand', 'tm:fable:model', { value: 'opus', ifRev: 0 }).res)).status).toBe(404)
    expect(await snapshot(db)).toEqual(before)
  })
})

describe('the owner check (failure 2)', () => {
  it('a personal read and write call requireObject with the caller as owner, before the write', async () => {
    const { res, objects } = put('personal', 'g:theme', { value: 'Dark', ifRev: 0 }, member, 'member')
    expect((await json(res)).status).toBe(200)
    expect(objects).toEqual([{ ownerId: member }])
    const read = ctx(stores, personPrincipal(member, 'member'), { path: '/api/settings/personal' })
    const list = await json(getPersonalSettings(read.c))
    expect(read.objects).toEqual([{ ownerId: member }])
    expect(list.body.items).toEqual(expect.arrayContaining([expect.objectContaining({ key: 'g:theme', value: 'Dark', rev: 1, updatedBy: member })]))
  })
  it('a refused owner check writes nothing', async () => {
    const before = await snapshot(db)
    const { c } = ctx(stores, personPrincipal(member, 'member'), { method: 'PUT', path: '/api/settings/personal/g:theme', params: { key: 'g:theme' }, body: { value: 'Dark', ifRev: 0 } })
    c.access.requireObject = () => { throw new Error('refused') }
    await expect(putPersonalSetting(c)).rejects.toThrow('refused')
    expect(await snapshot(db)).toEqual(before)
  })
  it('a technical write needs no object: the matrix decides on the row alone', async () => {
    const { res, objects } = put('technical', 'tm:opus:on', { value: 'off', ifRev: 0 })
    expect((await json(res)).status).toBe(200)
    expect(objects).toEqual([])
  })
})

describe('with the real object gate (failure 2)', () => {
  const personalRow: AccessRow = { method: 'PUT', pattern: '/api/settings/personal/:key', class: 'personal', allow: ['member', 'admin'] }
  it('the host list is the brand\'s (an Admin saves it on route 10, a Member can\'t, route 12 has no such key); the mode that opens every host is a technical key', async () => {
    expect((await json(techPut('t:webfetch', { value: 'docs.example.com', ifRev: 0 }).res)).body).toEqual({ error: { code: 'not_found', reason: 'wrong_scope' } })
    expect((await put('brand', 't:webfetch', { value: 'docs.example.com\nshop.example.com', ifRev: 0 }).res).status).toBe(200)
    expect((await put('brand', 't:webfetch', { value: 'not a host!', ifRev: 1 }).res).status).toBe(400)
    // The mode is not a brand key (wrong scope on route 10); route 12 takes it.
    expect((await json(put('brand', 't:webfetch_mode', { value: 'open', ifRev: 0 }).res)).body).toEqual({ error: { code: 'not_found', reason: 'wrong_scope' } })
    expect((await json(put('technical', 't:webfetch_mode', { value: 'open', ifRev: 0 }).res)).status).toBe(200)
  })
  it('web search and reading web pages are brand switches: an Admin flips them on route 10, only a switch value is taken, and route 12 has neither', async () => {
    for (const key of ['t:websearch', 't:webfetch_on']) {
      expect((await json(techPut(key, { value: true, ifRev: 0 }).res)).body, key).toEqual({ error: { code: 'not_found', reason: 'wrong_scope' } })
      expect((await put('brand', key, { value: true, ifRev: 0 }).res).status, key).toBe(200)
      expect((await put('brand', key, { value: 'on', ifRev: 1 }).res).status, key).toBe(400)
      expect((await put('brand', key, { value: false, ifRev: 1 }).res).status, key).toBe(200)
    }
  })
  it("the owner rule: a person's own settings only (the handler names the caller as owner)", async () => {
    const principal = personPrincipal(admin, 'admin')
    const gate = objectGate(principal, personalRow, 1_800_000_000_000)
    const { c } = ctx(stores, principal, { method: 'PUT', path: '/api/settings/personal/g:theme', params: { key: 'g:theme' }, body: { value: 'Light', ifRev: 0 } })
    c.access = { requireObject: gate.requireObject }
    expect((await PUT.personal(c)).status).toBe(200)
    expect(gate.passed).toBe(true)
  })
})

describe('an Admin holds every technical setting (route 12)', () => {
  /** A valid value for a technical key's rule (every exact technical key, and an example of each id pattern). */
  const sample = (key: string): unknown => {
    const rule = settingRow(key)?.rule
    switch (rule?.t) {
      case 'enum': return rule.values[rule.values.length - 1]
      case 'bool': return false
      case 'text': return 'Example text'
      default: throw new Error(`no sample for ${key}`)
    }
  }
  const KEYS = SETTING_KEY_EXAMPLES.filter(k => settingRow(k)?.scope === 'technical')
  it('an Admin writes each one, with its one setting.changed line by the Admin', async () => {
    for (const key of KEYS) {
      const before = await lastLineId(db)
      expect(await json(put('technical', key, { value: sample(key), ifRev: 0 }).res), key).toMatchObject({ status: 200, body: { key, rev: 1, updatedBy: admin } })
      const lines = await linesSince(db, before)
      expect(lines.map(l => [l.actor_id, l.action, l.target_id]), key).toEqual([[admin, 'setting.changed', key]])
    }
  })
  it('a Member is refused each one (403 forbidden), and nothing is saved or logged', async () => {
    const before = await snapshot(db)
    for (const key of KEYS) expect(await json(put('technical', key, { value: sample(key), ifRev: 0 }, member, 'member').res), key).toEqual({ status: 403, body: { error: { code: 'forbidden' } } })
    expect(await snapshot(db)).toEqual(before)
  })
})

describe('the mark "members can approve", t:mcp_member_approve (Stage 2 S-40, PR #915 round 1)', () => {
  const KEY = 't:mcp_member_approve'
  it('is a brand setting only: the personal and technical routes refuse it, and write nothing', async () => {
    const before = await snapshot(db)
    expect(await json(put('personal', KEY, { value: 'mcp:notes', ifRev: 0 }, member, 'member').res)).toEqual({ status: 404, body: { error: { code: 'not_found', reason: 'wrong_scope' } } })
    expect(await json(put('personal', KEY, { value: 'mcp:notes', ifRev: 0 }, admin, 'admin').res)).toEqual({ status: 404, body: { error: { code: 'not_found', reason: 'wrong_scope' } } })
    expect(await json(techPut(KEY, { value: 'mcp:notes', ifRev: 0 }).res)).toEqual({ status: 404, body: { error: { code: 'not_found', reason: 'wrong_scope' } } })
    expect(await snapshot(db)).toEqual(before)
  })
  it("an Admin's change writes one setting.changed line by the Admin, with the tool's id as it is (audit-safe); a bad value writes nothing", async () => {
    let before = await lastLineId(db)
    expect(await json(put('brand', KEY, { value: 'mcp:notes', ifRev: 0 }).res)).toMatchObject({ status: 200, body: { key: KEY, value: 'mcp:notes', rev: 1 } })
    let lines = await linesSince(db, before)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ actor_id: admin, action: 'setting.changed', target_id: KEY })
    expect(JSON.parse(lines[0].args_json)).toEqual({ scope: 'brand', key: KEY, value: 'mcp:notes' })
    before = await lastLineId(db)
    expect(await json(put('brand', KEY, { value: null, ifRev: 1 }).res)).toMatchObject({ status: 200, body: { value: null, rev: 2 } })
    lines = await linesSince(db, before)
    expect(lines).toHaveLength(1)
    expect(JSON.parse(lines[0].args_json)).toEqual({ scope: 'brand', key: KEY, value: null })
    const unchanged = await snapshot(db)
    for (const bad of ['shopify:store', 'mcp:Notes', 'notes', true, 'mcp:a']) expect((await json(put('brand', KEY, { value: bad, ifRev: 2 }).res)).status, String(bad)).toBe(400)
    expect(await snapshot(db)).toEqual(unchanged)
  })
})

describe('the tools the store check leaves out, t:check_off', () => {
  const KEY = 't:check_off'
  it('a Member can read it and never change it: 403 forbidden on route 10, nothing saved, no line', async () => {
    expect(await json(put('brand', KEY, { value: 'stripe', ifRev: 0 }).res)).toMatchObject({ status: 200, body: { key: KEY, value: 'stripe', rev: 1 } })
    const before = await snapshot(db)
    const line = await lastLineId(db)
    for (const value of ['klaviyo', '', null]) expect(await json(put('brand', KEY, { value, ifRev: 1 }, member, 'member').res), String(value)).toEqual({ status: 403, body: { error: { code: 'forbidden' } } })
    expect(await json(put('personal', KEY, { value: 'klaviyo', ifRev: 0 }, member, 'member').res)).toEqual({ status: 404, body: { error: { code: 'not_found', reason: 'wrong_scope' } } })
    expect(await snapshot(db)).toEqual(before)
    expect(await linesSince(db, line)).toEqual([])
    const { c } = ctx(stores, personPrincipal(member, 'member'), { method: 'GET', path: '/api/settings/brand' })
    const listed = (await json(GET.brand(c))).body as { items: { key: string; value: unknown }[] }
    expect(listed.items.find(i => i.key === KEY)?.value).toBe('stripe')
  })
  it("an Admin's change is logged as it is; Shopify, a tool the check has no kinds for and a repeat are refused, and write nothing", async () => {
    const before = await lastLineId(db)
    expect(await json(put('brand', KEY, { value: 'stripe\nklaviyo', ifRev: 0 }).res)).toMatchObject({ status: 200, body: { key: KEY, value: 'stripe\nklaviyo', rev: 1 } })
    const lines = await linesSince(db, before)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ actor_id: admin, action: 'setting.changed', target_id: KEY })
    expect(JSON.parse(lines[0].args_json)).toEqual({ scope: 'brand', key: KEY, value: 'stripe\nklaviyo' })
    const unchanged = await snapshot(db)
    for (const bad of ['shopify', 'stripe\nshopify', 'slack', 'stripe\nstripe', 'Stripe', 'mcp:payments', true]) expect((await json(put('brand', KEY, { value: bad, ifRev: 1 }).res)).status, String(bad)).toBe(400)
    expect(await snapshot(db)).toEqual(unchanged)
  })
})

describe('a demotion between the route\'s check and the write (failure 8, PR #915 GPT H4)', () => {
  /** The admin's own row changed after the route let them through as an Admin (their principal still says admin). */
  const lower = async (how: 'demoted' | 'removed') => {
    const k = uniq()
    const other = await person(stores, { email: `adm2-${k}@example.test`, subject: `sadm2-${k}`, role: 'admin' })
    const rev = (await stores.members.get(admin))!.rev
    const at = { actorId: other, requestId: `r-${k}`, nowMs: 1_800_000_000_000 }
    const done = how === 'demoted' ? await stores.members.changeRole({ id: admin, role: 'member', ifRev: rev }, at) : await stores.members.remove({ id: admin, ifRev: rev }, at)
    expect(done).toHaveProperty('ok')
  }

  for (const how of ['demoted', 'removed'] as const) {
    it(`${how}: a brand write (the mark, the time zone) and a model switch are 403 forbidden, nothing saved, no line`, async () => {
      await lower(how)
      for (const [scope, key, value] of [['brand', 't:mcp_member_approve', 'mcp:notes'], ['brand', 'g:tz', 'Europe/Paris'], ['technical', 'tm:sonnet:on', 'off']] as const) {
        const before = await snapshot(db)
        const line = await lastLineId(db)
        const r = await json(put(scope, key, { value, ifRev: 0 }).res)
        expect(r, key).toEqual({ status: 403, body: { error: { code: 'forbidden' } } })
        expect(await snapshot(db), key).toEqual(before)
        expect(await linesSince(db, line), key).toEqual([])
      }
    })
  }
})

describe('ifRev (failure 3)', () => {
  it('two writes with the same ifRev: one applies, the other is a conflict with the current record', async () => {
    for (const [scope, key, a, b] of [['brand', 's:alert', '80%', '90%'], ['personal', 'g:name', 'Ann Example', 'Bo Example']] as const) {
      const who = scope === 'personal' ? member : admin
      const role = scope === 'personal' ? 'member' : 'admin'
      const start = key === 'g:name' ? (await stores.members.get(who))!.rev : 0
      const first = await json(put(scope, key, { value: a, ifRev: start }, who, role).res)
      expect(first.status, key).toBe(200)
      const second = await json(put(scope, key, { value: b, ifRev: start }, who, role).res)
      expect(second, key).toEqual({ status: 409, body: { error: { code: 'conflict', current: first.body } } })
    }
  })
  it('a reset to null bumps rev, and an old ifRev never matches again', async () => {
    const w = (value: unknown, ifRev: number) => json(put('brand', 'm:ask', { value, ifRev }).res)
    expect((await w(true, 0)).body).toMatchObject({ value: true, rev: 1 })
    expect((await w(null, 1)).body).toMatchObject({ value: null, rev: 2 })
    expect((await w(false, 0)).status).toBe(409)
    expect((await w(false, 1)).status).toBe(409)
    expect((await w(false, 2)).body).toMatchObject({ value: false, rev: 3 })
  })
  it('a missing ifRev or a bad value is 400 invalid', async () => {
    for (const body of [{ value: true }, { value: 'yes', ifRev: 0 }, { ifRev: 0 }, { value: true, ifRev: -1 }, { value: true, ifRev: 0, extra: 1 }]) {
      expect(await json(put('brand', 'm:ask', body).res)).toEqual({ status: 400, body: { error: { code: 'invalid' } } })
    }
  })
})

describe('redaction (failure 4)', () => {
  const redactedKeys = [['personal', 'g:name'], ['technical', 'g:mode']] as const
  const valueArb = fc.oneof(fc.string({ minLength: 1, maxLength: 80 }), fc.emailAddress().filter(e => e.length <= 80), fc.constantFrom('Dana Kim', 'dana@northline.example'))
    .filter(v => v.trim().length > 0)
  test.prop([fc.constantFrom(...redactedKeys), valueArb], { numRuns: 10 })('a key that is not audit-safe keeps only its length and hash', async ([scope, key], raw) => {
    expect(settingSpec(key)!.auditSafe).toBe(false)
    const before = await lastLineId(db)
    const ifRev = key === 'g:name' ? (await stores.members.get(member))!.rev : (await stores.settings.list('brand', scope)).find(r => r.key === key)?.rev ?? 0
    const res = scope === 'personal' ? put(scope, key, { value: raw, ifRev }, member, 'member').res : techPut(key, { value: raw, ifRev }).res
    const out = await json(res)
    expect(out.status).toBe(200)
    const value = out.body.value as string
    const lines = await linesSince(db, before)
    expect(lines).toHaveLength(1)
    const args = JSON.parse(lines[0].args_json)
    const expected = { scope, key, redacted: await redact(HASH_KEY, value) }
    expect(args).toEqual(expected)
    // The raw text must not appear in the line, unless it's already part of the line's own parts (the value "name" is in
    // the key "g:name", a hex value can be in the hash): the toEqual above already rules out any extra field.
    const needle = JSON.stringify(value).slice(1, -1)
    if (value.length >= 4 && !JSON.stringify(expected).includes(needle)) expect(lines[0].args_json).not.toContain(needle)
  })
  it('no email appears in any line', async () => {
    const rows = await linesSince(db, 0)
    for (const l of rows) expect(l.args_json).not.toMatch(/@example\.test/)
  })
})

describe('one write, one line (failure 5)', () => {
  type W = { scope: SettingScope; key: string; value: unknown; stale: boolean; as: 'admin' | 'member' }
  const writeArb: fc.Arbitrary<W> = fc.oneof(
    fc.record({ scope: fc.constant('brand' as const), key: fc.constantFrom('m:ask', 's:alert', 'a:0'), value: fc.constantFrom<unknown>(true, '80%', 'anyone', 'm_nobody', null, 'bad'), stale: fc.boolean(), as: fc.constantFrom('admin' as const, 'member' as const) }),
    fc.record({ scope: fc.constant('personal' as const), key: fc.constantFrom('g:theme', 'g:name'), value: fc.constantFrom<unknown>('Dark', '#ops', 'Lee Example', null, 7), stale: fc.boolean(), as: fc.constant('member' as const) }),
  )
  test.prop([fc.array(writeArb, { minLength: 1, maxLength: 10 })], { numRuns: 40 })('the log grows by one line per change that applied, none otherwise; the actor is the writer', async writes => {
    for (const w of writes) {
      const who = w.as === 'admin' ? admin : member
      const owner = w.scope === 'personal' ? who : 'brand'
      const current = w.key === 'g:name' ? (await stores.members.get(who))!.rev : (await stores.settings.list(owner, w.scope)).find(r => r.key === w.key)?.rev ?? 0
      const before = await lastLineId(db)
      const out = await json(put(w.scope, w.key, { value: w.value, ifRev: w.stale ? current + 1 : current }, who, w.as).res)
      const lines = await linesSince(db, before)
      expect(lines).toHaveLength(out.status === 200 ? 1 : 0)
      if (out.status === 200) expect(lines[0]).toMatchObject({ actor_id: who, action: 'setting.changed', target_id: w.key })
    }
  })
})

describe('one transaction (failure 6)', () => {
  it('a failed audit line leaves every setting write unapplied', async () => {
    const broken = openStores(env, brokenAudit)
    await put('brand', 's:alert', { value: '80%', ifRev: 0 }).res
    const cases: (() => Promise<Response>)[] = [
      () => put('brand', 's:alert', { value: '90%', ifRev: 1 }, admin, 'admin', broken).res,
      () => put('brand', 'g:tz', { value: 'Europe/Paris', ifRev: 0 }, admin, 'admin', broken).res,
      () => put('personal', 'g:name', { value: 'Never Example', ifRev: 2 }, member, 'member', broken).res,
      () => techPut('stage', { value: 'Run', ifRev: 0 }, broken).res,
    ]
    for (const run of cases) {
      const before = await snapshot(db)
      await expect(run()).rejects.toThrow()
      expect(await snapshot(db)).toEqual(before)
    }
  })
})

describe('approvers (failure 7)', () => {
  it('takes anyone or an open person row, nothing else', async () => {
    expect((await json(put('brand', 'a:0', { value: member, ifRev: 0 }).res)).status).toBe(200)
    expect(await json(put('brand', 'a:1', { value: 'm_nobody', ifRev: 0 }).res)).toEqual({ status: 400, body: { error: { code: 'invalid' } } })
    expect(await json(put('brand', 'a:1', { value: 'm_system', ifRev: 0 }).res)).toEqual({ status: 400, body: { error: { code: 'invalid' } } })
    expect((await json(put('brand', 'a:1', { value: 'anyone', ifRev: 0 }).res)).status).toBe(200)
  })
})

describe('reads', () => {
  it('brand and technical share an owner but list only their own scope', async () => {
    await put('brand', 'g:tz', { value: 'Europe/Paris', ifRev: 0 }).res
    await techPut('stage', { value: 'Act', ifRev: 0 }).res
    const brand = await json(GET.brand(ctx(stores, personPrincipal(member, 'member'), { path: '/api/settings/brand' }).c))
    const tech = await json(GET.technical(ctx(stores, personPrincipal(member, 'member'), { path: '/api/settings/technical' }).c))
    expect((brand.body.items as { key: string }[]).map(i => i.key)).toEqual(['g:tz'])
    expect((tech.body.items as { key: string }[]).map(i => i.key)).toEqual(['stage'])
  })
  it('the brand list says whether images can be made, as the image maker itself finds, without calling a model (failure 9)', async () => {
    let runs = 0
    const AI = { gateway: () => ({ getUrl: async () => 'https://gateway.example.test/openrouter' }) }
    const send = (async () => { runs++; return new Response('{}') }) as typeof fetch
    for (const [bindings, ready] of [[{}, false], [{ AI }, false], [{ AI_GATEWAY_ID: 'gw' }, false], [{ AI, AI_GATEWAY_ID: '', AI_GATEWAY_TOKEN: 't' }, false], [{ AI, AI_GATEWAY_ID: 'gw' }, false], [{ AI, AI_GATEWAY_ID: 'gw', AI_GATEWAY_TOKEN: 't' }, true]] as const) {
      const { c } = ctx(stores, personPrincipal(member, 'member'), { path: '/api/settings/brand' })
      runs = 0
      const read = await json(getBrandSettings({ ...c, env: bindings as unknown as Parameters<typeof getBrandSettings>[0]['env'] }))
      expect(read.body.imagesReady, JSON.stringify(bindings)).toBe(ready)
      expect(runs).toBe(0)
      const made = imageUpstream(bindings, send)({}, { signal: new AbortController().signal, meta: { turnId: 't_1' }, route: 'gateway', timeoutMs: 60_000 })
      if (ready) await expect(made).resolves.toBeInstanceOf(Response)
      else await expect(made).rejects.toBeInstanceOf(PreSendError)
      expect(runs).toBe(ready ? 1 : 0)
    }
    expect((await json(GET.technical(ctx(stores, personPrincipal(member, 'member'), { path: '/api/settings/technical' }).c))).body).not.toHaveProperty('imagesReady')
  })
  it("the brand list says how many pictures a model made today, and counts neither yesterday's nor a person's own files", async () => {
    const today = async () => (await json(GET.brand(ctx(stores, personPrincipal(member, 'member'), { path: '/api/settings/brand' }).c))).body.imagesToday
    expect(await today()).toBe(0)
    await db.prepare("INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES ('c_1', ?, 'Pictures', 1, 1)").bind(member).run()
    const file = (id: string, model: string | null, atMs: number) => db.prepare("INSERT INTO chat_files (id, chat_id, kind, path, name, content_type, bytes, sha256, r2_key, state, turn_id, created_by, created_at_ms, ai_model) VALUES (?, 'c_1', 'output', ?, ?, 'image/png', 1, '', ?, 'saved', 't_1', NULL, ?, ?)").bind(id, `outputs/${id}`, id, `files/c_1/${id}`, atMs, model).run()
    await file('f_a', 'meta/muse-image-2.0', Date.now())
    await file('f_b', 'recraft/remove-background', Date.now())
    await file('f_c', 'meta/muse-image-2.0', dayFrom(Date.now()) - 1)
    await file('f_d', null, Date.now())
    expect(await today()).toBe(2)
  })
})
