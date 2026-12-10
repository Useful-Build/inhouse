// A connection's record (connections/record.ts). Ways it could go wrong, written first: a changed
// binding keeps the old credential, or keeps the generation (an era cache, a confirm or an in-flight call would then
// carry over); a learned era or a settings change bumps the generation (every confirm lost for nothing); a tombstone
// lets the generation go back; the snapshot's cap (500 tools) doesn't hold on the stored record itself.
import { describe, expect, it } from 'vitest'
import { fc, test } from '@fast-check/vitest'
import { CONNECTION_CAPS } from '../index/contract'
import {
  bindingGenOf, checkRecord, checkTransition, confirmHolds, connectTimeOf, ConnectionRecordSchema, hiddenNow, isStoredConnection, upgraded, preparedRecord, rebound, bindingOf, tombstoneOf, withCredential, withoutCredential, withPolicy, withSnapshot, withStepUp,
  type ConnectionRecord, type ConnectionToolRecord,
} from './record'
import { signedIn } from '../oauth/flow'
import { binding, START_MS } from './testing/kit'

const ENVELOPE = { kid: 'k1', iv: 'aaaaaaaaaaaaaaaa', ct: 'bbbbbbbbbbbbbbbbbbbbbbbb' }

const fresh = (input = binding()) => preparedRecord({ slug: 'helpdesk', input, memberId: 'mem_1', nowMs: START_MS, after: null })
const held = (): ConnectionRecord => ({ ...fresh(binding(undefined, { path: 'key' })), key: ENVELOPE, client: ENVELOPE, token: ENVELOPE, refresh: ENVELOPE, state: 'live' })

function tool(i: number, mode: ConnectionToolRecord['mode'] = 'new'): ConnectionToolRecord {
  const hash = i.toString(16).padStart(64, '0')
  return { name: `t${i}`, hubName: `helpdesk_t${i}`, title: null, description: '', inputSchema: { type: 'object' }, readOnlyHint: null, defHash: hash, mode, confirmedHash: mode === 'new' ? null : hash, confirmedGen: mode === 'new' ? null : 1, hidden: null }
}

describe('a record is whole and checked', () => {
  it('a prepared record has every field, untrusted, no credential, generation 1, waiting for its credential', () => {
    const r = fresh(binding(undefined, { path: 'signin' }))
    expect(checkRecord(r)).toEqual({ ok: true })
    // Every field but the two a first sign-in sets (`workspace` for a pinned server, and `signedInAtMs`), a personal
    // connection's `owner` (this one is everyone's), `notStored` (only a list past the snapshot's caps sets it) and
    // `stepUp`, which only a call a server refused for a scope sets, and `bindingGen`, which only a new sign-in, a new key
    // or a disconnect sets (the binding began before the generation then).
    expect(Object.keys(r).sort()).toEqual(Object.keys(ConnectionRecordSchema.shape).filter(k => !['workspace', 'signedInAtMs', 'owner', 'notStored', 'stepUp', 'bindingGen'].includes(k)).sort())
    expect(r).toMatchObject({ generation: 1, policyRev: 1, trusted: false, key: null, client: null, token: null, refresh: null, tools: [], state: 'waiting_signin' })
  })

  it('a record missing any field fails the check', () => {
    const r = fresh() as Record<string, unknown>
    for (const k of Object.keys(r)) {
      const { [k]: _, ...partial } = r
      expect(checkRecord(partial as unknown as ConnectionRecord).ok, k).toBe(false)
    }
  })

  it('addresses are kept in one spelling, so the destination rule compares exact strings', () => {
    const r = fresh(binding('https://Modern.MCP-Fixtures.example.com:443/open/mcp'))
    expect(r.binding.destinations!.mcp).toBe('https://modern.mcp-fixtures.example.com/open/mcp')
  })
})

