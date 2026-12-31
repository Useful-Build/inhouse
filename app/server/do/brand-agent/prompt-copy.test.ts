// The prompt's copy of the hub's answers (prompt-copy.ts), in a BrandAgent's own SQLite with the test D1. Ways it can
// fail, written first:
//  1. a prompt built from the copy differs by a byte (or in its version, apps or acting word) from the one the hub's
//     own answers give;
//  2. a turn still waits on the hub once the copy holds its answers (a hub that never answers costs the deadline and
//     the fallback), or a new chat's two builds (its start ahead, then its first turn) each ask the hub;
//  3. a change to the tools isn't in the next turn's prompt, or a change to another list reads the hub;
//  4. a refresh that fails (an error, a throw, a malformed answer) loses the last good answer, or isn't logged;
//  5. a member's copy outlives their person data delete;
//  6. the tool lists' stamp stays the same when what a turn's servers list changed (a tool removed, renamed or
//     described anew, a write tool, an account, an operation, the image models an Admin chose, a connection switched off, the Worker's version), or
//     differs for the same lists; or is given with no lists read for the member, or for a system run;
//  7. a change on a brand with thousands of kept members reads the hub for all of them at once, or a person whose answer
//     it didn't read again gets the "no writes" kept from before it;
//  8. the prompt names a former Admin's own connection as one they can use, or loses an Admin's or a team one.
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { fc, test } from '@fast-check/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountSummary, HubResult } from '../../../hub/index/contract.ts'
import { runs } from '../../../shared/testing/prop-runs.ts'
import { promptHubReads, turnPromptDeps, turnSystemPrompt, type TurnPrompt } from '../../prompt/connected.ts'
import { ADMIN, ASKER, world } from '../../outbox/test-support.ts'
import { resetPermissions } from '../../permissions/test-support.ts'
import { actingFor } from '../../routines/acting.ts'
import type { BrandAgent } from './index.ts'
import { SYSTEM_MEMBER_ID } from '../../db/ids.ts'
import { CHANGE_WAIT_MS, chosenForLists, hubMemberLists, PromptCopy, REFRESH_MEMBERS_MAX, withOwnOff } from './prompt-copy.ts'

type Hub = { accounts: HubResult<AccountSummary[]> | Promise<HubResult<AccountSummary[]>> | 'throws' | 'never'; writes: boolean | Promise<boolean> | 'throws'; calls: number; writesPartial?: true; reads?: 'ask' | 'write' }

function account(accountId: string, o: { paused?: boolean; needsReconnect?: boolean; configured?: boolean } = {}): AccountSummary {
  return {
    accountId, connector: accountId === 'mcp:teamslack' ? 'slack' : accountId.split(':')[0]!, configured: o.configured ?? true,
    status: {
      accountId, state: 'active', kid: 'k1', expiresAt: null, scopes: [], lastError: null, paused: o.paused ?? false, kind: 'mcp_runtime',
      connectedBy: null, connectedAt: null, revokeFailedAt: null, needsReconnect: o.needsReconnect ?? false,
    },
  }
}
const SHOPIFY = account('shopify:store')
const DESK_REPLY = { accountId: 'mcp:desk', name: 'reply', hubName: 'desk_reply', description: 'Reply.', inputSchema: { type: 'object' }, defHash: 'a'.repeat(64), generation: 1, policyRev: 1, trusted: false, mode: 'write' as const }

/** The hub's two answers the prompt reads, as `HUB_CONNECT` gives them; each call counted. */
function fakeHub(h: Hub) {
  return {
    listAccounts: async (): Promise<HubResult<AccountSummary[]>> => {
      h.calls++
      if (h.accounts === 'throws') throw new Error('hub down')
      if (h.accounts === 'never') return new Promise(() => {})
      return await h.accounts
    },
    listWriteTools: async () => {
      h.calls++
      if (h.writes === 'throws') throw new Error('hub down')
      return { ok: true, value: (await h.writes) ? [{ ...DESK_REPLY, ...(h.reads ? { reads: true, mode: h.reads } : {}) }] : [], ...(h.writesPartial ? { partial: true } : {}) }
    },
    listConnections: async () => { throw new Error('the prompt asked the hub for its connection list') },
  }
}

/** One live connection with a confirmed write tool, so the hub's word on writes changes the Actions line. */
async function seedConnection(): Promise<void> {
  await env.DB.prepare('DELETE FROM tool_connection_tools').run()
  await env.DB.prepare('DELETE FROM tool_connections').run()
  await env.DB.prepare(
    `INSERT INTO tool_connections (account_id, slug, name, about, transport, path, connector, state, trusted, admin_may_sign_in, paused,
       generation, policy_rev, synced_at_ms, removed, removed_at_ms, req_id, owner, owner_known)
     VALUES ('mcp:desk', 'desk', 'Help desk', '', 'https', 'none', NULL, 'live', 0, 0, 0, 1, 1, 1, NULL, NULL, 'req_test', NULL, 1)`,
  ).run()
  await env.DB.prepare(
    `INSERT INTO tool_connection_tools (account_id, name, hub_name, def_hash, mode, hidden, generation, synced_at_ms) VALUES ('mcp:desk', 'reply', 'desk_reply', ?, 'write', NULL, 1, 1)`,
  ).bind('a'.repeat(64)).run()
}

