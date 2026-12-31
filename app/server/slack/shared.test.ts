// Nothing of a person's own reaches a Slack channel. Their task there is read by everyone in it, so its run must have none of:
//  1. their own connections (read or written);
//  2. what Inhouse remembers about them, to read, save, change or forget;
//  3. their other tasks: history, approvals (mcp/tools/approvals/tools.test.ts);
//  4. their "Only you" skills, nor may one be saved from it;
//  5. a routine that runs as them, or a change that goes out on what they always allow.
// A DM is theirs alone and has all of it. Instructions and files of one person's own don't exist: the prompt carries nothing
// saved about anyone, the Library is the team's, and a task has only its own files.
import { env } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import { saveSkill } from '../brand-skills/store.ts'
import { handleMcp } from '../mcp/server/index.ts'
import type { McpScope } from '../mcp/server/index.ts'
import { INHOUSE_TOOL_NAMES, WHERE_OTHERS_READ } from '../mcp/server/tool.ts'
import { memoryStore } from '../mcp/tools/memory/store.ts'
import { ASKER, SHOP_GEN, outbox, requestCtx, tagArgs, tagKey, world } from '../outbox/test-support.ts'
import { ANY_SCOPE, POLICY_REV } from '../permissions/policy.ts'
import { insertGrant } from '../permissions/test-support.ts'
import { actingMemberFor } from '../routines/acting.ts'
import { othersRead, taskSkillFiles } from './shared.ts'
import { resetSlack } from './test-support.ts'

const db = env.DB
const ANA = 'm_shared_ana'
const CHANNEL = 'slack_shared_channel', DM = 'slack_shared_dm'
const at = { actorId: ANA, requestId: 'req_shared', nowMs: 1 }
beforeEach(async () => {
  await resetSlack()
  await db.batch([
    db.prepare("INSERT OR IGNORE INTO members (id, kind, role, status, name, created_at_ms) VALUES (?, 'person', 'admin', 'active', 'Ana', 1)").bind(ANA),
    db.prepare('DELETE FROM memories'), db.prepare('DELETE FROM brand_skills'),
    ...[CHANNEL, DM].map(id => db.prepare("INSERT OR IGNORE INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, ?, 'x', 1, 1)").bind(id, ANA)),
    ...([[CHANNEL, 'C0SHARED01', 1], [DM, 'D0SHARED01', 0]] as const).map(r => db.prepare("INSERT INTO slack_threads (chat_id, channel_id, thread_ts, asked_ts, shared, started_at_ms) VALUES (?, ?, '1.1', '1.1', ?, 1)").bind(...r)),
  ])
})

/** One call as the egress makes it for a run in this chat. */
async function call(chatId: string, name: string, args: object): Promise<{ text: string; error?: string }> {
  const scope: McpScope = { memberId: ANA, chatId, runId: 'r_shared', turnId: 't_shared', personAsking: true, ...(await othersRead(db, chatId) ? { othersRead: true as const } : {}) }
  const res = await handleMcp(new Request('https://egress.internal/mcp', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) }), scope, { db })
  const { result } = await res.json<{ result: { content: { text: string }[]; structuredContent: { error?: string } } }>()
  return { text: result.content.map(c => c.text).join('\n'), error: result.structuredContent.error }
}

it('acts as no one in a channel, so no personal connection is listed or used, and as its owner in a DM', async () => {
  expect(await actingMemberFor(db, { ownerId: ANA, chatId: CHANNEL })).toBeNull()
  expect(await actingMemberFor(db, { ownerId: ANA, chatId: DM })).toBe(ANA)
})

it('remembers the team only', async () => {
  const memory = memoryStore({ db })
  const save = async (scope: 'person' | 'brand', text: string) => {
    const r = await memory.save({ memberId: ANA, scope, text, chatId: null, nowMs: 1, requestId: 'req_shared' })
    if (!('saved' in r)) throw new Error(JSON.stringify(r))
    return r.saved.id
  }
  const mine = await save('person', 'Ana is planning to leave in March')
  const team = await save('brand', 'Returns in March are free')
  await db.prepare("UPDATE memories SET status = 'active'").run()
  for (const [name, args] of [['memory_search', { query: 'March' }], ['memory_list', {}], ['memory_list', { scope: 'person' }]] as const) {
    expect((await call(CHANNEL, name, args)).text).not.toContain('Ana is planning')
  }
  expect((await call(CHANNEL, 'memory_search', { query: 'March' })).text).toContain('Returns in March')
  expect((await call(DM, 'memory_search', { query: 'March' })).text).toContain('Ana is planning')

  expect((await call(CHANNEL, 'memory_save', { scope: 'person', text: 'Ana likes short answers' })).error).toBe('others_read_this_chat')
  expect((await call(CHANNEL, 'memory_update', { memory_id: mine, text: 'x' })).error).toBe('not_found')
  expect((await call(CHANNEL, 'memory_forget', { memory_id: mine })).error).toBe('not_found')
  expect((await call(CHANNEL, 'memory_update', { memory_id: team, text: 'Returns in April are free' })).error).toBeUndefined()
  expect(await db.prepare("SELECT text, status FROM memories WHERE owner_id IS NOT NULL").all().then(r => r.results)).toEqual([{ text: 'Ana is planning to leave in March', status: 'active' }])
})