describe('a changed binding makes a new generation and drops the credential', () => {
  const addresses = ['https://a.example.com/mcp', 'https://b.example.com/mcp', 'https://a.example.com/other', 'https://a.example.com:8443/mcp']
  const arbBinding = fc.record({
    mcp: fc.constantFrom(...addresses),
    path: fc.constantFrom('none' as const, 'signin' as const, 'key' as const),
    token: fc.constantFrom(null, 'https://login.example.com/token', 'https://login.example.com/token2'),
    settings: fc.constantFrom<Record<string, string>>({}, { plain_tools: 'yes' }),
  }).map(b => binding(b.mcp, { path: b.path, extra: { token: b.token }, settings: b.settings }))

  test.prop([arbBinding, arbBinding])('generation moves exactly when the binding changes, and then every credential is gone', (a, b) => {
    const r = { ...held(), binding: bindingOf(a) }
    const next = rebound(r, bindingOf(b))
    const changed = JSON.stringify({ ...bindingOf(a), settings: {} }) !== JSON.stringify({ ...bindingOf(b), settings: {} })
    if (!changed) {
      expect(next).toBe(r)
      return
    }
    expect(next.generation).toBe(r.generation + 1)
    expect(next.policyRev).toBeGreaterThan(r.policyRev)
    expect([next.key, next.client, next.token, next.refresh]).toEqual([null, null, null, null])
    expect(next.list).toBeNull()
    expect(next.state).not.toBe('live')
    // The settings are policy and stay the record's own; the era is learned again.
    expect(next.binding.settings).toEqual(r.binding.settings)
    expect(next.binding.era).toBeNull()
    // The binding begins in the new generation (stored as no `bindingGen`), so no confirm made before it holds.
    expect(next).not.toHaveProperty('bindingGen')
    expect(bindingGenOf(next)).toBe(next.generation)
    expect(checkRecord(next)).toEqual({ ok: true })
  })

  it('a learned era or a settings change is not a binding change', () => {
    const r = held()
    expect(rebound(r, { ...r.binding, era: 'modern' })).toBe(r)
    const s = withPolicy(r, { settings: { plain_tools: 'yes' } })
    expect(s.generation).toBe(r.generation)
    expect(s.policyRev).toBe(r.policyRev + 1)
    expect(s.key).toEqual(ENVELOPE)
  })

  it('a credential set is a new generation; a policy change is a new policyRev only, and only when something changed', () => {
    const r = fresh(binding(undefined, { path: 'key' }))
    expect(withCredential(r, 'key', ENVELOPE, 'needs_review')).toMatchObject({ generation: 2, policyRev: 1, key: ENVELOPE, state: 'needs_review' })
    // A list fetched under the old credential isn't fresh for the new one.
    const listed = { ...r, list: { fetchedAtMs: START_MS, ttlMs: 60_000, complete: true } }
    expect(withCredential(listed, 'key', ENVELOPE, 'live').list).toBeNull()
    expect(withPolicy(r, { paused: true })).toMatchObject({ generation: 1, policyRev: 2, paused: true })
    expect(withPolicy(r, { trusted: true })).toMatchObject({ generation: 1, policyRev: 2, trusted: true })
    expect(withPolicy(r, { paused: false, trusted: false, settings: {} })).toBe(r)
  })

  it('a tombstone is past every generation and policy revision the record had, and holds no credential', () => {
    const r = held()
    const t = tombstoneOf(r, 'removed', START_MS, false)
    expect(t.generation).toBeGreaterThan(r.generation)
    expect(t.policyRev).toBeGreaterThan(r.policyRev)
    expect(Object.keys(t)).not.toContain('key')
    expect(checkRecord(t)).toEqual({ ok: true })
    // A prepare after an abandoned one continues its generation.
    expect(preparedRecord({ slug: 'helpdesk', input: binding(), memberId: 'm', nowMs: 1, after: t }).generation).toBe(t.generation + 1)
  })
})

describe('the scopes a refused call named (`stepUp`)', () => {
  it('are added once, in order, never past 40, and the same record comes back when none is new', () => {
    const r = held()
    const once = withStepUp(r, ['b:write', 'a:write'])
    expect(once.stepUp).toEqual(['b:write', 'a:write'])
    expect(withStepUp(once, ['a:write'])).toBe(once)
    expect(withStepUp(once, ['c:write', 'b:write']).stepUp).toEqual(['b:write', 'a:write', 'c:write'])
    const full = withStepUp(r, Array.from({ length: 45 }, (_, i) => `s${i}`))
    expect(full.stepUp).toHaveLength(40)
    expect(checkRecord(full)).toEqual({ ok: true })
  })

  it('keep scope tokens only: a stored one that isn\'t is a record refused', () => {
    expect(withStepUp(held(), ['ok', 'has space', '"quoted"', 'back\\slash', '']).stepUp).toEqual(['ok'])
    expect(ConnectionRecordSchema.safeParse({ ...held(), stepUp: ['has space'] }).success).toBe(false)
    expect(ConnectionRecordSchema.safeParse({ ...held(), stepUp: [] }).success).toBe(false)
  })

  it('go with a changed binding (another server\'s scopes), and stay through a disconnect', () => {
    const r = withStepUp(held(), ['notes:write'])
    expect(rebound(r, bindingOf(binding('https://b.example.com/mcp'))).stepUp).toBeUndefined()
    expect(withoutCredential(r).stepUp).toEqual(['notes:write'])
  })
})