/** A BrandAgent no other test has used. */
const freshAgent = () => `prompt-copy-${crypto.randomUUID()}`

/**
 * An empty `prompt_copy` in the BrandAgent called `agent`, and a copy over it reading `hub`. A property names one agent for
 * all its runs: each new object sets an alarm for its seed tasks, and a hundred of those then run in the next test's time.
 */
async function inCopy(hub: Hub, body: (copy: PromptCopy, build: (turnId: string) => Promise<TurnPrompt>, sql: SqlStorage) => Promise<void>, agent = freshAgent()): Promise<void> {
  await runInDurableObject(env.BRAND_AGENT.getByName(agent), async (_: BrandAgent, state) => {
    state.storage.sql.exec('DELETE FROM prompt_copy')
    const promptEnv = { DB: env.DB, HUB_CONNECT: fakeHub(hub) }
    const copy = new PromptCopy({ sql: state.storage.sql, now: () => Date.now(), hub: promptHubReads(promptEnv) })
    await body(copy, turnId => turnSystemPrompt(turnPromptDeps(promptEnv, null, undefined, copy.reads()), turnId), state.storage.sql)
  })
}

/** Today's prompt: the hub's own answers, read now. */
const fromHub = (hub: Hub, turnId: string) => turnSystemPrompt(turnPromptDeps({ DB: env.DB, HUB_CONNECT: fakeHub(hub) }, null), turnId)

const refreshFailures = (spy: { mock: { calls: unknown[][] } }) =>
  spy.mock.calls.map(([l]) => l as Record<string, unknown>).filter(l => l.event === 'prompt_copy_refresh_failed').map(({ kind, code }) => ({ kind, code }))

beforeEach(async () => {
  await resetPermissions(env.DB)
  await seedConnection()
})
afterEach(() => vi.restoreAllMocks())

