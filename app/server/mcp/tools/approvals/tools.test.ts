// The approval tools. Ways they can fail, written down first:
//  1. `approval_request` returns `run`, approves, reserves a use or schedules a send, even with a covering grant, or waits;
//  2. it makes a card while no operation is enabled, without admission, for an unknown operation, for a routine's
//     own run or a removed person, or makes a second card for a retry;
//  3. the served map (no wiring) makes anything at all;
//  4. `approval_get` or `approval_list` shows another member's action, or an admin's wider view inside a chat;
//  5. `approval_withdraw` takes back another member's action, another chat's, or one that isn't waiting;
//  6. a result or an audit line carries the model's arguments or the hub's output (results are fixed texts plus ids and
//     the card's server words; audit lines hold ids only);
//  7. a registry description promises a send or a wait (the descriptions are pinned here as literals), or
//     approval_request takes a free-text field the card never shows;
//  8. a whole fix on one card reads as its first step, is found or taken back by step, or a connected step's own answer is
//     said by the server or given to someone else.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { lastLineId, linesSince } from '../../../db/test-support.ts'
import { POLICY_REV } from '../../../permissions/policy.ts'
import { ceiling, insertGrant, person, routineRow, routineRun } from '../../../permissions/test-support.ts'
import { itemHub, itemsOf, pass, wideArgs } from '../../../outbox/batch/test-support.ts'
import { ADMIN, ASKER, HUB_FACTS, OTHER, SHOP_GEN, fresh, outbox, resetOutbox, rowOf, tagArgs, tagKey, world } from '../../../outbox/test-support.ts'
import { cardWith, drain, FIX, fixWorld, note, port, rowsOf, statesOf, stepHub, tag } from '../../../outbox/group/test-support.ts'
import { sentResult } from '../../../egress/action-words.ts'
import { INHOUSE_TOOLS } from '../../registry.ts'
import type { ToolDeps, ToolHandler, ToolResult, ToolScope } from '../../server/tool.ts'
import { TOOL_HANDLERS } from '../index.ts'
import { approvalHandlers } from './index.ts'
import type { ApprovalsWiring } from './index.ts'
import { dataOf } from '../../server/test-support.ts'
import { OPERATIONS } from '../../../outbox/operations/index.ts'
import type { OperationEntry } from '../../../outbox/operations/types.ts'
import { DAY_PASSED } from '../../../outbox/words.ts'

const db = env.DB
const T0 = 1_800_000_000_000
const CHAT = 'c_m2e_asker'
const OTHER_CHAT = 'c_m2e_other'

let n = 0
const scope = (memberId = ASKER, over: Partial<ToolScope> = {}): ToolScope => ({
  memberId, chatId: memberId === ASKER ? CHAT : `c_m2e_${memberId}`, runId: 'r_m2e', turnId: `t_m2e_${++n}`, nowMs: T0, requestId: fresh('req'), ...over,
})

/** The wiring the egress builds: the hub's accounts, and an admission that hands out a fresh tool use id (or what a test says). */
let admitWith: () => { toolUseId: string; jobId: string | null } | null
const admitted: unknown[] = []
const wiring: ApprovalsWiring = {
  hubAccounts: async () => HUB_FACTS,
  admit: async (_s, input) => {
    admitted.push(input)
    return admitWith()
  },
}
const wired = approvalHandlers(() => wiring)

async function call(name: 'approval_request' | 'approval_get' | 'approval_list' | 'approval_withdraw', args: Record<string, unknown>, s: ToolScope, handlers: Partial<Record<string, ToolHandler>> = wired, deps: Omit<ToolDeps, 'db'> = {}): Promise<ToolResult> {
  const h = handlers[name]!
  const parsed = h.input.safeParse(args)
  if (!parsed.success) throw new Error(`${name}: ${parsed.error.message}`)
  return h.call(parsed.data, s, { db, ...deps })
}
const text = (r: ToolResult) => r.content[0].text
const data = (r: ToolResult) => dataOf(r)
const count = async (table: string) => (await db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<number>('n')) ?? 0

const request = (order = 1, s = scope(), tag = 'vip') => call('approval_request', { operation: 'shopify_order_tag_add', args: tagArgs(order, tag) }, s)
const made = async (order = 1, s = scope()) => {
  const r = await request(order, s)
  expect(r.isError, text(r)).toBeUndefined()
  return data(r).approval_id as string
}

const grant = async () => {
  const id = `pg_${fresh('g').replace(/[^A-Za-z0-9]/g, '').padEnd(22, 'A').slice(0, 22)}`
  await insertGrant(db, {
    id, holder: `member:${ASKER}`, accountId: 'shopify:store', accountGen: SHOP_GEN, operation: 'shopify.order.tag_add', scopeKey: await tagKey(),
    perDay: 50, unitsMax: 1, policyRev: POLICY_REV, grantedRole: 'member', ceilingRev: 1, revokedAtMs: null,
  })
  return id
}

