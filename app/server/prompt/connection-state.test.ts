// The prompt's connections step reads the copy's state in one query (`connectionState`) beside the acting member, and asks
// the hub for write tools without a second "is there any connection" read. The old path, written out below from the code it
// replaced, is the reference. Ways the new path can fail, written first:
//  1. it answers differently from the old path for some copy (unfilled, removed or absent rows, personal and team
//     connections, a run with no member, a routine's run) or some hub answer (writes on or off, the sync failing);
//  2. a row whose owner is unknown is named to someone, or an unfilled row no longer gets the one sync before the prompt;
//  3. it still makes the reads the old path made in a row (the two "any" checks, the repeat inside the writes read).
//  4. a turn that starts while another turn's sync fills a row reads before that sync, so its prompt doesn't name the row.
// Expected values are the old path's own answer over the same rows, plus literals for the read counts.
import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HubResult } from '../../hub/index/contract.ts'
import { SYSTEM_MEMBER_ID } from '../db/ids.ts'
import { connectionRevs, syncConnections } from '../db/tool-connections.ts'
import { hubWriteTools } from '../do/brand-agent/write-tools.ts'
import { addPerson, insertRoutine, insertSlot, routine } from '../routines/test-kit.ts'
import { actingMemberFor } from '../routines/acting.ts'
import { first, stmt } from '../db/sql.ts'
import { countGuard } from '../../shared/testing/count-guard.ts'
import { countingD1 } from '../testing/counting-d1.ts'
import { promptConnections, turnPromptDeps, turnSystemPrompt, UNFILLED_RETRY_MS, type PromptHubReads, type TurnPromptDeps, type UnfilledMemo } from './connected.ts'

const A = 'm_state_a'
const B = 'm_state_b'
const H = 'a'.repeat(64)
const T = Date.now() - 3_600_000

type Run = { ownerId: string; chatId: string } | null
type Row = { slug: string; removed?: 'removed' | 'absent'; owner?: string; unfilled?: boolean; paused?: boolean }

