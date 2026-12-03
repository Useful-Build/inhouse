// Stage 1 M7-0b (N78), the freeze: the write operations as every reader sees them, byte for byte. Generated on `main` at
// the M7 start (43519752); a diff here is Lane 4 on its own (the M7 plan, section 1). No regeneration script.
//
// Per key, in `WRITE_OPERATIONS` order: every non-function field of its entry (and which optional functions it has), the
// `actions` server's listing of its tool (name, description, input JSON Schema, annotations: as egress/actions.ts builds
// them), its prompt words (the acting line with only that operation on, `actingLine`), its settings page row (line, title,
// tool, measure, applies, guardrails, approver, suggested values: read through the ceiling store's own list, so the page's
// order is frozen too), its limits (from that row), its permission label and its audit lines. Also both zod enums'
// options and the server table's own key order. Each is read through an entry point the core keeps across M7 (the
// operation table, the contract, the stores, the prompt and audit builders), never a word table M7-K replaces or a
// Shopify file's path.
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { WRITE_OPERATIONS, type WriteOperationKey } from '../../hub/index/contract.ts'
import { WriteOperationKeySchema } from '../../hub/index/schemas.ts'
import { auditText } from '../../shared/audit-text.ts'
import { WriteOperationArgSchema } from '../../shared/contract/audit.ts'
import { ceilingStore } from '../api/ceiling-store.ts'
import { OPERATION_KEYS, OPERATIONS } from '../outbox/operations/index.ts'
import { permissionOf } from '../permissions/grants.ts'
import { actingLine } from '../prompt/actions.ts'

const GOLDENS = import.meta.glob<string>('./goldens/*', { query: '?raw', import: 'default', eager: true })
const golden = (name: string): string => {
  const text = GOLDENS[`./goldens/${name}`]
  if (text === undefined) throw new Error(`no golden ./goldens/${name}`)
  return text
}

/**
 * M7-K adds `promptWords` and `pageLine` to each entry (N77). Neither exists at the M7 start; their text is frozen below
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
    name: e.tool, description: e.description, inputSchema: z.toJSONSchema(e.args, { io: 'input' }),
    annotations: { readOnlyHint: false, destructiveHint: Object.values(e.effects).some(Boolean), idempotentHint: false, openWorldHint: true },
  }
}

/** An audit line's words for `k` (shared/audit-text.ts), no member named. */
const audit = (args: Record<string, unknown>) => auditText(args as Parameters<typeof auditText>[0], () => null)
const ON = { enabled: true, perDayMax: 1200, unitsMax: 3400, bulkThreshold: 5, batchMax: 500 }

/**
 * The permissions list's label and title for a grant on `k` (grants.ts `permissionOf`). Stage 2 A4: a tag grant is named
 * by the card that made it (its arguments, on its own scope key), so the grant here carries one; the label and title
 * read as before.
 */
function permissionLabel(k: WriteOperationKey): { title: string; tool: string } {
  const p = permissionOf({
    id: 'pg_freeze', rev: 1, holder: 'brand', holder_member: null, operation: k, account_id: 'acct', scope_json: '{"shop":"acct"}',
    scope_key: 'shop=acct&tags=0', source_scope_key: 'shop=acct&tags=0', source_args: '{"orderIds":["gid://shopify/Order/1"],"tags":["x"]}',
    per_day: 1, units_max: 1, ceiling_per_day_max: 1, ceiling_units_max: 1, channel_name: 'ops', granted_by: 'mem_freeze', granted_at_ms: 0,
  } as unknown as Parameters<typeof permissionOf>[0], { memberId: 'mem_freeze', role: 'admin' })
  return { title: p.title, tool: p.tool.label }
}

async function render(): Promise<string> {
  // Every operation the page can list (MCP writes on, as in the test and eval builds), with no row: each one's suggested values.
  const rows = await ceilingStore({ db: env.DB, env: {}, mcpConstant: true }).list()
  const page = new Map(rows.map(r => [r.operation, r]))
  const doc = {
    WRITE_OPERATIONS: [...WRITE_OPERATIONS],
    'hub WriteOperationKeySchema.options': [...WriteOperationKeySchema.options],
    'shared WriteOperationArgSchema.options': [...WriteOperationArgSchema.options],
    'server OPERATION_KEYS': [...OPERATION_KEYS],
    'settings page order': rows.map(r => r.operation),
    operations: WRITE_OPERATIONS.map(k => {
      const row = page.get(k)
      if (row === undefined) throw new Error(`${k}: not on the settings page`)
      return {
        key: k,
        entry: entryFields(k),
        listed: listed(k),
        promptWords: actingLine([k]),
        settingsRow: {
          title: row.title, description: row.description, tool: row.tool, measure: row.measure, applies: row.applies,
          guardrails: row.guardrails, approverKind: row.approverKind, suggested: row.suggested,
        },
        limits: { perDay: row.applies.perDay, batch: row.applies.batch, money: row.measure.kind === 'money' },
        permission: permissionLabel(k),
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