beforeEach(async () => {
  await world(db)
  admitted.length = 0
  admitWith = () => ({ toolUseId: fresh('tu'), jobId: null })
})

describe('in a chat others read', () => {
  it("shows and takes back this chat's approvals only, not what the person asked for elsewhere", async () => {
    const elsewhere = await made(1, scope(ASKER, { chatId: 'c_m2e_dm' }))
    const here = await made(2)
    const shared = scope(ASKER, { othersRead: true })
    expect((data(await call('approval_list', {}, shared)).approvals as { approval_id: string }[]).map(a => a.approval_id)).toEqual([here])
    expect(data(await call('approval_get', { approval_id: elsewhere }, shared))).toMatchObject({ error: 'not_found' })
    expect(data(await call('approval_withdraw', { approval_id: elsewhere }, shared))).toMatchObject({ error: 'not_found' })
    expect((data(await call('approval_list', {}, scope())).approvals as unknown[])).toHaveLength(2)
  })
})

describe('approval_request (failures 1, 2, 6)', () => {
  it('makes one waiting card through ask_only, says so in fixed words, and audits ids only', async () => {
    const mark = await lastLineId(db)
    const r = await request(1042, scope(), 'zebra-sale')
    expect(r.isError).toBeUndefined()
    const id = data(r).approval_id as string
    expect(text(r)).toBe(`It's in Approvals for the person to answer (approval_id: ${id}). Nothing goes out unless they approve it. This doesn't wait for the answer: check it later with approval_get.`)
    expect(data(r)).toMatchObject({ status: 'waiting', created: true, title: 'Add a tag to order 1042', lines: ['Tag: zebra-sale'], tool: 'Shopify (Store A)', this_chat: true })
    expect(await rowOf(db, id)).toMatchObject({ state: 'waiting', verdict: 'ask', via: 'approval_request', origin: 'chat', asked_by: ASKER, approver: ASKER, chat_id: CHAT, grant_id: null, send_at_ms: null })
    const lines = await linesSince(db, mark)
    expect(lines.map(l => [l.action, l.target_id])).toEqual([['action.requested', id]])
    for (const l of lines) {
      expect(l.args_json).not.toContain('zebra')
      expect(l.args_json).not.toContain('1042')
    }
    expect(admitted).toEqual([{ operation: 'shopify_order_tag_add', args: tagArgs(1042, 'zebra-sale') }])
  })

  it('never returns run, approves, reserves a use or schedules a send, even with a covering grant', async () => {
    await grant()
    for (const jobId of [null, 'j_m2e']) {
      admitWith = () => ({ toolUseId: fresh('tu'), jobId })
      const r = await request(jobId ? 2 : 1)
      expect(r.isError, text(r)).toBeUndefined()
      expect(data(r)).toMatchObject({ status: 'waiting', created: true })
      expect(await rowOf(db, data(r).approval_id as string)).toMatchObject({ state: 'waiting', verdict: 'ask', grant_id: null, approved_by: null, origin: jobId ? 'job' : 'chat', job_id: jobId })
    }
    expect(await count('permission_uses')).toBe(0)
    expect(await db.prepare("SELECT COUNT(*) AS n FROM outbox_actions WHERE state <> 'waiting' OR verdict = 'run'").first<number>('n')).toBe(0)
  })

  it('is refused, writing nothing, while no operation is enabled', async () => {
    await resetOutbox(db)
    await world(db)
    await db.prepare('DELETE FROM permission_ceiling').run()
    const mark = await lastLineId(db)
    const r = await request()
    expect(r).toMatchObject({ isError: true, structuredContent: { error: 'over_ceiling' } })
    expect(text(r)).toBe('This kind of action is turned off for this brand, so nothing was asked or sent.')
    expect(await count('outbox_actions')).toBe(0)
    expect(await linesSince(db, mark)).toEqual([])
  })

  it('refuses without admission, an unknown operation, bad arguments, a routine run and a removed person, writing nothing', async () => {
    const mark = await lastLineId(db)
    admitWith = () => null
    expect(data(await request())).toEqual({ error: 'not_admitted' })
    admitWith = () => ({ toolUseId: fresh('tu'), jobId: null })
    expect(data(await call('approval_request', { operation: 'shopify_order_delete', args: {} }, scope()))).toEqual({ error: 'unknown_operation' })
    expect(data(await call('approval_request', { operation: 'shopify.order.tag_add', args: tagArgs(1) }, scope()))).toEqual({ error: 'unknown_operation' })
    expect(data(await call('approval_request', { operation: 'shopify_order_tag_add', args: { orderIds: ['x'], tags: [] } }, scope()))).toEqual({ error: 'invalid_args' })
    expect(data(await request(1, scope('m_system', { chatId: 'c_m2e_routine' })))).toEqual({ error: 'no_one_to_ask' })
    await person(db, OTHER, 'member', 'removed')
    expect(data(await request(1, scope(OTHER)))).toEqual({ error: 'no_one_to_ask' })
    expect(await count('outbox_actions')).toBe(0)
    expect(await linesSince(db, mark)).toEqual([])
  })

  it('a Slack post while the brand\'s Slack is switched off for the message is refused in plain words, writing nothing; a Shopify write still asks', async () => {
    const off = scope(ASKER, { connectionsOff: ['mcp:teamslack'] })
    const r = await call('approval_request', { operation: 'slack_channel_post', args: { channel: 'C0TEST0001', title: 'T', text: 'x' } }, off)
    expect(r).toMatchObject({ isError: true, structuredContent: { error: 'connection_off' } })
    expect(text(r)).toBe('Slack is switched off for this message in the task’s tools, so nothing was asked or posted to Slack.')
    expect(await count('outbox_actions')).toBe(0)
    expect((await request(1, scope(ASKER, { connectionsOff: ['mcp:teamslack'] }))).isError).toBeUndefined()
  })

  it("returns the waiting card for a retry, a replay as it is, and refuses other arguments under the same call", async () => {
    const id = await made(1)
    const retry = await request(1)
    expect(text(retry)).toBe(`The same action is already waiting in Approvals, so no second card was made (approval_id: ${id}). Check it with approval_get.`)
    expect(data(retry)).toMatchObject({ approval_id: id, created: false })
    admitWith = () => ({ toolUseId: 'tu_m2e_same', jobId: null })
    const first = await made(2)
    const replay = await request(2)
    expect(text(replay)).toBe(`This call already made approval ${first}. It's waiting for the person's answer in Approvals.`)
    expect(data(await request(3))).toEqual({ error: 'invocation_conflict' })
    expect(await count('outbox_actions')).toBe(2)
  })

  it('the served map without the egress\'s wiring (`ToolDeps.approvals`): refused with a fixed text, nothing made, even with the ceiling seeded (failure 3)', async () => {
    const mark = await lastLineId(db)
    const r = await call('approval_request', { operation: 'shopify_order_tag_add', args: tagArgs(1) }, scope(), Object.fromEntries(TOOL_HANDLERS))
    expect(r).toMatchObject({ isError: true, structuredContent: { error: 'not_switched_on' } })
    expect(text(r)).toBe("Asking for approval from chat isn't switched on yet, so nothing was asked or sent. Tell the person you can't put this in Approvals yet.")
    expect(await count('outbox_actions')).toBe(0)
    expect(await linesSince(db, mark)).toEqual([])
  })
})

