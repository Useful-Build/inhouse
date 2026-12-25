// Helpers for the permission tests (server/permissions/*.test.ts, in the Workers runtime). Never imported by the Worker.
// They write rows directly: no route writes the ceiling in M2, and the grant writer is the outbox's.
import type { MemberRole } from '../../shared/contract/members.ts'
import { CEILING_LIMIT_DEFAULTS } from './ceiling.ts'
import { MEMBERS_APPROVE_KEY, membersApproveStored } from './members-approve.ts'
import type { CeilingFacts, GrantFacts, WriteOperationKey } from './types.ts'
import { scopeKeyOf } from './resolve.ts'

/**
 * The scope key of a tag call on `shop` for exactly these tags (default `vip`, `tagArgs`'s), as `resolve`
 * gives it: the shop and the tag set's digest, written out here (a core file never imports a pack's;
 * operations.test.ts holds it equal to the pack's `tagsDigest` and `resolve`).
 */
export const tagKey = async (tags: readonly string[] = ['vip'], shop = 'store-a'): Promise<string> => {
  const canonical = tags.map(t => t.normalize('NFC').toLowerCase()).sort().join(',')
  const sum = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical)))
  return scopeKeyOf({ shop, tags: Array.from(sum.subarray(0, 16), b => b.toString(16).padStart(2, '0')).join('') })
}

/** Empties the permission tables and the stores the claim reads. Member rows stay (the audit log names them). */
export async function resetPermissions(db: D1Database): Promise<void> {
  await db.batch([
    db.prepare('DELETE FROM permission_item_releases'),
    db.prepare('DELETE FROM permission_uses'),
    db.prepare('DELETE FROM permission_grants'),
    db.prepare("DELETE FROM routine_slots WHERE routine_id LIKE 'rt_perm%'"),
    // The routines a routine grant names (the claim reads that its routine is live).
    db.prepare("DELETE FROM routines WHERE id LIKE 'rt_perm%' OR id IN ('rt_AAAAAAAAAAAAAAAAAAAAAA', 'rt_BBBBBBBBBBBBBBBBBBBBBB')"),
    db.prepare('DELETE FROM permission_ceiling'),
    db.prepare('DELETE FROM notify_channels'),
    db.prepare('DELETE FROM connector_accounts'),
    db.prepare(`DELETE FROM settings WHERE owner = 'brand' AND key = '${LEFTOVER_SWITCH_KEY}'`),
    // The connected tool members may approve (the claim and the answer read it): back to none.
    db.prepare(`DELETE FROM settings WHERE owner = 'brand' AND key = '${MEMBERS_APPROVE_KEY}'`),
  ])
}

/**
 * `t:mcp_member_approve` stored as this exact text (`settings.value_json`: `'"mcp:notes"'`, a set such as
 * `'"mcp:notes\\nmcp:other"'`, or any forged text), or reset (null, stored as `null`). As the settings store does, the row is never deleted and every write moves
 * its revision (a card is covered only at the revision it was pinned to, 0898), so a mark removed and put back is a new
 * revision here too.
 */
export async function membersApproveSetting(db: D1Database, valueJson: string | null): Promise<void> {
  await db.prepare(
    `INSERT INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES ('brand', '${MEMBERS_APPROVE_KEY}', ?, 1, 1, 'admin', 'r')
     ON CONFLICT (owner, key) DO UPDATE SET value_json = excluded.value_json, rev = rev + 1`,
  ).bind(valueJson ?? 'null').run()
}

/**
 * The revision 0903's insert trigger pins on a connected tool's row for `accountId` now: the mark's if its set holds
 * the tool (read as the server reads it, `membersApproveStored`), else 0.
 */
export async function pinnedMarkRev(db: D1Database, accountId: string): Promise<number> {
  const row = await db.prepare(`SELECT rev, value_json FROM settings WHERE owner = 'brand' AND key = '${MEMBERS_APPROVE_KEY}'`)
    .first<{ rev: number; value_json: string }>()
  return row && membersApproveStored(row.value_json).includes(accountId) ? row.rev : 0
}

/** The key of the removed master switch for connected tools' writes (one-door slice 4); a brand's D1 may still hold a row. */
export const LEFTOVER_SWITCH_KEY = 't:mcp_writes'

/**
 * A row left over from the removed switch, stored as this exact text (`'false'` was "off"), or no row (null). Nothing
 * reads it any more; the tests that store one show that.
 */
