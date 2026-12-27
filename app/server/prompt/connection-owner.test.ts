// Whose a connection is, as the prompt reads it from the copy (`tool_connections.owner`, `owner_known`; migration 0907)
// instead of asking the hub's connection list on every turn. The old path is the reference: it named a connection when the
// hub's list said it was everyone's or the acting member's. Ways the new path can fail, written first:
//  1. it names a personal connection to another person's run, an Admin's included (the privacy failure);
//  2. it names a row the copy hasn't been told about (a stored row before the sync fills it) as everyone's;
//  3. once the sync has filled every row, it differs from the old path for some member, or loses a row the old path named;
//  4. the sync stores an owner without marking it known, or marks a row known without the hub's word, or a row the sync
//     already filled is written again;
//  5. the prompt asks the hub for its connection list while every row is filled, or doesn't fill unfilled rows once so the
//     first turn names them, or names them when that fill fails;
//  6. a row already filled stops being named to its owner when the hub later reports its entry unreadable (the hub still
//     refuses the call, so the copy keeps what it was told), or a connection prepared again as another person stays A's.
// Expected values are literals here or the reference's own answer over the hub's list this file holds; never the helpers
// under test.
import { env } from 'cloudflare:workers'
import { fc, test } from '@fast-check/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConnectionView, HubResult } from '../../hub/index/contract.ts'
import { syncConnections, toolConnectionStore } from '../db/tool-connections.ts'
import { promptConnections, turnPromptDeps, turnSystemPrompt } from './connected.ts'
import { addPerson } from '../routines/test-kit.ts'

const A = 'm_owner_a'
const B = 'm_owner_b'
const H = 'a'.repeat(64)
const T = Date.now() - 3_600_000

type Truth = { slug: string; owner: string | null }
/** The seeded brand as the hub knows it: everyone's, A's, B's, and a second of A's. */
const BRAND: Truth[] = [{ slug: 'team', owner: null }, { slug: 'mine', owner: A }, { slug: 'theirs', owner: B }, { slug: 'second', owner: A }]

const hubEntry = (t: Truth) => ({
  accountId: `mcp:${t.slug}`, slug: t.slug, generation: 1, policyRev: 1, transport: 'https', path: 'none', connector: null, trusted: false, paused: false,
  state: 'live', list: { fetchedAtMs: T, ttlMs: 60_000, complete: true }, owner: t.owner,
  tools: [{ name: 'search', hubName: `${t.slug}_search`, defHash: H, mode: 'read', hidden: null }],
})
const hubOf = (truth: readonly Truth[]) => ({ listConnections: async (): Promise<HubResult<never>> => ({ ok: true, value: truth.map(hubEntry) as never }) })