describe('M2-D: the egress\'s wiring (N14, N15)', () => {
  it('a routine\'s run asks the routine\'s creator: an exact card for them, in the routine\'s chat; no creator refuses', async () => {
    const asked: string[] = []
    const routine = approvalHandlers(() => ({ ...wiring, routineAsker: async () => ({ memberId: ASKER, role: 'member' }), noted: async (_s, id) => { asked.push(id) } }))
    const r = await call('approval_request', { operation: 'shopify_order_tag_add', args: tagArgs(1) }, scope('m_system', { chatId: 'c_m2e_routine' }), routine)
    expect(r.isError, text(r)).toBeUndefined()
    const id = data(r).approval_id as string
    expect(await rowOf(db, id)).toMatchObject({ origin: 'routine', asked_by: ASKER, approver: ASKER, chat_id: 'c_m2e_routine', verdict: 'ask', state: 'waiting' })
    expect(asked).toEqual([id])
    const system = approvalHandlers(() => ({ ...wiring, routineAsker: async () => null }))
    expect(data(await call('approval_request', { operation: 'shopify_order_tag_add', args: tagArgs(2) }, scope('m_system', { chatId: 'c_m2e_routine' }), system))).toEqual({ error: 'no_one_to_ask' })
  })

  it("a routine's run reads the approvals its routine asked for, in any run, and takes back only its own; never a chat's, another routine's or a tool's own answer", async () => {
    const [RT, OTHER_RT] = ['rt_approvalsAAAAAAAAAAAA', 'rt_approvalsBBBBBBBBBBBB']
    for (const id of [RT, OTHER_RT]) await routineRow(db, { id, creatorId: ASKER })
    for (const [routineId, chatId] of [[RT, 'rc_m2e_mon'], [RT, 'rc_m2e_tue'], [OTHER_RT, 'rc_m2e_other']] as const) await routineRun(db, { routineId, chatId, creatorId: ASKER })
    const handlers = approvalHandlers(() => ({ ...wiring, routineAsker: async () => ({ memberId: ASKER, role: 'member' }), sentResult: () => ({ content: ['the tool’s own words'] }) }))
    const run = (chatId: string) => scope('m_system', { chatId })
    const ask = async (order: number, chatId: string) => {
      const r = await call('approval_request', { operation: 'shopify_order_tag_add', args: tagArgs(order) }, run(chatId), handlers)
      expect(r.isError, text(r)).toBeUndefined()
      return data(r).approval_id as string
    }
    const [monday, tuesday, other, chat] = [await ask(1, 'rc_m2e_mon'), await ask(2, 'rc_m2e_tue'), await ask(3, 'rc_m2e_other'), await made(4)]
    const listed = async (args = {}) => (data(await call('approval_list', args, run('rc_m2e_tue'), handlers)).approvals as { approval_id: string; this_chat: boolean }[]).map(a => [a.approval_id, a.this_chat])
    expect((await listed()).sort()).toEqual([[monday, false], [tuesday, true]].sort())
    expect(await listed({ status: 'sent' })).toEqual([])
    expect(data(await call('approval_get', { approval_id: monday }, run('rc_m2e_tue'), handlers))).toMatchObject({ approval_id: monday, status: 'waiting' })
    for (const id of [other, chat]) {
      expect(data(await call('approval_get', { approval_id: id }, run('rc_m2e_tue'), handlers))).toEqual({ error: 'not_found' })
      expect(data(await call('approval_withdraw', { approval_id: id }, run('rc_m2e_tue'), handlers))).toEqual({ error: 'not_found' })
    }
    expect(data(await call('approval_withdraw', { approval_id: monday }, run('rc_m2e_tue'), handlers))).toEqual({ error: 'forbidden' })
    expect(data(await call('approval_withdraw', { approval_id: tuesday }, run('rc_m2e_tue'), handlers))).toMatchObject({ status: 'withdrawn' })
    expect((await rowOf(db, tuesday))?.state).toBe('withdrawn')
    // The report is read by others too, so what a connected tool answered its creator stays out of it.
    await db.prepare("UPDATE outbox_actions SET state = 'sent' WHERE id = ?").bind(monday).run()
    const sent = await call('approval_get', { approval_id: monday }, run('rc_m2e_tue'), handlers)
    expect(text(sent)).toBe(`Approval ${monday} is sent.`)
    expect(JSON.stringify(data(sent))).not.toContain('own words')
  })

  it('the served map takes the wiring from the tool deps, and tells the turn about the card it made or found', async () => {
    const asked: string[] = []
    const r = await call('approval_request', { operation: 'shopify_order_tag_add', args: tagArgs(3) }, scope(), Object.fromEntries(TOOL_HANDLERS), {
      approvals: { ...wiring, noted: async (_s, id) => { asked.push(id) } },
    })
    expect(r.isError, text(r)).toBeUndefined()
    expect(asked).toEqual([data(r).approval_id])
  })
})