export async function leftoverSwitchRow(db: D1Database, valueJson: string | null): Promise<void> {
  if (valueJson === null) {
    await db.prepare(`DELETE FROM settings WHERE owner = 'brand' AND key = '${LEFTOVER_SWITCH_KEY}'`).run()
    return
  }
  await db.prepare(
    `INSERT INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES ('brand', '${LEFTOVER_SWITCH_KEY}', ?, 1, 1, 'm_system', 'r')
     ON CONFLICT (owner, key) DO UPDATE SET value_json = excluded.value_json, rev = rev + 1`,
  ).bind(valueJson).run()
}

/** An active person with this id and role (created, or set back to active with this role). */
export async function person(db: D1Database, id: string, role: MemberRole, status: 'active' | 'removed' = 'active'): Promise<void> {
  await db.prepare(
    `INSERT INTO members (id, kind, role, status, created_at_ms) VALUES (?, 'person', ?, ?, 1)
     ON CONFLICT (id) DO UPDATE SET role = excluded.role, status = excluded.status, removed_at_ms = NULL, rev = rev + 1`,
  ).bind(id, role, status).run()
}

/**
 * A ceiling row as given; limits left out are 0760's defaults (M2's rules). Any write operation, so a test can forge a
 * row for the connected-tool write, which has none (every decision ignores it).
 */
export async function ceiling(
  db: D1Database, operation: WriteOperationKey,
  row: { enabled: boolean; perDayMax: number; loweredRev: number } & Partial<Pick<CeilingFacts, 'unitsMax' | 'bulkThreshold' | 'batchMax' | 'rev'>>,
): Promise<void> {
  const d = CEILING_LIMIT_DEFAULTS
  await db.prepare(
    `INSERT INTO permission_ceiling (operation, enabled, per_day_max, lowered_rev, units_max, bulk_threshold, batch_max, rev, updated_at_ms, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 'm_system')
     ON CONFLICT (operation) DO UPDATE SET enabled = excluded.enabled, per_day_max = excluded.per_day_max, lowered_rev = excluded.lowered_rev,
       units_max = excluded.units_max, bulk_threshold = excluded.bulk_threshold, batch_max = excluded.batch_max, rev = excluded.rev`,
  ).bind(operation, row.enabled ? 1 : 0, row.perDayMax, row.loweredRev, row.unitsMax ?? d.unitsMax, row.bulkThreshold ?? d.bulkThreshold, row.batchMax ?? d.batchMax, row.rev ?? 1).run()
}

/**
 * A connected account at generation `gen` (its `connected_at_ms`). A Shopify account carries its write store's handle
 * (`shop`, M2-D: the hub's word copied in), `store-a` unless given.
 */
export async function account(db: D1Database, accountId: string, gen: number, shop: string | null = accountId.startsWith('shopify:') ? 'store-a' : null): Promise<void> {
  await db.prepare(
    `INSERT INTO connector_accounts (account_id, connector, last_state, last_state_at_ms, connected_at_ms, shop) VALUES (?, ?, 'connected', ?, ?, ?)
     ON CONFLICT (account_id) DO UPDATE SET connected_at_ms = excluded.connected_at_ms, disconnected_at_ms = NULL, shop = excluded.shop`,
  ).bind(accountId, accountId.split(':')[0], gen, gen, shop).run()
}

export async function channel(db: D1Database, id: string, name: string, addedBy: string): Promise<void> {
  await db.prepare('INSERT INTO notify_channels (channel_id, name, added_by, added_at_ms) VALUES (?, ?, ?, 1)').bind(id, name, addedBy).run()
}

/**
 * A grant row as the facts say (scope JSON from the key's `name=value` parts). `unitsMax` may be left out: the row then
 * takes 0760's default of 1, M2's one unit per call. `sourceAction`: the card that made it (`sourceCard`).
 */
export type GrantRowInput = Omit<GrantFacts, 'unitsMax'> & { unitsMax?: number; sourceAction?: string }

/** A scope key back to its scope (`scopeKeyOf`'s inverse). */
const scopeOfKey = (key: string): Record<string, string> =>
  Object.fromEntries(key.split('&').map(part => part.split('=').map(decodeURIComponent) as [string, string]))

