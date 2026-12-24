// The egress's `actions` route on the real D1 and the real outbox, with a fake BrandAgent and a fake
// clock. Ways it can fail, written down first:
//  1. a call with no grant makes no card, or doesn't wait; an answer inside 2 minutes doesn't come back as the result;
//     no answer doesn't come back as "waiting", or leaves the report unclaimed (zero reports);
//  2. a covering grant doesn't run through the hold, or a grant whose day is spent gives anything but an exact card;
//  3. an unknown tool, a call admission refuses, or the product's state (no operation on) writes anything;
//  4. a fourth parallel ask waits, or a job's turn waits;
//  5. the answer carries connector output (only server words and a safe ref), or `tools/list` lists an operation that's off;
//  6. a refused claim of the report (another waiter, a dead turn) still waits.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest'
import { FakeBrandAgentRpc } from '../do/brand-agent/testing/fake-brand-agent-rpc.ts'
import type { Admitted } from '../do/brand-agent/invocations.ts'
import type { RunGrant } from '../do/brand-agent/tokens.ts'
import type { ConnectionWriteTools } from '../do/brand-agent/write-tools.ts'
import { WAIT_MAX_MS } from '../do/brand-agent/asks.ts'
import { ASKER, HUB_FACTS, SHOP_GEN, copiedConnection, fresh, outbox, rowOf, sendNow, tagArgs, tagKey, world } from '../outbox/test-support.ts'
import { insertGrant, person, routineRun } from '../permissions/test-support.ts'
import { POLICY_REV } from '../permissions/policy.ts'
import { ACTION_WORDS, ACTIONS_COMPILED_MAX_BODY_BYTES, actionsCaptureSource, approvalsWiring, askerFor, callAction, connectedCall, handleActions, runOf, sentResult, wordsFor } from './actions.ts'
import { LISTED_WRITES, listedWrites } from './listed-writes.ts'
import { HubTurnCache, OUTSIDE_ERROR_NOTE, OUTSIDE_RESULT_NOTE } from './hub.ts'
import type { ActionsRouteDeps } from './actions.ts'
import { OPERATIONS } from '../outbox/operations/index.ts'
import type { OperationEntry } from '../outbox/operations/types.ts'

const db = env.DB
const T0 = 1_800_000_000_000
const CHAT = 'c_m2d_chat'

const grantOf = (turnId: string, chatId = CHAT): RunGrant => ({
  turnId, runId: 'r_m2d', chatId, memberId: ASKER, sessionId: '00000000-0000-4000-8000-0000000000d2', model: 'claude-sonnet-5-6',
  sideModel: 'claude-haiku-5-5', expiresAtMs: T0 + 3_600_000,
})

interface World { deps: ActionsRouteDeps; rpc: FakeBrandAgentRpc; clock: { now: number }; onSleep: ((now: number) => Promise<void>) | null; turnId: string; chatId: string }

function setup(o: { jobId?: string | null; ownerId?: string; turnId?: string; chatId?: string } = {}): World {
  const turnId = o.turnId ?? `t_m2d_${fresh('t')}`
  const chatId = o.chatId ?? CHAT
  const rpc = new FakeBrandAgentRpc()
  const clock = { now: T0 }
  rpc.admitActionAnswer = (): Admitted => ({ toolUseId: fresh('toolu'), turnId, runId: 'r_m2d', chatId, ownerId: o.ownerId ?? ASKER, jobId: o.jobId ?? null, replay: false })
  rpc.askWaitAnswer = { wait: true, untilMs: T0 + 165_000 }
  rpc.askTurnLiveAnswer = true
  rpc.hubAccountsAnswer = [...HUB_FACTS]
  const w: World = {
    rpc, clock, turnId, chatId, onSleep: null,
    deps: {
      db, rpc, now: () => clock.now, requestId: () => fresh('req'), log: () => {},
      sleep: async ms => {
        clock.now += ms
        if (w.onSleep) await w.onSleep(clock.now)
      },
    },
  }
  return w
}

const call = (w: World, args: Record<string, unknown> = tagArgs(1042, 'sale'), name = 'shopify_order_tag_add') => callAction(grantOf(w.turnId, w.chatId), name, args, w.deps)
const text = (r: { content: { text: string }[] }) => r.content[0]!.text
const idOf = (r: { structuredContent?: Record<string, unknown> }) => r.structuredContent?.approval_id as string
const count = async () => (await db.prepare('SELECT COUNT(*) AS n FROM outbox_actions').first<number>('n')) ?? 0
const methods = (rpc: FakeBrandAgentRpc) => rpc.calls.map(c => c.method)

/** Sends an approved action as BrandAgent's task would, through the fake hub (its ref is always `vip`), at the clock's time. */
const send = (id: string, now: number) => sendNow(db, id, now)

beforeEach(async () => {
  await world(db)
  await db.prepare('UPDATE members SET name = NULL WHERE id = ?').bind(ASKER).run()
})

