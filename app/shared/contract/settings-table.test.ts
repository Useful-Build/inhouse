// The settings table (plain data, settings-table.ts) against the zod registry built from it (settings.ts). The mock checks
// values with the table and the server with zod; they must say the same thing. Ways it can fail:
//  1. a value one accepts and the other refuses (a trim, a length bound, the money range, a member id, `anyone`);
//  2. a key one knows and the other doesn't, or the two put in different scopes;
//  3. an option list the table offers that the zod enum doesn't take;
//  4. the connected tool's id rule differs from connections.ts's, or `membersApproveTools` reads anything
//     but connections' ids (a set, joined by newlines) as the mark;
//  5. the store check's "Reads" setting takes Shopify or a tool the check has no problem kinds for, or its list drifts
//     from the check's own, or a stored value reads as anything but the tools it names.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { CHECK_OFF_SETTING, CHECK_OFF_TOOLS, CONNECTION_ID_PATTERN, CONNECTION_SET_MAX, EXACT_ROWS, checkToolsOff, meetsRule, membersApproveTools, settingRow } from './settings-table.ts'
import { CHECK_TOOLS, KIND_KEYS, PROBLEM_KINDS } from './today-kinds.ts'
import { ConnectionIdSchema } from './connections.ts'
import { MemberIdSchema } from './members.ts'
import { MEMBER_ID_PATTERN } from './settings-table.ts'
import { settingSpec } from './settings.ts'

const keys = [...Object.keys(EXACT_ROWS), 'tm:fable:effort', 'tm:fable:on', 'tm:fable:model', 'l:returns', 'a:0', 'a:12', 'a:01', 'p:m_sam', 'd:support', 'nope', 'r:x', 'l:daily']
const idChar = fc.constantFrom(...'abcxyzABCXYZ0189_-')
/** Valid member ids, plus near misses: too short, too long, a bad character, a wrong prefix. */
const memberIds = fc.oneof(
  fc.string({ unit: idChar, minLength: 1, maxLength: 64 }).map(s => `m_${s}`),
  fc.string({ unit: idChar, minLength: 65, maxLength: 70 }).map(s => `m_${s}`),
  fc.tuple(fc.string({ unit: idChar, maxLength: 8 }), fc.constantFrom(' ', '@', '.', '/', 'é'), fc.string({ unit: idChar, maxLength: 8 })).map(([a, b, c]) => `m_${a}${b}${c}`),
  fc.string({ unit: idChar, maxLength: 10 }).map(s => `x_${s}`), fc.constant('m_'), fc.constantFrom(`m_${'a'.repeat(63)}`, `m_${'a'.repeat(64)}`, `m_${'a'.repeat(65)}`),
)
const values = fc.oneof(
  memberIds,
  fc.string(), fc.boolean(), fc.constantFrom('on', 'off', 'fable', 'opus', 'anyone', 'm_sam', 'm_', '$320', '$300.50', '$0', '$100000', '$100001', '$1.5', '$0.24', '$0.25', '$100.00', '$100.01', '  x  ', '', ' ', 'x'.repeat(80), 'x'.repeat(81), 'Asia/Dubai', 'America/New_York', 'Mars/Olympus', 'mcp:notes', 'mcp:a', 'mcp:Notes', 'shopify:store', ' mcp:notes',
    'mcp:notes\nmcp:other', 'mcp:notes\nmcp:notes', 'mcp:notes\n', '\nmcp:notes', 'mcp:notes\nshopify:store', 'mcp:notes\r\nmcp:other',
    'stripe', 'stripe\nklaviyo', 'stripe\nstripe', 'shopify', 'stripe\nshopify', 'slack', 'stripe\n', 'Stripe'),
  fc.constantFrom(...Object.values(EXACT_ROWS).flatMap(r => (r.rule.t === 'enum' ? [...r.rule.values] : []))), fc.integer(), fc.constant(null),
)

