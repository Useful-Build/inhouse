// Stage 1 M5-K (N64): routes 189 and 190 (`GET`/`PUT /api/proactive/slack-channels`) and `proactive_slack_channels`
// on the real migrations in workerd, tested through the public route handlers.
// Ways this can fail, written first:
//  1. a Member or the Inhouse team (even with a live support grant) reads or edits the list, or triggers a hub call;
//  2. a private, shared, archived, non-member or unknown channel is saved, or a `G`-prefixed id passes validation;
//  3. removing channels deletes rows or lets `rev` go backwards (allowing a stale `ifRev` to pass);
//  4. a concurrent `ifRev` race (at `ifRev = 0` or `ifRev >= 1`) lets the loser mutate rows or write an audit line;
//  5. a failure inside the D1 batch (audit failure) leaves partial row mutations behind;
//  6. saving 50 channels at `ifRev = 0` trips D1's 100-parameter limit;
//  7. saving here touches `notify_channels` (route 73), or saving route 73 touches `proactive_slack_channels`.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { ErrorBodySchema } from '../../shared/contract/common.ts'
import { ProactiveSlackChannelsSchema } from '../../shared/contract/proactive.ts'
import type { HubResult, SlackChannel } from '../../hub/index/contract.ts'
import type { Principal } from '../auth/principal.ts'
import { openStores } from '../db/stores.ts'
import { stmt } from '../db/sql.ts'
import { ctx, person, personPrincipal, reqId } from '../db/test-support.ts'
import { listNotifyChannels, putNotifyChannels } from '../notify-slack/routes.ts'
import type { ChannelsBinding, NotifyRouteCtx } from '../notify-slack/routes.ts'
import { listProactiveSlackChannels, putProactiveSlackChannels } from '../api/proactive/slack-channels.ts'
import type { ProactiveSlackGateway, ProactiveSlackRouteCtx } from '../api/proactive/slack-channels.ts'
import { listProactiveSlackChannelIds } from './slack-scope.ts'

const db = env.DB
const stores = openStores(env)
let u = 0
const uniq = () => `${++u}-${Math.random().toString(36).slice(2, 7)}`

/** Channels mirroring M5-F (`proactive.ts`) and `WEB_CHANNELS` (`server.ts`). */
function defaultSlack(): Record<string, SlackChannel> {
  return {
    C0PROA0001: { id: 'C0PROA0001', name: 'stock-alerts', isMember: true, shared: false, archived: false, private: false },
    C0PROA0002: { id: 'C0PROA0002', name: 'supplier-notes', isMember: true, shared: false, archived: false, private: false },
    C0PROA0004: { id: 'C0PROA0004', name: 'launch-room', isMember: true, shared: false, archived: false, private: false },
    C0PROA0005: { id: 'C0PROA0005', name: 'planted-notes', isMember: true, shared: false, archived: false, private: false },
    C0TEST0001: { id: 'C0TEST0001', name: 'ops-alerts', isMember: true, shared: false, archived: false, private: false },
    C0TEST0003: { id: 'C0TEST0003', name: 'partner-shared', isMember: true, shared: true, archived: false, private: false },
    C0TEST0004: { id: 'C0TEST0004', name: 'old-launch', isMember: true, shared: false, archived: true, private: false },
    C0TEST0005: { id: 'C0TEST0005', name: 'design', isMember: false, shared: false, archived: false, private: false },
    C0TEST0006: { id: 'C0TEST0006', name: 'leadership', isMember: true, shared: false, archived: false, private: true },
  }
}

function fakeHub(channels: Record<string, SlackChannel> = defaultSlack(), onCheck?: (channelId: string) => Promise<void>) {
  const calls: string[] = []
  let failWith: HubResult<SlackChannel> | 'throw' | null = null
  const hub: ProactiveSlackGateway & ChannelsBinding = {
    async listChannels() {
      return { ok: true, value: { channels: Object.values(channels), nextCursor: null } }
    },
    async checkChannel(scope, req): Promise<HubResult<SlackChannel>> {
      calls.push(`check:${scope.kind}:${scope.kind === 'server' ? scope.job : ''}:${req.channelId}`)
      if (onCheck) await onCheck(req.channelId)
      if (failWith === 'throw') throw new Error('hub down')
      if (failWith) return failWith
      const c = channels[req.channelId]
      return c ? { ok: true, value: c } : { ok: false, error: { code: 'connect_refused', message: 'connect refused by the provider: not_found' } }
    },
  }
  return { hub, calls, channels, setFail: (f: typeof failWith) => { failWith = f } }
}