describe('a write with no permission: a card, a wait, the answer (failure 1)', () => {
  it('an answer inside 2 minutes comes back as the result, the report is the tool\'s, and the turn got its ask part', async () => {
    const w = setup()
    let id = ''
    let answered = false
    let sent = false
    w.onSleep = async now => {
      id ||= (await db.prepare('SELECT id FROM outbox_actions ORDER BY created_at_ms DESC LIMIT 1').first<string>('id'))!
      if (!answered && now >= T0 + 20_000) {
        const row = (await rowOf(db, id))!
        const r = await outbox(db, () => now).answer({ memberId: ASKER, role: 'member' }, id, { choice: 'once', ifRev: row.rev })
        expect('action' in r && r.action.state).toBe('approved')
        answered = true
      } else if (answered && !sent && now >= T0 + 32_000) {
        await send(id, now)
        sent = true
      }
    }
    const r = await call(w)
    expect(r.isError).toBeUndefined()
    expect(text(r)).toBe(`${ACTION_WORDS.sent('vip')} (approval_id: ${idOf(r)})`)
    expect(r.structuredContent).toEqual({ message: text(r), approval_id: idOf(r), status: 'sent' })
    expect(await rowOf(db, idOf(r))).toMatchObject({ state: 'sent', report: 'tool', verdict: 'ask', via: 'tool', origin: 'chat', chat_id: CHAT, turn_id: w.turnId })
    expect(methods(w.rpc)).toEqual(['admitAction', 'hubAccounts', 'cardFacts', 'askNoted', 'beginAskWait', 'askTurnLive', 'askTurnLive', 'endAskWait'])
    expect(w.rpc.calls.find(c => c.method === 'admitAction')!.args.slice(0, 2)).toEqual([w.turnId, 'mcp__actions__shopify_order_tag_add'])
    expect(w.rpc.calls.find(c => c.method === 'endAskWait')!.args).toEqual([idOf(r), true])
    // It waited: polled every 2 s until the send, not past it.
    expect(w.clock.now).toBeGreaterThanOrEqual(T0 + 32_000)
    expect(w.clock.now).toBeLessThan(T0 + 40_000)
  })

  it('"The person said no." when they deny it', async () => {
    const w = setup()
    w.onSleep = async now => {
      const row = await db.prepare("SELECT * FROM outbox_actions WHERE state = 'waiting' ORDER BY created_at_ms DESC LIMIT 1").first<{ id: string; rev: number }>()
      if (row && now >= T0 + 6_000) await outbox(db, () => now).answer({ memberId: ASKER, role: 'member' }, row.id, { choice: 'deny', ifRev: row.rev })
    }
    const r = await call(w)
    expect(text(r)).toBe(`The person said no. (approval_id: ${idOf(r)})`)
    expect(await rowOf(db, idOf(r))).toMatchObject({ state: 'denied', report: 'tool' })
  })

  it('no answer in 2 minutes: "waiting" in server words, the report handed on (`later`), the wait ended undelivered', async () => {
    const w = setup()
    const r = await call(w)
    expect(text(r)).toBe(`Waiting for the person's OK. It's in Approvals. (approval_id: ${idOf(r)})`)
    expect(r.structuredContent).toEqual({ message: text(r), approval_id: idOf(r), status: 'waiting' })
    expect(w.clock.now - T0).toBe(WAIT_MAX_MS)
    expect(await rowOf(db, idOf(r))).toMatchObject({ state: 'waiting', report: 'later' })
    expect(w.rpc.calls.find(c => c.method === 'endAskWait')!.args).toEqual([idOf(r), false])
  })

  it('names the approver when the team knows their name', async () => {
    await db.prepare("UPDATE members SET name = 'Dana' WHERE id = ?").bind(ASKER).run()
    const r = await call(setup())
    expect(text(r)).toBe(`Waiting for Dana's OK. It's in Approvals. (approval_id: ${idOf(r)})`)
  })

  it('a waiter that can\'t claim the report (the turn died, or another waiter has it) answers where it stands, without waiting', async () => {
    const w = setup()
    w.rpc.askTurnLiveAnswer = false
    const r = await call(w)
    expect(text(r)).toBe(`Waiting for the person's OK. It's in Approvals. (approval_id: ${idOf(r)})`)
    expect(w.clock.now).toBe(T0)
    expect((await rowOf(db, idOf(r)))!.report).toBeNull()
    expect(w.rpc.calls.find(c => c.method === 'endAskWait')!.args).toEqual([idOf(r), false])
  })
})

describe('permissions: a covering grant runs through the hold; a spent day gives an exact card (failure 2)', () => {
  const grant = async (perDay = 50) => {
    const id = `pg_${fresh('g').replace(/[^A-Za-z0-9]/g, '').padEnd(22, 'A').slice(0, 22)}`
    await insertGrant(db, {
      id, holder: `member:${ASKER}`, accountId: 'shopify:store', accountGen: SHOP_GEN, operation: 'shopify.order.tag_add', scopeKey: await tagKey(['sale']),
      perDay, unitsMax: 1, policyRev: POLICY_REV, grantedRole: 'member', ceilingRev: 1, revokedAtMs: null,
    })
    return id
  }

  it('approved under the grant at once; it is sent and the result comes back', async () => {
    const g = await grant()
    const w = setup()
    let sent = false
    w.onSleep = async now => {
      const row = await db.prepare("SELECT id, send_at_ms FROM outbox_actions WHERE state = 'approved'").first<{ id: string; send_at_ms: number }>()
      if (row && !sent && now >= row.send_at_ms) {
        await send(row.id, now)
        sent = true
      }
    }
    const r = await call(w)
    expect(text(r)).toBe(`${ACTION_WORDS.sent('vip')} (approval_id: ${idOf(r)})`)
    expect(await rowOf(db, idOf(r))).toMatchObject({ state: 'sent', verdict: 'run', grant_id: g, report: 'tool' })
  })

  it('approved, but not final within its 30 s: "Approved. It\'s being sent." and the report handed on', async () => {
    await grant()
    const w = setup()
    const r = await call(w)
    expect(text(r)).toBe(`${ACTION_WORDS.approved} (approval_id: ${idOf(r)})`)
    expect(await rowOf(db, idOf(r))).toMatchObject({ state: 'approved', report: 'later' })
    expect(w.clock.now - T0).toBe(WAIT_MAX_MS)
  })

  it('a grant whose day is spent: an exact card with guardrail count, never run, never a plain ask', async () => {
    await grant(1)
    const first = setup()
    first.onSleep = async now => {
      const row = await db.prepare("SELECT id, send_at_ms FROM outbox_actions WHERE state = 'approved'").first<{ id: string; send_at_ms: number }>()
      if (row && now >= row.send_at_ms) await send(row.id, now)
    }
    // Both calls on the grant's own tag (`sale`), so it covers both and the second finds the day spent.
    await call(first, tagArgs(1, 'sale'))
    const w = setup()
    const r = await call(w, tagArgs(2, 'sale'))
    expect(await rowOf(db, idOf(r))).toMatchObject({ verdict: 'exact', guardrail: 'count', state: 'waiting', grant_id: null })
  })
})

