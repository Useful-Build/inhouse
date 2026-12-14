// `copyRefused` against the copy's SQL guard (Stage 1 M4-H, #783; db/tool-connections.ts), on the real migrations. The
// sync skips a connection (its extension and tool rows included) when `copyRefused` says the statement would refuse
// it, so the two must agree on every row: if JS refuses what SQL would write, a change is never copied and its line
// never written; if JS takes what SQL refuses, the batch writes tool rows and lines beside a row that didn't move.
// The property runs the real statement (`copyStmt`) on its own, never behind `copyRefused` (the sync skips what JS
// refuses, which would hide a JS refusal of a write SQL takes), over random stored rows and incoming facts, and compares
// whether the row moved with what `copyRefused` said.
import { env } from 'cloudflare:workers'
import { fc } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { runBatch } from './sql.ts'
import { copyRefused, copyStmt } from './tool-connections.ts'
import type { HubConnection, ToolConnectionRow } from './tool-connections.ts'

const db = env.DB
const T = 1_800_000_000_000
let u = 0

const row = (s: string, r: { generation: number; policyRev: number; fetchedAtMs: number | null; syncedAtMs: number; removed: 'removed' | 'absent' | null }): ToolConnectionRow => ({
  account_id: `mcp:${s}`, slug: s, name: s, about: '', transport: 'https', path: 'none', connector: null, state: 'live', trusted: 0,
  admin_may_sign_in: 0, paused: 0, owner: null, owner_known: 0, tools_left_out: 0, generation: r.generation, policy_rev: r.policyRev, list_fetched_at_ms: r.fetchedAtMs, list_ttl_ms: r.fetchedAtMs === null ? null : 60_000,
  list_complete: r.fetchedAtMs === null ? null : 1, prepared_generation: null, synced_at_ms: r.syncedAtMs, removed: r.removed, removed_at_ms: r.removed === null ? null : T,
  req_id: 'seeded', rev: 1,
})
// The incoming facts always differ from the row's (the state), so a write the guard lets through always moves it.
const incoming = (s: string, c: { generation: number; policyRev: number; fetchedAtMs: number | null }): HubConnection => ({
  accountId: `mcp:${s}`, slug: s, generation: c.generation, policyRev: c.policyRev, transport: 'https', path: 'none', connector: null,
  trusted: false, paused: false, state: 'needs_review',
  list: c.fetchedAtMs === null ? null : { fetchedAtMs: c.fetchedAtMs, ttlMs: 60_000, complete: true }, tools: [], owner: null,
})

describe('copyRefused matches the SQL guard (#783)', () => {
  it('over random rows, revisions and clocks: the row moved exactly when copyRefused said it would', async () => {
    const small = fc.integer({ min: 1, max: 3 })
    // The hub's list time: none, or one of three.
    const listAt = fc.constantFrom(null, T - 30, T - 20, T - 10)
    let moved = 0
    let refused = 0
    await fc.assert(fc.asyncProperty(
      fc.record({ generation: small, policyRev: small, fetchedAtMs: listAt, syncedAtMs: fc.integer({ min: T - 2, max: T + 2 }), removed: fc.constantFrom('removed', 'absent', null) }),
      fc.record({ generation: small, policyRev: small, fetchedAtMs: listAt }),
      fc.integer({ min: T - 2, max: T + 2 }),
      async (stored, c, nowMs) => {
        const s = `p${++u}${Math.random().toString(36).slice(2, 6)}`
        const r = row(s, stored)
        const cols = Object.keys(r)
        await db.prepare(`INSERT INTO tool_connections (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).bind(...Object.values(r)).run()
        await runBatch(db, [copyStmt(incoming(s, c), nowMs, `stamp-${s}`)])
        const after = await db.prepare('SELECT req_id, state FROM tool_connections WHERE account_id = ?').bind(`mcp:${s}`).first<{ req_id: string; state: string }>()
        const didMove = after!.req_id !== 'seeded'
        const said = copyRefused(r, incoming(s, c), nowMs)
        if (didMove) moved++
        else refused++
        expect(didMove, JSON.stringify({ stored, c, nowMs })).toBe(!said)
        if (didMove) expect(after!.state).toBe('needs_review')
      },
    ), { numRuns: 200 })
    // Both sides were reached (the property isn't vacuous).
    expect(moved).toBeGreaterThan(10)
    expect(refused).toBeGreaterThan(10)
  })
})
