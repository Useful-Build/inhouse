// Stage 2 S-40 hardening (Phase 9 P2): the mark "members can approve" under random sequences of role changes, mark
// writes, leftover rows (a ceiling row forged off for the connected-tool write and a row of the removed switch
// `t:mcp_writes` saying off; one-door slice 4: nothing reads either), cards, answers, pauses, stale approvals and sends, on the real D1 through the
// real stores (settings route 10's store, the members store's role change, the outbox, the gate, the sweep, the
// dispatcher). The oracle reads the stored rows with literals of its own, never the code under test. Ways it can fail,
// written down first:
//  P1. a card is stranded: a waiting card whose Approve nobody may give (a person card whose approver is neither an
//      active Admin nor covered by the mark, read as the mark's stored text and revision against the card's pin);
//  P2. an Approve by who may give it is refused because of a leftover row (no `ErrorReason` names one any more, so the
//      type holds it; P4 still checks every refusal says why);
//  P3. a member's Approve lands on a card the mark doesn't cover (its tool at the card's pinned revision);
//  P4. an Approve of a waiting card at its current revision is refused without a reason (`not_found` only for a card the
//      person can't see);
//  P5. a card handed to the admins has no `action.handed_over` line, or one made as the admins' has one;
//  P6. a request is refused for anything but too many waiting cards (a leftover row refusing it `over_ceiling`).
// The mark is a set of tools ("Members can use changes"), so the writes draw one tool, both or none. The tools here are
// on Ask each time (every call a card); a tool switched On is the switch's own tests (switch.test.ts, claim-guard D9).
import { fc, test } from '@fast-check/vitest'
import { env } from 'cloudflare:workers'
import { describe, expect } from 'vitest'
import type { ConnectionWriteTools } from '../do/brand-agent/write-tools.ts'
import { openStores } from '../db/stores.ts'
import { ceiling, leftoverSwitchRow, membersApproveSetting, person } from '../permissions/test-support.ts'
import { MEMBERS_APPROVE_KEY } from '../permissions/members-approve.ts'
import { sendAction } from './dispatch.ts'
import { outboxFacts } from './facts.ts'
import { syncGate } from './gate.ts'
import { openOutbox } from './store.ts'
import { sweepOutbox } from './sweep.ts'
import { ADMIN, ASKER, HUB_FACTS, fakeHub, fresh, notices, requestCtx, rowOf, world } from './test-support.ts'
import type { OutboxActionRow } from './types.ts'

declare global {
  var __INHOUSE_HUB_TEST__: boolean
}
globalThis.__INHOUSE_HUB_TEST__ = false

const db = env.DB
const stores = openStores(env)
const T0 = 1_800_000_000_000
/** Never demoted: writes the mark and changes roles, so the other two can each be demoted. */
const ADMIN2 = 'm_map_admin2'
const tool = (accountId: string): ConnectionWriteTools => ({
  accountId, label: accountId, generation: 7, policyRev: 3, paused: false, live: true, trusted: true,
  writeTools: [{ name: 'write', mode: 'ask', hubName: `${accountId.slice(4)}_write`, defHash: 'b'.repeat(64), description: 'Add a line.', inputSchema: { type: 'object' } }],
})
const TOOLS = [tool('mcp:notes'), tool('mcp:desk')]
/** The mark's values: one tool, the set of both (stored as ids joined by a line break), or none. */
const MARK_VALUES = ['mcp:notes', 'mcp:desk', 'mcp:desk\nmcp:notes', null] as const
const PEOPLE = [ASKER, ADMIN] as const

type Cmd =
  | { k: 'mark'; to: (typeof MARK_VALUES)[number] }
  | { k: 'role'; who: (typeof PEOPLE)[number]; to: 'admin' | 'member' }
  | { k: 'leftover'; on: boolean }
  | { k: 'ask'; who: (typeof PEOPLE)[number]; account: 'mcp:notes' | 'mcp:desk' }
  | { k: 'approve'; who: (typeof PEOPLE)[number] | typeof ADMIN2; pick: number }
  | { k: 'pause' }
  | { k: 'age' }
  | { k: 'send'; pick: number }

const cmdArb: fc.Arbitrary<Cmd> = fc.oneof(
  fc.record({ k: fc.constant('mark' as const), to: fc.constantFrom(...MARK_VALUES) }),
  fc.record({ k: fc.constant('role' as const), who: fc.constantFrom(...PEOPLE), to: fc.constantFrom('admin' as const, 'member' as const) }),
  fc.record({ k: fc.constant('leftover' as const), on: fc.boolean() }),
  { weight: 3, arbitrary: fc.record({ k: fc.constant('ask' as const), who: fc.constantFrom(...PEOPLE), account: fc.constantFrom('mcp:notes' as const, 'mcp:desk' as const) }) },
  { weight: 3, arbitrary: fc.record({ k: fc.constant('approve' as const), who: fc.constantFrom(...PEOPLE, ADMIN2), pick: fc.nat(9) }) },
  fc.record({ k: fc.constant('pause' as const) }),
  fc.record({ k: fc.constant('age' as const) }),
  { weight: 2, arbitrary: fc.record({ k: fc.constant('send' as const), pick: fc.nat(9) }) },
)