describe('refusals write nothing (failure 3)', () => {
  it('a Slack post while the brand\'s Slack connection is switched off for the message is refused in plain words, before admission; another one off leaves it', async () => {
    const w = setup()
    const post = { channel: 'C0TEST0001', title: 'Low stock', text: 'Restock soon' }
    const off = await callAction({ ...grantOf(w.turnId), connectionsOff: ['mcp:teamslack'] }, 'slack_channel_post', post, w.deps)
    expect(off).toMatchObject({ isError: true, structuredContent: { error: 'connection_off', message: 'Slack is switched off for this message in the task’s tools, so nothing was asked or posted to Slack.' } })
    expect(methods(w.rpc)).not.toContain('admitAction')
    expect(await count()).toBe(0)
    const other = await callAction({ ...grantOf(w.turnId), connectionsOff: ['mcp:notes'] }, 'slack_channel_post', post, w.deps)
    expect(other.structuredContent).not.toMatchObject({ error: 'connection_off' })
    expect(methods(w.rpc)).toContain('admitAction')
  })

  it('Shopify switched off for the message: its writes are not listed and a direct call is refused naming Shopify, before admission; with Shopify on (or another tool off) they are listed and admitted', async () => {
    const w = setup()
    const shopifyTools = async (grant: RunGrant) => {
      const res = await handleActions(new Request('http://egress.internal/actions/', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      }), grant, w.deps)
      return ((await res.json()) as { result: { tools: { name: string }[] } }).result.tools.map(t => t.name).filter(n => n.startsWith('shopify_'))
    }
    const off = { ...grantOf(w.turnId), connectionsOff: ['shopify:store'] }
    expect(await shopifyTools(off)).toEqual([])
    expect(await callAction(off, 'shopify_order_tag_add', tagArgs(1042, 'sale'), w.deps)).toMatchObject({
      isError: true, structuredContent: { error: 'connection_off', message: 'Shopify is switched off in this task, so nothing was asked or sent to Shopify.' },
    })
    expect(methods(w.rpc)).not.toContain('admitAction')
    expect(await count()).toBe(0)
    for (const on of [grantOf(w.turnId), { ...grantOf(w.turnId), connectionsOff: ['mcp:teamslack'] }]) {
      expect(await shopifyTools(on)).toContain('shopify_order_tag_add')
      expect((await callAction(on, 'shopify_order_tag_add', tagArgs(1042, 'sale'), w.deps)).structuredContent).not.toMatchObject({ error: 'connection_off' })
    }
    expect(methods(w.rpc)).toContain('admitAction')
  })

  it('approval_request\'s wiring: a replay with no action from its first try is not admitted; one with an action is', async () => {
    const w = setup()
    const wiring = approvalsWiring(w.deps)
    const s = { memberId: ASKER, chatId: CHAT, runId: 'r_m2d', turnId: w.turnId, nowMs: T0, requestId: 'req' }
    const toolUseId = fresh('toolu')
    w.rpc.admitActionAnswer = { toolUseId, turnId: w.turnId, runId: 'r_m2d', chatId: CHAT, ownerId: ASKER, jobId: null, replay: true }
    expect(await wiring.admit(s, { operation: 'shopify_order_tag_add', args: tagArgs(1) })).toBeNull()
    await outbox(db, () => T0).request({ asker: { memberId: ASKER, role: 'member' }, origin: 'chat', chatId: CHAT, nowMs: T0, jobId: null, invocation: { runId: 'r_m2d', turnId: w.turnId, toolUseId } },
      { operation: 'shopify.order.tag_add', args: tagArgs(1) }, { mode: 'ask_only' })
    expect(await wiring.admit(s, { operation: 'shopify_order_tag_add', args: tagArgs(1) })).toEqual({ toolUseId, jobId: null })
  })

  it('a replay of a call whose first try was refused makes no action, even once the rules would let it through', async () => {
    await db.prepare('UPDATE permission_ceiling SET enabled = 0').run()
    const w = setup()
    const toolUseId = fresh('toolu')
    w.rpc.admitActionAnswer = { toolUseId, turnId: w.turnId, runId: 'r_m2d', chatId: CHAT, ownerId: ASKER, jobId: null, replay: false }
    expect(await call(w)).toMatchObject({ isError: true, structuredContent: { error: 'over_ceiling' } })
    await db.prepare('UPDATE permission_ceiling SET enabled = 1').run()
    w.rpc.admitActionAnswer = { toolUseId, turnId: w.turnId, runId: 'r_m2d', chatId: CHAT, ownerId: ASKER, jobId: null, replay: true }
    expect(await call(w)).toMatchObject({ isError: true, structuredContent: { error: 'not_admitted' } })
    expect(await count()).toBe(0)
    // A replay of a call that made an action answers that action as it is.
    w.rpc.admitActionAnswer = { toolUseId, turnId: w.turnId, runId: 'r_m2d', chatId: CHAT, ownerId: ASKER, jobId: null, replay: false }
    w.rpc.askWaitAnswer = { wait: false, why: 'busy' }
    const made = await call(w)
    w.rpc.admitActionAnswer = { toolUseId, turnId: w.turnId, runId: 'r_m2d', chatId: CHAT, ownerId: ASKER, jobId: null, replay: true }
    expect(idOf(await call(w))).toBe(idOf(made))
    expect(await count()).toBe(1)
  })

  it('a call from a chat in the trash (deleted before BrandAgent ended its turns) is refused, even with a covering grant', async () => {
    await db.prepare("INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms, deleted_at_ms) VALUES (?, ?, 'A chat', 0, 0, 1) ON CONFLICT (id) DO UPDATE SET deleted_at_ms = 1").bind(CHAT, ASKER).run()
    try {
      await insertGrant(db, {
        id: 'pg_DELETEDCHATAAAAAAAAAA', holder: `member:${ASKER}`, accountId: 'shopify:store', accountGen: SHOP_GEN, operation: 'shopify.order.tag_add',
        scopeKey: await tagKey(['sale']), perDay: 50, unitsMax: 1, policyRev: POLICY_REV, grantedRole: 'member', ceilingRev: 1, revokedAtMs: null,
      })
      const r = await call(setup())
      expect(r).toMatchObject({ isError: true, structuredContent: { error: 'chat_deleted' } })
      expect(text(r)).toBe('This task was deleted, so nothing was asked or sent.')
      expect(await count()).toBe(0)
      expect(await db.prepare('SELECT COUNT(*) AS n FROM permission_uses').first<number>('n')).toBe(0)
    } finally {
      await db.prepare('DELETE FROM chats WHERE id = ?').bind(CHAT).run()
    }
  })

  it('an unknown tool is refused before admission', async () => {
    const w = setup()
    const r = await call(w, {}, 'shopify_order_delete')
    expect(r).toMatchObject({ isError: true, structuredContent: { error: 'unknown_operation' } })
    expect(text(r)).toBe(ACTION_WORDS.unknownTool)
    // The CLI hands the model `structuredContent` in place of the text, so the words are in it too.
    expect(r.structuredContent).toEqual({ error: 'unknown_operation', message: ACTION_WORDS.unknownTool })
    // No connection in the brand's copy: the hub isn't even asked for its write tools (one-door slice 4: the cheap D1
    // read stands where the ceiling row's did), and there's never an admission.
    expect(methods(w.rpc)).toEqual([])
    expect(await count()).toBe(0)
  })

  it('with a connection in the copy, an unknown tool reads the hub\'s write tools once, still before any admission', async () => {
    await env.DB.prepare(
      `INSERT INTO tool_connections (account_id, slug, name, about, transport, path, connector, state, trusted, admin_may_sign_in, paused,
         generation, policy_rev, synced_at_ms, removed, removed_at_ms, req_id)
       VALUES ('mcp:unknownt', 'unknownt', 'Notes desk', '', 'https', 'none', NULL, 'live', 0, 0, 0, 1, 1, 1, NULL, NULL, 'req_test')`,
    ).run()
    try {
      const w = setup()
      const r = await call(w, {}, 'shopify_order_delete')
      expect(r).toMatchObject({ isError: true, structuredContent: { error: 'unknown_operation' } })
      expect(methods(w.rpc)).toEqual(['writeTools'])
      expect(await count()).toBe(0)
    } finally {
      await env.DB.prepare("DELETE FROM tool_connections WHERE account_id = 'mcp:unknownt'").run()
    }
  })

  it('a call admission refuses (a helper\'s, a hand-made one, other arguments, a fenced turn): refused, nothing written', async () => {
    for (const why of ['no_match', 'turn_not_live', 'paused', 'member_removed'] as const) {
      const w = setup()
      w.rpc.admitActionAnswer = { refused: why }
      const r = await call(w)
      expect(r, why).toMatchObject({ isError: true, structuredContent: { error: 'not_admitted' } })
      expect(methods(w.rpc), why).toEqual(['admitAction'])
    }
    expect(await count()).toBe(0)
  })

  it('the admission hashes the call\'s input as the runner does (the raw arguments\' canonical JSON)', async () => {
    const w = setup()
    w.rpc.admitActionAnswer = { refused: 'no_match' }
    await call(w, { tags: ['sale'], orderIds: ['gid://shopify/Order/1042'] })
    const { auditInputSha256 } = await import('../../shared/protocol/index.ts')
    expect(w.rpc.calls[0]!.args[2]).toBe(await auditInputSha256({ orderIds: ['gid://shopify/Order/1042'], tags: ['sale'] }))
  })

  it('the product\'s state (no operation on): refused over_ceiling, nothing written; tools/list is empty', async () => {
    await db.prepare('DELETE FROM permission_ceiling').run()
    const w = setup()
    const r = await call(w)
    expect(r).toMatchObject({ isError: true, structuredContent: { error: 'over_ceiling' } })
    expect(await count()).toBe(0)
    const list = await handleActions(new Request('http://egress.internal/actions/', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    }), grantOf(w.turnId), w.deps)
    expect(await list.json()).toEqual({ jsonrpc: '2.0', id: 1, result: { tools: [] } })
  })

  it('a paused or unreadable hub account is refused (account_unavailable), nothing written', async () => {
    for (const facts of [[], [{ accountId: 'shopify:store', connector: 'shopify' as const, paused: true, label: 'Shopify' }]]) {
      const w = setup()
      w.rpc.hubAccountsAnswer = facts
      expect(await call(w)).toMatchObject({ isError: true, structuredContent: { error: 'account_unavailable' } })
    }
    expect(await count()).toBe(0)
  })
})

