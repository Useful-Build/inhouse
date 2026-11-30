// Stage 1 M5-K (N64): routes 189 and 190 (`GET` and `PUT /api/proactive/slack-channels`) on the test build against the
// fake Slack Web API (`WEB_CHANNELS` + M5-F's proactive Slack channels). Ways this can fail, written first:
//  1. a Member or the Inhouse team (with or without a live grant) reaches 189 or 190;
//  2. a private, shared, archived, non-member or unknown channel saves, or a `G`-prefixed private channel passes;
//  3. a stale `ifRev` saves, or removing all channels resets `rev` to 0 instead of keeping removed rows;
//  4. a change lands without its `slack_scope.changed` audit line, or a no-op save writes one;
//  5. saving here alters route 73 (`/api/notify/channels`), or saving route 73 alters route 189.
import { expect, test } from '@playwright/test'
import type { APIRequestContext } from '@playwright/test'
import { actor, call, endLiveGrants, expectError, me } from './kit.ts'
import { auditAfter, auditMax, readSql } from './db.ts'
import { CHANNEL, ensureDisconnected, fakeReset, freshConnect, setListedChannels } from './fakes-kit.ts'
import { fixtures } from './proactive-kit.ts'

const admin = actor('admin')
const member = actor('memberA')
const inhouse = actor('inhouse')

/** M5-F's proactive fixture channel ids (`app/test/upstreams/slack/proactive.ts`). */
const PROACTIVE = {
  stockAlerts: 'C0PROA0001',
  supplierNotes: 'C0PROA0002',
  launchRoom: 'C0PROA0004',
  financePrivate: 'G0PROA0001',
  plantedNotes: 'C0PROA0005',
} as const

test.describe.configure({ mode: 'serial' })

async function readList(request: APIRequestContext): Promise<{ rev: number; channels: { channelId: string; name: string }[] }> {
  const r = await call(request, admin, 'GET', '/api/proactive/slack-channels')
  expect(r.status, r.text).toBe(200)
  return r.json as { rev: number; channels: { channelId: string; name: string }[] }
}

async function clearProactiveChannels(request: APIRequestContext): Promise<void> {
  const cur = await readList(request)
  if (cur.channels.length === 0) return
  const r = await call(request, admin, 'PUT', '/api/proactive/slack-channels', { json: { channelIds: [], ifRev: cur.rev } })
  expect(r.status, r.text).toBe(200)
}

test.beforeAll(async ({ request }) => {
  await endLiveGrants(request)
  await fakeReset(request)
  await freshConnect(request)
  await fixtures(request, { slack: 'on' })
  await clearProactiveChannels(request)
  await setListedChannels(request, [])
})

test.afterAll(async ({ request }) => {
  await clearProactiveChannels(request)
  await setListedChannels(request, [])
  await fakeReset(request)
  await ensureDisconnected(request)
  await endLiveGrants(request)
})

test('Members and the Inhouse team (with or without a live grant) are refused 403 on 189 and 190', async ({ request }) => {
  for (const who of [member, inhouse]) {
    expectError(await call(request, who, 'GET', '/api/proactive/slack-channels'), 403, 'forbidden')
    expectError(await call(request, who, 'PUT', '/api/proactive/slack-channels', { json: { channelIds: [PROACTIVE.stockAlerts], ifRev: 0 } }), 403, 'forbidden')
  }
  const made = await call(request, admin, 'POST', '/api/grants', { json: { hours: 1 } })
  expect(made.status, made.text).toBe(201)
  try {
    expectError(await call(request, inhouse, 'GET', '/api/proactive/slack-channels'), 403, 'forbidden')
    expectError(await call(request, inhouse, 'PUT', '/api/proactive/slack-channels', { json: { channelIds: [PROACTIVE.stockAlerts], ifRev: 0 } }), 403, 'forbidden')
  } finally {
    await endLiveGrants(request)
  }
})

