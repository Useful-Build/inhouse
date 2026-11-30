// The `findings` op (Stage 1 M5-D): lets a spec on the test build make a check and feed its polls to the real findings code,
// until M5-E1's tick and M5-P1b's runner do it for real. Body `{ op: 'findings', action, ... }`:
// - `check`: writes an `active` watchlist row (a threshold check, a fixed harmless script text, a pinned hash) and answers its id.
//   `tools` default to two of the hub's Shopify read tools (the source Today marks); `ruleField`, `entity` and `watch` name the item's fields.
// - `setState`: moves a check to `active`, `removed` or `declined` (a removed or declined check's findings leave Today).
// - `poll`: `applyPoll` (server/proactive/findings.ts) with the given items as the rule-passing candidates, `complete` as the
//   script said, the verdict every changed or new candidate gets (`tell` by default, `byEntity` overrides one), and the brand's
//   clock (the `clock` op's reading, else real time) unless `nowMs` is given. Answers what the poll did.
// - `list`: every finding row, as D1 holds it (fields, rev, episode, state, fingerprint), so a spec can assert on the store
//   without a local D1 (a deployed test build has none).
// The hook's `reset` empties `findings` and `watch_checks`, as a fresh deploy has them. This op writes only those two tables.
import { z } from 'zod'
import { readTestClock } from '@test-controls'
import { applyPoll } from '../../proactive/findings.ts'
import { all, runBatch, stmt } from '../../db/sql.ts'
import { WatchFieldSchema, WatchCheckIdSchema, WATCH_LIMITS } from '../../../shared/contract/watchlist.ts'
import { FindingVerdictSchema } from '../../../shared/contract/findings.ts'
import { defineFakesOp, ok, refuse } from './registry.ts'

const Op = z.literal('findings')
const Item = z.strictObject({ entity: z.string().min(1).max(WATCH_LIMITS.entityMax), item: z.record(z.string(), z.unknown()) })

const FindingsSchema = z.discriminatedUnion('action', [
  z.strictObject({
    op: Op, action: z.literal('check'), id: WatchCheckIdSchema.optional(), name: z.string().min(1).max(WATCH_LIMITS.nameMax), urgent: z.boolean().default(false),
    ruleField: WatchFieldSchema, entity: WatchFieldSchema, watch: z.array(WatchFieldSchema).max(WATCH_LIMITS.watchFieldsMax).default([]),
    tools: z.array(z.string().min(1).max(WATCH_LIMITS.toolNameMax)).max(20).default(['inventory_levels_get', 'orders_search']),
  }),
  z.strictObject({ op: Op, action: z.literal('setState'), checkId: WatchCheckIdSchema, state: z.enum(['active', 'removed', 'declined']) }),
  z.strictObject({
    op: Op, action: z.literal('poll'), checkId: WatchCheckIdSchema, complete: z.boolean(), items: z.array(Item).max(WATCH_LIMITS.itemsMax),
    verdict: FindingVerdictSchema.or(z.literal('nothing')).default('tell'), byEntity: z.record(z.string(), FindingVerdictSchema.or(z.literal('nothing'))).default({}),
    nowMs: z.number().int().min(0).optional(),
  }),
  z.strictObject({ op: Op, action: z.literal('list') }),
])

/** `wc_` + 128 random bits as base64url, as the contract's `WatchCheckIdSchema` and `server/db/ids.ts` make ids. */
const randomId = (prefix: string): string =>
  `${prefix}${btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16)))).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')}`
const SCRIPT = 'return { complete: true, items: [] }'
const sha256Hex = async (text: string): Promise<string> =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map(b => b.toString(16).padStart(2, '0')).join('')

interface CheckRow {
  id: string
  urgent: number
  rule_json: string
  watch_json: string
  state: string
}

export const findingsOp = defineFakesOp({
  name: 'findings',
  schema: FindingsSchema,
  async run(op, env) {
    const db = env.DB
    const realMs = Date.now()
    if (op.action === 'check') {
      const id = op.id ?? randomId('wc_')
      const rule = JSON.stringify({ field: op.ruleField, op: '<', value: 7 })
      await runBatch(db, [stmt(
        `INSERT INTO watch_checks (id, state, name, mode, script, script_hash, tools_json, rule_json, entity, watch_json, every_min, urgent, may_act, enabled, created_at_ms)
         VALUES (?, 'active', ?, 'threshold', ?, ?, ?, ?, ?, ?, 60, ?, 0, 1, ?)`,
        id, op.name, SCRIPT, await sha256Hex(SCRIPT), JSON.stringify(op.tools), rule, op.entity, JSON.stringify(op.watch), op.urgent ? 1 : 0, realMs,
      )])
      return ok({ id })
    }
    if (op.action === 'setState') {
      const done = await db.prepare('UPDATE watch_checks SET state = ?, removed_at_ms = ? WHERE id = ?').bind(op.state, op.state === 'removed' ? realMs : null, op.checkId).run()
      return done.meta.changes === 1 ? ok({ state: op.state }) : refuse(404, 'not_found', 'checkId')
    }
    if (op.action === 'list') {
      const rows = await all(db, stmt(
        'SELECT id, check_id, entity_key, episode, state, urgent, fields_json, prev_fields_json, fingerprint, verdict, status, first_seen_ms, last_seen_ms, last_changed_ms, rev FROM findings ORDER BY first_seen_ms, id',
      ))
      return ok({ findings: rows })
    }
    const check = await db.prepare('SELECT id, urgent, rule_json, watch_json, state FROM watch_checks WHERE id = ?').bind(op.checkId).first<CheckRow>()
    if (check === null) return refuse(404, 'not_found', 'checkId')
    const nowMs = op.nowMs ?? (await readTestClock(db, realMs))?.atMs ?? realMs
    const verdicts = new Map(op.items.map(i => [i.entity, op.byEntity[i.entity] ?? op.verdict] as const))
    const result = await applyPoll(db, {
      check: { id: check.id, urgent: check.urgent === 1, ruleField: (JSON.parse(check.rule_json) as { field: string }).field, watch: JSON.parse(check.watch_json) as string[] },
      complete: op.complete, candidates: op.items, verdicts, nowMs,
    })
    return ok(result)
  },
  async reset(env) {
    await runBatch(env.DB, [stmt('DELETE FROM findings'), stmt('DELETE FROM watch_checks')])
  },
})