/** The oracle's own reading of the stored mark (literals: the stored text the settings store writes). */
async function stored() {
  const row = await db.prepare(`SELECT value_json, rev FROM settings WHERE owner = 'brand' AND key = ?`).bind(MEMBERS_APPROVE_KEY).first<{ value_json: string; rev: number }>()
  return { mark: row }
}
/** Leftover rows in place, or gone: a ceiling row forged off for the connected-tool write and the removed switch "off". */
async function leftovers(on: boolean) {
  await db.prepare("DELETE FROM permission_ceiling WHERE operation = 'mcp.tool.call'").run()
  if (on) await ceiling(db, 'mcp.tool.call', { enabled: false, perDayMax: 0, loweredRev: 1, unitsMax: 0 })
  await leftoverSwitchRow(db, on ? 'false' : null)
}
/** Covered: the stored text is a JSON string whose lines include the card's tool, at the card's pinned revision. */
const covers = (mark: { value_json: string; rev: number } | null, card: OutboxActionRow) => {
  if (mark === null || card.mark_rev !== mark.rev) return false
  const v: unknown = JSON.parse(mark.value_json)
  return typeof v === 'string' && v.split('\n').includes(card.account_id)
}
const roleNow = async (id: string) => (await db.prepare('SELECT role FROM members WHERE id = ?').bind(id).first<'admin' | 'member'>('role'))!