describe('the table and the zod registry', () => {
  it('know the same keys, in the same scopes, with the same audit rule', () => {
    for (const k of keys) {
      const row = settingRow(k), spec = settingSpec(k)
      expect(row === null, k).toBe(spec === null)
      if (row && spec) expect([spec.scope, spec.auditSafe], k).toEqual([row.scope, row.auditSafe])
    }
  })
  test.prop([fc.constantFrom(...keys), values])('accept and refuse the same values', (key, value) => {
    const row = settingRow(key), spec = settingSpec(key)
    if (!row || !spec) return
    expect(meetsRule(row.rule, value), `${key} = ${JSON.stringify(value)}`).toBe(spec.value.safeParse(value).success)
  })
  test.prop([memberIds])('read a member id the same way (one pattern, one schema)', id => {
    expect(MEMBER_ID_PATTERN.test(id)).toBe(MemberIdSchema.safeParse(id).success)
    const row = settingRow('a:0'), spec = settingSpec('a:0')
    expect(meetsRule(row!.rule, id), id).toBe(spec!.value.safeParse(id).success)
  })
  const connectionIds = fc.oneof(fc.stringMatching(/^mcp:[a-z0-9A-Z_ -]{0,26}$/), fc.string(), fc.constantFrom(`mcp:${'a'.repeat(24)}`, `mcp:${'a'.repeat(25)}`, 'mcp:ab', 'mcp:1a'))
  test.prop([connectionIds])('read a connected tool\'s id the same way as connections.ts, and only that as a mark (failure 4)', id => {
    expect(CONNECTION_ID_PATTERN.test(id), id).toBe(ConnectionIdSchema.safeParse(id).success)
    expect(meetsRule(settingRow('t:mcp_member_approve')!.rule, id)).toBe(settingSpec('t:mcp_member_approve')!.value.safeParse(id).success)
    expect(membersApproveTools(id)).toEqual(ConnectionIdSchema.safeParse(id).success ? [id] : [])
  })
  test.prop([fc.array(connectionIds.filter(id => !id.includes('\n')), { maxLength: CONNECTION_SET_MAX + 2 })])('read a set of connected tools the same way, and as the mark only its valid ids (failure 4)', ids => {
    const text = ids.join('\n')
    const valid = ids.every(id => ConnectionIdSchema.safeParse(id).success) && new Set(ids).size === ids.length && ids.length <= CONNECTION_SET_MAX
    expect(meetsRule(settingRow('t:mcp_member_approve')!.rule, text), JSON.stringify(text)).toBe(valid || text === '')
    expect(settingSpec('t:mcp_member_approve')!.value.safeParse(text).success, JSON.stringify(text)).toBe(valid || text === '')
    expect(membersApproveTools(text)).toEqual([...new Set(ids.filter(id => ConnectionIdSchema.safeParse(id).success))])
  })
  it('the mark is a brand setting, logged as it is; anything but an id reads as none (failure 4)', () => {
    expect(settingRow('t:mcp_member_approve')).toEqual({ scope: 'brand', rule: { t: 'connections' }, auditSafe: true })
    for (const v of [undefined, null, true, false, 1, '', 'mcp:', { id: 'mcp:notes' }, ['mcp:notes']]) expect(membersApproveTools(v), String(v)).toEqual([])
    expect(membersApproveTools('mcp:notes\nmcp:other')).toEqual(['mcp:notes', 'mcp:other'])
  })
  const checkTools = fc.oneof(fc.constantFrom(...CHECK_TOOLS), fc.constantFrom('', ' ', 'Stripe', 'stripe ', 'mcp:stripe'), fc.string().filter(t => !t.includes('\n')))
  test.prop([fc.array(checkTools, { maxLength: 8 })])('read the store check\'s left-out tools the same way: never Shopify, never a tool it has no kinds for (failure 5)', tools => {
    const text = tools.join('\n')
    const valid = text === '' || (tools.every(t => (CHECK_OFF_TOOLS as readonly string[]).includes(t)) && new Set(tools).size === tools.length)
    expect(meetsRule(settingRow(CHECK_OFF_SETTING)!.rule, text), JSON.stringify(text)).toBe(valid)
    expect(settingSpec(CHECK_OFF_SETTING)!.value.safeParse(text).success, JSON.stringify(text)).toBe(valid)
    expect(checkToolsOff(text)).toEqual(CHECK_OFF_TOOLS.filter(t => tools.includes(t)))
  })
  it('the left-out tools are the check\'s own tools but the store, a brand setting logged as it is (failure 5)', () => {
    const withKinds = CHECK_TOOLS.filter(t => KIND_KEYS.some(k => PROBLEM_KINDS[k].tools.includes(t)))
    expect([...CHECK_OFF_TOOLS]).toEqual(withKinds.filter(t => t !== 'shopify'))
    expect(settingRow(CHECK_OFF_SETTING)).toEqual({ scope: 'brand', rule: { t: 'checktools' }, auditSafe: true })
    for (const v of [undefined, null, true, 1, '', 'shopify', ['stripe'], { stripe: true }]) expect(checkToolsOff(v), String(v)).toEqual([])
    expect(checkToolsOff('klaviyo\nstripe\nfuture-tool')).toEqual(['stripe', 'klaviyo'])
  })
  it('take every option a list rule offers', () => {
    for (const [k, row] of Object.entries(EXACT_ROWS)) {
      if (row.rule.t !== 'enum') continue
      for (const v of row.rule.values) expect(settingSpec(k)!.value.safeParse(v).success, `${k} = ${v}`).toBe(true)
      expect(meetsRule(row.rule, `${row.rule.values[0]}!`), k).toBe(false)
    }
  })
})