export async function insertGrant(db: D1Database, g: GrantRowInput, at = 1): Promise<void> {
  await db.prepare(
    `INSERT INTO permission_grants (id, holder, holder_member, account_id, account_gen, operation, scope_json, scope_key, per_day,
       units_max, policy_rev, granted_by, granted_role, ceiling_rev, source_action, granted_at_ms, revoked_at_ms, routine_id, instruction_sha)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    g.id, g.holder, g.holder.startsWith('member:') ? g.holder.slice('member:'.length) : null, g.accountId, g.accountGen, g.operation,
    JSON.stringify(scopeOfKey(g.scopeKey)), g.scopeKey, g.perDay, g.unitsMax ?? 1, g.policyRev,
    g.holder.startsWith('member:') ? g.holder.slice('member:'.length) : 'm_system', g.grantedRole, g.ceilingRev, g.sourceAction ?? null, at, g.revokedAtMs,
    // A routine grant's routine and instruction digest (0895).
    g.routine?.id ?? null, g.routine?.instructionSha ?? null,
  ).run()
}

/**
 * A live team routine with this id, made by `creatorId`, its instruction as given (`deleted`: soft-deleted).
 * Its other columns are the routines tests' defaults.
 */
export async function routineRow(db: D1Database, r: { id: string; creatorId: string; instruction?: string; name?: string; deleted?: boolean }): Promise<void> {
  await db.prepare(
    `INSERT INTO routines (id, origin, kind, name, instruction, days_mask, hour, minute, missed, need, enabled, creator_id, instruction_by, checked_until_ms,
       created_at_ms, updated_at_ms, rev, deleted_at_ms)
     VALUES (?, 'team', 'agent', ?, ?, 127, 6, 0, 'skip', 1, 1, ?, ?, 1, 1, 1, 1, ?)
     ON CONFLICT (id) DO UPDATE SET instruction = excluded.instruction, name = excluded.name, deleted_at_ms = excluded.deleted_at_ms`,
  ).bind(r.id, r.name ?? 'Tag big orders', r.instruction ?? 'Tag yesterday\'s orders over $500 VIP.', r.creatorId, r.creatorId, r.deleted ? 5 : null).run()
}

/** One run of a routine, in its own chat. */
export async function routineRun(db: D1Database, r: { routineId: string; chatId: string; creatorId: string }): Promise<void> {
  await db.prepare(
    `INSERT INTO routine_slots (slot_key, routine_id, kind, local_date, local_time, tz, due_at_ms, deadline_ms, state, chat_id, client_key, prompt_text, submit_json,
       routine_rev, creator_id, claimed_at_ms) VALUES (?, ?, 'scheduled', '2026-11-26', '09:00', 'UTC', 0, 0, 'ended', ?, ?, 'p', '{}', 1, ?, 0) ON CONFLICT DO NOTHING`,
  ).bind(`${r.routineId}|${r.chatId}`, r.routineId, r.chatId, `key-${r.chatId}`, r.creatorId).run()
}

/**
 * A card a grant can name as its `source_action` (the Permissions list takes a tag grant's tags from it): a
 * waiting ask card on this operation, scope key and arguments, written directly.
 */
export async function sourceCard(db: D1Database, s: { id: string; operation: WriteOperationKey; accountId?: string; scopeKey: string; args: unknown }): Promise<string> {
  await db.prepare(
    `INSERT INTO outbox_actions (id, rev, state, verdict, origin, via, asked_by, approver, chat_id, account_id, account_gen, operation,
       policy_rev, scope_json, scope_key, args_json, payload_hash, records, units, card_json, expires_at_ms, created_at_ms, updated_at_ms)
     VALUES (?, 1, 'waiting', 'ask', 'chat', 'tool', 'm_source', 'm_source', 'c_source', ?, 1, ?, 1, ?, ?, ?, ?, 1, 1,
       '{"title":"Source","lines":[],"label":"Shopify","nudge":false}', 1, 1, 1)`,
  ).bind(s.id, s.accountId ?? 'shopify:store', s.operation, JSON.stringify(scopeOfKey(s.scopeKey)), s.scopeKey, JSON.stringify(s.args), `h_${s.id}`).run()
  return s.id
}

/** The live-grant index's key (0895: with the routine): two live grants with the same key can't both exist. */
export const liveKey = (g: GrantFacts) => `${g.holder}|${g.accountId}|${g.operation}|${g.scopeKey}|${g.routine?.id ?? ''}`

/** The grants the database can hold at once: the first live grant per live key, and every revoked one. */
export function storable(grants: readonly GrantFacts[]): GrantFacts[] {
  const seen = new Set<string>()
  return grants.filter(g => {
    if (g.revokedAtMs !== null) return true
    if (seen.has(liveKey(g))) return false
    seen.add(liveKey(g))
    return true
  })
}