describe('a pinned workspace (Slack\'s team, manifests/types.ts `pinTeam`) never changes', () => {
  it('set once, it stays: another, or none, is refused; a record with none may take one', () => {
    const prev: ConnectionRecord = { ...fresh(), workspace: 'T0TEST0001' }
    expect(checkRecord(prev)).toEqual({ ok: true })
    const signedInAgain = withCredential(prev, 'token', ENVELOPE, 'live')
    expect(checkTransition(prev, { ...signedInAgain, workspace: 'T0TEST0002' })).toEqual({ ok: false, reason: 'another workspace' })
    const { workspace: _, ...none } = signedInAgain
    expect(checkTransition(prev, none)).toEqual({ ok: false, reason: 'another workspace' })
    expect(checkTransition(prev, withoutCredential(prev))).toEqual({ ok: true })
    expect(checkTransition(fresh(), { ...fresh(), workspace: 'T0TEST0001' })).toEqual({ ok: true })
    expect(checkRecord({ ...fresh(), workspace: 'not a team' }).ok).toBe(false)
  })
})

describe('the connect time (`signedInAtMs`) never goes back', () => {
  it('a later one is taken; an earlier one, or none once set, is refused; a disconnect keeps it; before any, the prepare\'s', () => {
    const prev: ConnectionRecord = { ...fresh(), signedInAtMs: START_MS + 10 }
    expect(checkRecord(prev)).toEqual({ ok: true })
    expect(connectTimeOf(prev)).toBe(START_MS + 10)
    expect(connectTimeOf(fresh())).toBe(fresh().preparedAtMs)
    const signedInAgain = withCredential(prev, 'token', ENVELOPE, 'live')
    expect(checkTransition(prev, { ...signedInAgain, signedInAtMs: START_MS + 11 })).toEqual({ ok: true })
    expect(checkTransition(prev, { ...signedInAgain, signedInAtMs: START_MS + 9 })).toEqual({ ok: false, reason: 'connect time went back' })
    const { signedInAtMs: _, ...none } = signedInAgain
    expect(checkTransition(prev, none)).toEqual({ ok: false, reason: 'connect time went back' })
    expect(withoutCredential(prev).signedInAtMs).toBe(START_MS + 10)
    expect(checkRecord({ ...fresh(), signedInAtMs: -1 }).ok).toBe(false)
  })
})

describe('caps: a snapshot holds 500 tools, and every one of them may be confirmed', () => {
  it('500 tools store; 501 are refused, by withSnapshot and by the record check', () => {
    const r = fresh()
    const list = { fetchedAtMs: START_MS, ttlMs: 60_000, complete: true }
    const atCap = Array.from({ length: CONNECTION_CAPS.snapshotTools }, (_, i) => tool(i))
    expect(atCap).toHaveLength(500)
    const ok = withSnapshot(r, atCap, list)
    expect(ok.ok).toBe(true)
    expect(ok.ok && checkRecord(ok.record)).toEqual({ ok: true })
    const over = [...atCap, tool(atCap.length)]
    expect(withSnapshot(r, over, list)).toEqual({ ok: false, reason: 'snapshot_cap' })
    expect(checkRecord({ ...r, tools: over }).ok).toBe(false)
  })

  it('every tool in a full snapshot may be confirmed, a read, a write or one that asks: no second cap sits under the first', () => {
    const r = fresh()
    const list = { fetchedAtMs: START_MS, ttlMs: 60_000, complete: true }
    const tools = Array.from({ length: CONNECTION_CAPS.snapshotTools }, (_, i) => tool(i, (['read', 'write', 'ask'] as const)[i % 3]))
    const ok = withSnapshot(r, tools, list)
    expect(ok.ok).toBe(true)
    expect(ok.ok && checkRecord(ok.record)).toEqual({ ok: true })
  })

  it('the count of tools a list left out is a whole number above 0, or absent', () => {
    expect(checkRecord({ ...fresh(), notStored: 3 })).toEqual({ ok: true })
    for (const bad of [0, -1, 1.5]) expect(checkRecord({ ...fresh(), notStored: bad }).ok, String(bad)).toBe(false)
  })

  it('a tool hidden as rejected is a record the check takes (#659: M4-H keeps it, counted, never listed)', () => {
    expect(checkRecord({ ...fresh(), tools: [{ ...tool(1), hidden: 'rejected' }] })).toEqual({ ok: true })
  })
})