describe('approval_get and approval_list (failure 4)', () => {
  it('a declined approval with a change asked for says so, the approver\'s words in the data only', async () => {
    const id = await made(1)
    await outbox(db, () => T0).answer({ memberId: ASKER, role: 'member' }, id, { choice: 'deny', ifRev: 1, changeNote: 'Use wholesale' })
    const r = await call('approval_get', { approval_id: id }, scope())
    expect(text(r)).toBe(`Approval ${id} didn't go out: the approver asked for a change, in change_note. Draft it again with that change if you haven't yet; if it needs an OK, it gets a new card.`)
    expect(data(r)).toMatchObject({ approval_id: id, status: 'denied', change_note: 'Use wholesale' })
  })

  it("one an Admin declined on a member's card says an admin did, wherever it's read back; the person's own No stays theirs", async () => {
    const own = await made(1)
    const admins = await made(2)
    await db.prepare("UPDATE outbox_actions SET approver_kind = 'admins', approver = 'role:admin' WHERE id = ?").bind(admins).run()
    await outbox(db, () => T0).answer({ memberId: ASKER, role: 'member' }, own, { choice: 'deny', ifRev: 1 })
    await outbox(db, () => T0).answer({ memberId: ADMIN, role: 'admin' }, admins, { choice: 'deny', ifRev: 1 })
    expect(text(await call('approval_get', { approval_id: own }, scope()))).toBe(`Approval ${own} is declined by the person.`)
    expect(text(await call('approval_get', { approval_id: admins }, scope()))).toBe(`Approval ${admins} is declined by an admin.`)
    expect(text(await call('approval_withdraw', { approval_id: admins }, scope()))).toBe(`Approval ${admins} is declined by an admin, so there's nothing to take back.`)
  })

  it('one that did only part says which part, waiting to be seen and after', async () => {
    const id = await made(1)
    for (const state of ['needs_check', 'sent']) {
      await db.prepare('UPDATE outbox_actions SET state = ?, result_json = ? WHERE id = ?')
        .bind(state, JSON.stringify({ part: { did: 'released', holds: ['501'] }, ref: 'the hold came off only part of the order' }), id).run()
      const r = await call('approval_get', { approval_id: id }, scope())
      expect(text(r)).toContain(`Approval ${id} was only partly done. Inhouse’s hold came off only part of this order. The rest may still be on hold.`)
      expect(data(r)).toMatchObject({ status: state, partly_done: 'Inhouse’s hold came off only part of this order. The rest may still be on hold.' })
    }
  })

  it('one that failed says why, from its code or from what an Admin can fix', async () => {
    const id = await made(1)
    for (const [json, why] of [
      [null, 'Why: the tool refused the sign-in.'],
      [JSON.stringify({ missingScope: 'write_products' }), 'Shopify hasn’t given Inhouse the write_products permission.'],
    ] as const) {
      await db.prepare("UPDATE outbox_actions SET state = 'failed', error_code = 'credentials_rejected', result_json = ? WHERE id = ?").bind(json, id).run()
      const got = await call('approval_get', { approval_id: id }, scope())
      expect(text(got)).toContain(`Approval ${id} is finished, and it didn't go out. ${why}`)
      expect(data(got).why).toContain(why)
      expect((data(await call('approval_list', {}, scope())).approvals as { why: string }[])[0]!.why).toContain(why)
    }
  })

  it("a purchase order that wasn't made says so in the order's own words, never a tool's: no tool was called", async () => {
    const id = await made(1)
    const args = { supplier: 'Kestrel Supply', currency: 'USD', expectedOn: '2027-01-10', lines: [{ variantId: 'gid://shopify/ProductVariant/1', sku: 'RIDGE-30', title: 'Ridge 30L Pack', quantity: 12, unitCost: 3850 }] }
    await db.prepare("UPDATE outbox_actions SET operation = 'purchase_order.create', args_json = ? WHERE id = ?").bind(JSON.stringify(args), id).run()
    for (const [code, why] of [
      [DAY_PASSED, "The order wasn't made, and nothing was saved: the day it should arrive had passed. Ask the person for a new day."],
      ['upstream_unavailable', "The order wasn't made, and nothing was saved."],
    ] as const) {
      await db.prepare("UPDATE outbox_actions SET state = 'failed', error_code = ? WHERE id = ?").bind(code, id).run()
      const got = await call('approval_get', { approval_id: id }, scope())
      expect(text(got)).toBe(`Approval ${id} is finished, and it didn't go out. ${why}`)
      expect(data(got).why).toBe(why)
      expect((data(await call('approval_list', {}, scope())).approvals as { why: string }[])[0]!.why).toBe(why)
    }
  })

  it("read the person's own actions only: another member's isn't found, and an admin gets no wider view in a chat", async () => {
    const mine = await made(1)
    const theirs = await made(2, scope(OTHER))
    const get = await call('approval_get', { approval_id: mine }, scope())
    expect(text(get)).toBe(`Approval ${mine} is waiting for the person's answer in Approvals.`)
    expect(data(get)).toMatchObject({ approval_id: mine, status: 'waiting', title: 'Add a tag to order 1', this_chat: true })
    expect(Object.keys(data(get))).not.toContain('result')

    const other = await call('approval_get', { approval_id: theirs }, scope())
    expect(other).toMatchObject({ isError: true, structuredContent: { error: 'not_found' } })
    expect(text(other)).toBe("There's no approval with that approval_id for this person. Use approval_list to see theirs.")
    expect(data(await call('approval_get', { approval_id: 'ac_AAAAAAAAAAAAAAAAAAAAAA' }, scope()))).toEqual({ error: 'not_found' })

    const list = await call('approval_list', {}, scope())
    expect((data(list).approvals as { approval_id: string }[]).map(a => a.approval_id)).toEqual([mine])
    expect(text(list)).toBe('1 approval, newest first.')

    // The admin: neither card is theirs, so the chat's agent sees none of them.
    expect(data(await call('approval_get', { approval_id: mine }, scope(ADMIN)))).toEqual({ error: 'not_found' })
    const admin = await call('approval_list', {}, scope(ADMIN))
    expect(data(admin)).toEqual({ approvals: [] })
    expect(text(admin)).toBe('No approvals match.')
  })

  it('filters by status and shows a card from another chat as not this chat', async () => {
    const here = await made(1)
    const there = await made(2, scope(ASKER, { chatId: OTHER_CHAT }))
    expect(await call('approval_withdraw', { approval_id: here }, scope())).toMatchObject({ structuredContent: { status: 'withdrawn' } })
    const waiting = data(await call('approval_list', { status: 'waiting' }, scope())).approvals as { approval_id: string; this_chat: boolean }[]
    expect(waiting).toEqual([expect.objectContaining({ approval_id: there, this_chat: false })])
    const gone = data(await call('approval_list', { status: 'withdrawn' }, scope())).approvals as { approval_id: string }[]
    expect(gone.map(a => a.approval_id)).toEqual([here])
  })

  it('says a waiting card past its 7 days is expired', async () => {
    const id = await made(1)
    const later = await call('approval_get', { approval_id: id }, scope(ASKER, { nowMs: T0 + 8 * 24 * 3600_000 }))
    expect(data(later)).toMatchObject({ status: 'expired' })
  })

  it('lists an unswept card past its 7 days under expired, not under waiting, and a fresh one only under waiting', async () => {
    const old = await made(1)
    const fresh = await made(2, scope(ASKER, { nowMs: T0 + 6 * 24 * 3600_000 }))
    const swept = await made(3)
    await db.prepare("UPDATE outbox_actions SET state = 'expired', rev = rev + 1 WHERE id = ?").bind(swept).run()
    const later = scope(ASKER, { nowMs: T0 + 8 * 24 * 3600_000 })
    const ids = async (status: string) => (data(await call('approval_list', { status }, later)).approvals as { approval_id: string; status: string }[])
    expect(await ids('waiting')).toEqual([expect.objectContaining({ approval_id: fresh, status: 'waiting' })])
    const expired = await ids('expired')
    expect(expired.map(a => a.approval_id).sort()).toEqual([old, swept].sort())
    expect(expired.every(a => a.status === 'expired')).toBe(true)
  })
})