/** A routine (`team`: a person made it; `system`: one of ours) with one started slot in its own chat, on real rows. */
async function routineChat(origin: 'team' | 'system', creator: string): Promise<{ chatId: string; turnId: string; rid: string }> {
  const rid = `routine-${fresh('r')}`
  const chatId = `c_m2d_routine_${fresh('rc')}`
  const turnId = `t_m2d_${fresh('rt')}`
  await db.batch([
    db.prepare(`INSERT INTO routines (id, origin, name, instruction, prompt_ref, days_mask, hour, minute, missed, need, creator_id, checked_until_ms, created_at_ms, updated_at_ms)
      VALUES (?, ?, 'Tag big orders', 'Tag the big orders.', ?, 127, 9, 0, 'skip', 0, ?, 0, 0, 0)`).bind(rid, origin, origin === 'system' ? 'morning-check' : null, creator),
    db.prepare(`INSERT INTO routine_slots (slot_key, routine_id, kind, local_date, local_time, tz, due_at_ms, deadline_ms, state, chat_id, client_key, prompt_text, submit_json,
      routine_rev, creator_id, turn_id, claimed_at_ms) VALUES (?, ?, 'scheduled', '2026-11-26', '09:00', 'UTC', 0, 0, 'started', ?, ?, 'p', '{}', 1, ?, ?, 0)`)
      .bind(`${rid}|2026-11-26|09:00`, rid, chatId, `key-${fresh('k')}`, creator, turnId),
  ])
  return { chatId, turnId, rid }
}

describe('a routine\'s run asks its creator (N15)', () => {
  it('a person-made routine asks its creator, also from a resumed turn of the routine\'s chat (another turn id): a card that never waits', async () => {
    const { chatId, turnId, rid } = await routineChat('team', ASKER)
    // With its routine and the SHA-256 of its instruction ("Tag the big orders.").
    const instructionSha = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('Tag the big orders.'))), b => b.toString(16).padStart(2, '0')).join('')
    expect(await askerFor(db, { ownerId: 'm_system', chatId, jobId: null })).toEqual({ asker: { memberId: ASKER, role: 'member' }, origin: 'routine', routine: { id: rid, instructionSha } })
    for (const t of [turnId, `t_m2d_${fresh('resumed')}`]) {
      const w = setup({ ownerId: 'm_system', turnId: t, chatId })
      const r = await call(w, tagArgs(t === turnId ? 1 : 2))
      expect(r.isError, text(r)).toBeUndefined()
      expect(await rowOf(db, idOf(r))).toMatchObject({ origin: 'routine', asked_by: ASKER, approver: ASKER, chat_id: chatId, turn_id: t, state: 'waiting', report: 'later' })
      expect(methods(w.rpc)).not.toContain('beginAskWait')
    }
    // The next run asks for the same change: the card that already waits, whose result goes to the run that made it.
    const next = `c_m2d_next_${fresh('rc')}`
    await routineRun(db, { routineId: rid, chatId: next, creatorId: ASKER })
    const again = await call(setup({ ownerId: 'm_system', turnId: `t_m2d_${fresh('next')}`, chatId: next }), tagArgs(1))
    expect(await rowOf(db, idOf(again))).toMatchObject({ chat_id: chatId })
    expect(text(again)).toBe(`Waiting for the person's OK. It's in Approvals. (approval_id: ${idOf(again)})`)
  })

  it('a system routine, a creator no longer on the team, and a chat no routine owns have no one to ask: refused', async () => {
    const system = await routineChat('system', ASKER)
    expect(await askerFor(db, { ownerId: 'm_system', chatId: system.chatId, jobId: null })).toEqual({ asker: null, origin: 'routine', routine: null })
    await person(db, 'm_m2d_gone', 'member', 'removed')
    const gone = await routineChat('team', 'm_m2d_gone')
    expect(await askerFor(db, { ownerId: 'm_system', chatId: gone.chatId, jobId: null })).toMatchObject({ asker: null, origin: 'routine' })
    expect(await askerFor(db, { ownerId: 'm_system', chatId: 'c_m2d_nowhere', jobId: null })).toEqual({ asker: null, origin: 'routine', routine: null })
    for (const c of [system, gone]) expect(await call(setup({ ownerId: 'm_system', ...c }))).toMatchObject({ isError: true, structuredContent: { error: 'no_one_to_ask' } })
    expect(await count()).toBe(0)
  })
})