describe('a change to the tools on a brand with thousands of kept members', () => {
  /** A copy over `kept` members told "no writes" (`m_1` the longest ago), over a hub that refuses more than `room` reads at a time. */
  async function inBrand(kept: number, room: number, body: (copy: PromptCopy, hub: { writes: boolean; down: boolean; hold: Promise<void> | null; reads: string[]; peak: number }, sql: SqlStorage) => Promise<void>) {
    const hub = { writes: false, down: false, hold: null as Promise<void> | null, reads: [] as string[], peak: 0 }
    let now = 0
    const agent = env.BRAND_AGENT.getByName(`prompt-copy-${crypto.randomUUID()}`)
    await runInDurableObject(agent, async (_: BrandAgent, state) => {
      const copy = new PromptCopy({
        sql: state.storage.sql, now: () => 10_000 + ++now,
        hub: {
          gateway: { listAccounts: async () => ({ ok: true, value: [SHOPIFY] }) },
          writes: async acting => {
            hub.reads.push(acting ?? '')
            const answer = hub.writes
            inFlight++
            hub.peak = Math.max(hub.peak, inFlight)
            const refused = hub.down || inFlight > room
            await (hub.hold ?? new Promise(resolve => setTimeout(resolve, 0)))
            inFlight--
            return refused ? null : answer
          },
        },
      })
      state.storage.sql.exec(
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?) INSERT INTO prompt_copy (kind, member_id, value_json, at_ms) SELECT 'writes', 'm_' || i, 'false', i FROM n", kept)
      await body(copy, hub, state.storage.sql)
    })
  }
  let inFlight = 0
  beforeEach(() => { inFlight = 0 })

  it("reads a few of them, the most recent, and anyone else's next turn asks the hub and sees the new write tool", async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await inBrand(3000, 50, async (copy, hub) => {
      hub.writes = true
      copy.listsChanged(['tools'])
      // Not one of the recent ones, and right after the notice.
      expect(await copy.reads().writes('m_7')).toBe(true)
      await copy.refresh('run_start')
      expect(hub.peak).toBeLessThanOrEqual(REFRESH_MEMBERS_MAX + 1)
      expect(hub.reads.length).toBeLessThanOrEqual(2 * REFRESH_MEMBERS_MAX)
      hub.reads = []
      // Read again by the refresh, or by the turn above: kept, so nothing is asked.
      expect(await copy.reads().writes('m_3000')).toBe(true)
      expect(await copy.reads().writes('m_7')).toBe(true)
      expect(hub.reads).toEqual([])
    })
  })

  it('a hub that is down gives a kept "has writes" and never a kept "no writes"; once it answers, the next turn sees the tool', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await inBrand(1, 50, async (copy, hub, sql) => {
      sql.exec("INSERT INTO prompt_copy (kind, member_id, value_json, at_ms) VALUES ('writes', 'm_had', 'true', 1)")
      hub.down = true
      copy.listsChanged(['tools'])
      await copy.refresh('run_start')
      expect(await copy.reads().writes('m_1')).toBeNull()
      expect(await copy.reads().writes('m_had')).toBe(true)
      Object.assign(hub, { down: false, writes: true })
      expect(await copy.reads().writes('m_1')).toBe(true)
    })
  })

  it("a hub too slow for the turn costs it the wait and no more, and the late answer is the next turn's", async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await inBrand(20, 50, async (copy, hub) => {
        let release!: () => void
        Object.assign(hub, { writes: true, hold: new Promise<void>(resolve => { release = resolve }) })
        copy.listsChanged(['tools'])
        const turn = copy.reads().writes('m_1')
        await vi.advanceTimersByTimeAsync(CHANGE_WAIT_MS)
        expect(await turn).toBeNull()
        release()
        await vi.advanceTimersByTimeAsync(0)
        hub.reads = []
        expect(await copy.reads().writes('m_1')).toBe(true)
        expect(hub.reads).toEqual([])
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('an answer asked for before the change is never kept past it', async () => {
    await inBrand(0, 50, async (copy, hub) => {
      let release!: () => void
      hub.hold = new Promise<void>(resolve => { release = resolve })
      const before = copy.reads().writes('m_new')
      const socket = copy.refresh('socket', 'm_open')
      hub.writes = true
      copy.listsChanged(['tools'])
      hub.hold = null
      release()
      expect(await before).toBe(false)
      await socket
      expect(await copy.reads().writes('m_new')).toBe(true)
      expect(await copy.reads().writes('m_open')).toBe(true)
    })
  })

  it('more people than one refresh reads are all read, a few at a time', async () => {
    await inBrand(0, REFRESH_MEMBERS_MAX, async (copy, hub, sql) => {
      hub.writes = true
      const people = Array.from({ length: 3 * REFRESH_MEMBERS_MAX }, (_, n) => `m_p${n}`)
      for (const p of people) void copy.refresh('socket', p)
      await vi.waitFor(() => expect(sql.exec("SELECT 1 FROM prompt_copy WHERE kind = 'writes' AND value_json = 'true'").toArray()).toHaveLength(people.length), { timeout: 20_000 })
      expect(hub.peak).toBeLessThanOrEqual(REFRESH_MEMBERS_MAX)
      expect([...hub.reads].sort()).toEqual([...people].sort())
    })
  })
})

describe("the prompt built from BrandAgent's copy", () => {
  const accountArb = fc.record({
    id: fc.constantFrom('shopify:store', 'mcp:teamslack', 'gorgias:desk'),
    paused: fc.boolean(), needsReconnect: fc.boolean(), configured: fc.boolean(),
  }).map(a => account(a.id, a))
  const agent = freshAgent()
  test.prop([fc.uniqueArray(accountArb, { selector: a => a.accountId, maxLength: 3 }), fc.boolean()], { numRuns: runs('default') })(
    'is byte for byte the prompt the hub\'s own answers give, with the same version, apps and acting word',
    async (accounts, writes) => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const hub: Hub = { accounts: { ok: true, value: accounts }, writes, calls: 0 }
      const today = await fromHub(hub, 't_today')
      await inCopy(hub, async (copy, build) => {
        await copy.refresh('socket', null)
        expect(await build('t_kept')).toEqual(today)
      }, agent)
    },
  )
})

describe('a turn never waits on the hub once the copy holds its answers', () => {
  it('a hub that never answers costs nothing: the prompt is the one the copy gives, and the hub is not asked', async () => {
    const hub: Hub = { accounts: { ok: true, value: [SHOPIFY] }, writes: true, calls: 0 }
    const built = await fromHub(hub, 't_today')
    await inCopy(hub, async (copy, build) => {
      await copy.refresh('socket', null)
      hub.accounts = 'never'
      hub.writes = 'throws'
      hub.calls = 0
      // Past the hub's deadline the turn would get the fallback, which names no app.
      expect(await build('t_dead_hub')).toEqual(built)
      expect(built.apps).toEqual(['Shopify'])
      expect(hub.calls).toBe(0)
    })
  })

  it("the first start with no copy asks the hub once and keeps its answers: a new chat's second build asks nothing", async () => {
    const hub: Hub = { accounts: { ok: true, value: [SHOPIFY] }, writes: true, calls: 0 }
    await inCopy(hub, async (_copy, build) => {
      const ahead = await build('prestart')
      expect(hub.calls).toBe(2)
      expect(await build('t_first')).toEqual(ahead)
      expect(hub.calls).toBe(2)
    })
  })
})