describe('approval_withdraw (failure 5)', () => {
  it("moves this chat's own waiting action to withdrawn, audited with ids only", async () => {
    const id = await made(1)
    const mark = await lastLineId(db)
    const r = await call('approval_withdraw', { approval_id: id }, scope())
    expect(text(r)).toBe(`Approval ${id} is withdrawn. Nothing from it will go out.`)
    // The agent's own withdraw told it in this answer, so no resume turn is owed about it (`report` `none`).
    expect(await rowOf(db, id)).toMatchObject({ state: 'withdrawn', rev: 2, report: 'none' })
    const lines = await linesSince(db, mark)
    expect(lines.map(l => [l.action, l.actor_id, l.target_id])).toEqual([['action.withdrawn', ASKER, id]])
    expect(JSON.parse(lines[0].args_json)).toEqual({ actionId: id, by: 'agent' })
    const again = await call('approval_withdraw', { approval_id: id }, scope())
    expect(again).toMatchObject({ isError: true, structuredContent: { error: 'conflict' } })
    expect(text(again)).toBe(`Approval ${id} is withdrawn, so there's nothing to take back.`)
  })

  it("can't take back another member's action, another chat's, or one the person already answered", async () => {
    const theirs = await made(1, scope(OTHER))
    const elsewhere = await made(2, scope(ASKER, { chatId: OTHER_CHAT }))
    const answered = await made(3)
    await db.prepare("UPDATE outbox_actions SET state = 'approved', rev = rev + 1 WHERE id = ?").bind(answered).run()
    const mark = await lastLineId(db)

    expect(data(await call('approval_withdraw', { approval_id: theirs }, scope()))).toEqual({ error: 'not_found' })
    // Even with the other member's own chat id in the scope, the action isn't this person's.
    expect(data(await call('approval_withdraw', { approval_id: theirs }, scope(ASKER, { chatId: `c_m2e_${OTHER}` })))).toEqual({ error: 'not_found' })
    const other = await call('approval_withdraw', { approval_id: elsewhere }, scope())
    expect(other).toMatchObject({ structuredContent: { error: 'forbidden' } })
    expect(text(other)).toBe('That approval was asked for in another chat, so it can only be taken back there. The person can still say No to it in Approvals.')
    const late = await call('approval_withdraw', { approval_id: answered }, scope())
    expect(text(late)).toBe(`Approval ${answered} is approved and going out now, so there's nothing to take back.`)

    expect((await rowOf(db, theirs))?.state).toBe('waiting')
    expect((await rowOf(db, elsewhere))?.state).toBe('waiting')
    expect((await rowOf(db, answered))?.state).toBe('approved')
    expect(await linesSince(db, mark)).toEqual([])
  })
})

