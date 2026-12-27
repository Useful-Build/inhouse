// A tab left open across a release reads what a newer server sends. A schema that refuses what it hasn't heard of
// (`z.strictObject`) fails that whole read over one new field, and the page says it couldn't load until somebody reloads.
// So what the client reads drops a field it doesn't know (`z.object`). The answers listed here refused before this rule.
// Each goes by its fields, so a field added to one fails here too. The order is what saves the open tab, and only a person
// can keep it: loosen the answer, release that, and send the new field in the next release.
// An entry read one by one (`known` in schemas.ts) isn't walked: a strict one there loses that entry, not the answer.
import { expect, test } from 'vitest'
import { z } from 'zod'
import { ANSWERS, SOCKET } from './schemas'

const STILL_STRICT = [
  'note rows', // chatPage.cards.actions.batch.firstDetails
  'amount currency customer notFound order product quantity ref sku', // chatPage.cards.actions.batch.firstDetails.rows
  'defHash name', // chatPage.cards.actions.levelTool
  'reads result title', // chatPage.cards.actions.plain
  'count makes maybe model price quote what', // chatPage.cards.actions.spend
  'after balance credits until', // chatPage.cards.actions.spend.price
  'options question', // chatPage.cards.settledQuestions.steps
  'catalogKey kind', // chatPage.cards.settledQuestions.connect
  'address host kind', // chatPage.cards.settledQuestions.connect
  'files', // chatPage.cards.settledQuestions.libraryDelete
  'id name size type', // chatPage.cards.settledQuestions.libraryDelete.files
  'cut denied input', // trace.steps.io
  // ceiling.items
  'applies approverKind batchMax bulkThreshold customerNotTold description enabled guardrails measure operation perDayMax rev suggested title tool unitsMax updatedAt updatedBy',
  'authorize issuer mcp metadata registration revoke token', // connectionDetect.destinations
  'job model person tool', // usage.breakdown
  'server status', // event.timing.container.mcp_down.servers
  'at error status', // event.timing.container.sdk_end.retries
  'append list load', // event.timing.container.store.n
  'at ms op status', // event.timing.container.store.failed
]

const isSchema = (v: object): v is z.core.$ZodTypes => '_zod' in v
/** The keys a schema reads when it refuses every other: a strict object's fields, or a record's when they are a fixed set. */
function onlyKeys(def: z.core.$ZodTypes['_zod']['def']): string[] | null {
  if (def.type === 'object') return def.catchall !== undefined && (def.catchall as z.core.$ZodTypes)._zod.def.type === 'never' ? Object.keys(def.shape) : null
  if (def.type !== 'record' || def.mode === 'loose') return null
  const key = (def.keyType as z.core.$ZodTypes)._zod.def
  return key.type === 'enum' ? Object.values(key.entries).map(String) : key.type === 'literal' ? key.values.map(String) : null
}
/** Everything in `v` that refuses a key it doesn't know: a schema, or a list or record of them, whatever wraps it. */
function strictIn(v: unknown, at = '', seen = new Set<unknown>()): { at: string; keys: string }[] {
  if (typeof v !== 'object' || v === null || seen.has(v)) return []
  seen.add(v)
  if (Array.isArray(v)) return v.flatMap(x => strictIn(x, at, seen))
  if (!isSchema(v)) return Object.entries(v).flatMap(([k, x]) => strictIn(x, at === '' ? k : `${at}.${k}`, seen))
  const def = v._zod.def
  if (def.type === 'lazy') return strictIn(def.getter(), at, seen)
  const keys = onlyKeys(def)
  return [...(keys === null ? [] : [{ at, keys: keys.sort().join(' ') }]), ...Object.values(def).flatMap(x => strictIn(x, at, seen))]
}

test('no other answer or live event refuses a field from a newer server', () => {
  const found = strictIn({ ...ANSWERS, live: SOCKET })
  expect([
    ...found.filter(s => !STILL_STRICT.includes(s.keys)).map(s => `${s.at} (${s.keys}) refuses a field it doesn't know, and so does every tab that is open now. Loosen it in schemas.ts and release that first. The new field goes in the release after.`),
    ...STILL_STRICT.filter(keys => !found.some(s => s.keys === keys)).map(keys => `Nothing refuses a field beside "${keys}" any more: take the line out. If this PR also adds a field there, move that to the release after.`),
  ]).toEqual([])
  expect(found, 'two answers of the same fields: loosen the new one').toHaveLength(STILL_STRICT.length)
})

test('finds what refuses a new key however deep it sits, and says where', () => {
  const line = z.strictObject({ sku: z.string(), days: z.number().optional() })
  const wrapped = z.object({ items: z.array(z.union([z.null(), z.lazy(() => z.object({ reorder: line.optional() }).transform(x => x))])) })
  expect(strictIn({ today: wrapped })).toEqual([{ at: 'today.items.reorder', keys: 'days sku' }])
  const by = z.enum(['person', 'job'])
  expect(strictIn({ usage: z.object({ by: z.record(by, z.number()), one: z.partialRecord(z.literal('tool'), z.number()) }) }))
    .toEqual([{ at: 'usage.by', keys: 'job person' }, { at: 'usage.one', keys: 'tool' }])
  // What reads a newer server's answer without a word.
  expect(strictIn({ today: z.object({ items: z.array(z.object(line.shape)) }), usage: z.looseRecord(by, z.number()), names: z.record(z.string(), z.number()) })).toEqual([])
})
