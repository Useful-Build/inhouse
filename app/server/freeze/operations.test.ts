// The freeze: the write operations as every reader sees them, byte for byte. Generated on `main` at
// commit 43519752; a diff here is Lane 4 on its own. No regeneration script.
//
// Per key, in `WRITE_OPERATIONS` order: every non-function field of its entry (and which optional functions it has), the
// `actions` server's listing of its tool (name, description, input JSON Schema, annotations: as egress/actions.ts builds
// them), its prompt words (the acting line with only that operation on, `actingLine`), its settings page row (line, title,
// tool, measure, applies, guardrails, approver, suggested values: read through the ceiling store's own list, so the page's
// order is frozen too), its limits (from that row), its permission label and its audit lines. Also both zod enums'
// options and the server table's own key order. Each is read through an entry point the core keeps stable (the
// operation table, the contract, the stores, the prompt and audit builders), never a word table a later change replaces or a
// Shopify file's path.
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { WriteOperationKeySchema } from '../../hub/index/schemas.ts'
import { auditText } from '../../shared/audit-text.ts'
import { isCeilingOperation, OWN_OPERATION, WRITE_OPERATIONS } from '../../shared/packs/installed.ts'
import type { WriteOperationKey } from '../../shared/packs/installed.ts'
import { WriteOperationArgSchema } from '../../shared/contract/audit.ts'
import { ceilingStore } from '../api/ceiling-store.ts'
import { OPERATION_KEYS, OPERATIONS } from '../outbox/operations/index.ts'
import { PurchaseOrderInputSchema } from '../outbox/operations/purchase-order-create.ts'
import { permissionOf } from '../permissions/grants.ts'
import { actingLine } from '../prompt/actions.ts'

const GOLDENS = import.meta.glob<string>('./goldens/*', { query: '?raw', import: 'default', eager: true })
const golden = (name: string): string => {
  const text = GOLDENS[`./goldens/${name}`]
  if (text === undefined) throw new Error(`no golden ./goldens/${name}`)
  return text
}

/**
 * Each entry later gains `promptWords` and `pageLine`. Neither exists in the frozen entries; their text is frozen below
 * through its readers (`actingLine`, the settings row's line). Any other added, dropped or changed field still turns the
 * golden red.
 */
const ADDED_BY_K: ReadonlySet<string> = new Set(['promptWords', 'pageLine'])

/** An entry's own fields: every non-function value as it is, and the names of the functions it carries. */
function entryFields(k: WriteOperationKey): { values: Record<string, unknown>; functions: string[] } {
  const e = OPERATIONS[k] as unknown as Record<string, unknown>
  const values: Record<string, unknown> = {}
  const functions: string[] = []
  for (const f of Object.keys(e).sort()) {
    const v = e[f]
    if (f === 'args' || ADDED_BY_K.has(f)) continue // args: a zod schema, frozen below as the JSON Schema the agent is sent
    if (typeof v === 'function') functions.push(f)
    else values[f] = v
  }
  return { values, functions }
}

/** The `actions` server's `tools/list` entry for a compiled operation, as egress/actions.ts `toolList` builds it. */
function listed(k: WriteOperationKey) {
  const e = OPERATIONS[k]
  return {
    name: e.tool, description: e.description, inputSchema: z.toJSONSchema(k === OWN_OPERATION ? PurchaseOrderInputSchema : e.args, { io: 'input' }),
    annotations: { readOnlyHint: false, destructiveHint: Object.values(e.effects).some(Boolean), idempotentHint: false, openWorldHint: true },
  }
}

/** An audit line's words for `k` (shared/audit-text.ts), no member named. */
const audit = (args: Record<string, unknown>) => auditText(args as Parameters<typeof auditText>[0], () => null)
const ON = { enabled: true, perDayMax: 1200, unitsMax: 3400, bulkThreshold: 5, batchMax: 500 }

/** The permissions list's label and title for a grant on `k` (grants.ts `permissionOf`). */
function permissionLabel(k: WriteOperationKey): { title: string; tool: string } {
  const p = permissionOf({
    id: 'pg_freeze', rev: 1, holder: 'brand', holder_member: null, operation: k, account_id: 'acct', scope_json: '{}',
    per_day: 1, units_max: 1, ceiling_per_day_max: 1, ceiling_units_max: 1, channel_name: 'ops', granted_by: 'mem_freeze', granted_at_ms: 0,
  } as unknown as Parameters<typeof permissionOf>[0], { memberId: 'mem_freeze', role: 'admin' })
  return { title: p.title, tool: p.tool.label }
}

async function render(): Promise<string> {
  // Every operation the page lists (every build lists them all), with no row: each one's suggested values.
  const rows = await ceilingStore({ db: env.DB }).list()
  const page = new Map(rows.map(r => [r.operation, r]))
  const doc = {
    WRITE_OPERATIONS: [...WRITE_OPERATIONS],
    'hub WriteOperationKeySchema.options': [...WriteOperationKeySchema.options],
    'shared WriteOperationArgSchema.options': [...WriteOperationArgSchema.options],
    'server OPERATION_KEYS': [...OPERATION_KEYS],
    'settings page order': rows.map(r => r.operation),
    operations: WRITE_OPERATIONS.map(k => {
      const row = page.get(k)
      // The connected tools' write and Inhouse's own have no ceiling row, so no settings row, limits or permission (null);
      // every other operation is on the page.
      const onCeiling = isCeilingOperation(k)
      if (onCeiling !== (row !== undefined)) throw new Error(`${k}: ${onCeiling ? 'not on' : 'wrongly on'} the settings page`)
      return {
        key: k,
        entry: entryFields(k),
        listed: listed(k),
        // Every operation on: the words for one that is off would repeat every other entry in this one (prompts.golden.txt holds them).
        promptWords: actingLine([k], [], false, false, WRITE_OPERATIONS),
        settingsRow: row === undefined ? null : {
          title: row.title, description: row.description, tool: row.tool, measure: row.measure, applies: row.applies,
          guardrails: row.guardrails, approverKind: row.approverKind, suggested: row.suggested,
        },
        limits: row === undefined ? null : { perDay: row.applies.perDay, batch: row.applies.batch, money: row.measure.kind === 'money' },
        permission: onCeiling ? permissionLabel(k) : null,
        auditLines: [
          audit({ action: 'permission.revoked', permissionId: 'pg_freeze', operation: k, reason: 'removed' }),
          audit({ action: 'ceiling.changed', operation: k, old: { ...ON, enabled: false }, new: ON }),
        ],
      }
    }),
  }
  return `${JSON.stringify(doc, null, 2)}\n`
}

describe('the operations freeze (M7-0b)', () => {
  it('every write operation, as each reader sees it, is byte for byte the golden', async () => {
    expect(await render()).toBe(golden('operations.golden.json'))
  })
})
