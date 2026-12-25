// One tool asked for by name (`readTools`, `writeTools` with a `hubName`) against the whole list of the same record, as
// the record changes between asks. Ways it could go wrong, written first:
//  - a name answers a tool the whole list leaves out (hidden, blocked, unconfirmed, re-defined, paused, not live), or
//    another tool than the one named, or loses one the whole list has;
//  - its text, trust, level or pins differ from the whole list's (a tool that spends shown as Always allow, no quote's name);
//  - a change after the list was read isn't seen by the next ask, or a read goes out on a tool no list holds now.
import { fc, test } from '@fast-check/vitest'
import { expect } from 'vitest'
import { SLACK_MANIFEST } from '../connectors/mcp/manifests/slack'
import { STRIPE_MANIFEST } from '../connectors/mcp/manifests/stripe'
import type { ObjectOpContext } from './hooks'
import { readCallOp, readToolsOp, type ReadSet } from './read'
import { preparedRecord, type ConnectionRecord, type ConnectionToolRecord } from './record'
import { binding, START_MS } from './testing/kit'
import { writeToolsOp } from './write'

const HASHES = ['a'.repeat(64), 'b'.repeat(64)]
// Plain names, one a reviewed manifest says spends, and one another manifest hides.
const NAMES = ['find', 'find_more', 'send_money', SLACK_MANIFEST.hidden![0]!]
const nameOf = (name: string) => `desk_${name}`

const TOOL: fc.Arbitrary<Omit<ConnectionToolRecord, 'name' | 'hubName'>> = fc.record({
  title: fc.constant(null), description: fc.string({ maxLength: 8 }), inputSchema: fc.constantFrom({ type: 'object' }, { type: 'object', properties: { q: { type: 'string' } } }),
  readOnlyHint: fc.constantFrom(true, false, null), defHash: fc.constantFrom(...HASHES), confirmedHash: fc.constantFrom(HASHES[0]!, HASHES[0]!, HASHES[1]!, null), confirmedGen: fc.constant(1),
  mode: fc.constantFrom('read', 'read', 'write', 'ask', 'off', 'new'), hidden: fc.constantFrom(null, null, null, 'gone', 'changed', 'rejected'),
})
const TOOLS = fc.uniqueArray(fc.constantFrom(...NAMES), { maxLength: NAMES.length })
  .chain(names => fc.tuple(...names.map(name => TOOL.map((t): ConnectionToolRecord => ({ ...t, name, hubName: nameOf(name) })))))
const RECORD: fc.Arbitrary<ConnectionRecord> = fc.record({
  endpoint: fc.constantFrom('https://mcp.example.com/mcp', STRIPE_MANIFEST.endpoint, SLACK_MANIFEST.endpoint), tools: TOOLS,
  listed: fc.constantFrom(true, true, true, false), paused: fc.constantFrom(false, false, false, true), trusted: fc.boolean(),
  state: fc.constantFrom('live', 'live', 'live', 'unavailable', 'needs_review', 'sign_in_again', 'needs_key'), policyRev: fc.integer({ min: 1, max: 9 }),
}).map(({ endpoint, ...r }) => ({ ...preparedRecord({ slug: 'desk', input: binding(endpoint), memberId: 'mem_1', nowMs: START_MS, after: null }), ...r, list: { fetchedAtMs: START_MS, ttlMs: 3_600_000, complete: true } }))

/** An operation's context over whatever record `now` holds, counting the calls that would go out. */
function context(now: () => ConnectionRecord | null, policies: string[]) {
  const sent: string[] = []
  const ctx = {
    accountId: 'mcp:desk', read: now, now: () => START_MS, policies: async () => policies,
    call: async (req: { tool: string }) => {
      sent.push(req.tool)
      return { ok: true, value: { kind: 'read', result: { content: [] }, dropped: 0 } }
    },
  } as unknown as ObjectOpContext
  return { ctx, sent }
}

test.prop([fc.array(fc.option(RECORD, { freq: 8 }), { minLength: 1, maxLength: 4 }), fc.constantFrom<string[]>([], ['privateSearch'])])(
  'a name answers exactly what the whole list holds for it now, and a read goes out only on a tool listed now',
  async (records, policies) => {
    let held: ConnectionRecord | null = null
    const { ctx, sent } = context(() => held, policies)
    // The same object through each change: a tool removed, re-defined, re-levelled, the connection paused or removed.
    for (held of records) {
      const reads = await readToolsOp(ctx, {})
      const writes = await writeToolsOp(ctx, {})
      for (const hubName of [...NAMES.map(nameOf), 'desk_made_up']) {
        expect(await readToolsOp(ctx, { hubName })).toEqual(reads.ok ? { ok: true, value: { ...reads.value, tools: reads.value.tools.filter(t => t.hubName === hubName) } satisfies ReadSet } : reads)
        expect(await writeToolsOp(ctx, { hubName })).toEqual(writes.ok ? { ok: true, value: writes.value.filter(t => t.hubName === hubName) } : writes)
        const listed = reads.ok && reads.value.tools.some(t => t.hubName === hubName)
        sent.length = 0
        const read = await readCallOp(ctx, { hubName, args: {} })
        expect(read.ok).toBe(listed)
        expect(sent).toEqual(listed ? [hubName.slice('desk_'.length)] : [])
        if (!read.ok) expect(read.error.code).toBe('unknown_tool')
      }
    }
  },
)