describe('a change to the tools', () => {
  it("is in the next turn's prompt: the turn reads after the change's refresh", async () => {
    const hub: Hub = { accounts: { ok: true, value: [] }, writes: false, calls: 0 }
    await inCopy(hub, async (copy, build) => {
      await build('t_before')
      expect((await build('t_still')).apps).toEqual([])
      hub.accounts = { ok: true, value: [SHOPIFY] }
      hub.writes = true
      // Not awaited: the turn comes right after the notice.
      copy.listsChanged(['tools', 'notifications'])
      expect(await build('t_after')).toEqual(await fromHub(hub, 't_today'))
    })
  })

  it('that comes while a refresh runs and another waits is still read: the waiting one re-reads every kept member', async () => {
    const hub: Hub = { accounts: { ok: true, value: [SHOPIFY] }, writes: false, calls: 0 }
    await inCopy(hub, async (copy, build, sql) => {
      await build('t_fill')
      let release!: () => void
      hub.accounts = new Promise(resolve => { release = () => resolve({ ok: true, value: [SHOPIFY] }) })
      // A socket's refresh runs (its accounts read held), and a turn's start queues the next one.
      const running = copy.refresh('socket', null)
      await new Promise(resolve => setTimeout(resolve, 0))
      void copy.refresh('run_start')
      // Then the tools change: it joins the queued refresh.
      hub.writes = true
      copy.listsChanged(['tools'])
      release()
      await running
      await build('t_after')
      expect(sql.exec<{ value_json: string }>("SELECT value_json FROM prompt_copy WHERE kind = 'writes'").toArray().map(r => JSON.parse(r.value_json))).toEqual([true])
    })
  })

  it('a change to another list reads nothing from the hub', async () => {
    const hub: Hub = { accounts: { ok: true, value: [SHOPIFY] }, writes: true, calls: 0 }
    await inCopy(hub, async (copy, build) => {
      await build('t_fill')
      hub.calls = 0
      copy.listsChanged(['chat', 'usage'])
      await build('t_next')
      expect(hub.calls).toBe(0)
    })
  })
})

describe('a refresh that fails', () => {
  it.each([
    ['answers an error', { accounts: { ok: false as const, error: { code: 'upstream_unavailable' as const, message: 'down' } }, writes: 'throws' as const }, 'upstream_unavailable'],
    ['throws', { accounts: 'throws' as const, writes: 'throws' as const }, 'threw'],
  ])('keeps the last good answers and logs the failure, when the hub %s', async (_name, down, code) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const hub: Hub = { accounts: { ok: true, value: [SHOPIFY] }, writes: true, calls: 0 }
    const built = await fromHub(hub, 't_today')
    await inCopy(hub, async (copy, build) => {
      await build('t_fill')
      Object.assign(hub, down)
      await copy.refresh('run_start')
      expect(refreshFailures(error)).toEqual([{ kind: 'accounts', code }, { kind: 'writes', code: 'unreadable' }])
      expect(await build('t_after')).toEqual(built)
    })
  })
})

describe('the accounts the copy keeps', () => {
  it("hold only what the prompt reads: never who connected an account, its key, scopes, error or times", async () => {
    const connected: AccountSummary = { ...SHOPIFY, status: { ...SHOPIFY.status, connectedBy: 'm_admin', connectedAt: '2026-12-11T10:00:00.000Z' as never, kid: 'k9', scopes: ['read_orders'], lastError: { code: 'upstream_unavailable', at: '2026-12-11T10:01:00.000Z' as never }, revokeFailedAt: '2026-12-11T10:02:00.000Z' as never, expiresAt: '2026-12-12T10:00:00.000Z' as never } }
    const hub: Hub = { accounts: { ok: true, value: [connected] }, writes: true, calls: 0 }
    await inCopy(hub, async (copy, build, sql) => {
      // Kept both ways: by a refresh, and by a turn's own read with nothing kept.
      for (const keep of [() => copy.refresh('socket', null), async () => { await build('t_fill') }]) {
        sql.exec('DELETE FROM prompt_copy')
        await keep()
        const rows = sql.exec<{ value_json: string }>("SELECT value_json FROM prompt_copy WHERE kind = 'accounts'").toArray()
        expect(rows).toHaveLength(1)
        expect(rows[0]!.value_json).not.toMatch(/m_admin|k9|read_orders|upstream_unavailable|2026-12/)
        expect(JSON.parse(rows[0]!.value_json)).toEqual([{ ...connected, status: { ...connected.status, connectedBy: null, connectedAt: null, kid: null, scopes: [], lastError: null, revokeFailedAt: null, expiresAt: null } }])
      }
      // The prompt from the kept row is the prompt from the hub's whole answer.
      expect((await build('t_kept')).text).toBe((await fromHub(hub, 't_kept')).text)
    })
  })
})