async function seedRow(r: Row): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO tool_connections (account_id, slug, name, about, transport, path, connector, state, trusted, admin_may_sign_in, paused,
       generation, policy_rev, synced_at_ms, removed, removed_at_ms, req_id, owner, owner_known)
     VALUES (?, ?, ?, '', 'https', 'none', NULL, 'live', 0, 0, ?, 1, 1, 1, ?, ?, 'req_test', ?, ?)`,
  ).bind(`mcp:${r.slug}`, r.slug, r.slug, r.paused ? 1 : 0, r.removed ?? null, r.removed ? 1 : null, r.unfilled ? null : (r.owner ?? null), r.unfilled ? 0 : 1).run()
  await env.DB.prepare(
    `INSERT INTO tool_connection_tools (account_id, name, hub_name, def_hash, mode, hidden, generation, synced_at_ms) VALUES (?, 'search', ?, ?, 'read', NULL, 1, 1)`,
  ).bind(`mcp:${r.slug}`, `${r.slug}_search`, H).run()
}

const hubEntry = (slug: string, owner: string | null) => ({
  accountId: `mcp:${slug}`, slug, generation: 1, policyRev: 1, transport: 'https', path: 'none', connector: null, trusted: false, paused: false,
  state: 'live', list: { fetchedAtMs: T, ttlMs: 60_000, complete: true }, owner,
  tools: [{ name: 'search', hubName: `${slug}_search`, defHash: H, mode: 'read', hidden: null }],
})
const WRITE = { accountId: 'mcp:desk', name: 'reply', hubName: 'desk_reply', description: 'Reply.', inputSchema: { type: 'object' }, defHash: H, generation: 1, policyRev: 1, trusted: false, mode: 'ask' as const }

/** A hub that counts what it was asked: `list` is the sync's connection list (the owners it tells), `writes` the write tools it lists. */
function hub(o: { writes: boolean; list: 'fails' | Record<string, string | null> }) {
  const asked = { list: 0, writes: 0 }
  return {
    asked,
    connect: {
      listWriteTools: async () => { asked.writes++; return { ok: true as const, value: o.writes ? [WRITE] : [] } },
      listConnections: async (): Promise<HubResult<never>> => {
        asked.list++
        return o.list === 'fails'
          ? ({ ok: false, error: { code: 'unavailable', message: 'down' } } as never)
          : { ok: true, value: Object.entries(o.list).map(([slug, owner]) => hubEntry(slug, owner)) as never }
      },
    },
  }
}

/** The connections step as it was: any connection in the copy, the unfilled check, the sync, the acting member, then the writes read with its own check of the copy. */
async function oldConnections(db: D1Database, connect: ReturnType<typeof hub>['connect'] | null, run: Run) {
  const hubWrites = async (actingMemberId: string | null) => connect !== null
    && (await connectionRevs(db)) !== null
    && (await hubWriteTools({ connect, db, actingMemberId, requestId: 'old', log: entry => console.warn(entry) })).connections.length > 0
  if (connect === null || (await connectionRevs(db)) === null) return { list: [], stopped: [], dropped: 0, unknown: 0 }
  if ((await first<{ one: number }>(db, stmt('SELECT 1 AS one FROM tool_connections WHERE removed IS NULL AND owner_known = 0 LIMIT 1'))) !== null) {
    await syncConnections({ db, hub: connect, requestId: 'old', now: () => Date.now(), log: () => {} })
  }
  const acting = run === null ? null : await actingMemberFor(db, run)
  return promptConnections(db, await hubWrites(acting), acting)
}

const newConnections = (db: D1Database, connect: ReturnType<typeof hub>['connect'] | null, run: Run) =>
  turnPromptDeps({ DB: db, ...(connect === null ? {} : { HUB_CONNECT: connect }) }, run).connections!()

const counted = countingD1

async function reset(): Promise<void> {
  for (const table of ['tool_connection_tools', 'tool_connections', 'routine_slots', 'routines']) await env.DB.prepare(`DELETE FROM ${table}`).run()
}

beforeEach(async () => {
  await reset()
  await addPerson(A, 'admin')
  await addPerson(B, 'admin')
})
afterEach(() => vi.restoreAllMocks())

describe('the connections step', () => {
  type Scenario = { name: string; rows: Row[]; hub: Parameters<typeof hub>[0] | null; runs?: (routineChat: string) => Run[]; routine?: true }
  const SOME = { writes: true, list: { team: null, mine: A, theirs: B } }
  const ASKED = (chat: string): Run[] => [{ ownerId: A, chatId: 'c_a' }, { ownerId: B, chatId: 'c_b' }, { ownerId: 'm_nobody', chatId: 'c_n' }, null, { ownerId: SYSTEM_MEMBER_ID, chatId: chat }]
  const scenarios: Scenario[] = [
    { name: 'no connection in the copy', rows: [], hub: SOME },
    { name: 'team, personal and another person\'s connection, writes on', rows: [{ slug: 'team' }, { slug: 'mine', owner: A }, { slug: 'theirs', owner: B }], hub: SOME },
    { name: 'the same, no write tool listed', rows: [{ slug: 'team' }, { slug: 'mine', owner: A }, { slug: 'theirs', owner: B }], hub: { ...SOME, writes: false } },
    { name: 'only a removed row', rows: [{ slug: 'gone', removed: 'removed' }], hub: SOME },
    { name: 'only an absent row', rows: [{ slug: 'away', removed: 'absent' }], hub: SOME },
    { name: 'a removed row that is unfilled, beside a team connection', rows: [{ slug: 'gone', removed: 'removed', unfilled: true }, { slug: 'team' }], hub: SOME },
    { name: 'an unfilled row the sync fills', rows: [{ slug: 'team' }, { slug: 'late', unfilled: true }], hub: { writes: true, list: { team: null, late: A } } },
    { name: 'an unfilled row the sync can\'t fill', rows: [{ slug: 'team' }, { slug: 'late', unfilled: true }], hub: { writes: true, list: 'fails' } },
    { name: 'a paused personal connection', rows: [{ slug: 'team' }, { slug: 'mine', owner: A, paused: true }], hub: SOME },
    { name: 'no hub binding', rows: [{ slug: 'team' }, { slug: 'mine', owner: A }], hub: null },
    { name: 'a routine A wrote, with its connection', rows: [{ slug: 'team' }, { slug: 'mine', owner: A }], hub: SOME, routine: true },
  ]

  for (const s of scenarios) {
    it(`${s.name}: the new path names what the old path named and asks the hub the same`, async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      let chat = 'c_none'
      if (s.routine) {
        const r = await insertRoutine(routine({ creator_id: A, checked_until_ms: 1 }))
        chat = (await insertSlot({ routine_id: r.id, local_date: '2026-06-01', claimed_at_ms: 1, routine_rev: 1 })).chat_id
      }
      for (const run of ASKED(chat)) {
        // Each path starts from the same rows: a sync that fills a row changes them.
        const answers = []
        for (const path of [oldConnections, newConnections]) {
          await env.DB.prepare('DELETE FROM tool_connection_tools').run()
          await env.DB.prepare('DELETE FROM tool_connections').run()
          for (const r of s.rows) await seedRow(r)
          const h = s.hub === null ? null : hub(s.hub)
          const result = await path(env.DB, h?.connect ?? null, run)
          const owners = (await env.DB.prepare('SELECT slug, owner, owner_known FROM tool_connections ORDER BY slug').all()).results
          answers.push({ result, asked: h?.asked ?? null, owners })
        }
        expect(answers[1]).toEqual(answers[0])
      }
    })
  }

  it('names the team connections and the run\'s own personal ones, with the writes the hub lists', async () => {
    for (const r of [{ slug: 'team' }, { slug: 'mine', owner: A }, { slug: 'theirs', owner: B }]) await seedRow(r)
    const h = hub({ writes: true, list: {} })
    const got = await newConnections(env.DB, h.connect, { ownerId: A, chatId: 'c_a' })
    expect(got.list.map(c => c.slug)).toEqual(['mine', 'team'])
    expect(h.asked).toEqual({ list: 0, writes: 1 })
  })

  it('a row whose owner is unknown is named to no one, and the unfilled row is synced once before the prompt', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await seedRow({ slug: 'team' })
    await seedRow({ slug: 'late', unfilled: true })
    const h = hub({ writes: false, list: 'fails' })
    for (const run of [{ ownerId: A, chatId: 'c_a' }, null]) {
      expect(await newConnections(env.DB, h.connect, run)).toMatchObject({ list: [{ slug: 'team' }], unknown: 1 })
    }
    expect(h.asked.list).toBe(2)
  })
})

describe('a row the sync leaves unfilled', () => {
  it('is synced for once per retry time, never on every turn, and named to no one meanwhile', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    let now = T
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    await seedRow({ slug: 'team' })
    await seedRow({ slug: 'late', unfilled: true })
    const h = hub({ writes: false, list: 'fails' })
    const unfilled: UnfilledMemo = new Map()
    const turn = () => turnPromptDeps({ DB: env.DB, HUB_CONNECT: h.connect }, { ownerId: A, chatId: 'c_a' }, unfilled).connections!()
    for (let i = 0; i < 3; i++) expect(await turn()).toMatchObject({ list: [{ slug: 'team' }], unknown: 1 })
    expect(h.asked.list).toBe(1)
    expect(warn.mock.calls.filter(([line]) => (line as { event?: string }).event === 'prompt_connections_unfilled')).toHaveLength(1)
    now += UNFILLED_RETRY_MS - 1
    await turn()
    expect(h.asked.list).toBe(1)
    now += 1
    expect(await turn()).toMatchObject({ list: [{ slug: 'team' }], unknown: 1 })
    expect(h.asked.list).toBe(2)
  })
})

describe('a turn that starts during another turn\'s sync', () => {
  it('waits for that sync, so its prompt names the row the sync fills', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await seedRow({ slug: 'team' })
    await seedRow({ slug: 'late', unfilled: true })
    const h = hub({ writes: false, list: { team: null, late: null } })
    let open!: () => void
    const held = new Promise<void>(r => (open = r))
    let asked!: () => void
    const listing = new Promise<void>(r => (asked = r))
    const connect = { ...h.connect, listConnections: async () => { asked(); await held; return h.connect.listConnections() } }
    // The second turn's copy: the first turn's sync is let go once this turn has read which rows are unfilled.
    const db = new Proxy(env.DB, {
      get(target, key) {
        if (key !== 'prepare') { const v = Reflect.get(target, key); return typeof v === 'function' ? v.bind(target) : v }
        return (sql: string) => {
          const s = target.prepare(sql)
          if (!sql.includes('owner_known = 0) AS unfilled')) return s
          return { bind: (...params: unknown[]) => { const bound = s.bind(...params); return { first: async () => { const row = await bound.first(); open(); return row } } } }
        }
      },
    })
    const unfilled: UnfilledMemo = new Map()
    const first = turnPromptDeps({ DB: env.DB, HUB_CONNECT: connect }, null, unfilled).connections!()
    await listing
    const second = turnPromptDeps({ DB: db, HUB_CONNECT: connect }, null, unfilled).connections!()
    for (const got of await Promise.all([first, second])) expect(got).toMatchObject({ list: [{ slug: 'late' }, { slug: 'team' }], unknown: 0 })
    expect(h.asked.list).toBe(1)
  })
})

describe('reads in a row', () => {
  it('a turn with a connection makes 2 fewer D1 reads than before, and its reads wait on each other less', async () => {
    await seedRow({ slug: 'team' })
    await seedRow({ slug: 'desk' })
    const run = { ownerId: A, chatId: 'c_a' }
    const before = counted(env.DB)
    await oldConnections(before.db, hub({ writes: true, list: {} }).connect, run)
    const after = counted(env.DB)
    await newConnections(after.db, hub({ writes: true, list: {} }).connect, run)
    // Before: any, unfilled, acting member, any again, the writes read's names, the connections. After: the state, the acting
    // member and the connections together, then the writes read's names.
    expect(before.n).toMatchObject({ reads: 6, inARow: 6 })
    expect(after.n, countGuard('on the prompt\'s connections step (before the model call)', 'D1 reads, and reads in a row', 'server/prompt/connection-state.test.ts')).toMatchObject({ reads: 4, inARow: 2 })
  })
})

const run = () => ({ ownerId: A, chatId: 'c_a' })

describe('the connection rows read beside the first reads', () => {
  /** A copy that notes, in order, when the state read and the connection-rows read start. */
  function watched(events: string[]) {
    return new Proxy(env.DB, {
      get(target, key) {
        if (key !== 'prepare') { const v = Reflect.get(target, key); return typeof v === 'function' ? v.bind(target) : v }
        return (sql: string) => {
          const s = target.prepare(sql)
          const name = sql.includes('GROUP BY c.account_id') ? 'rows' : sql.includes('owner_known = 0) AS unfilled') ? 'state' : null
          if (name === null) return s
          return { bind: (...params: unknown[]) => { const bound = s.bind(...params); return { all: () => { events.push(name); return bound.all() }, first: () => { events.push(name); return bound.first() } } } }
        }
      },
    })
  }

  it('starts beside the state and the acting member, before the hub is asked for write tools', async () => {
    await seedRow({ slug: 'team' })
    const events: string[] = []
    const kept: PromptHubReads = { gateway: null, writes: async () => { events.push('writes'); return true } }
    const got = await turnPromptDeps({ DB: watched(events), HUB_CONNECT: hub({ writes: true, list: {} }).connect }, run(), new Map(), kept).connections!()
    expect(events).toEqual(['state', 'rows', 'writes'])
    expect(got.list.map(c => c.slug)).toEqual(['team'])
  })

  it('is read again after a sync that fills a row, so the row it filled is named', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await seedRow({ slug: 'team' })
    await seedRow({ slug: 'late', unfilled: true })
    const h = hub({ writes: false, list: { team: null, late: null } })
    const got = await turnPromptDeps({ DB: env.DB, HUB_CONNECT: h.connect }, run()).connections!()
    expect(got).toMatchObject({ list: [{ slug: 'late' }, { slug: 'team' }], unknown: 0 })
  })
})

describe('the prompt text', () => {
  it('is byte for byte what the connections step it replaced gave, on a fixture with team, personal and write connections', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    for (const r of [{ slug: 'team' }, { slug: 'mine', owner: A }, { slug: 'theirs', owner: B }]) await seedRow(r)
    const account = { accountId: 'shopify:store', connector: 'shopify', configured: true, status: { state: 'active', paused: false, needsReconnect: false } }
    const base = { gateway: { listAccounts: async () => ({ ok: true as const, value: [account] }) }, delivery: false, channels: async () => [], operations: async () => [] }
    const text = async (connections: NonNullable<TurnPromptDeps['connections']>) =>
      (await turnSystemPrompt({ ...base, connections } as never, 't_bytes')).text
    for (const writes of [true, false]) {
      const before = await text(async () => oldConnections(env.DB, hub({ writes, list: {} }).connect, run()))
      const after = await text(async () => newConnections(env.DB, hub({ writes, list: {} }).connect, run()))
      expect(before).toContain('Tools connected by address')
      expect(after).toBe(before)
    }
  })
})