describe('the mark, roles and leftover rows in any order (Phase 9 P2)', () => {
  const reached = new Set<string>()
  /** Fixed runs, so each outcome the last test asks for is reached whatever the seed. */
  const EXAMPLES: [Cmd[]][] = [
    [[{ k: 'mark', to: 'mcp:notes' }, { k: 'ask', who: ASKER, account: 'mcp:notes' }, { k: 'approve', who: ASKER, pick: 0 }, { k: 'send', pick: 0 }]],
    [[{ k: 'leftover', on: true }, { k: 'ask', who: ASKER, account: 'mcp:desk' }, { k: 'approve', who: ADMIN2, pick: 0 }, { k: 'send', pick: 0 }]],
    [[{ k: 'mark', to: 'mcp:notes' }, { k: 'ask', who: ASKER, account: 'mcp:notes' }, { k: 'role', who: ASKER, to: 'admin' }, { k: 'mark', to: null }, { k: 'role', who: ASKER, to: 'member' }, { k: 'approve', who: ADMIN, pick: 0 }]],
    // The set: a card on either tool is the member's; rewriting it to one tool hands the other's card to the admins.
    [[{ k: 'mark', to: 'mcp:desk\nmcp:notes' }, { k: 'ask', who: ASKER, account: 'mcp:desk' }, { k: 'ask', who: ASKER, account: 'mcp:notes' }, { k: 'mark', to: 'mcp:notes' }, { k: 'approve', who: ASKER, pick: 0 }, { k: 'approve', who: ADMIN, pick: 0 }]],
  ]
  test.prop([fc.array(cmdArb, { minLength: 4, maxLength: 14 })], { numRuns: 80, examples: EXAMPLES })('P1 to P6 after every step', async cmds => {
    await world(db)
    await person(db, ADMIN2, 'admin')
    await membersApproveSetting(db, null)
    await leftovers(false)
    let left = false
    let now = T0
    let pauseGen = 0
    /** How each card was made: the admins' from the start, or a person's. */
    const madeAs = new Map<string, 'person' | 'admins'>()
    const hub = fakeHub(db, () => 'ok')
    const port = () => openOutbox({ db, requestId: fresh('p'), now: () => now, schedule: async () => {}, facts: outboxFacts({ db, hubAccounts: async () => HUB_FACTS, connections: async () => TOOLS }) })
    const cards = async (state: string) => (await db.prepare('SELECT * FROM outbox_actions WHERE state = ? ORDER BY created_at_ms, id').bind(state).all<OutboxActionRow>()).results
    const at = (actorId: string) => ({ actorId, requestId: fresh('r'), nowMs: now })

    for (const c of cmds) {
      now += 1
      switch (c.k) {
        case 'mark': {
          const rev = await db.prepare(`SELECT rev FROM settings WHERE owner = 'brand' AND key = ?`).bind(MEMBERS_APPROVE_KEY).first<number>('rev')
          expect(await stores.settings.write({ owner: 'brand', scope: 'brand', key: MEMBERS_APPROVE_KEY, value: c.to, ifRev: rev ?? 0 }, at(ADMIN2))).toHaveProperty('ok')
          break
        }
        case 'role': {
          const rev = (await db.prepare('SELECT rev FROM members WHERE id = ?').bind(c.who).first<number>('rev'))!
          const done = await stores.members.changeRole({ id: c.who, role: c.to, ifRev: rev }, at(ADMIN2))
          if (!('ok' in done)) expect(done).toEqual({ refused: 'unchanged' })
          break
        }
        case 'leftover': await leftovers(c.on); left = c.on; break
        case 'ask': {
          const asker = { memberId: c.who, role: await roleNow(c.who) }
          const r = await port().request(requestCtx({ nowMs: now, asker }), { operation: 'mcp.tool.call', args: { connection: c.account, tool: 'write', arguments: { text: fresh('t') } } }, { mode: 'tool' })
          if (r.outcome === 'waiting') madeAs.set(r.action.id, r.action.approver_kind)
          // P6: refused only past 5 waiting cards of one kind in the chat, whatever is left over.
          else expect(r, `leftovers ${left}`).toMatchObject({ outcome: 'refused', reason: 'too_many_waiting' })
          break
        }
        case 'approve': {
          const waiting = await cards('waiting')
          if (waiting.length === 0) break
          const card = waiting[c.pick % waiting.length]!
          const role = await roleNow(c.who)
          const before = await stored()
          const got = await port().answer({ memberId: c.who, role }, card.id, { choice: 'approve', ifRev: card.rev })
          if ('action' in got) {
            reached.add(role === 'member' ? 'member approved' : 'admin approved')
            // P3: a member's Approve only on a card the mark covers, their own.
            if (role === 'member') expect(card.approver === c.who && covers(before.mark, card)).toBe(true)
          } else {
            // P4: every refusal says why: `not_found` for a card they can't see (someone else's), else a reason.
            if (got.refused.code !== 'not_found') expect(got.refused.reason, JSON.stringify(got)).toBeDefined()
            else expect(role === 'member' && card.asked_by !== c.who && card.approver !== c.who).toBe(true)
          }
          if (left && 'action' in got && got.action.state === 'approved') reached.add('approved over leftovers')
          break
        }
        case 'pause':
          await syncGate({ db, state: () => ({ paused: true, pauseGen: pauseGen + 1 }), nowMs: now, requestId: fresh('pause'), notify: notices().notify })
          pauseGen += 2
          await syncGate({ db, state: () => ({ paused: false, pauseGen }), nowMs: now, requestId: fresh('resume'), notify: notices().notify })
          break
        case 'age':
          now += 10 * 60_000 + 1
          await sweepOutbox({ db, nowMs: now, state: () => ({ paused: false, pauseGen }), scheduler: { ensure: async () => {} }, notify: notices().notify, requestId: fresh('sweep') })
          break
        case 'send': {
          const approved = await cards('approved')
          if (approved.length === 0) break
          const card = approved[c.pick % approved.length]!
          now += 20_000
          const calls = hub.calls.length
          await sendAction(card.id, { db, nowMs: now, hub: hub.gateway, notify: notices().notify, requestId: fresh('send'), again: () => {}, gate: { paused: false, pauseGen }, timeoutMs: 1_000 })
          if (hub.calls.length > calls) reached.add(left ? 'sent over leftovers' : 'sent')
          break
        }
      }

      // P1: every waiting card has someone who may approve it (an admins card: ADMIN2 is always an active Admin).
      const { mark } = await stored()
      for (const card of await cards('waiting')) {
        if (card.approver_kind === 'admins') continue
        const who = await db.prepare('SELECT role, status FROM members WHERE id = ?').bind(card.approver).first<{ role: string; status: string }>()
        expect(who?.status, card.id).toBe('active')
        expect(who?.role === 'admin' || covers(mark, card), `${card.id} stranded after ${JSON.stringify(c)}`).toBe(true)
      }
    }

    // P5: one hand-over line for each card made as a person's and now the admins', none for one made as the admins'.
    const lines = (await db.prepare("SELECT target_id, COUNT(*) AS n FROM audit_log WHERE action = 'action.handed_over' GROUP BY target_id").all<{ target_id: string; n: number }>()).results
    const linesOf = new Map(lines.map(l => [l.target_id, l.n]))
    for (const [id, made] of madeAs) {
      const row = (await rowOf(db, id))!
      const want = made === 'person' && row.approver_kind === 'admins' ? 1 : 0
      if (want === 1) reached.add('handed over')
      expect(linesOf.get(id) ?? 0, id).toBe(want)
    }
  })

  test('the property reached a member\'s approval, an admin\'s, a hand-over and a send, and an approval and a send with leftover rows in place', () => {
    expect([...reached].sort()).toEqual(['admin approved', 'approved over leftovers', 'handed over', 'member approved', 'sent', 'sent over leftovers'])
  })
})