it('reads none of their other tasks, saves no skill of theirs, and starts no routine, which would run as them', async () => {
  const refused = INHOUSE_TOOL_NAMES.filter(t => WHERE_OTHERS_READ[t] === 'refused')
  expect(refused).toEqual(['routine_create', 'routine_update', 'routine_delete', 'routine_run_now', 'history_search', 'history_read', 'skill_save'])
  for (const t of refused) expect((await call(CHANNEL, t, {})).error).toBe('others_read_this_chat')
  expect((await call(DM, 'history_search', { query: 'returns' })).error).toBeUndefined()
})

it("brings the team's skills, never one that is theirs alone", async () => {
  for (const name of ['mine-only', 'team-wide']) await saveSkill(db, { name, description: 'Use it for reports.', body: 'Do it.' }, at)
  await db.prepare("UPDATE brand_skills SET visibility = 'team' WHERE name = 'team-wide'").run()
  expect((await taskSkillFiles(db, ANA, CHANNEL)).map(s => s.name)).toEqual(['team-wide'])
  expect((await taskSkillFiles(db, ANA, DM)).map(s => s.name)).toEqual(['mine-only', 'team-wide'])
})

it('asks before a change its owner always allows', async () => {
  const nowMs = 1_800_000_000_000
  await world(db)
  await insertGrant(db, {
    id: `pg_${'A'.repeat(22)}`, holder: `member:${ASKER}`, accountId: 'shopify:store', accountGen: SHOP_GEN, operation: 'shopify.order.tag_add', scopeKey: await tagKey(),
    perDay: 5, unitsMax: 1, policyRev: POLICY_REV, grantedRole: 'member', ceilingRev: 1, revokedAtMs: null,
  })
  const { chatId } = requestCtx({ nowMs })
  await db.prepare("INSERT OR IGNORE INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, ?, 'x', 1, 1)").bind(chatId, ASKER).run()
  const thread = (shared: number) => db.prepare("INSERT OR REPLACE INTO slack_threads (chat_id, channel_id, thread_ts, asked_ts, shared, started_at_ms) VALUES (?, 'C0OUTBOX01', '1.1', '1.1', ?, 1)").bind(chatId, shared).run()
  const change = (order: number) => outbox(db, () => nowMs).request(requestCtx({ nowMs }), { operation: 'shopify.order.tag_add', args: tagArgs(order) }, { mode: 'tool' })
  await thread(1)
  expect(await change(1)).toMatchObject({ outcome: 'waiting', action: { verdict: 'ask', grant_id: null } })
  await thread(0)
  expect((await change(2)).outcome).toBe('approved')
})

it("runs a change an Admin always allows for the whole workspace, as a tool server's is", async () => {
  const nowMs = 1_800_000_000_000
  await world(db)
  const { chatId } = requestCtx({ nowMs })
  await db.prepare("INSERT OR IGNORE INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, ?, 'x', 1, 1)").bind(chatId, ASKER).run()
  await db.prepare("INSERT OR REPLACE INTO slack_threads (chat_id, channel_id, thread_ts, asked_ts, shared, started_at_ms) VALUES (?, 'C0OUTBOX01', '1.1', '1.1', 1, 1)").bind(chatId).run()
  await insertGrant(db, {
    id: `pg_${'B'.repeat(22)}`, holder: 'brand', accountId: 'shopify:store', accountGen: SHOP_GEN, operation: 'shopify.order.tag_add', scopeKey: ANY_SCOPE,
    perDay: 5, unitsMax: 1, policyRev: POLICY_REV, grantedRole: 'admin', ceilingRev: 1, revokedAtMs: null,
  })
  const r = await outbox(db, () => nowMs).request(requestCtx({ nowMs }), { operation: 'shopify.order.tag_add', args: tagArgs(1) }, { mode: 'tool' })
  expect(r.outcome).toBe('approved')
})