test('public fixture channels save, audit once per change, keep removed rows so rev never goes backwards, and refuse stale ifRev', async ({ request }) => {
  const adminId = (await me(request, admin)).memberId as string
  const start = await readList(request)
  const mark = auditMax()

  // Save two public proactive fixture channels.
  const put1 = await call(request, admin, 'PUT', '/api/proactive/slack-channels', {
    json: { channelIds: [PROACTIVE.supplierNotes, PROACTIVE.stockAlerts], ifRev: start.rev },
  })
  expect(put1.status, put1.text).toBe(200)
  expect(put1.json).toEqual({
    rev: start.rev + 1,
    channels: [
      { channelId: PROACTIVE.stockAlerts, name: 'stock-alerts' },
      { channelId: PROACTIVE.supplierNotes, name: 'supplier-notes' },
    ],
  })

  // Stale ifRev is refused with 409 carrying the current list.
  const stale = await call(request, admin, 'PUT', '/api/proactive/slack-channels', {
    json: { channelIds: [PROACTIVE.stockAlerts], ifRev: start.rev },
  })
  expect(stale.status, stale.text).toBe(409)
  expect(stale.json.error.current).toEqual(put1.json)

  // No-op save bumps rev and writes no audit line.
  const noop = await call(request, admin, 'PUT', '/api/proactive/slack-channels', {
    json: { channelIds: [PROACTIVE.stockAlerts, PROACTIVE.supplierNotes], ifRev: start.rev + 1 },
  })
  expect(noop.status, noop.text).toBe(200)
  expect(noop.json.rev).toBe(start.rev + 2)

  // Remove all channels: rows remain with removed_at_ms set so rev advances to start.rev + 3 (never back to 0).
  const emptied = await call(request, admin, 'PUT', '/api/proactive/slack-channels', {
    json: { channelIds: [], ifRev: start.rev + 2 },
  })
  expect(emptied.status, emptied.text).toBe(200)
  expect(emptied.json).toEqual({ rev: start.rev + 3, channels: [] })
  const rows = readSql<{ channel_id: string; removed_at_ms: number | null }>(
    'SELECT channel_id, removed_at_ms FROM proactive_slack_channels WHERE channel_id IN (?, ?) ORDER BY channel_id',
    PROACTIVE.stockAlerts, PROACTIVE.supplierNotes,
  )
  expect(rows.map(r => r.channel_id)).toEqual([PROACTIVE.stockAlerts, PROACTIVE.supplierNotes])
  expect(rows.every(r => r.removed_at_ms !== null)).toBe(true)

  // Re-trying with ifRev: 0 after emptying is refused.
  const staleZero = await call(request, admin, 'PUT', '/api/proactive/slack-channels', {
    json: { channelIds: [PROACTIVE.stockAlerts], ifRev: 0 },
  })
  expect(staleZero.status, staleZero.text).toBe(409)
  expect(staleZero.json.error.current).toEqual({ rev: start.rev + 3, channels: [] })

  const scopeLines = auditAfter(mark).filter(l => l.action === 'slack_scope.changed')
  expect(scopeLines.map(l => [l.actor_id, JSON.parse(l.args_json)])).toEqual([
    [adminId, { added: [PROACTIVE.supplierNotes, PROACTIVE.stockAlerts], removed: [] }],
    [adminId, { added: [], removed: [PROACTIVE.stockAlerts, PROACTIVE.supplierNotes] }],
  ])
})

test('private, shared, archived, non-member and unknown channels are refused, and a channel already turned private is refused when added', async ({ request }) => {
  const before = await readList(request)
  const mark = auditMax()

  const refused: [string, string][] = [
    [CHANNEL.partnerShared, 'shared_channel'],
    [CHANNEL.vendorConnect, 'shared_channel'],
    [CHANNEL.oldLaunch, 'archived'],
    [CHANNEL.design, 'not_member'],
    [CHANNEL.leadership, 'not_public'],
    ['C0NOPE9999', 'not_found'],
  ]
  for (const [channelId, reason] of refused) {
    const r = await call(request, admin, 'PUT', '/api/proactive/slack-channels', {
      json: { channelIds: [PROACTIVE.stockAlerts, channelId], ifRev: before.rev },
    })
    expect(r.status, r.text).toBe(409)
    expect(r.json).toEqual({ error: { code: 'conflict', reason, current: { channelId } } })
  }

  // G-prefixed private channel (`finance-private`) is refused at schema validation (400).
  expectError(
    await call(request, admin, 'PUT', '/api/proactive/slack-channels', { json: { channelIds: [PROACTIVE.financePrivate], ifRev: before.rev } }),
    400, 'invalid',
  )

  // `launch-room` turns private on the fixture: adding it is refused with `not_public`.
  await fixtures(request, { turnPrivate: true })
  const turned = await call(request, admin, 'PUT', '/api/proactive/slack-channels', {
    json: { channelIds: [PROACTIVE.launchRoom], ifRev: before.rev },
  })
  expect(turned.status, turned.text).toBe(409)
  expect(turned.json).toEqual({ error: { code: 'conflict', reason: 'not_public', current: { channelId: PROACTIVE.launchRoom } } })

  // Nothing changed and no audit lines were written.
  expect(await readList(request)).toEqual(before)
  expect(auditAfter(mark).filter(l => l.action === 'slack_scope.changed')).toEqual([])
})

test('the background read list stays separate from route 73 (notices list)', async ({ request }) => {
  await setListedChannels(request, [])
  const cur = await readList(request)
  const saved = await call(request, admin, 'PUT', '/api/proactive/slack-channels', {
    json: { channelIds: [PROACTIVE.stockAlerts], ifRev: cur.rev },
  })
  expect(saved.status, saved.text).toBe(200)

  // Route 73 still has 0 channels.
  const notify1 = await call(request, admin, 'GET', '/api/notify/channels')
  expect(notify1.status, notify1.text).toBe(200)
  expect(notify1.json.channels).toEqual([])

  // Adding a channel to route 73 does not change route 189.
  await setListedChannels(request, [CHANNEL.opsAlerts])
  expect(await readList(request)).toEqual(saved.json)
})