describe('who waits (failure 4)', () => {
  it('a fourth parallel ask doesn\'t wait: answered at once, the report handed on', async () => {
    const w = setup()
    w.rpc.askWaitAnswer = { wait: false, why: 'busy' }
    const r = await call(w)
    expect(text(r)).toBe(`Waiting for the person's OK. It's in Approvals. ${ACTION_WORDS.busyNote} (approval_id: ${idOf(r)})`)
    expect(w.clock.now).toBe(T0)
    expect(await rowOf(db, idOf(r))).toMatchObject({ state: 'waiting', report: 'later' })
    expect(methods(w.rpc)).not.toContain('endAskWait')
  })

  it('a second waiter on the same action (the same call again) leaves the first one\'s wait and report alone', async () => {
    const w = setup()
    w.rpc.askWaitAnswer = { wait: false, why: 'already_waiting' }
    const r = await call(w)
    expect(text(r)).toBe(`Waiting for the person's OK. It's in Approvals. ${ACTION_WORDS.alreadyWaiting} (approval_id: ${idOf(r)})`)
    expect((await rowOf(db, idOf(r)))!.report).toBeNull()
    expect(methods(w.rpc)).not.toContain('endAskWait')
    expect(methods(w.rpc)).not.toContain('actionChanged')
  })

  it('a job\'s turn never waits (and never asks to)', async () => {
    const w = setup({ jobId: 'j_m2d' })
    const r = await call(w)
    expect(text(r)).toBe(`Waiting for the person's OK. It's in Approvals. ${ACTION_WORDS.laterNote} (approval_id: ${idOf(r)})`)
    expect(w.clock.now).toBe(T0)
    expect(methods(w.rpc)).not.toContain('beginAskWait')
    expect(await rowOf(db, idOf(r))).toMatchObject({ origin: 'job', job_id: 'j_m2d', report: 'later' })
  })

  it('a system routine\'s turn has no one to ask: refused', async () => {
    const w = setup({ ownerId: 'm_system' })
    expect(await call(w)).toMatchObject({ isError: true, structuredContent: { error: 'no_one_to_ask' } })
    expect(await count()).toBe(0)
  })
})

describe('the route (failure 5)', () => {
  const post = (w: World, body: unknown, headers: Record<string, string> = {}) => handleActions(new Request('http://egress.internal/actions/', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  }), grantOf(w.turnId), w.deps)

  it('lists each enabled operation as a write tool with its strict schema; initialize names the server', async () => {
    const w = setup()
    const list = (await (await post(w, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).json()) as { result: { tools: { name: string; annotations: Record<string, boolean>; inputSchema: { additionalProperties?: boolean } }[] } }
    expect(list.result.tools.map(t => t.name)).toEqual(['shopify_order_tag_add'])
    expect(list.result.tools[0]!.annotations).toEqual({ readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true })
    expect(list.result.tools[0]!.inputSchema.additionalProperties).toBe(false)
    const init = (await (await post(w, { jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2025-11-25' } })).json()) as { result: { serverInfo: unknown } }
    expect(init.result.serverInfo).toEqual({ name: 'actions', version: '1.0.0' })
  })

  it('only a connected tool\'s write takes a body past 64 KiB: a compiled operation\'s call or a list that big is 413, nothing admitted', async () => {
    const w = setup()
    const pad = 'x'.repeat(ACTIONS_COMPILED_MAX_BODY_BYTES)
    const compiled = await post(w, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'shopify_order_tag_add', arguments: { ...tagArgs(1042, 'sale'), note: pad } } })
    expect(compiled.status).toBe(413)
    expect((await post(w, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: { pad } })).status).toBe(413)
    expect(methods(w.rpc)).not.toContain('admitAction')
    // A name no compiled operation has (a connected tool's write) is read and answered, here as an unknown tool.
    const connected = await post(w, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'notes_notes_write', arguments: { note: pad } } })
    expect(connected.status).toBe(200)
  })

  it('refuses an Origin, a batch, a GET and another path before anything is read', async () => {
    const w = setup()
    expect((await post(w, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { Origin: 'https://evil.example' })).status).toBe(403)
    expect((await post(w, [{ jsonrpc: '2.0', id: 1, method: 'ping' }])).status).toBe(400)
    expect((await handleActions(new Request('http://egress.internal/actions/', { method: 'GET' }), grantOf(w.turnId), w.deps)).status).toBe(405)
    expect((await handleActions(new Request('http://egress.internal/actions/x', { method: 'POST' }), grantOf(w.turnId), w.deps)).status).toBe(404)
    expect(methods(w.rpc)).toEqual([])
  })

  it('a sent answer carries the safe ref only; the request id and the body\'s ids are never trusted', async () => {
    const w = setup()
    w.onSleep = async now => {
      const row = await db.prepare("SELECT * FROM outbox_actions WHERE state IN ('waiting', 'approved') ORDER BY created_at_ms DESC LIMIT 1").first<{ id: string; rev: number; state: string; send_at_ms: number | null }>()
      if (row?.state === 'waiting') await outbox(db, () => now).answer({ memberId: ASKER, role: 'member' }, row.id, { choice: 'once', ifRev: row.rev })
      else if (row?.state === 'approved' && now >= row.send_at_ms!) await send(row.id, now)
    }
    const res = await post(w, { jsonrpc: '2.0', id: 'x', method: 'tools/call', params: { name: 'shopify_order_tag_add', arguments: tagArgs(7, 'vip'), toolUseId: 'toolu_forged', chatId: 'c_forged' } })
    const body = (await res.json()) as { id: string; result: { content: { text: string }[]; structuredContent: { approval_id: string } } }
    expect(body.id).toBe('x')
    expect(body.result.content[0]!.text).toBe(`Done. It went out: vip. (approval_id: ${body.result.structuredContent.approval_id})`)
    const row = (await rowOf(db, body.result.structuredContent.approval_id))!
    expect(row.chat_id).toBe(CHAT)
    expect(row.tool_use_id).not.toBe('toolu_forged')
  })
})

describe('Stage 1 M3-B: a call that joins a batch (N22)', () => {
  it('the 6th waiting call answers at once from its own item: waiting with others on one card, the batch\'s one report later', async () => {
    for (let k = 1; k <= 5; k++) {
      const w = setup()
      w.rpc.askWaitAnswer = { wait: false, why: 'busy' }
      expect((await call(w, tagArgs(k))).structuredContent).toMatchObject({ status: 'waiting' })
    }
    const w = setup()
    const r = await call(w, tagArgs(6))
    const id = idOf(r)
    const batch = (await rowOf(db, id))!
    expect(batch).toMatchObject({ kind: 'batch', state: 'waiting', items_n: 1, report: 'later' })
    expect(text(r)).toBe(`${ACTION_WORDS.collected('the person', 0)} ${ACTION_WORDS.laterNote} (approval_id: ${id}, item 1)`)
    expect(r.structuredContent).toEqual({ message: text(r), approval_id: id, item: 1, status: 'waiting' })
    // No wait for a card other calls share; the turn's ask part and the chat's update name the batch.
    expect(methods(w.rpc)).toEqual(['admitAction', 'hubAccounts', 'cardFacts', 'askNoted', 'actionChanged'])
    expect(w.clock.now).toBe(T0)
    // A second call joins it; the words count the others.
    const again = await call(setup(), tagArgs(7))
    expect(idOf(again)).toBe(id)
    expect(text(again)).toContain(ACTION_WORDS.collected('the person', 1))
  })

  it('a collected call is answered from its item, not the batch: an item sent says done, whatever the rest did', async () => {
    for (let k = 1; k <= 5; k++) {
      const w = setup()
      w.rpc.askWaitAnswer = { wait: false, why: 'busy' }
      await call(w, tagArgs(k))
    }
    const w = setup()
    const tu = fresh('toolu')
    w.rpc.admitActionAnswer = (): Admitted => ({ toolUseId: tu, turnId: w.turnId, runId: 'r_m2d', chatId: CHAT, ownerId: ASKER, jobId: null, replay: false })
    const first = await call(w, tagArgs(8))
    const id = idOf(first)
    await db.prepare("UPDATE outbox_items SET state = 'sent', result_json = ? WHERE action_id = ? AND n = 1").bind(JSON.stringify({ ref: 'vip' }), id).run()
    w.rpc.admitActionAnswer = (): Admitted => ({ toolUseId: tu, turnId: w.turnId, runId: 'r_m2d', chatId: CHAT, ownerId: ASKER, jobId: null, replay: true })
    const replay = await call(w, tagArgs(8))
    expect(text(replay)).toBe(`${ACTION_WORDS.sent('vip')} (approval_id: ${id}, item 1)`)
    expect(replay.structuredContent).toMatchObject({ approval_id: id, item: 1, status: 'sent' })
  })
})