/** A row as the migration leaves it: no owner told, with its tool, as the sync once copied them. */
async function storedBeforeSync(t: Truth): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO tool_connections (account_id, slug, name, about, transport, path, connector, state, trusted, admin_may_sign_in, paused, generation, policy_rev, synced_at_ms, req_id)
     VALUES (?, ?, ?, '', 'https', 'none', NULL, 'live', 0, 0, 0, 1, 1, 1, 'req_test')`,
  ).bind(`mcp:${t.slug}`, t.slug, t.slug).run()
  await env.DB.prepare(
    `INSERT INTO tool_connection_tools (account_id, name, hub_name, def_hash, mode, hidden, generation, synced_at_ms) VALUES (?, 'search', ?, ?, 'read', NULL, 1, 1)`,
  ).bind(`mcp:${t.slug}`, `${t.slug}_search`, H).run()
}

const sync = (truth: readonly Truth[], only?: string) => syncConnections({
  db: env.DB, hub: hubOf(truth), requestId: `req_owner_${Math.random().toString(36).slice(2, 8)}`, now: () => Date.now(), log: () => {}, ...(only === undefined ? {} : { only }),
})

/** The old path's answer: the hub's list names it everyone's (null) or the acting member's. */
const oldPath = (truth: readonly Truth[], acting: string | null): string[] =>
  truth.filter(t => t.owner === null || t.owner === acting).map(t => t.slug).sort()
const newPath = async (acting: string | null): Promise<string[]> => (await promptConnections(env.DB, true, acting)).list.map(c => c.slug).sort()

afterEach(() => vi.restoreAllMocks())
beforeEach(async () => {
  await env.DB.prepare('DELETE FROM tool_connection_tools').run()
  await env.DB.prepare('DELETE FROM tool_connections').run()
})

describe('the prompt reads whose a connection is from the copy', () => {
  it('before the sync has filled a row, nothing is named to anyone: no row is read as everyone\'s', async () => {
    for (const t of BRAND) await storedBeforeSync(t)
    for (const acting of [A, B, null, 'm_owner_c']) expect(await newPath(acting)).toEqual([])
    expect(await promptConnections(env.DB, true, A)).toMatchObject({ list: [], unknown: 4 })
  })

  it('after the sync, every member gets what the old path gave: everyone\'s, their own personal ones, no one else\'s', async () => {
    for (const t of BRAND) await storedBeforeSync(t)
    expect(await sync(BRAND)).toMatchObject({ ok: true })
    expect(await newPath(A)).toEqual(['mine', 'second', 'team'])
    expect(await newPath(B)).toEqual(['team', 'theirs'])
    expect(await newPath(null)).toEqual(['team'])
    expect(await newPath('m_owner_c')).toEqual(['team'])
    for (const acting of [A, B, null, 'm_owner_c']) expect(await newPath(acting)).toEqual(oldPath(BRAND, acting))
    expect(await promptConnections(env.DB, true, A)).toMatchObject({ unknown: 0 })
  })

  it('the sync writes the owner and marks it known together, and an entry it can\'t read leaves its row unfilled', async () => {
    for (const t of BRAND) await storedBeforeSync(t)
    await sync(BRAND)
    const rows = (await env.DB.prepare('SELECT slug, owner, owner_known FROM tool_connections ORDER BY slug').all<{ slug: string; owner: string | null; owner_known: number }>()).results
    expect(rows).toEqual([
      { slug: 'mine', owner: A, owner_known: 1 }, { slug: 'second', owner: A, owner_known: 1 },
      { slug: 'team', owner: null, owner_known: 1 }, { slug: 'theirs', owner: B, owner_known: 1 },
    ])
    // A row the hub's list didn't name is tombstoned, and so named to no one.
    expect(await sync(BRAND.filter(t => t.slug !== 'mine'))).toMatchObject({ ok: true })
    expect(await newPath(A)).toEqual(['second', 'team'])
    // An entry the sync can't read leaves its row as it was: still unfilled, still left out.
    await storedBeforeSync({ slug: 'odd', owner: A })
    const broken = { listConnections: async (): Promise<HubResult<never>> => ({ ok: true, value: [{ accountId: 'mcp:odd', unreadable: 'internal' }, ...BRAND.map(hubEntry)] as never }) }
    await syncConnections({ db: env.DB, hub: broken, requestId: 'req_owner_broken', now: () => Date.now(), log: () => {} })
    expect(await newPath(A)).not.toContain('odd')
    expect((await env.DB.prepare("SELECT owner_known FROM tool_connections WHERE slug = 'odd'").first<{ owner_known: number }>())!.owner_known).toBe(0)
  })

  it('a filled row isn\'t written again by the next sync, and an owner is never stored on an unknown row', async () => {
    for (const t of BRAND) await storedBeforeSync(t)
    expect(await sync(BRAND)).toMatchObject({ ok: true })
    expect(await sync(BRAND)).toMatchObject({ ok: true, writes: 0 })
    await expect(env.DB.prepare("UPDATE tool_connections SET owner_known = 0 WHERE slug = 'mine'").run()).rejects.toThrow(/constraint/i)
  })

  it('the prompt never asks the hub for its connection list', async () => {
    for (const t of BRAND) await storedBeforeSync(t)
    await sync(BRAND)
    let listed = 0
    const hub = {
      listConnections: async () => { listed++; return { ok: true, value: [] } },
      listWriteTools: async () => ({ ok: true, value: [] }),
    }
    const deps = { ...turnPromptDeps({ DB: env.DB, HUB_CONNECT: hub }, null), gateway: { listAccounts: async (): Promise<HubResult<never[]>> => ({ ok: true, value: [] }) } }
    const p = await turnSystemPrompt(deps, 't_owner_hub')
    expect(p.text).toContain('Tools connected by address: team (tools named `team_*`')
    expect(listed).toBe(0)
  })
})

describe('over random brands and partly filled copies', () => {
  const owner = fc.constantFrom<string | null>(null, A, B)
  test.prop([
    fc.array(owner, { minLength: 1, maxLength: 5 }),
    fc.array(fc.boolean(), { minLength: 5, maxLength: 5 }),
    fc.constantFrom<string | null>(null, A, B, 'm_owner_c'),
  ])('a row left unfilled is never named, a filled one is named as the old path names it, and a personal one never reaches another member', async (owners, filled, acting) => {
    await env.DB.prepare('DELETE FROM tool_connection_tools').run()
    await env.DB.prepare('DELETE FROM tool_connections').run()
    const truth: Truth[] = owners.map((o, i) => ({ slug: `c${i}`, owner: o }))
    for (const t of truth) await storedBeforeSync(t)
    const told = truth.filter((_, i) => filled[i])
    for (const t of told) expect(await sync(truth, `mcp:${t.slug}`)).toMatchObject({ ok: true })
    const named = await newPath(acting)
    expect(named).toEqual(oldPath(told, acting))
    for (const slug of named) {
      const t = truth.find(x => x.slug === slug)!
      expect(t.owner === null || t.owner === acting).toBe(true)
    }
  })
})

describe('the prompt, a row already filled, and a connection prepared again', () => {
  const runOf = (id: string) => ({ ownerId: id, chatId: `c_${id}` })
  const nameds = (text: string) => ({ mine: text.includes('mine (tools named `mine_*`'), team: text.includes('team (tools named `team_*`') })
  const promptFor = (hub: { listConnections: () => Promise<unknown> }, id: string) => {
    const deps = { ...turnPromptDeps({ DB: env.DB, HUB_CONNECT: { ...hub, listWriteTools: async () => ({ ok: true, value: [] }) } }, runOf(id)), gateway: { listAccounts: async (): Promise<HubResult<never[]>> => ({ ok: true, value: [] }) } }
    return turnSystemPrompt(deps, `t_owner_${id}`)
  }

  it('an entry the hub later reports unreadable leaves a filled row named to its owner and to no one else', async () => {
    await addPerson(A, 'admin')
    await addPerson(B, 'admin')
    for (const t of BRAND) await storedBeforeSync(t)
    expect(await sync(BRAND)).toMatchObject({ ok: true })
    const unreadable = { listConnections: async () => ({ ok: true, value: [{ accountId: 'mcp:mine', unreadable: 'internal' }, ...BRAND.filter(t => t.slug !== 'mine').map(hubEntry)] }) }
    await syncConnections({ db: env.DB, hub: unreadable as never, requestId: 'req_owner_unreadable', now: () => Date.now(), log: () => {} })
    expect(nameds((await promptFor(unreadable, A)).text)).toEqual({ mine: true, team: true })
    expect(nameds((await promptFor(unreadable, B)).text)).toEqual({ mine: false, team: true })
  })

  it('a connection prepared again as another person is theirs and no longer its first owner\'s', async () => {
    const store = toolConnectionStore({ db: env.DB })
    const at = (n: number) => ({ actorId: A, requestId: `req_owner_gen_${n}`, nowMs: Date.now() + n })
    const view = (generation: number, owner: string): ConnectionView => ({
      accountId: 'mcp:mine', slug: 'mine', generation, policyRev: 1, transport: 'https', path: 'none', connector: null,
      destinations: { mcp: 'https://mine.example.com/mcp', metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null },
      era: null, settings: {}, trusted: false, paused: false, state: 'live', list: { fetchedAtMs: T, ttlMs: 60_000, complete: true }, owner,
    })
    const tool = (generation: number) => env.DB.prepare(
      "INSERT INTO tool_connection_tools (account_id, name, hub_name, def_hash, mode, hidden, generation, synced_at_ms) VALUES ('mcp:mine', 'search', 'mine_search', ?, 'read', NULL, ?, 1)",
    ).bind(H, generation).run()
    await store.prepared(view(1, A), { name: 'Mine', about: '' }, at(1))
    await tool(1)
    expect(await newPath(A)).toEqual(['mine'])
    expect(await newPath(B)).toEqual([])
    // The hub removed it (its tombstone is generation 2) and B prepares the name again: generation 3.
    await store.removed('mcp:mine', true, 2, at(2))
    expect(await newPath(A)).toEqual([])
    await store.prepared(view(3, B), { name: 'Mine', about: '' }, at(3))
    await tool(3)
    expect(await newPath(A)).toEqual([])
    expect(await newPath(B)).toEqual(['mine'])
    expect(await env.DB.prepare("SELECT owner, owner_known, generation FROM tool_connections WHERE slug = 'mine'").first()).toEqual({ owner: B, owner_known: 1, generation: 3 })
  })

  it('unfilled rows get one sync before the first turn names them, and none after', async () => {
    await addPerson(A, 'admin')
    await addPerson(B, 'admin')
    for (const t of BRAND) await storedBeforeSync(t)
    let listed = 0
    const hub = { listConnections: async () => { listed++; return hubOf(BRAND).listConnections() } }
    expect(nameds((await promptFor(hub, A)).text)).toEqual({ mine: true, team: true })
    expect(listed).toBe(1)
    expect(nameds((await promptFor(hub, B)).text)).toEqual({ mine: false, team: true })
    expect(listed).toBe(1)
  })

  it('when that sync fails, the unfilled rows are left out of every prompt and the turn still builds', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await addPerson(A, 'admin')
    for (const t of BRAND) await storedBeforeSync(t)
    for (const hub of [
      { listConnections: async () => { throw new Error('hub unreachable') } },
      { listConnections: async () => ({ ok: false, error: { code: 'upstream_unavailable', message: 'down' } }) },
    ]) {
      const text = (await promptFor(hub, A)).text
      expect(nameds(text)).toEqual({ mine: false, team: false })
      expect(text.length).toBeGreaterThan(0)
    }
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ event: 'prompt_connections_sync_failed', code: 'upstream_unavailable' }))
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM tool_connections WHERE owner_known = 0').first<{ n: number }>())!.n).toBe(4)
  })
})