describe('the registry (failure 7)', () => {
  it('describes the four approval tools in plain, honest words', () => {
    const approvals = INHOUSE_TOOLS.filter(t => t.category === 'approvals').map(t => ({ name: t.name, alwaysLoad: t.alwaysLoad, annotations: t.annotations, description: t.description }))
    expect(approvals).toEqual([
      { name: 'approval_request', alwaysLoad: false, annotations: {}, description: "Put an action in Approvals for the person to answer, without doing it: `operation` is the write tool's name and `args` its arguments. It only makes the card: it doesn't wait for the answer and doesn't send anything, and nothing goes out unless the person approves it. An action that's turned off for this brand is refused. Returns `approval_id`; check it later with `approval_get`." },
      { name: 'approval_get', alwaysLoad: false, annotations: { readOnlyHint: true }, description: "Check one of this person's approvals by `approval_id`: waiting, approved, sent, didn't go out, declined, withdrawn or expired." },
      { name: 'approval_list', alwaysLoad: false, annotations: { readOnlyHint: true }, description: "List this person's approvals, newest first, optionally by `status`, so you don't ask for the same thing twice." },
      { name: 'approval_withdraw', alwaysLoad: false, annotations: { destructiveHint: true }, description: "Take back an approval this chat asked for that's still waiting and no longer needed (for example, the stock arrived), by `approval_id`. It can't take back one the person already answered." },
    ])
  })
  it("approval_request takes only `operation` and `args`: no free-text note the card wouldn't show", () => {
    const input = wired.approval_request!.input
    expect(Object.keys((z.toJSONSchema(input, { io: 'input' }) as { properties: object }).properties).sort()).toEqual(['args', 'operation'])
    expect(input.safeParse({ operation: 'shopify_order_tag_add', args: tagArgs(1) }).success).toBe(true)
    expect(input.safeParse({ operation: 'shopify_order_tag_add', args: tagArgs(1), note: 'Dear Anna, sorry for the delay.' }).success).toBe(false)
  })
})