describe("a person's data delete", () => {
  it('takes their copy with it and leaves everyone else\'s', async () => {
    const hub: Hub = { accounts: { ok: true, value: [SHOPIFY] }, writes: true, calls: 0 }
    const agent = env.BRAND_AGENT.getByName(`prompt-copy-${crypto.randomUUID()}`)
    await runInDurableObject(agent, async (instance: BrandAgent, state) => {
      const copy = new PromptCopy({ sql: state.storage.sql, now: () => Date.now(), hub: promptHubReads({ DB: env.DB, HUB_CONNECT: fakeHub(hub) }) })
      await copy.refresh('socket', 'm_gone')
      await copy.refresh('socket', 'm_kept')
      const answer = await instance.personData({ personId: 'm_gone', mode: 'delete' })
      expect(answer).toMatchObject({ counts: { prompt_copy: 1 } })
      expect(state.storage.sql.exec<{ member_id: string }>("SELECT member_id FROM prompt_copy WHERE kind = 'writes'").toArray().map(r => r.member_id)).toEqual(['m_kept'])
    })
  })

  it('is never written back: not by a refresh after it, nor by one whose read was in flight', async () => {
    const hub: Hub = { accounts: { ok: true, value: [SHOPIFY] }, writes: true, calls: 0 }
    const agent = env.BRAND_AGENT.getByName(`prompt-copy-${crypto.randomUUID()}`)
    await runInDurableObject(agent, async (instance: BrandAgent, state) => {
      const copy = new PromptCopy({ sql: state.storage.sql, now: () => Date.now(), hub: promptHubReads({ DB: env.DB, HUB_CONNECT: fakeHub(hub) }) })
      ;(instance as unknown as { promptCopy: PromptCopy }).promptCopy = copy
      const rows = (member: string) => state.storage.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM prompt_copy WHERE member_id = ?', member).one().n
      // Read by a turn (so the next refresh reads them again), then deleted; then a refresh runs.
      await copy.reads().writes('m_gone')
      expect(rows('m_gone')).toBe(1)
      await instance.personData({ personId: 'm_gone', mode: 'delete' })
      await copy.refresh('run_start')
      expect(rows('m_gone')).toBe(0)
      // A refresh whose read for them is in flight when they're deleted.
      await copy.reads().writes('m_late')
      let release!: () => void
      hub.writes = new Promise(resolve => { release = () => resolve(true) })
      const late = copy.refresh('socket', 'm_late')
      await new Promise(resolve => setTimeout(resolve, 0))
      await instance.personData({ personId: 'm_late', mode: 'delete' })
      release()
      await late
      expect(rows('m_late')).toBe(0)
    })
  })
})

