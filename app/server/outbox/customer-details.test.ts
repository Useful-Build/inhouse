// A Slack post from a task that read a customer's details: the words are the agent's own and a channel is read by
// people the details were never shown to, so it is never asked or sent. Ways it can fail, written down first:
//  1. the post becomes a card (a person approves words they may not read closely), or goes out with no card under an
//     "Always allow";
//  2. a task that read none can't post any more, or another change from the task that did (to the store itself) is
//     refused too;
//  3. a fix's steps carry a Slack post past it on one card.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { recordCustomerRead } from '../db/customer-reads.ts'
import { runBatch } from '../db/sql.ts'
import { setCeilingStmt } from '../permissions/ceiling.ts'
import { account, channel, insertGrant } from '../permissions/test-support.ts'
import { POLICY_REV } from '../permissions/policy.ts'
import type { Proposed } from '../permissions/types.ts'
import { askSteps, FIX, fixWorld, tag } from './group/test-support.ts'
import { ADMIN, ASKER, fresh, outbox, requestCtx, tagArgs } from './test-support.ts'
import { REFUSAL_TEXT } from './words.ts'

const db = env.DB
const T0 = 1_800_000_000_000
const SLACK_GEN = 2_000
const READ = 'c_cd_ob_read'
const OTHER_CHAT = 'c_cd_ob_other'
const POST: Proposed = { operation: 'slack.channel.post', args: { channel: '#ops', text: 'Ada Example is a repeat buyer' } }
const REFUSED = { outcome: 'refused', reason: 'customer_details', text: REFUSAL_TEXT.customer_details }

const ask = (chatId: string, proposed: Proposed = POST) => outbox(db, () => T0).request(requestCtx({ nowMs: T0, chatId }), proposed, { mode: 'tool' })
const actionsOf = async (chatId: string) => (await db.prepare('SELECT COUNT(*) AS n FROM outbox_actions WHERE chat_id = ?').bind(chatId).first<number>('n'))!
const read = (chatId: string) => recordCustomerRead(db, { atMs: T0, memberId: ASKER, chatId, turnId: 't_cd_ob', tool: 'customer_lookup', customerId: '7001' })

beforeEach(async () => {
  await fixWorld(db)
  await db.batch([db.prepare('DELETE FROM customer_data_reads'), db.prepare('DELETE FROM notify_channels')])
  await runBatch(db, [setCeilingStmt({ operation: 'slack.channel.post', enabled: true, perDayMax: 50, actorId: 'm_system', nowMs: T0 })])
  await account(db, 'mcp:teamslack', SLACK_GEN)
  await channel(db, 'C0CUSTOM02', 'ops', ADMIN)
})

describe('a Slack post from a task that read customer details', () => {
  it('is refused with words the agent can pass on, and nothing is stored (failure 1)', async () => {
    await read(READ)
    expect(await ask(READ)).toEqual(REFUSED)
    expect(REFUSED.text).toBe('This task read a customer’s details, and those stay in the chat that asked, so nothing was asked or sent to Slack. Say so, and offer to post from a new chat without the customer’s details.')
    expect(await actionsOf(READ)).toBe(0)
  })

  it('is refused under an "Always allow" too: no grant sends it with no card (failure 1)', async () => {
    await insertGrant(db, {
      id: `pg_${fresh('g').replace(/[^A-Za-z0-9]/g, '').padEnd(22, 'A').slice(0, 22)}`, holder: `member:${ASKER}`, accountId: 'mcp:teamslack', accountGen: SLACK_GEN,
      operation: 'slack.channel.post', scopeKey: 'channelId=C0CUSTOM02', perDay: 50, policyRev: POLICY_REV, grantedRole: 'member', ceilingRev: 1, revokedAtMs: null,
    })
    expect((await ask(OTHER_CHAT)).outcome).toBe('approved')
    await read(READ)
    expect(await ask(READ)).toEqual(REFUSED)
    expect(await actionsOf(READ)).toBe(0)
  })

  it('a task that read none still posts, and the one that did still changes the store (failure 2)', async () => {
    await read(READ)
    expect((await ask(OTHER_CHAT)).outcome).toBe('waiting')
    expect((await ask(READ, { operation: 'shopify.order.tag_add', args: tagArgs(1) })).outcome).toBe('waiting')
  })

  it("a fix's steps with a Slack post among them are refused whole (failure 3)", async () => {
    const steps = [tag([1]), POST]
    await read(FIX)
    expect(await askSteps(db, () => T0, steps)).toEqual(REFUSED)
    expect(await actionsOf(FIX)).toBe(0)
    await db.prepare('DELETE FROM customer_data_reads').run()
    expect((await askSteps(db, () => T0, steps)).outcome).toBe('waiting')
  })
})