describe('#734 item 2: a write is checked against what it replaces, not only its shape', () => {
  const r = (): ConnectionRecord => ({ ...fresh(binding(undefined, { path: 'key' })), listed: true })
  const other = binding('https://other.example.com/mcp', { path: 'key' })

  it('a changed binding needs a newer generation and no credential at all', () => {
    const prev = { ...r(), key: ENVELOPE }
    const moved = { ...prev, binding: bindingOf(other) }
    expect(checkTransition(prev, moved)).toEqual({ ok: false, reason: 'binding changed in place' })
    expect(checkTransition(prev, { ...moved, generation: prev.generation + 1 })).toEqual({ ok: false, reason: 'binding changed in place' })
    // Control: the helper drops every credential and bumps the generation.
    expect(checkTransition(prev, rebound(prev, bindingOf(other)))).toEqual({ ok: true })
  })

  it('a changed policy (trust, pause, the settings, a tool\'s mode or whether it is confirmed) needs a newer policyRev; an update\'s new hash doesn\'t', () => {
    const prev = { ...r(), tools: [tool(1, 'read')] }
    const changes: [string, ConnectionRecord][] = [
      ['trusted', { ...prev, trusted: true }],
      ['paused', { ...prev, paused: true }],
      ['settings', { ...prev, binding: { ...prev.binding, settings: { plain_tools: 'on' } } }],
      ['mode', { ...prev, tools: [{ ...tool(1, 'read'), mode: 'off' }] }],
      ['mode to Ask each time', { ...prev, tools: [{ ...tool(1, 'read'), mode: 'ask' }] }],
      ['a confirm dropped to none', { ...prev, tools: [{ ...tool(1, 'read'), confirmedHash: null }] }],
      ['a confirm dropped', { ...prev, tools: [] }],
    ]
    for (const [name, next] of changes) {
      expect(checkTransition(prev, next), name).toEqual({ ok: false, reason: 'policy changed in place' })
      expect(checkTransition(prev, { ...next, policyRev: prev.policyRev + 1 }), name).toEqual({ ok: true })
    }
    // Controls: the helper bumps it; a new unreviewed tool, a learned era or a new credential is not a policy change.
    expect(checkTransition(prev, withPolicy(prev, { trusted: true }))).toEqual({ ok: true })
    expect(checkTransition(prev, { ...prev, tools: [tool(1, 'read'), tool(2)] })).toEqual({ ok: true })
    expect(checkTransition(prev, { ...prev, binding: { ...prev.binding, era: 'modern' } })).toEqual({ ok: true })
    expect(checkTransition(prev, withCredential(prev, 'key', ENVELOPE, 'needs_review'))).toEqual({ ok: true })
    // A confirm that only moved to the tool's new hash (a server's update) is the same policy: no revision is spent, so no
    // approved write pinned to it is stopped.
    expect(checkTransition(prev, { ...prev, tools: [{ ...tool(1, 'read'), defHash: 'f'.repeat(64), confirmedHash: 'f'.repeat(64) }] })).toEqual({ ok: true })
  })

  it('a binding the gateway\'s prepare would refuse fails checkRecord (a private address, a credential address shared)', () => {
    const ok = fresh(binding(undefined, { path: 'signin', extra: { token: 'https://login.example.com/token' } }))
    expect(checkRecord(ok)).toEqual({ ok: true })
    expect(checkRecord({ ...ok, binding: { ...ok.binding, destinations: { ...ok.binding.destinations!, token: 'https://10.0.0.7/token' } } })).toEqual({ ok: false, reason: 'binding refused' })
    expect(checkRecord({ ...ok, binding: { ...ok.binding, destinations: { ...ok.binding.destinations!, token: ok.binding.destinations!.mcp } } })).toEqual({ ok: false, reason: 'binding refused' })
  })

  it('a new credential, or none, doesn\'t inherit the old generation\'s list backoff', () => {
    const prev = { ...r(), lastError: { code: 'rate_limited' as const, atMs: START_MS } }
    expect(withCredential(prev, 'key', ENVELOPE, 'needs_review').lastError).toBeNull()
    expect(withoutCredential(prev).lastError).toBeNull()
  })
})