async function admin(): Promise<Principal> {
  return personPrincipal(await person(stores, { email: `a-${uniq()}@example.test`, subject: `a-${uniq()}`, role: 'admin' }), 'admin')
}
async function memberP(): Promise<Principal> {
  return personPrincipal(await person(stores, { email: `m-${uniq()}@example.test`, subject: `m-${uniq()}`, role: 'member' }), 'member')
}
async function inhouse(withGrant = false): Promise<Principal> {
  const id = await stores.members.resolveInhouse({ subject: `ih-${uniq()}`, email: `ih-${uniq()}@example.test`, requestId: reqId(), nowMs: 1 })
  return {
    kind: 'inhouse', memberId: id.memberId, subject: id.subject,
    grant: withGrant ? { id: `sg_${uniq()}`, endsAtMs: 4_102_444_800_000 } : null,
    requestId: reqId(), expMs: 4_102_444_800_000,
  }
}

/** Wraps `env.DB` in a Proxy whose first `batch()` runs `competing` first, landing a race between `save()`'s re-read and `db.batch`. */
function racedStores(competing: () => Promise<unknown>) {
  let fired = false
  const proxy = new Proxy(db, {
    get(target, prop) {
      if (prop === 'batch') {
        return async (statements: D1PreparedStatement[]) => {
          if (!fired) {
            fired = true
            await competing()
          }
          return target.batch(statements)
        }
      }
      const value = Reflect.get(target, prop) as unknown
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value
    },
  })
  return openStores({ ...env, DB: proxy } as typeof env)
}

function routeCtx(p: Principal, hub: ProactiveSlackGateway, init: { method?: string; path: string; body?: unknown }, customStores = stores): ProactiveSlackRouteCtx {
  return { ...ctx(customStores, p, init).c, env: { HUB_DELIVERY: hub as unknown as Service } } as ProactiveSlackRouteCtx
}
const json = async (r: Response) => ({ status: r.status, body: (await r.json()) as Record<string, unknown> })
const get = (p: Principal, customStores = stores) =>
  listProactiveSlackChannels(ctx(customStores, p, { path: '/api/proactive/slack-channels' }).c)
const put = (p: Principal, hub: ProactiveSlackGateway, body: unknown, customStores = stores) =>
  putProactiveSlackChannels(routeCtx(p, hub, { method: 'PUT', path: '/api/proactive/slack-channels', body }, customStores))
const auditLines = async (after = 0) =>
  (await db.prepare("SELECT actor_id, target_kind, args_json FROM audit_log WHERE action = 'slack_scope.changed' ORDER BY id").all<{ actor_id: string; target_kind: string | null; args_json: string }>())
    .results.slice(after).map(r => ({ actorId: r.actor_id, targetKind: r.target_kind, args: JSON.parse(r.args_json) as { added: string[]; removed: string[] } }))

let auditMark = 0
beforeEach(async () => {
  await db.prepare('DELETE FROM proactive_slack_channels').run()
  auditMark = (await auditLines()).length
})