describe("the tool lists' stamp", () => {
  /** `partial` / `writesPartial`: the hub says its read / write list is short (a connection it couldn't read now). */
  type Lists = { tools: { name: string; description: string }[]; writes: boolean; accounts: AccountSummary[]; operations: string[]; off: string[]; version: string; partial?: true; writesPartial?: true }
  const OWNER = 'm_owner'

  /** A copy over an empty `prompt_copy` (as `inCopy`'s) reading `lists` from a fake hub; `stamp` refreshes it and stamps a turn. */
  async function inStamps(body: (stamp: (l: Lists, owner?: string) => Promise<string | undefined>, copy: PromptCopy, current: { lists: Lists }, hub: Hub) => Promise<void>, first: Lists, agent = freshAgent()) {
    const current = { lists: first }
    const hub: Hub = { accounts: { ok: true, value: first.accounts }, writes: first.writes, calls: 0, ...(first.writesPartial ? { writesPartial: true as const } : {}) }
    const listsEnv = {
      DB: env.DB,
      HUB_CONNECT: fakeHub(hub),
      HUB: { listTools: async () => ({ ok: true, value: current.lists.tools, ...(current.lists.partial ? { partial: true } : {}) }), callTool: async () => { throw new Error('the stamp called a tool') } },
    }
    await runInDurableObject(env.BRAND_AGENT.getByName(agent), async (_: BrandAgent, state) => {
      state.storage.sql.exec('DELETE FROM prompt_copy')
      const copy = new PromptCopy({ sql: state.storage.sql, now: () => Date.now(), hub: promptHubReads(listsEnv), lists: hubMemberLists(listsEnv) })
      const stamp = async (l: Lists, owner = OWNER) => {
        current.lists = l
        Object.assign(hub, { accounts: { ok: true, value: l.accounts }, writes: l.writes, writesPartial: l.writesPartial })
        await copy.refresh('socket', owner)
        return copy.toolStamp({ ownerId: owner, connectionsOff: l.off }, l.version, async () => l.operations)
      }
      await body(stamp, copy, current, hub)
    })
  }

  const listsArb: fc.Arbitrary<Lists> = fc.record({
    tools: fc.uniqueArray(fc.record({ name: fc.constantFrom('desk_search', 'desk_reply', 'shop_orders'), description: fc.constantFrom('Finds.', 'Sends.') }), { selector: t => t.name, maxLength: 3 }),
    writes: fc.boolean(),
    accounts: fc.subarray([SHOPIFY, account('mcp:teamslack')]),
    operations: fc.subarray(['brief.write', 'report.read']),
    off: fc.shuffledSubarray(['mcp:desk', 'shopify:store']),
    version: fc.constantFrom('v1', 'v2'),
  })
  /** What a turn's servers list, as the stamp should see it: the switched-off connections in any order are one set. */
  const same = (a: Lists, b: Lists) => JSON.stringify({ ...a, off: [...a.off].sort() }) === JSON.stringify({ ...b, off: [...b.off].sort() })

  const agent = freshAgent()
  test.prop([listsArb, listsArb], { numRuns: runs('default') })('two turns get the same stamp exactly when their servers list the same', async (a, b) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await inStamps(async stamp => {
      const first = await stamp(a)
      const second = await stamp(b)
      expect(first).toMatch(/^[0-9a-f]{64}$/)
      expect(second).toMatch(/^[0-9a-f]{64}$/)
      expect(first === second).toBe(same(a, b))
    }, a, agent)
  })

  const BASE: Lists = { tools: [{ name: 'desk_search', description: 'Finds.' }, { name: 'desk_reply', description: 'Sends.' }], writes: true, accounts: [SHOPIFY], operations: [], off: [], version: 'v1' }

  it('a removed tool changes it', async () => {
    await inStamps(async stamp => {
      const before = await stamp(BASE)
      expect(await stamp({ ...BASE, tools: BASE.tools.slice(0, 1) })).not.toBe(before)
    }, BASE)
  })

  it('a short list keeps the last good stamp, and the whole list again gives the same one; after a change, none', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await inStamps(async (stamp, copy, current) => {
      const whole = await stamp(BASE)
      expect(await stamp({ ...BASE, tools: BASE.tools.slice(0, 1), partial: true })).toBe(whole)
      expect(warn).toHaveBeenCalledWith({ event: 'prompt_copy_lists_short', why: 'socket' })
      expect(await stamp(BASE)).toBe(whole)
      // A change's refresh drops the old hash first: a short read then leaves no stamp, so the runner reads its lists.
      current.lists = { ...BASE, tools: BASE.tools.slice(0, 1), partial: true }
      copy.listsChanged(['tools'])
      expect(await copy.toolStamp({ ownerId: OWNER }, BASE.version, async () => BASE.operations)).toBeUndefined()
    }, BASE)
  })

  it('knows a tool that only reads and asks first by the name the agent calls; a short list keeps that, a change forgets it until read again', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await inStamps(async (stamp, copy, _, hub) => {
      const asks = () => ['mcp__actions__desk_reply', 'mcp__actions__desk_other', 'mcp__apps__desk_reply', 'desk_reply'].map(t => copy.asksToRead(t))
      const none = [false, false, false, false]
      await stamp(BASE)
      expect(asks()).toEqual(none)
      // Always allow: it runs with nobody asked.
      hub.reads = 'write'
      await stamp(BASE)
      expect(asks()).toEqual(none)
      hub.reads = 'ask'
      await stamp(BASE)
      expect(asks()).toEqual([true, false, false, false])
      await stamp({ ...BASE, writes: false, writesPartial: true })
      expect(asks()).toEqual([true, false, false, false])
      delete hub.reads
      hub.writesPartial = undefined
      hub.writes = true
      const read = copy.refresh('changed')
      expect(asks()).toEqual(none)
      await read
      expect(asks()).toEqual(none)
    }, BASE)
  })

  it('a write list short of a connection keeps the last good stamp too; the whole list again gives the same one', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await inStamps(async (stamp, copy) => {
      const whole = await stamp(BASE)
      expect(await copy.reads().writes(OWNER)).toBe(true)
      // The hub skipped the connection with the write tool: its list lacks it, and says it is short.
      expect(await stamp({ ...BASE, writes: false, writesPartial: true })).toBe(whole)
      expect(warn).toHaveBeenCalledWith({ event: 'prompt_copy_lists_short', why: 'socket' })
      expect(await copy.reads().writes(OWNER)).toBe(true)
      expect(await stamp(BASE)).toBe(whole)
      // The same list, whole, did lose the tool.
      expect(await stamp({ ...BASE, writes: false })).not.toBe(whole)
      expect(await copy.reads().writes(OWNER)).toBe(false)
    }, BASE)
  })

  it("a turn's own read of a write list short of every tool is unknown and not kept; the whole list's word is", async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await inStamps(async (_stamp, copy, _current, hub) => {
      // Nothing kept yet: the turn reads the hub itself, which skipped the one connection with a write tool.
      expect(await copy.reads().writes(OWNER)).toBeNull()
      Object.assign(hub, { writes: true, writesPartial: undefined })
      expect(await copy.reads().writes(OWNER)).toBe(true)
      expect(hub.calls).toBe(2)
      Object.assign(hub, { writes: false })
      expect(await copy.reads().writes(OWNER)).toBe(true)
    }, { ...BASE, writes: false, writesPartial: true })
  })

  it("a change to the tools is in the next turn's stamp: the turn stamps after the change's refresh", async () => {
    await inStamps(async (stamp, copy, current) => {
      const before = await stamp(BASE)
      current.lists = { ...BASE, tools: [] }
      // Not awaited: the turn comes right after the notice.
      copy.listsChanged(['tools'])
      const after = await copy.toolStamp({ ownerId: OWNER }, BASE.version, async () => BASE.operations)
      expect(after).toMatch(/^[0-9a-f]{64}$/)
      expect(after).not.toBe(before)
    }, BASE)
  })

  it('a tools change that joins a refresh waiting behind a running one is in the next stamp', async () => {
    await inStamps(async (stamp, copy, current, hub) => {
      const before = await stamp(BASE)
      let release!: () => void
      hub.accounts = new Promise(resolve => { release = () => resolve({ ok: true, value: BASE.accounts }) })
      // A socket's refresh runs (its accounts read held), and a turn's start queues the next one.
      const running = copy.refresh('socket', null)
      await new Promise(resolve => setTimeout(resolve, 0))
      void copy.refresh('run_start')
      // Then a tool is removed, and its change joins the queued refresh.
      current.lists = { ...BASE, tools: BASE.tools.slice(0, 1) }
      copy.listsChanged(['tools'])
      release()
      await running
      const after = await copy.toolStamp({ ownerId: OWNER }, BASE.version, async () => BASE.operations)
      expect(after).toMatch(/^[0-9a-f]{64}$/)
      expect(after).not.toBe(before)
    }, BASE)
  })

  it("a change the hub made with no notice is in the stamp after the next start's refresh, even with no writes read", async () => {
    await inStamps(async (stamp, copy, current) => {
      const before = await stamp(BASE)
      // A hub deploy drops a tool and sends no notice; the turn after it stamps, and its start's refresh runs.
      current.lists = { ...BASE, tools: BASE.tools.slice(0, 1) }
      expect(await copy.toolStamp({ ownerId: OWNER }, BASE.version, async () => BASE.operations)).toBe(before)
      await copy.refresh('run_start')
      const after = await copy.toolStamp({ ownerId: OWNER }, BASE.version, async () => BASE.operations)
      expect(after).toMatch(/^[0-9a-f]{64}$/)
      expect(after).not.toBe(before)
    }, BASE)
  })

  it("a change whose refresh can't read the lists leaves no stamp; a plain refresh that fails keeps it", async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await inStamps(async (stamp, copy, _current, hub) => {
      const before = await stamp(BASE)
      // A start's refresh that fails keeps the last good answers, and so the stamp.
      hub.writes = 'throws'
      await copy.refresh('run_start', OWNER)
      expect(await copy.toolStamp({ ownerId: OWNER }, BASE.version, async () => BASE.operations)).toBe(before)
      // A tools change while the hub can't answer: the old lists can't vouch for the turn, so the runner reads them.
      copy.listsChanged(['tools'])
      expect(await copy.toolStamp({ ownerId: OWNER }, BASE.version, async () => BASE.operations)).toBeUndefined()
    }, BASE)
  })

  it("none for a system run, or for a member whose lists the copy hasn't read", async () => {
    await inStamps(async (stamp, copy) => {
      expect(await stamp(BASE, SYSTEM_MEMBER_ID)).toBeUndefined()
      await stamp(BASE)
      expect(await copy.toolStamp({ ownerId: 'm_unread' }, BASE.version, async () => BASE.operations)).toBeUndefined()
    }, BASE)
  })

  it("a routine's turn is stamped as the member it acts as (the egress's acting member), or as the brand's own lists", async () => {
    await inStamps(async (stamp, copy) => {
      const asOwner = await stamp(BASE)
      expect(asOwner).toBeDefined()
      const routine = (acting: string | null) => copy.toolStamp({ ownerId: SYSTEM_MEMBER_ID }, BASE.version, async () => BASE.operations, async () => acting)
      // Acting as its creator: the creator's own stamp, the same on the kept session's next turn, so it reads no list again.
      expect(await routine(OWNER)).toBe(asOwner)
      expect(await routine(OWNER)).toBe(asOwner)
      // Acting as no one (a system routine): the brand's lists, once a refresh read them (the turn's start asks for one).
      expect(await routine(null)).toBeUndefined()
      await copy.refresh('socket')
      const asBrand = await routine(null)
      expect(asBrand).toBeDefined()
      expect(await routine(null)).toBe(asBrand)
      // A member whose lists the copy hasn't read: none, as for a person's turn.
      expect(await routine('m_unread')).toBeUndefined()
    }, BASE)
  })

  it("an Admin's choice of image models changes it, and taking the choice back gives the same one: a kept chat reads the new list", async () => {
    const choose = (key: string, value: unknown) => env.DB.prepare("INSERT INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES ('brand', ?, ?, 1, 0, 'm_owner', 'req_stamp') ON CONFLICT (owner, key) DO UPDATE SET value_json = excluded.value_json").bind(key, JSON.stringify(value)).run()
    const clear = () => env.DB.prepare("DELETE FROM settings WHERE owner = 'brand' AND (key = 't:images' OR key LIKE 'im:%')").run()
    await clear()
    await inStamps(async (stamp, copy) => {
      await stamp(BASE)
      const now = () => copy.toolStamp({ ownerId: OWNER }, BASE.version, () => chosenForLists(env.DB))
      const before = await now()
      expect(before).toBeDefined()
      const seen = new Set([before])
      for (const [key, value] of [['im:default', 'gpt'], ['im:muse:on', 'off'], ['im:gpt:quality', 'high'], ['t:images', false]] as const) {
        await choose(key, value)
        const after = await now()
        expect(seen.has(after), key).toBe(false)
        seen.add(after)
      }
      await clear()
      expect(await now()).toBe(before)
    }, BASE)
  })

  it("an Admin's block on customer details changes it, and lifting the block gives the same one back: a spare's or a kept session's list is read again", async () => {
    const choose = (value: unknown) => env.DB.prepare("INSERT INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES ('brand', 't:customer_details', ?, 1, 0, 'm_owner', 'req_stamp') ON CONFLICT (owner, key) DO UPDATE SET value_json = excluded.value_json").bind(JSON.stringify(value)).run()
    const clear = () => env.DB.prepare("DELETE FROM settings WHERE owner = 'brand' AND key = 't:customer_details'").run()
    await clear()
    await inStamps(async (stamp, copy) => {
      await stamp(BASE)
      const now = () => copy.toolStamp({ ownerId: OWNER }, BASE.version, () => chosenForLists(env.DB))
      const on = await now()
      expect(on).toBeDefined()
      await choose(false)
      const blocked = await now()
      expect(blocked).toBeDefined()
      expect(blocked).not.toBe(on)
      await choose(true)
      expect(await now()).toBe(on)
      await clear()
      expect(await now()).toBe(on)
    }, BASE)
  })

  it('none from a copy with no lists to read: every kept turn reads its lists, as before', async () => {
    const hub: Hub = { accounts: { ok: true, value: [SHOPIFY] }, writes: true, calls: 0 }
    await inCopy(hub, async copy => {
      await copy.refresh('socket', OWNER)
      expect(await copy.toolStamp({ ownerId: OWNER }, BASE.version, async () => BASE.operations)).toBeUndefined()
    })
  })
})