describe('version 4: Ask each time is a confirmed write mode, and a version 3 record still reads', () => {
  it('a version 3 record reads as version 4 with its writes on Ask each time (never On), a tombstone unchanged, and a transition from it checks', () => {
    const v4 = { ...fresh(), tools: [tool(1, 'ask'), tool(2, 'read')] }
    // Stored before version 4, when every confirmed write asked on each call.
    const v3 = { ...v4, v: 3 as const, tools: [tool(1, 'write'), tool(2, 'read')] }
    expect(isStoredConnection(v3)).toBe(true)
    expect(upgraded(v3)).toEqual(v4)
    expect(checkTransition(v3, v4)).toEqual({ ok: true })
    // Turning it On is an Admin's confirm, with its policy revision; in place it is refused.
    expect(checkTransition(v3, { ...v4, tools: [tool(1, 'write'), tool(2, 'read')] })).toEqual({ ok: false, reason: 'policy changed in place' })
    const tomb = tombstoneOf(v4, 'removed', START_MS, false)
    expect(upgraded({ ...tomb, v: 3 as const })).toEqual(tomb)
    // Anything else is not a stored connection: no silent read of a version this hub doesn't know.
    for (const v of [2, 5]) expect(isStoredConnection({ ...v4, v }), String(v)).toBe(false)
  })

  it('a record written now is version 4, so a hub that knows only version 3 refuses it rather than misreading Ask', () => {
    expect(fresh().v).toBe(4)
    expect(tombstoneOf(fresh(), 'removed', START_MS, false).v).toBe(4)
  })
})