describe('an admins card (Stage 1 M3-X, N25)', () => {
  it('a member\'s call only an admin may approve waits for "an admin", and an admin\'s Undo says so', async () => {
    const table = OPERATIONS as unknown as Record<string, OperationEntry>
    const real = table['shopify.order.tag_add']!
    table['shopify.order.tag_add'] = { ...real, memberMay: false, coalesces: false, effects: { ...real.effects, customer: true } } as OperationEntry
    try {
      await db.prepare("UPDATE members SET name = 'Dana' WHERE id = ?").bind(ASKER).run()
      const r = await call(setup())
      expect(text(r)).toBe(`Waiting for an admin's OK. It's in Approvals. (approval_id: ${idOf(r)})`)
      expect(await rowOf(db, idOf(r))).toMatchObject({ approver_kind: 'admins', state: 'waiting' })
      expect(ACTION_WORDS.undone('an admin')).toBe('An admin undid it before it went out.')
    } finally {
      table['shopify.order.tag_add'] = real
    }
  })
})

describe("a connected tool's own answer, for the waiter that saw the call go out", () => {
  it('only a sent connected-tool row that stored text has one, on its switch or on an OK', () => {
    const base = { operation: 'mcp.tool.call' as const, account_id: 'mcp:notes', result_json: JSON.stringify({ ref: 'r', result: 'x' }) }
    expect(sentResult({ ...base, state: 'sent' })).toMatchObject({ outside: true, source: 'mcp:notes', content: ['x'] })
    expect(sentResult({ ...base, state: 'approved' })).toBeNull()
    expect(sentResult({ ...base, state: 'sent', result_json: JSON.stringify({ ref: 'r' }) })).toBeNull()
    // Another operation's row is never read as a tool's answer, whatever its result holds.
    expect(sentResult({ ...base, state: 'sent', operation: 'slack.channel.post' })).toBeNull()
  })

  it('a tool that answered with an error of its own is marked as one, and the words never say done', () => {
    const errored = JSON.stringify({ ref: 'notes_notes_write answered with an error', result: 'Folder is locked.', toolError: true })
    const row = { operation: 'mcp.tool.call' as const, account_id: 'mcp:notes', state: 'sent' as const, kind: 'single' as const, result_json: errored }
    expect(sentResult(row)).toEqual({ outside: true, source: 'mcp:notes', note: OUTSIDE_RESULT_NOTE, content: ['Folder is locked.'], error: true, errorNote: OUTSIDE_ERROR_NOTE })
    const words = wordsFor(row as never, 'Asker', false)
    expect(words).toBe("It went out, but it didn't succeed: notes_notes_write answered with an error. Don't tell the person it's done.")
    expect(words).not.toMatch(/Done|Folder is locked/)
    // A plain sent row keeps its words and carries no mark.
    const plain = { ...row, result_json: JSON.stringify({ ref: 'notes_notes_write ran', result: 'Saved.' }) }
    expect(wordsFor(plain as never, 'Asker', false)).toBe('Done. It went out: notes_notes_write ran.')
    expect(sentResult(plain)).not.toHaveProperty('error')
  })
})

describe('the connected write tools one listing names', () => {
  type Listed = { name: string; mode?: 'write' | 'ask'; inputSchema?: Record<string, unknown> }
  const conn = (slug: string, tools: Listed[]): ConnectionWriteTools => ({
    accountId: `mcp:${slug}`, label: slug, generation: 1, policyRev: 1, paused: false, live: true, trusted: false,
    writeTools: tools.map(t => ({ name: t.name, mode: t.mode ?? 'ask', hubName: `${slug}_${t.name}`, defHash: 'b'.repeat(64), description: 'Does a thing.', inputSchema: t.inputSchema ?? { type: 'object' } })),
  })
  const many = (n: number, inputSchema?: Record<string, unknown>, mode?: 'write'): Listed[] => Array.from({ length: n }, (_, i) => ({ name: `t${String(i).padStart(3, '0')}`, ...(inputSchema ? { inputSchema } : {}), ...(mode ? { mode } : {}) }))
  const isShort = (t: { description: string }) => t.description.includes('Listed short, for room')
  /** The entries listed whole. Every tool below is large enough to be listed short past the whole room. */
  const whole = (c: ConnectionWriteTools[]) => listedWrites(c).tools.filter(t => !isShort(t))
  /** A schema of about 1.5 KiB, with a field a call must give: a tool this size is listed short past the whole room. */
  const schema = { type: 'object', properties: { prompt: { type: 'string', description: 'x'.repeat(1_500) } }, required: ['prompt'] }

  it('at most 200: one tool a connection a round, its On tools first and by name, so a 500-tool connection never crowds out another', () => {
    const big = conn('big', [...many(500, schema), { name: 'zz_on', mode: 'write', inputSchema: schema }])
    const small = conn('small', many(3, schema))
    const listed = listedWrites([big, small])
    // Whole entries, in the hub's order: the big connection's first 196 by name and its On tool (last by name), then all of the small one's.
    expect(whole([big, small]).map(t => t.name)).toEqual([...many(196).map(t => `big_${t.name}`), 'big_zz_on', 'small_t000', 'small_t001', 'small_t002'])
    // Every other tool is still listed, short, and none is left out.
    expect(listed.tools).toHaveLength(504)
    expect(listed).toMatchObject({ short: 504 - LISTED_WRITES.tools, leftOut: 0 })
    expect(listedWrites([conn('big', many(LISTED_WRITES.tools - 3, schema)), small])).toMatchObject({ short: 0, leftOut: 0 })
    expect(listedWrites([])).toEqual({ tools: [], short: 0, leftOut: 0 })
  })

  it('a connection whose On tools alone pass the bound still leaves room for another connection\'s tools that need approval', () => {
    const connections = [conn('big', many(250, schema, 'write')), conn('small', many(3, schema))]
    expect(whole(connections).map(t => t.name)).toEqual([...many(LISTED_WRITES.tools - 3).map(t => `big_${t.name}`), 'small_t000', 'small_t001', 'small_t002'])
    expect(listedWrites(connections)).toMatchObject({ short: 253 - LISTED_WRITES.tools, leftOut: 0 })
  })

  it('at most 512 KiB of entries: a tool that does not fit is passed over, and a smaller one after it is still listed', () => {
    const fat = many(12, { type: 'object', $comment: 'x'.repeat(60_000) })
    const one = conn('fat', [...fat, { name: 'zz_small' }])
    const listed = listedWrites([one])
    // The bound is on the whole entries: a tool passed over for one is listed short, never left out.
    expect(whole([one]).reduce((n, t) => n + new TextEncoder().encode(JSON.stringify(t)).byteLength, 0)).toBeLessThanOrEqual(LISTED_WRITES.bytes)
    expect(whole([one]).map(t => t.name)).toEqual([...fat.slice(0, 8).map(t => `fat_${t.name}`), 'fat_zz_small'])
    expect(listed.tools.filter(isShort).map(t => t.name)).toEqual(fat.slice(8).map(t => `fat_${t.name}`))
    expect(listed).toMatchObject({ short: 4, leftOut: 0 })
  })

  it('the route lists a 500-tool connection within the bound and logs what it left out', async () => {
    const w = setup()
    const logs: Record<string, unknown>[] = []
    w.rpc.writeToolsAnswer = [conn('big', many(500, schema))]
    await copiedConnection(db, 'mcp:big')
    try {
      const res = await handleActions(new Request('http://egress.internal/actions/', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      }), grantOf(w.turnId), { ...w.deps, log: e => logs.push(e) })
      const listed = ((await res.json()) as { result: { tools: { name: string; description: string }[] } }).result.tools
      // Every tool is named: the ones past the whole room short, and the log says none was left out.
      expect(listed.map(t => t.name)).toEqual(['shopify_order_tag_add', ...many(500).map(t => `big_${t.name}`)])
      expect(listed.filter(isShort).map(t => t.name)).toEqual(many(500).slice(LISTED_WRITES.tools).map(t => `big_${t.name}`))
      expect(logs).toContainEqual({ event: 'actions_write_tools_cut', listed: 500, short: 500 - LISTED_WRITES.tools, leftOut: 0 })
    } finally {
      await copiedConnection(db, null)
    }
  })
})