describe("the acting member's own connection in the prompt", () => {
  const OFF_LINE = 'Switched off for this task: Help desk.'
  const promptFor = async (ownerId: string, owner: string | null, acting = () => actingFor(env.DB, { ownerId, chatId: 'c_own' })) => {
    await env.DB.prepare('UPDATE tool_connections SET owner = ?').bind(owner).run()
    const hub = { DB: env.DB, HUB_CONNECT: fakeHub({ accounts: { ok: true, value: [SHOPIFY] }, writes: true, calls: 0 }) }
    return turnSystemPrompt(withOwnOff(turnPromptDeps(hub, { ownerId, chatId: 'c_own' }, undefined, promptHubReads(hub)), acting()), 't_own')
  }
  beforeEach(async () => {
    await world(env.DB)
    await seedConnection()
  })

  it("a former Admin's is said to be switched off, never as one to read or change; an Admin's own and a Member's team tool are named as before", async () => {
    const former = (await promptFor(ASKER, ASKER)).text
    expect(former).toContain(OFF_LINE)
    expect(former).not.toContain('desk_*')
    for (const [who, owner] of [[ADMIN, ADMIN], [ASKER, null]] as const) {
      const { text } = await promptFor(who, owner)
      expect(text).toContain('Tools connected by address: Help desk (tools named `desk_*`)')
      expect(text).not.toContain('Switched off for this task')
    }
  })

  it('an acting read that fails names no connection, and is logged', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const failed = async () => { throw new Error('D1 is away') }
    expect((await promptFor(ASKER, ASKER, failed)).text).not.toContain('Help desk')
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ event: 'prompt_connections_unread' }))
    error.mockRestore()
  })
})