describe('routes 189 and 190: proactive Slack channels', () => {
  it('refuses Members and the Inhouse team (with or without a live grant) on GET and PUT before any hub call', async () => {
    const { hub, calls } = fakeHub()
    for (const p of [await memberP(), await inhouse(false), await inhouse(true)]) {
      expect((await json(await get(p))).status).toBe(403)
      expect((await json(await put(p, hub, { channelIds: ['C0PROA0001'], ifRev: 0 }))).status).toBe(403)
    }
    expect(calls).toEqual([])
  })

  it('saves public channels, lists them sorted, updates rev, and writes one audit line per change', async () => {
    const p = await admin()
    const { hub, calls } = fakeHub()
    const init = await json(await get(p))
    expect(init).toEqual({ status: 200, body: { rev: 0, channels: [] } })
    expect(await listProactiveSlackChannelIds(db)).toEqual([])

    // Empty save at rev 0 is a no-op with no audit line.
    const empty = await json(await put(p, hub, { channelIds: [], ifRev: 0 }))
    expect(empty).toEqual({ status: 200, body: { rev: 0, channels: [] } })
    expect(await auditLines(auditMark)).toEqual([])

    // Add two public channels.
    const saved = await json(await put(p, hub, { channelIds: ['C0PROA0002', 'C0PROA0001'], ifRev: 0 }))
    expect(saved.status).toBe(200)
    expect(ProactiveSlackChannelsSchema.parse(saved.body)).toEqual({
      rev: 1,
      channels: [
        { channelId: 'C0PROA0001', name: 'stock-alerts' },
        { channelId: 'C0PROA0002', name: 'supplier-notes' },
      ],
    })
    expect(calls).toEqual([
      'check:server:proactive:slack-channels:C0PROA0002',
      'check:server:proactive:slack-channels:C0PROA0001',
    ])
    expect(await listProactiveSlackChannelIds(db)).toEqual(['C0PROA0001', 'C0PROA0002'])
    expect(await auditLines(auditMark)).toEqual([
      { actorId: p.kind === 'person' ? p.memberId : '', targetKind: null, args: { added: ['C0PROA0002', 'C0PROA0001'], removed: [] } },
    ])

    // No-op save at rev 1 bumps rev and writes no audit line.
    const noop = await json(await put(p, hub, { channelIds: ['C0PROA0001', 'C0PROA0002'], ifRev: 1 }))
    expect(noop).toEqual({
      status: 200,
      body: {
        rev: 2,
        channels: [
          { channelId: 'C0PROA0001', name: 'stock-alerts' },
          { channelId: 'C0PROA0002', name: 'supplier-notes' },
        ],
      },
    })
    expect((await auditLines(auditMark)).length).toBe(1)
  })

  it.each([
    ['C0TEST0003', 'shared_channel'],
    ['C0TEST0004', 'archived'],
    ['C0TEST0006', 'not_public'],
    ['C0TEST0005', 'not_member'],
    ['C0TEST9999', 'not_found'],
  ])('refuses adding %s with 409 %s and changes nothing', async (channelId, reason) => {
    const p = await admin()
    const { hub } = fakeHub()
    const r = await json(await put(p, hub, { channelIds: ['C0PROA0001', channelId], ifRev: 0 }))
    expect(r.status).toBe(409)
    expect(ErrorBodySchema.parse(r.body)).toMatchObject({ error: { code: 'conflict', reason, current: { channelId } } })
    expect((await json(await get(p))).body).toEqual({ rev: 0, channels: [] })
    expect(await auditLines(auditMark)).toEqual([])
  })

  it('refuses G-prefixed private channel ids and duplicate ids with 400 before any hub call', async () => {
    const p = await admin()
    const { hub, calls } = fakeHub()
    expect((await json(await put(p, hub, { channelIds: ['G0PROA0001'], ifRev: 0 }))).status).toBe(400)
    expect((await json(await put(p, hub, { channelIds: ['C0PROA0001', 'C0PROA0001'], ifRev: 0 }))).status).toBe(400)
    expect(calls).toEqual([])
  })

  it('maps hub errors cleanly and allows removing a channel even while Slack is paused', async () => {
    const p = await admin()
    const { hub, setFail } = fakeHub()
    expect((await put(p, hub, { channelIds: ['C0PROA0001', 'C0PROA0002'], ifRev: 0 })).status).toBe(200)

    // Adding a channel fails with slack_not_connected when paused, and rate_limited on 429.
    setFail({ ok: false, error: { code: 'paused', message: 'paused' } })
    const paused = await json(await put(p, hub, { channelIds: ['C0PROA0001', 'C0PROA0005'], ifRev: 1 }))
    expect(paused.status).toBe(503)
    expect(ErrorBodySchema.parse(paused.body)).toMatchObject({ error: { code: 'unavailable', reason: 'slack_not_connected' } })

    setFail({ ok: false, error: { code: 'rate_limited', message: 'slow down' } })
    const rl = await json(await put(p, hub, { channelIds: ['C0PROA0001', 'C0PROA0005'], ifRev: 1 }))
    expect(rl.status).toBe(429)
    expect(ErrorBodySchema.parse(rl.body)).toMatchObject({ error: { code: 'rate_limited' } })

    // Removing C0PROA0002 while Slack throws still succeeds, keeping C0PROA0001's stored name.
    setFail('throw')
    const removed = await json(await put(p, hub, { channelIds: ['C0PROA0001'], ifRev: 1 }))
    expect(removed).toEqual({ status: 200, body: { rev: 2, channels: [{ channelId: 'C0PROA0001', name: 'stock-alerts' }] } })
  })

  it('refuses keeping a listed channel that turned private at Slack, while still allowing it to be removed', async () => {
    const p = await admin()
    const { hub, channels } = fakeHub()
    expect((await put(p, hub, { channelIds: ['C0PROA0001', 'C0PROA0004'], ifRev: 0 })).status).toBe(200)
    const mark = (await auditLines()).length

    // C0PROA0004 turns private at Slack: saving a list that still keeps C0PROA0004 is refused 409 not_public.
    channels.C0PROA0004 = { ...channels.C0PROA0004!, private: true }
    const keptPrivate = await json(await put(p, hub, { channelIds: ['C0PROA0004'], ifRev: 1 }))
    expect(keptPrivate.status).toBe(409)
    expect(ErrorBodySchema.parse(keptPrivate.body)).toMatchObject({ error: { code: 'conflict', reason: 'not_public', current: { channelId: 'C0PROA0004' } } })
    expect(await listProactiveSlackChannelIds(db)).toEqual(['C0PROA0001', 'C0PROA0004'])
    expect(await auditLines(mark)).toEqual([])

    // Removing the private channel while keeping C0PROA0001 succeeds.
    const cleaned = await json(await put(p, hub, { channelIds: ['C0PROA0001'], ifRev: 1 }))
    expect(cleaned).toEqual({ status: 200, body: { rev: 2, channels: [{ channelId: 'C0PROA0001', name: 'stock-alerts' }] } })
  })

  it('keeps removed rows so rev never goes backwards, rejects stale ifRev, and allows re-adding only if still public', async () => {
    const p = await admin()
    const { hub, channels } = fakeHub()
    expect((await put(p, hub, { channelIds: ['C0PROA0001', 'C0PROA0004'], ifRev: 0 })).status).toBe(200)

    // Remove all channels: rows stay with removed_at_ms set, rev moves to 2 (not 0).
    const emptied = await json(await put(p, hub, { channelIds: [], ifRev: 1 }))
    expect(emptied).toEqual({ status: 200, body: { rev: 2, channels: [] } })
    expect(await listProactiveSlackChannelIds(db)).toEqual([])
    const raw = (await db.prepare('SELECT channel_id, removed_at_ms, rev FROM proactive_slack_channels ORDER BY channel_id').all<{ channel_id: string; removed_at_ms: number | null; rev: number }>()).results
    expect(raw.map(r => r.channel_id)).toEqual(['C0PROA0001', 'C0PROA0004'])
    expect(raw.every(r => r.removed_at_ms !== null)).toBe(true)

    // Stale ifRev = 0 or 1 is refused with 409 carrying current rev 2.
    for (const staleRev of [0, 1]) {
      const stale = await json(await put(p, hub, { channelIds: ['C0PROA0001'], ifRev: staleRev }))
      expect(stale.status).toBe(409)
      expect(ErrorBodySchema.parse(stale.body)).toMatchObject({ error: { code: 'conflict', current: { rev: 2, channels: [] } } })
    }

    // C0PROA0004 (launch-room) turns private: re-adding it is refused with not_public.
    channels.C0PROA0004 = { ...channels.C0PROA0004!, private: true }
    const priv = await json(await put(p, hub, { channelIds: ['C0PROA0004'], ifRev: 2 }))
    expect(priv.status).toBe(409)
    expect(ErrorBodySchema.parse(priv.body)).toMatchObject({ error: { code: 'conflict', reason: 'not_public', current: { channelId: 'C0PROA0004' } } })

    // Re-adding C0PROA0001 (still public, renamed at Slack) clears removed_at_ms and bumps rev to 3.
    channels.C0PROA0001 = { ...channels.C0PROA0001!, name: 'stock-alerts-v2' }
    const readded = await json(await put(p, hub, { channelIds: ['C0PROA0001'], ifRev: 2 }))
    expect(readded).toEqual({ status: 200, body: { rev: 3, channels: [{ channelId: 'C0PROA0001', name: 'stock-alerts-v2' }] } })
    expect(await listProactiveSlackChannelIds(db)).toEqual(['C0PROA0001'])
    expect((await auditLines(auditMark)).map(l => l.args)).toEqual([
      { added: ['C0PROA0001', 'C0PROA0004'], removed: [] },
      { added: [], removed: ['C0PROA0004', 'C0PROA0001'] },
      { added: ['C0PROA0001'], removed: [] },
    ])
  })

  it('stays completely separate from route 73 (notify_channels)', async () => {
    const p = await admin()
    const { hub } = fakeHub()
    await db.prepare('DELETE FROM notify_channels').run()

    // Save to route 190: route 73 stays empty.
    expect((await put(p, hub, { channelIds: ['C0PROA0001'], ifRev: 0 })).status).toBe(200)
    const notify0 = await json(await listNotifyChannels(ctx(stores, p, { path: '/api/notify/channels' }).c))
    expect(notify0.body.channels).toEqual([])

    // Save to route 73: route 189 stays unchanged.
    const put73 = await putNotifyChannels({ ...ctx(stores, p, { method: 'PUT', path: '/api/notify/channels', body: { channelIds: ['C0TEST0001'], ifRev: notify0.body.rev } }).c, env: { HUB_DELIVERY: hub as unknown as Service } } as NotifyRouteCtx)
    expect(put73.status).toBe(200)
    expect((await json(await get(p))).body).toEqual({ rev: 1, channels: [{ channelId: 'C0PROA0001', name: 'stock-alerts' }] })
    expect(await listProactiveSlackChannelIds(db)).toEqual(['C0PROA0001'])
  })

  it('handles concurrent ifRev = 0 and ifRev >= 1 races without loser mutations or extra audit lines', async () => {
    const p = await admin()
    // Race at ifRev = 0: request A pauses during checkChannel while request B completes first.
    const { hub: hubB } = fakeHub()
    let raced0 = false
    const { hub: hubA } = fakeHub(defaultSlack(), async () => {
      if (!raced0) {
        raced0 = true
        const b = await json(await put(p, hubB, { channelIds: ['C0PROA0002'], ifRev: 0 }))
        expect(b.status).toBe(200)
      }
    })
    const a0 = await json(await put(p, hubA, { channelIds: ['C0PROA0001'], ifRev: 0 }))
    expect(a0.status).toBe(409)
    expect(ErrorBodySchema.parse(a0.body)).toMatchObject({ error: { code: 'conflict', current: { rev: 1, channels: [{ channelId: 'C0PROA0002', name: 'supplier-notes' }] } } })
    expect((await auditLines(auditMark)).map(l => l.args)).toEqual([{ added: ['C0PROA0002'], removed: [] }])

    // Race at ifRev = 1: request C pauses during checkChannel while request D completes first.
    let raced1 = false
    const { hub: hubC } = fakeHub(defaultSlack(), async () => {
      if (!raced1) {
        raced1 = true
        const d = await json(await put(p, hubB, { channelIds: ['C0PROA0002', 'C0PROA0005'], ifRev: 1 }))
        expect(d.status).toBe(200)
      }
    })
    const c1 = await json(await put(p, hubC, { channelIds: ['C0PROA0001'], ifRev: 1 }))
    expect(c1.status).toBe(409)
    expect(ErrorBodySchema.parse(c1.body)).toMatchObject({
      error: {
        code: 'conflict',
        current: {
          rev: 2,
          channels: [
            { channelId: 'C0PROA0005', name: 'planted-notes' },
            { channelId: 'C0PROA0002', name: 'supplier-notes' },
          ],
        },
      },
    })
    expect((await auditLines(auditMark)).map(l => l.args)).toEqual([
      { added: ['C0PROA0002'], removed: [] },
      { added: ['C0PROA0005'], removed: [] },
    ])
  })

  it('enforces in-batch SQL guards when an ifRev = 0 race lands between save() re-read and db.batch', async () => {
    const p = await admin()
    const { hub } = fakeHub()
    const loser = await json(await put(
      p,
      hub,
      { channelIds: ['C0PROA0001'], ifRev: 0 },
      racedStores(async () => {
        expect((await put(p, hub, { channelIds: ['C0PROA0002'], ifRev: 0 })).status).toBe(200)
      }),
    ))
    expect(loser.status).toBe(409)
    expect(ErrorBodySchema.parse(loser.body)).toMatchObject({
      error: { code: 'conflict', current: { rev: 1, channels: [{ channelId: 'C0PROA0002', name: 'supplier-notes' }] } },
    })
    expect(await listProactiveSlackChannelIds(db)).toEqual(['C0PROA0002'])
    expect((await auditLines(auditMark)).map(l => l.args)).toEqual([{ added: ['C0PROA0002'], removed: [] }])
  })

  it('enforces in-batch SQL guards when an ifRev = 1 removal races an add between save() re-read and db.batch', async () => {
    const p = await admin()
    const { hub } = fakeHub()
    expect((await put(p, hub, { channelIds: ['C0PROA0001'], ifRev: 0 })).status).toBe(200)
    const mark = (await auditLines()).length

    const loser = await json(await put(
      p,
      hub,
      { channelIds: [], ifRev: 1 },
      racedStores(async () => {
        expect((await put(p, hub, { channelIds: ['C0PROA0001', 'C0PROA0002'], ifRev: 1 })).status).toBe(200)
      }),
    ))
    expect(loser.status).toBe(409)
    expect(ErrorBodySchema.parse(loser.body)).toMatchObject({
      error: {
        code: 'conflict',
        current: {
          rev: 2,
          channels: [
            { channelId: 'C0PROA0001', name: 'stock-alerts' },
            { channelId: 'C0PROA0002', name: 'supplier-notes' },
          ],
        },
      },
    })
    expect(await listProactiveSlackChannelIds(db)).toEqual(['C0PROA0001', 'C0PROA0002'])
    expect((await json(await get(p))).body.rev).toBe(2)
    expect((await auditLines(mark)).map(l => l.args)).toEqual([{ added: ['C0PROA0002'], removed: [] }])
  })

  it('rolls back the entire batch on failure-between-writes (audit hook failure) at both ifRev = 0 and ifRev >= 1', async () => {
    const p = await admin()
    const { hub } = fakeHub()
    const brokenStores = openStores(env, () => stmt('INSERT INTO no_such_audit_table (x) VALUES (1)'))

    // Failure at ifRev = 0: no channel rows inserted, no audit line written.
    await expect(put(p, hub, { channelIds: ['C0PROA0001', 'C0PROA0002'], ifRev: 0 }, brokenStores)).rejects.toThrow()
    expect((await json(await get(p))).body).toEqual({ rev: 0, channels: [] })
    expect(await auditLines(auditMark)).toEqual([])

    // Seed rev 1 with working stores, then fail at ifRev = 1.
    expect((await put(p, hub, { channelIds: ['C0PROA0001'], ifRev: 0 })).status).toBe(200)
    await expect(put(p, hub, { channelIds: ['C0PROA0002'], ifRev: 1 }, brokenStores)).rejects.toThrow()
    expect((await json(await get(p))).body).toEqual({ rev: 1, channels: [{ channelId: 'C0PROA0001', name: 'stock-alerts' }] })
    expect((await auditLines(auditMark)).map(l => l.args)).toEqual([{ added: ['C0PROA0001'], removed: [] }])
  })

  it('saves the maximum 50 channels at ifRev = 0 without exceeding D1 parameter limits', async () => {
    const p = await admin()
    const fifty: Record<string, SlackChannel> = {}
    const ids: string[] = []
    for (let i = 1; i <= 50; i++) {
      const id = `C0MAX${String(i).padStart(5, '0')}`
      ids.push(id)
      fifty[id] = { id, name: `chan-${String(i).padStart(2, '0')}`, isMember: true, shared: false, archived: false, private: false }
    }
    const { hub } = fakeHub(fifty)
    const r = await json(await put(p, hub, { channelIds: ids, ifRev: 0 }))
    expect(r.status).toBe(200)
    expect(ProactiveSlackChannelsSchema.parse(r.body).channels.length).toBe(50)
    expect((await listProactiveSlackChannelIds(db)).length).toBe(50)
  })
})