// A list shaped like the one that hid a media tool's Generate Image and Generate Video on a real brand: 144 writes
// with large schemas, all needing approval, beside other connections whose tools share the whole room a round at a time.
describe('a connection with 144 large write tools beside other connections', () => {
  const param = (i: number) => ({ type: 'string', description: `Option ${i}. ${'How this setting shapes the result, with its allowed values. '.repeat(6)}`, enum: Array.from({ length: 12 }, (_, n) => `value_${i}_${n}`) })
  const schemaOf = (required: string[]) => ({ type: 'object', properties: { ...Object.fromEntries(required.map(k => [k, { type: 'string' }])), confirm: { type: 'boolean' }, ...Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`option_${i}`, param(i)])) }, required, additionalProperties: false })
  const NAMED = ['add_project_asset_comment', 'cancel_project_publication_review', 'generate_image', 'generate_video']
  const media: ConnectionWriteTools = {
    accountId: 'mcp:media', label: 'Media Studio', generation: 1, policyRev: 1, paused: false, live: true, trusted: false,
    writeTools: [...NAMED, ...Array.from({ length: 140 }, (_, i) => `${i < 70 ? 'asset' : 'project'}_step_${String(i).padStart(3, '0')}`)].map(name => ({
      name, mode: 'ask' as const, hubName: `media_${name}`, defHash: 'b'.repeat(64),
      description: name === 'generate_image' ? 'Generate an image from a text prompt with the chosen model and aspect ratio.' : name === 'generate_video' ? 'Generate a video from a text prompt or a start frame.' : `Does ${name.replaceAll('_', ' ')}.`,
      inputSchema: schemaOf(name.startsWith('generate_') ? ['prompt', 'model'] : ['project_id']),
    })),
  }
  const others: ConnectionWriteTools[] = Array.from({ length: 9 }, (_, c) => ({
    accountId: `mcp:other${c}`, label: `Other ${c}`, generation: 1, policyRev: 1, paused: false, live: true, trusted: false,
    writeTools: Array.from({ length: 14 }, (_, i) => ({ name: `write_${i}`, mode: 'ask' as const, hubName: `other${c}_write_${i}`, defHash: 'b'.repeat(64), description: 'Changes a record.', inputSchema: schemaOf(['id']) })),
  }))
  const all = [media, ...others]
  const total = all.reduce((n, c) => n + c.writeTools.length, 0)
  const bytesOf = (tools: unknown[]) => new TextEncoder().encode(JSON.stringify(tools)).byteLength
  const listing = async (w: World, logs: Record<string, unknown>[] = []) => {
    const res = await handleActions(new Request('http://egress.internal/actions/', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    }), grantOf(w.turnId), { ...w.deps, log: e => logs.push(e) })
    return ((await res.json()) as { result: { tools: { name: string; description: string; inputSchema: Record<string, unknown> }[] } }).result.tools
  }

  it('every write tool is listed by name and purpose, Generate Image and Generate Video among them, and the listing stays bounded', async () => {
    // The whole entries alone pass the whole room several times over, so most of this connection's tools can't be whole.
    expect(bytesOf(all.flatMap(c => c.writeTools))).toBeGreaterThan(2 * LISTED_WRITES.bytes)
    const w = setup()
    w.rpc.writeToolsAnswer = all
    await copiedConnection(db, 'mcp:media')
    try {
      const logs: Record<string, unknown>[] = []
      const listed = await listing(w, logs)
      const connected = listed.filter(t => t.name !== 'shopify_order_tag_add')
      expect(connected.map(t => t.name).sort()).toEqual(all.flatMap(c => c.writeTools.map(t => t.hubName)).sort())
      const image = listed.find(t => t.name === 'media_generate_image')!
      const video = listed.find(t => t.name === 'media_generate_video')!
      expect(image.description).toContain('A write on Media Studio, a tool connected by address, that needs approval.')
      expect(image.description).toContain('"Generate an image from a text prompt with the chosen model and aspect ratio."')
      expect(video.description).toContain('"Generate a video from a text prompt or a start frame."')
      expect(image.description).toContain('call it once with only {"input_schema":true}')
      expect(image.inputSchema).toEqual({ type: 'object' })
      expect(bytesOf(connected)).toBeLessThanOrEqual(LISTED_WRITES.bytes + LISTED_WRITES.shortBytes)
      // Short entries are a fraction of the whole room here: the listing grows by tens of KiB, not by the tools' schemas.
      expect(bytesOf(connected)).toBeLessThan(LISTED_WRITES.bytes + 128 * 1024)
      expect(logs).toContainEqual({ event: 'actions_write_tools_cut', listed: total, short: expect.any(Number), leftOut: 0 })
    } finally {
      await copiedConnection(db, null)
    }
  })

  it('a tool listed short answers its own description and input schema when asked, and nothing is admitted, asked or sent', async () => {
    const w = setup()
    w.rpc.writeToolsAnswer = all
    await copiedConnection(db, 'mcp:media')
    try {
      for (const name of ['generate_image', 'generate_video']) {
        const tool = media.writeTools.find(t => t.name === name)!
        const res = await handleActions(new Request('http://egress.internal/actions/', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: tool.hubName, arguments: { input_schema: true } } }),
        }), grantOf(w.turnId), w.deps)
        // The connection's own words: captured as its own, so a value its schema names can go back to it.
        expect(actionsCaptureSource(res)).toBe('mcp:media')
        const answer = ((await res.json()) as { result: { isError?: boolean; content: { text: string }[]; structuredContent: Record<string, unknown> } }).result
        expect(answer.isError).toBeUndefined()
        expect(answer.structuredContent.input_schema).toEqual(tool.inputSchema)
        expect(answer.content[0]!.text).toContain('Nothing went out.')
        expect(answer.content[0]!.text).toContain('It needs approval: each call needs an OK before it goes out')
        expect(answer.content[0]!.text).toContain(JSON.stringify(tool.description))
        expect(JSON.parse(answer.content[1]!.text)).toEqual({ input_schema: tool.inputSchema })
        // No approval id or status: the chat's step reads as done, never as a write that is waiting or failed.
        expect(answer.structuredContent).not.toHaveProperty('approval_id')
        expect(answer.structuredContent).not.toHaveProperty('status')
      }
      expect(methods(w.rpc)).not.toContain('admitAction')
      expect(await count()).toBe(0)
    } finally {
      await copiedConnection(db, null)
    }
  })

  it('a tool listed short is called with its real arguments like any other: the write is proposed to its own tool', async () => {
    const w = setup()
    w.rpc.writeToolsAnswer = all
    await copiedConnection(db, 'mcp:media')
    try {
      const run = runOf(grantOf(w.turnId, w.chatId))
      for (const name of ['generate_image', 'generate_video']) {
        const args = { prompt: 'A red kettle on a white table', model: 'value_0_1' }
        expect(await connectedCall(w.deps, run, `media_${name}`, args)).toMatchObject({
          proposed: { operation: 'mcp.tool.call', args: { connection: 'mcp:media', tool: name, arguments: args } },
        })
      }
      // Only those exact arguments ask: with anything beside them it is a call, and the tool's own rules judge it.
      expect(await connectedCall(w.deps, run, 'media_generate_image', { input_schema: true, prompt: 'x' })).toHaveProperty('proposed')
      expect(await connectedCall(w.deps, run, 'media_generate_image', { input_schema: 'true' })).toHaveProperty('proposed')
      expect(await connectedCall(w.deps, run, 'media_generate_image', { input_schema: true })).toHaveProperty('described')
    } finally {
      await copiedConnection(db, null)
    }
  })
})

