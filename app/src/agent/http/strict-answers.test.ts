// A tab left open across a release reads what a newer server sends. A schema that refuses what it hasn't heard of
// (`z.strictObject`) fails that whole read over one new field, and the page says it couldn't load until somebody reloads.
// So what the client reads drops a field it doesn't know (`z.object`). The answers listed here refused before this rule.
// Each goes by its fields, so a field added to one fails here too: loosen it in schemas.ts, let that release reach
// people, and send the new field in the next.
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
  'server status', // event.timing.container.mcp_down.servers
  'at error status', // event.timing.container.sdk_end.retries
  'append list load', // event.timing.container.store.n
  'at ms op status', // event.timing.container.store.failed
]

const isSchema = (v: object): v is z.core.$ZodTypes => '_zod' in v
/** The fields of every strict object in `v`: a schema, or a list or record of them, whatever wraps it. */
function strictIn(v: unknown, seen = new Set<unknown>()): string[] {
  if (typeof v !== 'object' || v === null || seen.has(v)) return []
  seen.add(v)
  if (!isSchema(v)) return Object.values(v).flatMap(x => strictIn(x, seen))
  const def = v._zod.def
  if (def.type === 'lazy') return strictIn(def.getter(), seen)
  const strict = def.type === 'object' && def.catchall !== undefined && (def.catchall as z.core.$ZodTypes)._zod.def.type === 'never'
  return [...(strict ? [Object.keys(def.shape).sort().join(' ')] : []), ...Object.values(def).flatMap(x => strictIn(x, seen))]
}

test('no other answer or live event refuses a field from a newer server', () => {
  expect(strictIn([ANSWERS, SOCKET]).sort()).toEqual([...STILL_STRICT].sort())
})

test('finds a strict object however deep it sits', () => {
  const line = z.strictObject({ sku: z.string(), days: z.number().optional() })
  const wrapped = z.object({ items: z.array(z.union([z.null(), z.lazy(() => z.object({ reorder: line.optional() }).transform(x => x))])) })
  expect(strictIn({ today: wrapped })).toEqual(['days sku'])
  expect(strictIn({ today: z.object({ items: z.array(z.object(line.shape)) }) })).toEqual([])
})