describe('a new sign-in or key keeps every confirm; a binding change or a remove ends them', () => {
  const confirmed = (r: ConnectionRecord): ConnectionRecord => ({ ...r, tools: [tool(1, 'read'), tool(2, 'ask')].map(t => ({ ...t, confirmedGen: r.generation })) })
  const holds = (r: ConnectionRecord) => r.tools.map(t => [confirmHolds(r, t), hiddenNow(r, t)])
  type Step = 'key' | 'signin' | 'disconnect'
  const step = (r: ConnectionRecord, s: Step, i: number): ConnectionRecord =>
    s === 'key' ? withCredential(r, 'key', ENVELOPE, 'needs_review') : s === 'signin' ? signedIn(r, ENVELOPE, null, START_MS + i) : withoutCredential(r)

  test.prop([fc.array(fc.constantFrom<Step>('key', 'signin', 'disconnect'), { minLength: 1, maxLength: 8 })])(
    'any run of new sign-ins, new keys and disconnects keeps every confirm and mode; each step checks, and a binding change then ends them all',
    steps => {
      let r = confirmed({ ...held(), token: null, refresh: null })
      const modes = r.tools.map(t => t.mode)
      for (const [i, s] of steps.entries()) {
        const next = step(r, s, i + 1)
        expect(checkTransition(r, next), s).toEqual({ ok: true })
        expect(next.generation).toBe(r.generation + 1)
        r = next
        expect(holds(r), s).toEqual([[true, null], [true, null]])
        expect(r.tools.map(t => t.mode)).toEqual(modes)
      }
      const moved = rebound(r, bindingOf(binding('https://elsewhere.example.com/mcp')))
      expect(checkTransition(r, moved)).toEqual({ ok: true })
      expect(holds(moved)).toEqual([[false, 'changed'], [false, 'changed']])
      // A sign-in under the new binding doesn't bring them back.
      expect(holds(withCredential(moved, 'key', ENVELOPE, 'needs_review'))).toEqual([[false, 'changed'], [false, 'changed']])
    },
  )

  it('a remove and a new prepare start with no confirm: the new binding begins after every generation the old one used', () => {
    const r = withCredential(confirmed(held()), 'key', ENVELOPE, 'live')
    const tomb = tombstoneOf(r, 'removed', START_MS + 1, false)
    const again = preparedRecord({ slug: 'helpdesk', input: binding(), memberId: 'mem_1', nowMs: START_MS + 2, after: tomb })
    expect(again.tools).toEqual([])
    expect(bindingGenOf(again)).toBe(again.generation)
    expect(again.generation).toBeGreaterThan(r.generation)
    expect(checkTransition(tomb, again)).toEqual({ ok: true })
    // A confirm carried across would not hold either.
    expect(r.tools.map(t => confirmHolds(again, t))).toEqual([false, false])
  })

  it('a record stored before `bindingGen` reads conservatively (only its own generation\'s confirms hold), then keeps them through a new sign-in', () => {
    const { bindingGen: _, ...stored } = confirmed(withCredential(held(), 'key', ENVELOPE, 'live'))
    const legacy: ConnectionRecord = { ...stored, tools: [...stored.tools, { ...tool(3, 'read'), confirmedGen: stored.generation - 1 }] }
    expect(checkRecord(legacy)).toEqual({ ok: true })
    // As before: a confirm from an older generation is `changed`, this generation's holds. Read as it is stored.
    expect(holds(legacy)).toEqual([[true, null], [true, null], [false, 'changed']])
    expect(upgraded(legacy)).toBe(legacy)
    expect(bindingGenOf(legacy)).toBe(legacy.generation)
    // Its next new key writes where the binding began, and the confirms that held still do.
    const rekeyed = withCredential(legacy, 'key', ENVELOPE, 'needs_review')
    expect(rekeyed.bindingGen).toBe(legacy.generation)
    expect(checkTransition(legacy, rekeyed)).toEqual({ ok: true })
    expect(holds(rekeyed)).toEqual([[true, null], [true, null], [false, 'changed']])
    // A new generation that drops it (a write that skipped `withBindingGen`) is refused, not taken as ending every review.
    const { bindingGen: _dropped, ...dropped } = rekeyed
    expect(checkTransition(legacy, dropped)).toEqual({ ok: false, reason: 'reviews moved in place' })
  })

  it('a connection never signed in again, given a new key or disconnected stores no `bindingGen`; one that was stores where its binding began', () => {
    const r = confirmed(held())
    expect(r).not.toHaveProperty('bindingGen')
    expect(withPolicy(r, { trusted: true })).not.toHaveProperty('bindingGen')
    const moved = rebound(withCredential(r, 'key', ENVELOPE, 'live'), bindingOf(binding('https://elsewhere.example.com/mcp')))
    expect(moved).not.toHaveProperty('bindingGen')
    for (const next of [withCredential(r, 'key', ENVELOPE, 'needs_review'), signedIn(r, ENVELOPE, null, START_MS + 1), withoutCredential(r)]) {
      expect(next.bindingGen).toBe(r.generation)
      expect(checkRecord(next)).toEqual({ ok: true })
    }
  })

  it('where the binding begins is checked: never past the generation, never moved under the same binding, never kept across a binding change', () => {
    const r = confirmed(held())
    expect(checkRecord({ ...r, bindingGen: r.generation + 1 })).toEqual({ ok: false, reason: expect.stringContaining('binding generation') })
    // The same binding: a new sign-in may not move it (that would end every review), nor carry it back.
    const next = withCredential(r, 'key', ENVELOPE, 'needs_review')
    expect(checkTransition(r, { ...next, bindingGen: next.generation })).toEqual({ ok: false, reason: 'reviews moved in place' })
    // A changed binding must begin after every generation the old one used.
    const moved = rebound(r, bindingOf(binding('https://elsewhere.example.com/mcp')))
    expect(checkTransition(r, { ...moved, bindingGen: bindingGenOf(r) })).toEqual({ ok: false, reason: 'reviews carried to another binding' })
    expect(checkTransition(r, { ...moved, bindingGen: undefined })).toEqual({ ok: true })
  })
})