describe('Stage 1 M3-B: batches (N22)', () => {
  it('approval_request\'s 6th waiting card joins one card, answered from its own item; the agent can\'t withdraw a shared card', async () => {
    for (let k = 1; k <= 5; k++) await made(k)
    const r = await request(6)
    expect(r.isError, text(r)).toBeUndefined()
    const id = data(r).approval_id as string
    expect(text(r)).toContain(`(approval_id: ${id}, item 1)`)
    expect(data(r)).toMatchObject({ status: 'waiting', item: 1, items: 1, created: true })
    expect(await rowOf(db, id)).toMatchObject({ kind: 'batch', state: 'waiting', via: 'approval_request', tool_use_id: null })
    expect(data(await call('approval_withdraw', { approval_id: id }, scope()))).toEqual({ error: 'conflict' })
    expect(await rowOf(db, id)).toMatchObject({ state: 'waiting' })
  })

  it('a call\'s own batch (over the bulk threshold) is that call\'s: the agent may withdraw it, its items with it', async () => {
    {
      await ceiling(db, 'shopify.order.tag_add', { enabled: true, perDayMax: 50, loweredRev: 1, unitsMax: 100 })
      const r = await call('approval_request', { operation: 'shopify_order_tag_add', args: wideArgs([1, 2, 3, 4, 5, 6, 7]) }, scope())
      expect(r.isError, text(r)).toBeUndefined()
      const id = data(r).approval_id as string
      expect(await rowOf(db, id)).toMatchObject({ kind: 'batch', state: 'waiting', guardrail: 'bulk', items_n: 7 })
      expect(data(await call('approval_withdraw', { approval_id: id }, scope()))).toMatchObject({ status: 'withdrawn' })
      expect((await itemsOf(db, id)).every(i => i.state === 'withdrawn')).toBe(true)
    }
  })

  it('a batch some of whose changes the store refused says how many went out and how many failed, in a later lookup and in the list', async () => {
    await ceiling(db, 'shopify.order.tag_add', { enabled: true, perDayMax: 50, loweredRev: 1, unitsMax: 100 })
    const sentWith = async (refused: number[], orders: number[]) => {
      const id = data(await call('approval_request', { operation: 'shopify_order_tag_add', args: wideArgs(orders) }, scope())).approval_id as string
      const ok = await outbox(db, () => T0).answer({ memberId: ASKER, role: 'member' }, id, { choice: 'approve', ifRev: 1, upTo: 7, totals: { records: 7, units: 7 } })
      expect(ok).toHaveProperty('action')
      await pass(db, id, { nowMs: T0 + 20_000, hub: itemHub(db, r => (refused.includes(r.item!.n) ? 'no' : 'ok')).gateway })
      return id
    }
    const id = await sentWith([2, 5], [1, 2, 3, 4, 5, 6, 7])
    const got = await call('approval_get', { approval_id: id }, scope())
    expect(text(got)).toBe(`Approval ${id}: 5 of 7 went out. Never tell the person that all of it was done. Orders 2, 5 didn’t go out. Those are order ids: name each order to the person as the store does.`)
    expect(data(got)).toMatchObject({ status: 'sent', items: 7, outcome: 'Sent. 5 of 7 went out', failed: 2 })
    expect(data(await call('approval_list', {}, scope())).approvals).toEqual([expect.objectContaining({ approval_id: id, outcome: 'Sent. 5 of 7 went out', failed: 2 })])

    const whole = await sentWith([], [11, 12, 13, 14, 15, 16, 17])
    const all = await call('approval_get', { approval_id: whole }, scope())
    expect(text(all)).toBe(`Approval ${whole} is sent.`)
    expect(data(all)).toMatchObject({ outcome: 'Sent. 7 of 7 went out' })
    expect(data(all)).not.toHaveProperty('failed')
  })
})