describe('the connected write list a turn keeps', () => {
  const notes: ConnectionWriteTools = {
    accountId: 'mcp:notes', label: 'Notes', generation: 1, policyRev: 1, paused: false, live: true, trusted: false,
    writeTools: [{ name: 'write', mode: 'ask', hubName: 'notes_write', defHash: 'b'.repeat(64), description: 'Does a thing.', inputSchema: { type: 'object' } }],
  }
  const kept = () => {
    const w = setup()
    w.rpc.writeToolsAnswer = [notes]
    w.deps = { ...w.deps, turnCache: new HubTurnCache() }
    return w
  }
  const callOf = (w: World, grant: RunGrant, name = 'notes_write') => callAction(grant, name, {}, w.deps)
  const reads = (w: World) => methods(w.rpc).filter(m => m === 'writeTools').length

  it('two writes in one turn read the hub\'s write list once, and each is still admitted on its own', async () => {
    const w = kept()
    await copiedConnection(db, 'mcp:notes')
    try {
      const grant = grantOf(w.turnId, w.chatId)
      expect(await connectedCall(w.deps, runOf(grant), 'notes_write', {})).toMatchObject({ proposed: { operation: 'mcp.tool.call' } })
      expect(await connectedCall(w.deps, runOf(grant), 'notes_write', {})).toMatchObject({ proposed: { operation: 'mcp.tool.call' } })
      expect(reads(w)).toBe(1)
      await callOf(w, grant)
      await callOf(w, grant)
      expect(reads(w)).toBe(1)
      expect(methods(w.rpc).filter(m => m === 'admitAction')).toHaveLength(2)
      // Another turn reads the hub again, and so does a deps with no cache, on every call.
      await connectedCall(w.deps, runOf(grantOf(`${w.turnId}_next`, w.chatId)), 'notes_write', {})
      expect(reads(w)).toBe(2)
      const bare = setup()
      bare.rpc.writeToolsAnswer = [notes]
      await connectedCall(bare.deps, runOf(grantOf(bare.turnId, bare.chatId)), 'notes_write', {})
      await connectedCall(bare.deps, runOf(grantOf(bare.turnId, bare.chatId)), 'notes_write', {})
      expect(reads(bare)).toBe(2)
    } finally {
      await copiedConnection(db, null)
    }
  })

  it('a permission changed mid-turn (Always allow) is read from the hub on the next call, not from the kept list: no card at the old revision', async () => {
    const w = kept()
    onTestFinished(() => copiedConnection(db, null))
    await copiedConnection(db, 'mcp:notes')
    expect(await connectedCall(w.deps, runOf(grantOf(w.turnId, w.chatId)), 'notes_write', {})).toMatchObject({ target: { policyRev: 1, writeTools: [{ mode: 'ask' }] } })
    w.rpc.writeToolsAnswer = [{ ...notes, policyRev: 2, writeTools: [{ ...notes.writeTools[0]!, mode: 'write' }] }]
    await db.prepare("UPDATE tool_connections SET policy_rev = 2 WHERE account_id = 'mcp:notes'").run()
    expect(await connectedCall(w.deps, runOf(grantOf(w.turnId, w.chatId)), 'notes_write', {})).toMatchObject({ target: { policyRev: 2, writeTools: [{ mode: 'write' }] } })
  })

  it('a connection switched off for the message, or removed from the brand, is refused on the next write in the turn', async () => {
    const w = kept()
    await copiedConnection(db, 'mcp:notes')
    try {
      const grant = grantOf(w.turnId, w.chatId)
      expect(await connectedCall(w.deps, runOf(grant), 'notes_write', {})).not.toBeNull()
      expect(reads(w)).toBe(1)
      // The list is in the cache; the switched-off set and the brand's connections are read on this call, not from it.
      const off = await callOf(w, { ...grant, connectionsOff: ['mcp:notes'] })
      expect(off).toMatchObject({ isError: true, structuredContent: { error: 'connection_off' } })
      await copiedConnection(db, null)
      expect(await callOf(w, grant)).toMatchObject({ isError: true, structuredContent: { error: 'unknown_operation' } })
      expect(await count()).toBe(0)
      expect(methods(w.rpc)).not.toContain('admitAction')
      expect(reads(w)).toBe(1)
    } finally {
      await copiedConnection(db, null)
    }
  })
})