describe('approval_request for an admins card (Stage 1 M3-X, N25)', () => {
  it('a member\'s request only an admin may approve is a card for any admin, and says so', async () => {
    const table = OPERATIONS as unknown as Record<string, OperationEntry>
    const real = table['shopify.order.tag_add']!
    table['shopify.order.tag_add'] = { ...real, memberMay: false, coalesces: false, effects: { ...real.effects, customer: true } } as OperationEntry
    try {
      const r = await request(7)
      const id = data(r).approval_id as string
      expect(text(r)).toBe(`Waiting for an admin's OK. It's in Approvals (approval_id: ${id}). Nothing goes out unless an admin approves it. This doesn't wait for the answer: check it later with approval_get.`)
      expect(await rowOf(db, id)).toMatchObject({ state: 'waiting', verdict: 'exact', approver_kind: 'admins', approver: 'role:admin', asked_by: ASKER, via: 'approval_request' })
    } finally {
      table['shopify.order.tag_add'] = real
    }
  })
})

describe('a whole fix on one card (failure 8)', () => {
  const AN_ADMIN = { memberId: ADMIN, role: 'admin' as const }
  const mine = () => scope(ADMIN, { chatId: FIX })
  const approved = async () => {
    await fixWorld(db)
    const card = await cardWith(db, () => T0, [tag([1]), note('Order 1 is on its way'), tag([2])], { asker: AN_ADMIN })
    expect(await port(db, () => T0).answer(AN_ADMIN, card.id, { choice: 'approve', ifRev: card.rev, steps: 3 })).toHaveProperty('action')
    return card
  }

  it('listed once and read whole by any step; each step says how it ended, and a connected one gives its answer as data', async () => {
    const card = await approved()
    await drain(db, card.id, stepHub(db, (_r, step) => (step === 2 ? 'toolError' : 'ok')).gateway, () => T0)
    const list = data(await call('approval_list', {}, mine())) as { items?: unknown[] }
    expect(JSON.stringify(list).split('"approval_id"')).toHaveLength(2)
    // As the egress wires it (egress/actions.ts `approvalsWiring`).
    const handlers = approvalHandlers(() => ({ ...wiring, sentResult }))
    for (const r of await rowsOf(db, card.id)) {
      const got = await call('approval_get', { approval_id: r.id }, mine(), handlers)
      expect(data(got)).toMatchObject({
        approval_id: card.id, status: 'failed', steps: [{ step: 1, status: 'done' }, { step: 2, status: 'failed' }, { step: 3, status: 'not_run' }],
        answers: [{ step: 2 }],
      })
      expect(text(got)).toContain("Don't tell the person the whole fix is done.")
      expect(text(got)).not.toContain('No such note.')
      expect(JSON.stringify(data(got))).toContain('No such note.')
    }
    expect(await call('approval_get', { approval_id: card.id }, scope(OTHER))).toMatchObject({ isError: true })
  })

  it('withdrawn whole, by its card only', async () => {
    await fixWorld(db)
    const card = await cardWith(db, () => T0, [tag([1]), tag([2])])
    const s = scope(ASKER, { chatId: FIX })
    expect(await call('approval_withdraw', { approval_id: card.id }, s)).not.toHaveProperty('isError', true)
    expect(await statesOf(db, card.id)).toEqual(['withdrawn', 'withdrawn'])
  })
})
