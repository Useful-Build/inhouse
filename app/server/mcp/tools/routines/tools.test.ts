// The routine tools, called through the composed handler map the `inhouse`
// server serves. Ways it can fail, written down first: a team routine is made at Watch; a routine's own run (`m_system`)
// makes, changes, deletes or runs a routine; another member changes or deletes a routine they didn't make; an Admin
// can't; an Activity line or an audit line carries a routine's name or instruction; one person sees another's source
// chat; a schedule edit backfills; on/off isn't its own audit line.
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { TOOL_HANDLERS } from '../index.ts'
import { RUN_BLOCKED_TEXT } from './index.ts'
import type { RoutineCard } from '../../../../shared/contract/chat.ts'
import type { ToolResult, ToolScope } from '../../server/tool.ts'
import { readRoutine, updateRoutine } from '../../../routines/store.ts'
import { MIN, addPerson, at, db, fresh, harness, insertRoutine, insertSlot, routine, setSetting, setStage, setZone, slotsOf, turnIdFor } from '../../../routines/test-kit.ts'
import { CATALOG } from '../../../model/catalog.ts'
import { insertGrant } from '../../../permissions/test-support.ts'

const ALEX = 'm_w2_tools_alex'
const SAM = 'm_w2_tools_sam'
const ADMIN = 'm_w2_tools_admin'
const NOW = at('2026-06-01T12:00:00Z')
const NAME = 'Zebra stock watch'
const INSTRUCTION = 'Check the zebra-striped socks and tell me what is low.'
const DESCRIPTION = 'Checks the sock stock and says what is low.'

let n = 0
/** A call from the person's own message in their chat, as its grant says (`personAsking`). */
const scope = (memberId: string, over: Partial<ToolScope> = {}): ToolScope => ({
  memberId, chatId: `c_tools_${memberId}`, runId: 'r_AAAAAAAAAAAAAAAAAAAAAA', turnId: `t_${String(++n).padStart(22, 'A')}`, nowMs: NOW, requestId: `req-tools-${n}`, personAsking: true, ...over,
})
async function call(name: string, args: Record<string, unknown>, s: ToolScope): Promise<ToolResult> {
  const h = TOOL_HANDLERS.get(name)!
  const parsed = h.input.safeParse(args)
  if (!parsed.success) throw new Error(`${name}: ${parsed.error.message}`)
  return h.call(parsed.data, s, { db })
}
/** A call with the card hop wired: the cards it sent to the chat. `fail`: the hop throws, as an object that can't be reached does. */
async function callWithCards(name: string, args: Record<string, unknown>, s: ToolScope, fail = false): Promise<{ result: ToolResult; cards: { turnId: string; card: RoutineCard }[] }> {
  const h = TOOL_HANDLERS.get(name)!
  const cards: { turnId: string; card: RoutineCard }[] = []
  const result = await h.call(h.input.parse(args), s, {
    db, routineCard: async (scope, card) => { if (fail) throw new Error('unreachable'); cards.push({ turnId: scope.turnId, card }) },
  })
  return { result, cards }
}
const text = (r: ToolResult) => r.content[0].text
const data = (r: ToolResult) => r.structuredContent as Record<string, unknown>

async function create(by = ALEX, over: Record<string, unknown> = {}): Promise<string> {
  const r = await call('routine_create', { name: NAME, instruction: INSTRUCTION, description: DESCRIPTION, days: 'weekdays', time: '06:00', ...over }, scope(by))
  expect(r.isError, text(r)).toBeUndefined()
  return data(r).routine_id as string
}
/** A person turns a routine on, as route 53 does (the agent can't): by the store's own write, so the audit and the cursor are the real ones. */
async function personTurnsOn(id: string, by = ALEX): Promise<void> {
  const r = (await readRoutine(db, id))!
  const o = await updateRoutine(db, id, r.rev, { enabled: true }, { actorId: by, requestId: `req-on-${++n}`, nowMs: NOW })
  expect('ok' in o, JSON.stringify(o)).toBe(true)
}
/** A routine's own lines (Activity is append-only, so earlier tests' lines stay: told apart by the routine id). */
const lines = async (routineId: string) =>
  (await db.prepare("SELECT template, actor_id, fields_json, source_key FROM activity_lines WHERE source = 'routine' AND source_key LIKE ? ORDER BY at_ms, source_key").bind(`${routineId}|%`).all<Record<string, string>>()).results
const audit = async (routineId: string) =>
  (await db.prepare("SELECT actor_id, action, target_kind, target_id, args_json FROM audit_log WHERE target_id = ? ORDER BY id").bind(routineId).all<Record<string, string>>()).results

beforeAll(async () => {
  await addPerson(ALEX)
  await addPerson(SAM)
  await addPerson(ADMIN, 'admin')
})
beforeEach(async () => {
  await fresh()
  await setZone('America/New_York')
})

describe('legacy stage settings do not gate routines', () => {
  it('routine_create works with Watch stored and preserves the legacy need column', async () => {
    await setStage('Watch')
    const id = await create()
    expect(await db.prepare('SELECT COUNT(*) AS n FROM routines').first('n')).toBe(1)
    expect(await db.prepare('SELECT origin, need, missed, creator_id, source_chat_id, checked_until_ms, days_mask FROM routines WHERE id = ?').bind(id).first())
      .toEqual({ origin: 'team', need: 1, missed: 'skip', creator_id: ALEX, source_chat_id: `c_tools_${ALEX}`, checked_until_ms: NOW, days_mask: 31 })
  })
})

describe('the routine card in the chat', () => {
  it('create sends the card of what it made, and update the card of what it changed, to the turn that called', async () => {
    const made = await callWithCards('routine_create', { name: NAME, instruction: INSTRUCTION, description: DESCRIPTION, days: ['mon', 'thu'], time: '07:30' }, scope(ALEX))
    const id = data(made.result).routine_id as string
    expect(made.cards).toHaveLength(1)
    expect(made.cards[0]!.card).toEqual({
      id, name: NAME, freq: 'Weekly', day: 'Monday, Thursday', time: { hour: 7, minute: 30 },
      next: { iso: '2026-06-04T11:30:00.000Z', ms: Date.parse('2026-06-04T11:30:00.000Z') }, note: '', change: 'created', description: DESCRIPTION,
    })
    // The card is a person's to read: the instruction, written for the agent, isn't on it.
    expect(JSON.stringify(made.cards)).not.toContain(INSTRUCTION)
    const s2 = scope(ALEX)
    const changed = await callWithCards('routine_update', { routine_id: id, time: ['08:00', '14:00'], enabled: false }, s2)
    expect(changed.cards).toHaveLength(1)
    expect(changed.cards[0]).toMatchObject({ turnId: s2.turnId, card: { id, name: NAME, time: { hour: 8, minute: 0 }, times: [{ hour: 8, minute: 0 }, { hour: 14, minute: 0 }], change: 'updated', enabled: false } })
  })

  it('a refused call sends no card: a routine run, a stranger\'s routine, a routine that is not there, a schedule it cannot read', async () => {
    const id = await create()
    expect((await callWithCards('routine_create', { name: NAME, instruction: INSTRUCTION, description: DESCRIPTION, days: 'daily', time: '06:00' }, scope('m_system', { chatId: 'rc_routinechat' }))).cards).toEqual([])
    expect((await callWithCards('routine_update', { routine_id: id, enabled: false }, scope(SAM))).cards).toEqual([])
    expect((await callWithCards('routine_update', { routine_id: 'rt_AAAAAAAAAAAAAAAAAAAAAA', enabled: false }, scope(ALEX))).cards).toEqual([])
    expect((await callWithCards('routine_update', { routine_id: id, time: ['08:00', '08:10'] }, scope(ALEX))).cards).toEqual([])
    await setZone('Not/AZone')
    // The write stands; the card needs a zone to say when it runs next, so it isn't sent.
    const unzoned = await callWithCards('routine_update', { routine_id: id, instruction: 'New words.' }, scope(ALEX))
    expect(unzoned.result.isError).toBeUndefined()
    expect(unzoned.cards).toEqual([])
  })

  it('a card that cannot reach the chat is logged and never fails the tool: the routine is made', async () => {
    const r = await callWithCards('routine_create', { name: NAME, instruction: INSTRUCTION, description: DESCRIPTION, days: 'daily', time: '06:00' }, scope(ALEX), true)
    expect(r.result.isError, text(r.result)).toBeUndefined()
    expect(await db.prepare('SELECT COUNT(*) AS n FROM routines').first('n')).toBe(1)
  })
})

describe('the routine tools (test 9)', () => {
  it('create answers the id, the next run and the schedule in words; Activity and audit carry no name or text', async () => {
    const r = await call('routine_create', { name: NAME, instruction: INSTRUCTION, description: DESCRIPTION, days: ['mon', 'thu'], time: '07:30', missed: 'catch_up' }, scope(ALEX))
    const id = data(r).routine_id as string
    expect(id).toMatch(/^rt_[A-Za-z0-9_-]{22}$/)
    // Saved on, so its next run is the first time still ahead (2026-06-01 is a Monday; 07:30 EDT is 11:30Z, already
    // past at 12:00Z: the next is Thursday).
    expect(data(r)).toMatchObject({ schedule: 'Mondays and Thursdays at 07:30', enabled: true, next: '2026-06-04T11:30:00.000Z' })
    expect(await lines(id)).toEqual([{ template: 'routine_made', actor_id: ALEX, fields_json: '{}', source_key: `${id}|created` }])
    expect(await audit(id)).toEqual([{ actor_id: ALEX, action: 'routine.created', target_kind: 'routine', target_id: id, args_json: '{"routineId":"' + id + '"}' }])
    const everything = JSON.stringify([await lines(id), await audit(id)])
    expect(everything).not.toContain('Zebra')
    expect(everything).not.toContain('zebra')
    const listed = (data(await call('routine_list', {}, scope(ALEX))).routines as Record<string, unknown>[]).find(x => x.routine_id === id)
    expect(listed).toMatchObject({ enabled: true, next: '2026-06-04T11:30:00.000Z' })
  })

  it('a routine run (m_system) may list but never create, change, delete or run one', async () => {
    const id = await create()
    const sys = scope('m_system', { chatId: 'rc_routinechat' })
    for (const [name, args] of [
      ['routine_create', { name: 'x', instruction: 'y', description: 'z', days: 'daily', time: '01:00' }],
      ['routine_update', { routine_id: id, enabled: false }],
      ['routine_delete', { routine_id: id }],
      ['routine_run_now', { routine_id: id }],
    ] as const) {
      const r = await call(name, args, sys)
      expect([r.isError, data(r).error], name).toEqual([true, 'forbidden'])
    }
    const listed = await call('routine_list', {}, sys)
    expect((data(listed).routines as unknown[]).length).toBe(1)
    expect(await db.prepare('SELECT rev, enabled, deleted_at_ms FROM routines WHERE id = ?').bind(id).first()).toEqual({ rev: 1, enabled: 1, deleted_at_ms: null })
    expect(await db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action LIKE 'routine.%' AND actor_id = 'm_system'").first('n')).toBe(0)
  })

  it('another member can neither change nor delete it; an Admin can', async () => {
    const id = await create()
    for (const [name, args] of [['routine_update', { routine_id: id, time: '08:00' }], ['routine_delete', { routine_id: id }]] as const) {
      const r = await call(name, args, scope(SAM))
      expect([r.isError, text(r)], name).toEqual([true, 'Only the person who set it up or an admin can change it'])
    }
    expect(await db.prepare('SELECT rev, hour FROM routines WHERE id = ?').bind(id).first()).toEqual({ rev: 1, hour: 6 })
    const u = await call('routine_update', { routine_id: id, time: '08:00', enabled: false }, scope(ADMIN))
    expect(u.isError).toBeUndefined()
    const d = await call('routine_delete', { routine_id: id }, scope(ADMIN))
    expect(d.isError).toBeUndefined()
    expect((await audit(id)).map(a => [a.actor_id, a.action, a.args_json])).toEqual([
      [ALEX, 'routine.created', `{"routineId":"${id}"}`],
      [ADMIN, 'routine.updated', `{"routineId":"${id}","changed":["schedule"]}`],
      [ADMIN, 'routine.enabled', `{"routineId":"${id}","on":false}`],
      [ADMIN, 'routine.deleted', `{"routineId":"${id}"}`],
    ])
    expect((await lines(id)).map(l => [l.template, l.actor_id])).toEqual([['routine_made', ALEX], ['routine_changed', ADMIN], ['routine_deleted', ADMIN]])
    const listed = await call('routine_list', {}, scope(ALEX))
    expect(data(listed).routines).toEqual([])
  })

  // A new instruction ends the routine's Always allow, and the edit's answer says so.
  it('an instruction edit that ends its Always allow says so; a schedule edit or one with none to end says nothing', async () => {
    const id = await create()
    const grant = (gid: string) => insertGrant(db, {
      id: gid, holder: `member:${ALEX}`, accountId: 'shopify:store-a', accountGen: 1, operation: 'shopify.order.tag_add', scopeKey: 'tags=vip',
      perDay: 50, policyRev: 4, grantedRole: 'member', ceilingRev: 1, revokedAtMs: null, routine: { id, instructionSha: 'a'.repeat(64) },
    })
    await grant('pg_w2RoutineGrantAAAAAAAA')
    const sched = await call('routine_update', { routine_id: id, time: '08:00' }, scope(ALEX))
    expect(text(sched)).not.toContain('Always allow')
    expect(data(sched).always_allow_ended).toBeUndefined()
    const changed = await call('routine_update', { routine_id: id, instruction: 'Check the socks and tell me.' }, scope(ALEX))
    expect(text(changed)).toMatch(/ Its Always allow ended because the instruction changed\.$/)
    expect(data(changed).always_allow_ended).toBe(true)
    const again = await call('routine_update', { routine_id: id, instruction: 'Check the socks again.' }, scope(ALEX))
    expect(text(again)).not.toContain('Always allow')
  })

  it('a routine is made only with a plain description, and an edit changes it, keeps it, or clears it with a new instruction that brings none', async () => {
    const h = TOOL_HANDLERS.get('routine_create')!
    const input = { name: NAME, instruction: INSTRUCTION, days: 'daily', time: '06:00' }
    expect(h.input.safeParse(input).success).toBe(false)
    for (const [description, ok] of [['', false], ['  ', false], ['x'.repeat(161), false], ['x'.repeat(160), true]] as const) expect(h.input.safeParse({ ...input, description }).success, description).toBe(ok)
    const id = await create()
    const now = () => db.prepare('SELECT description FROM routines WHERE id = ?').bind(id).first('description')
    expect(await now()).toBe(DESCRIPTION)
    await call('routine_update', { routine_id: id, time: '08:00' }, scope(ALEX))
    await call('routine_update', { routine_id: id, instruction: INSTRUCTION }, scope(ALEX))
    expect(await now()).toBe(DESCRIPTION)
    await call('routine_update', { routine_id: id, instruction: 'Count the hats.', description: 'Counts the hats.' }, scope(ALEX))
    expect(await now()).toBe('Counts the hats.')
    const cleared = await callWithCards('routine_update', { routine_id: id, instruction: 'Use orders_search with processedFrom.' }, scope(ALEX))
    expect(await now()).toBeNull()
    expect(JSON.stringify(cleared.cards)).not.toContain('orders_search')
    expect(cleared.cards[0]!.card).not.toHaveProperty('description')
  })

  it('a schedule edit moves the cursor to now (no backfill)', async () => {
    const id = await create()
    await db.prepare('UPDATE routines SET checked_until_ms = ? WHERE id = ?').bind(NOW - 3 * 86_400_000, id).run()
    await call('routine_update', { routine_id: id, days: 'daily' }, scope(ALEX, { nowMs: NOW + 1000 }))
    expect(await db.prepare('SELECT checked_until_ms, days_mask, rev FROM routines WHERE id = ?').bind(id).first()).toEqual({ checked_until_ms: NOW + 1000, days_mask: 127, rev: 2 })
  })

  it("the creator and an Admin read a routine's whole instruction back from any chat; nobody else does, nor does a routine's own run", async () => {
    const long = `Check the socks. ${'Leave out the samples and tell Dana when under 40 are left. '.repeat(20)}End with the total.`
    const id = data(await call('routine_create', { name: NAME, instruction: long, description: DESCRIPTION, days: 'daily', time: '06:00' }, scope(ALEX))).routine_id as string
    for (const who of [scope(ALEX, { chatId: 'c_tools_another_chat' }), scope(ADMIN)]) {
      const r = await call('routine_list', { routine_id: id }, who)
      expect(r.isError, text(r)).toBeUndefined()
      expect(data(r).routines).toMatchObject([{ routine_id: id, name: NAME, schedule: 'Every day at 06:00', description: DESCRIPTION, instruction: long }])
    }
    for (const [who, error] of [[scope(SAM), 'not_allowed'], [scope('m_system', { chatId: 'rc_routinechat' }), 'forbidden']] as const) {
      const r = await call('routine_list', { routine_id: id }, who)
      expect([r.isError, data(r).error]).toEqual([true, error])
      expect(JSON.stringify(r)).not.toContain('End with the total')
    }
    // Nor where others read the chat, its creator's ask included.
    const shared = await call('routine_list', { routine_id: id }, scope(ALEX, { othersRead: true }))
    expect(data(shared).error).toBe('others_read_this_chat')
    expect(JSON.stringify(shared)).not.toContain('End with the total')
    // The whole list never carries it.
    expect(JSON.stringify(await call('routine_list', {}, scope(ALEX)))).not.toContain('End with the total')
    expect(data(await call('routine_list', { routine_id: 'rt_AAAAAAAAAAAAAAAAAAAAAA' }, scope(ALEX))).error).toBe('not_found')
    expect(data(await call('routine_list', { routine_id: id, cursor: 'abc' }, scope(ALEX))).error).toBe('invalid')
    await call('routine_delete', { routine_id: id }, scope(ALEX))
    expect(data(await call('routine_list', { routine_id: id }, scope(ALEX))).error).toBe('not_found')
  })

  it("routine_list gives a routine's newest run when that one never finished, until a newer one ends", async () => {
    const r = await insertRoutine(routine({ creator_id: ALEX, checked_until_ms: NOW }))
    const listed = async () => {
      const o = await call('routine_list', {}, scope(ALEX))
      return { last: (data(o).routines as { last: unknown }[])[0]!.last, text: text(o) }
    }
    const ended = async (date: string, ms: number) => {
      const s = await insertSlot({ routine_id: r.id, local_date: date, claimed_at_ms: ms, creator_id: ALEX })
      await db.prepare('UPDATE routines SET last_slot_key = ? WHERE id = ?').bind(s.slot_key, r.id).run()
    }
    await ended('2026-05-29', NOW - 4500 * MIN)
    expect((await listed()).text).not.toContain('It missed its time')
    await insertSlot({ routine_id: r.id, local_date: '2026-05-31', claimed_at_ms: NOW - 1500 * MIN, creator_id: ALEX, state: 'missed', reason: 'late', outcome: null, started_at_ms: null, ended_at_ms: null })
    const missed = await listed()
    expect(missed.last).toEqual({ at: new Date(NOW - 1500 * MIN).toISOString(), result: 'It missed its time' })
    expect(missed.text).toContain('; last: It missed its time')
    await ended('2026-06-01', NOW - 60 * MIN)
    expect((await listed()).text).not.toContain('It missed its time')
  })

  it('routine_list shows the source chat only to the person who made it, newest first, 20 a page', async () => {
    const ids: string[] = []
    for (let i = 0; i < 21; i++) ids.push(await create(ALEX))
    // Newest first by creation time: give each its own.
    for (const [i, id] of ids.entries()) await db.prepare('UPDATE routines SET created_at_ms = ? WHERE id = ?').bind(NOW + i, id).run()
    const mine = await call('routine_list', {}, scope(ALEX))
    const theirs = await call('routine_list', {}, scope(SAM))
    const first = (data(mine).routines as Record<string, unknown>[])
    expect(first.map(r => r.routine_id)).toEqual(ids.slice(1).reverse())
    expect(first[0]).toMatchObject({ source_chat_id: `c_tools_${ALEX}`, schedule: 'Weekdays at 06:00', enabled: true, last: null })
    expect((data(theirs).routines as Record<string, unknown>[]).some(r => 'source_chat_id' in r)).toBe(false)
    const next = await call('routine_list', { cursor: data(mine).next_cursor }, scope(ALEX))
    expect((data(next).routines as Record<string, unknown>[]).map(r => r.routine_id)).toEqual([ids[0]])
    expect(data(next).next_cursor).toBeNull()
  })

  it('routine_list in a channel task says who made each routine', async () => {
    await db.prepare("UPDATE members SET name = 'Alex Rivera' WHERE id = ?").bind(ALEX).run()
    try {
      const id = await create(ALEX)
      const r = await call('routine_list', {}, scope(SAM, { othersRead: true }))
      expect((data(r).routines as Record<string, unknown>[]).find(x => x.routine_id === id)).toMatchObject({ made_by: 'Alex Rivera' })
      expect(text(r)).toContain('made by Alex Rivera')
      expect(JSON.stringify(await call('routine_list', {}, scope(ALEX)))).not.toContain('Alex Rivera')
    } finally {
      await db.prepare("UPDATE members SET name = 'Test person' WHERE id = ?").bind(ALEX).run()
    }
  })

  it('routine_run_now: one claimed manual row per turn, a second open one is run_open', async () => {
    const id = await create()
    const s = scope(ALEX)
    const a = await call('routine_run_now', { routine_id: id }, s)
    const again = await call('routine_run_now', { routine_id: id }, s)
    expect(a.isError).toBeUndefined()
    expect(data(again).run).toBe(data(a).run)
    const other = await call('routine_run_now', { routine_id: id }, scope(SAM))
    expect([other.isError, text(other)]).toEqual([true, 'A run is still going. Try again when it finishes.'])
    const slots = await slotsOf(id)
    expect(slots.map(x => [x.kind, x.state, x.requested_by, x.local_time, x.deadline_ms - x.due_at_ms])).toEqual([['manual', 'claimed', ALEX, null, 600_000]])
    expect((await audit(id)).filter(l => l.action === 'routine.run_now').map(l => l.actor_id)).toEqual([ALEX])
  })

  it('routine_run_now that is refused names its cause: a time zone that is not one, every model off, or neither', async () => {
    const id = await create()
    await setZone('Mars/Olympus')
    const tz = await call('routine_run_now', { routine_id: id }, scope(ALEX))
    expect([tz.isError, text(tz)]).toEqual([true, "The routine can't run right now: the brand's time zone setting isn't a real time zone. Tell the person an admin can pick one in Settings, under Time zone."])
    await setZone('America/New_York')
    for (const m of CATALOG) await setSetting(`tm:${m.id}:on`, 'off')
    const off = await call('routine_run_now', { routine_id: id }, scope(ALEX))
    for (const m of CATALOG) await setSetting(`tm:${m.id}:on`, 'on')
    expect([off.isError, text(off)]).toEqual([true, "The routine can't run right now: every model is switched off for this brand. Tell the person an admin can switch one on in Settings, under Models."])
    expect(RUN_BLOCKED_TEXT({ refused: 'settings', code: 'invalid' })).toBe("The routine can't run right now: the brand's model settings can't be used. Tell the person an admin can check them in Settings, under Models.")
    expect(await slotsOf(id)).toEqual([])
  })

  it('routine_run_now works with Watch stored, but a deleted routine is not found', async () => {
    const id = await create()
    await setStage('Watch')
    const r = await call('routine_run_now', { routine_id: id }, scope(ALEX))
    expect(r.isError).toBeUndefined()
    expect((await slotsOf(id)).map(s => s.state)).toEqual(['claimed'])
    await call('routine_delete', { routine_id: id }, scope(ALEX))
    const d = await call('routine_run_now', { routine_id: id }, scope(ALEX))
    expect([d.isError, data(d).error]).toEqual([true, 'not_found'])
  })
})

// A routine the person asks for in their own message starts on: asking is their yes, and its card turns it off in one
// click. Made or rewritten anywhere else, it is off until a person turns it on; the agent never turns one on or runs
// it.
describe('a routine the agent makes starts on, and only a person turns an off one on', () => {
  const enabledOf = async (id: string) => await db.prepare('SELECT enabled FROM routines WHERE id = ?').bind(id).first('enabled')
  const pause = async (id: string) => expect((await call('routine_update', { routine_id: id, enabled: false }, scope(ALEX))).isError).toBeUndefined()
  /** A turn whose grant doesn't say it is the person's own message: a job's step, the resume after an approval, a task. */
  function notOwnMessage(memberId: string): ToolScope {
    const { personAsking: _, ...s } = scope(memberId)
    return s
  }

  it('routine_create in the person\'s own chat saves the routine on with its next run, and tells the agent the card turns it off', async () => {
    const r = await call('routine_create', { name: NAME, instruction: INSTRUCTION, description: DESCRIPTION, days: 'daily', time: '06:00' }, scope(ALEX))
    const id = data(r).routine_id as string
    expect(await enabledOf(id)).toBe(1)
    // 06:00 EDT (10:00Z) already passed at 12:00Z, so the next run is tomorrow's.
    expect(data(r)).toMatchObject({ enabled: true, next: '2026-06-02T10:00:00.000Z' })
    expect(text(r)).toMatch(/It is on\. Tell the person it is on and that they can turn it off from the routine card in the chat or from the Routines page\./)
    expect(text(r)).toMatch(/Next run: 2026-06-02T10:00:00\.000Z\./)
    expect(text(r)).not.toMatch(/switched off/)
  })

  it('routine_create in any turn but the person\'s own message (a job\'s step, an approved write\'s resume) or by the smoke service member saves the routine off, with the reason', async () => {
    for (const s of [notOwnMessage(ALEX), scope('m_smoke')]) {
      const r = await call('routine_create', { name: NAME, instruction: INSTRUCTION, description: DESCRIPTION, days: 'daily', time: '06:00' }, s)
      expect(r.isError, text(r)).toBeUndefined()
      expect(await enabledOf(data(r).routine_id as string), s.memberId).toBe(0)
      expect(data(r)).toMatchObject({ enabled: false, next: null })
      expect(text(r)).toMatch(/switched off because it wasn't asked for in the person's own message\. A person turns it on/)
    }
  })

  it('a routine made now never runs a time already past, even with catch-up: its first run is its next time', async () => {
    const h = harness()
    const id = await create(ALEX, { days: 'daily', time: '06:00', missed: 'catch_up' })
    await h.tick(NOW + MIN)
    expect(h.runs.calls).toBe(0)
    expect(await slotsOf(id)).toEqual([])
    await h.tick(at('2026-06-02T10:00:00Z') + MIN)
    expect((await slotsOf(id)).map(x => [x.local_date, x.local_time])).toEqual([['2026-06-02', '06:00']])
  })

  it('routine_update with enabled: true is refused and changes nothing, off or on', async () => {
    const id = await create()
    const on = await call('routine_update', { routine_id: id, enabled: true }, scope(ALEX))
    expect([on.isError, data(on).error]).toEqual([true, 'not_allowed'])
    expect(await enabledOf(id)).toBe(1)
    await pause(id)
    const off = await call('routine_update', { routine_id: id, enabled: true }, scope(ALEX))
    expect([off.isError, data(off).error]).toEqual([true, 'not_allowed'])
    expect(text(off)).toMatch(/Only a person can turn a routine on/)
    // Even alongside other edits: nothing in the request is applied.
    const mixed = await call('routine_update', { routine_id: id, enabled: true, time: '09:00' }, scope(ALEX))
    expect(mixed.isError).toBe(true)
    expect(await db.prepare('SELECT rev, enabled, hour FROM routines WHERE id = ?').bind(id).first()).toEqual({ rev: 2, enabled: 0, hour: 6 })
  })

  it('the creator\'s rewrite in their own chat keeps the routine on or off as it was, through later schedule edits', async () => {
    const id = await create()
    const u = await call('routine_update', { routine_id: id, instruction: 'Check the striped socks too.' }, scope(ALEX))
    expect(u.isError, text(u)).toBeUndefined()
    expect(await enabledOf(id)).toBe(1)
    expect(data(u)).toMatchObject({ enabled: true, next: '2026-06-02T10:00:00.000Z' })
    expect(text(u)).not.toMatch(/switched off/)
    await pause(id)
    const off = await call('routine_update', { routine_id: id, instruction: 'Check the socks and tell me.' }, scope(ALEX))
    expect(data(off)).toMatchObject({ enabled: false, next: null })
    expect(text(off)).toMatch(/, switched off\./)
    expect((await call('routine_update', { routine_id: id, time: '08:00', days: 'daily' }, scope(ALEX))).isError).toBeUndefined()
    expect(await enabledOf(id)).toBe(0)
  })

  it('anyone else\'s rewrite switches the routine off until a person turns it on: an Admin\'s of another person\'s routine, or the creator\'s turn that isn\'t their own message', async () => {
    for (const s of [scope(ADMIN), notOwnMessage(ALEX)]) {
      const id = await create()
      const u = await call('routine_update', { routine_id: id, instruction: `New words from ${s.memberId}.` }, s)
      expect(u.isError, text(u)).toBeUndefined()
      expect(await enabledOf(id), s.memberId).toBe(0)
      expect(data(u)).toMatchObject({ enabled: false, next: null })
      expect(text(u)).toMatch(/switched off because its instruction changed outside its creator's own message\. A person turns it on/)
      // A schedule edit by anyone keeps it as it is.
      await personTurnsOn(id)
      expect((await call('routine_update', { routine_id: id, time: '08:00' }, s)).isError).toBeUndefined()
      expect(await enabledOf(id), s.memberId).toBe(1)
    }
  })

  it('an instruction edit that sends the same text, and edits to the schedule, name-free fields or missed rule, leave a routine that is on on', async () => {
    const id = await create()
    for (const patch of [{ instruction: INSTRUCTION }, { time: '08:00' }, { days: 'daily' }, { missed: 'catch_up' }, { enabled: false }] as const) {
      const u = await call('routine_update', { routine_id: id, ...patch }, scope(ADMIN))
      expect(u.isError, JSON.stringify(patch)).toBeUndefined()
      expect(await enabledOf(id), JSON.stringify(patch)).toBe('enabled' in patch ? 0 : 1)
    }
  })

  it('routine_run_now on an off routine is refused with plain words and starts no run; once a person turns it on it runs', async () => {
    const id = await create()
    await pause(id)
    const refused = await call('routine_run_now', { routine_id: id }, scope(ALEX))
    expect([refused.isError, data(refused).error]).toEqual([true, 'routine_off'])
    expect(text(refused)).toMatch(/is off, so it can't run/)
    expect(text(refused)).toMatch(/cannot turn it on or run it yourself/)
    expect(await slotsOf(id)).toEqual([])
    expect((await audit(id)).filter(l => l.action === 'routine.run_now')).toEqual([])
    await personTurnsOn(id)
    const ran = await call('routine_run_now', { routine_id: id }, scope(ALEX))
    expect(ran.isError, text(ran)).toBeUndefined()
    expect((await slotsOf(id)).map(x => x.state)).toEqual(['claimed'])
  })

  it('routine_run_now on a routine that does not exist is not_found, not "off"', async () => {
    const r = await call('routine_run_now', { routine_id: 'rt_doesnotexistdoesnotex' }, scope(ALEX))
    expect([r.isError, data(r).error]).toEqual([true, 'not_found'])
  })
})

describe('what a routine run reads (test 7, acceptance 6)', () => {
  it('memory_search returns brand facts only; history_search and history_read return routine chats only', async () => {
    const fact = (id: string, scope: 'brand' | 'person', owner: string | null, t: string) =>
      db.prepare("INSERT INTO memories (id, scope, owner_id, text, status, created_by, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?, 'active', ?, 0, 0)")
        .bind(id, scope, owner, t, owner ?? ALEX)
    const chat = (id: string, owner: string) => db.prepare('INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, ?, ?, 0, 0)').bind(id, owner, 'A chat')
    const msg = (id: string, chatId: string, t: string) =>
      db.prepare("INSERT INTO chat_messages (id, chat_id, run_id, turn_id, pos, role, text, at_ms) VALUES (?, ?, 'r_AAAAAAAAAAAAAAAAAAAAAA', 't_AAAAAAAAAAAAAAAAAAAAAA', 0, 'user', ?, 0)").bind(id, chatId, t)
    await db.batch([
      fact('mem_w2_brand', 'brand', null, 'The parrot shipments go out on Tuesdays'),
      fact('mem_w2_alex', 'person', ALEX, 'Alex likes parrot reports short'),
      fact('mem_w2_sam', 'person', SAM, 'Sam wants parrot numbers in a table'),
      chat('c_w2_alex', ALEX), chat('c_w2_sam', SAM), chat('rc_w2_routine', 'm_system'),
      msg('t_AAAAAAAAAAAAAAAAAAAAA1.u', 'c_w2_alex', 'parrot stock question from Alex'),
      msg('t_AAAAAAAAAAAAAAAAAAAAA2.u', 'c_w2_sam', 'parrot stock question from Sam'),
      msg('t_AAAAAAAAAAAAAAAAAAAAA3.u', 'rc_w2_routine', 'parrot stock check by the routine'),
    ])
    const owner = await insertRoutine(routine({ creator_id: SAM, checked_until_ms: NOW }))
    await insertSlot({ routine_id: owner.id, local_date: '2026-06-01', claimed_at_ms: NOW, creator_id: SAM, chat_id: 'rc_w2_routine', turn_id: turnIdFor() })
    const sys = scope('m_system', { chatId: 'rc_w2_now' })
    const facts = data(await call('memory_search', { query: 'parrot' }, sys)).facts as { memory_id: string }[]
    expect(facts.map(f => f.memory_id)).toEqual(['mem_w2_brand'])
    const hits = data(await call('history_search', { query: 'parrot' }, sys))
    expect(JSON.stringify(hits)).toContain('rc_w2_routine')
    expect(JSON.stringify(hits)).not.toMatch(/c_w2_alex|c_w2_sam/)
    for (const chatId of ['c_w2_alex', 'c_w2_sam']) {
      expect((await call('history_read', { chat_id: chatId }, sys)).isError, chatId).toBe(true)
    }
    expect((await call('history_read', { chat_id: 'rc_w2_routine' }, sys)).isError).toBeUndefined()
  })

  describe('the history tools read the runs its creator may read', () => {
    /** A routine `creator` wrote, as `routine_create` stores it. */
    const written = (creator: string) => insertRoutine(routine({ creator_id: creator, instruction_by: creator, checked_until_ms: NOW }))
    /** A started run of `routineId` in chat `chatId`, whose report says `words`. */
    async function run(routineId: string, creator: string, chatId: string, words: string, over: { requested_by?: string } = {}): Promise<void> {
      const turnId = turnIdFor()
      await insertSlot({ routine_id: routineId, local_date: '2026-06-01', claimed_at_ms: NOW, creator_id: creator, chat_id: chatId, turn_id: turnId, ...over })
      await db.batch([
        db.prepare("INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, 'm_system', 'A run', 0, 0)").bind(chatId),
        db.prepare("INSERT INTO chat_messages (id, chat_id, run_id, turn_id, pos, role, text, at_ms) VALUES (?, ?, 'r_AAAAAAAAAAAAAAAAAAAAAA', ?, 0, 'agent', ?, 0)").bind(`${turnId}.0`, chatId, turnId, words),
      ])
    }
    /** The chats a run in `chatId` finds by the word every report here holds, and those of `chats` it can open. */
    async function reads(chatId: string, chats: string[]): Promise<{ found: string[]; opened: string[] }> {
      const sys = scope('m_system', { chatId })
      const found = (data(await call('history_search', { query: 'toucan' }, sys)).matches as { chat_id: string }[]).map(m => m.chat_id).sort()
      const opened: string[] = []
      for (const id of chats) {
        const r = await call('history_read', { chat_id: id }, sys)
        if (r.isError === true) expect(data(r).error, id).toBe('not_found')
        else opened.push(id)
      }
      return { found, opened }
    }
    const personalConnection = (owner: string) =>
      db.prepare(`INSERT INTO tool_connections (account_id, slug, name, about, transport, path, connector, state, trusted, admin_may_sign_in, paused, generation, policy_rev, synced_at_ms, req_id, owner, owner_known)
        VALUES ('mcp:w2history', 'w2history', 'Invented mail', '', 'https', 'signin', NULL, 'live', 0, 0, 0, 1, 1, 1, 'req_w2', ?, 1)`).bind(owner).run()
    afterEach(async () => { await db.prepare("DELETE FROM tool_connections WHERE account_id = 'mcp:w2history'").run() })

    it('a run of a creator with a personal connection is read by that creator\'s own runs, and a run of one without by every run', async () => {
      await personalConnection(ALEX)
      const [alex, sam] = [await written(ALEX), await written(SAM)]
      await run(alex.id, ALEX, 'rc_a', 'toucan digest for Alex')
      await run(alex.id, ALEX, 'rc_a_later', 'toucan digest for Alex, the next day')
      await run(sam.id, SAM, 'rc_b', 'toucan stock for the team')
      const all = ['rc_a', 'rc_a_later', 'rc_b']
      expect(await reads('rc_b', all)).toEqual({ found: ['rc_b'], opened: ['rc_b'] })
      expect(await reads('rc_a_later', all)).toEqual({ found: all, opened: all })
    })

    it('a run that doesn\'t act for its creator reads the team\'s runs only: one another person started, or one whose instruction another person wrote', async () => {
      await personalConnection(ALEX)
      const [alex, rewritten, sam] = [await written(ALEX), await written(ALEX), await written(SAM)]
      await db.prepare('UPDATE routines SET instruction_by = ? WHERE id = ?').bind(ADMIN, rewritten.id).run()
      await run(alex.id, ALEX, 'rc_a', 'toucan digest for Alex')
      await run(alex.id, ALEX, 'rc_a_pressed', 'toucan digest a teammate asked for', { requested_by: SAM })
      await run(rewritten.id, ALEX, 'rc_a_rewritten', 'toucan digest with new words')
      await run(sam.id, SAM, 'rc_b', 'toucan stock for the team')
      const all = ['rc_a', 'rc_a_pressed', 'rc_a_rewritten', 'rc_b']
      for (const from of ['rc_a_pressed', 'rc_a_rewritten']) expect(await reads(from, all), from).toEqual({ found: ['rc_b'], opened: ['rc_b'] })
    })

    it('a system routine\'s run is read by every run, and reads the team\'s runs only', async () => {
      await personalConnection(ALEX)
      const system = await insertRoutine(routine({ origin: 'system', kind: 'morning_check', prompt_ref: 'morning-check', need: 0, creator_id: 'm_system', checked_until_ms: NOW }))
      const [alex, sam] = [await written(ALEX), await written(SAM)]
      await run(system.id, 'm_system', 'rc_check', 'toucan store check')
      await run(alex.id, ALEX, 'rc_a', 'toucan digest for Alex')
      await run(sam.id, SAM, 'rc_b', 'toucan stock for the team')
      const all = ['rc_a', 'rc_b', 'rc_check']
      for (const from of ['rc_check', 'rc_b']) expect(await reads(from, all), from).toEqual({ found: ['rc_b', 'rc_check'], opened: ['rc_b', 'rc_check'] })
    })

    it('a chat no run owns is never read by a run', async () => {
      const sam = await written(SAM)
      await run(sam.id, SAM, 'rc_b', 'toucan stock for the team')
      await run(sam.id, SAM, 'rc_unowned', 'toucan notes')
      await db.prepare("DELETE FROM routine_slots WHERE chat_id = 'rc_unowned'").run()
      expect(await reads('rc_b', ['rc_b', 'rc_unowned'])).toEqual({ found: ['rc_b'], opened: ['rc_b'] })
    })
  })
})

describe('no read after a committed write (#250 review)', () => {
  it('a settings read that fails once the write committed can\'t turn a committed create or update into isError', async () => {
    // Every settings read after the first batch throws, as a transient D1 failure would.
    let committed = false
    const flaky = {
      prepare: (q: string) => {
        if (committed && /FROM settings/.test(q)) throw new Error('D1 is unavailable')
        return db.prepare(q)
      },
      batch: async (stmts: D1PreparedStatement[]) => {
        const out = await db.batch(stmts)
        committed = true
        return out
      },
    } as unknown as D1Database
    const h = TOOL_HANDLERS.get('routine_create')!
    const made = await h.call(h.input.parse({ name: NAME, instruction: INSTRUCTION, description: DESCRIPTION, days: 'daily', time: '06:00' }), scope(ALEX), { db: flaky })
    expect(made.isError, text(made)).toBeUndefined()
    expect(await db.prepare('SELECT COUNT(*) AS n FROM routines').first('n')).toBe(1)

    committed = false
    const u = TOOL_HANDLERS.get('routine_update')!
    const updated = await u.call(u.input.parse({ routine_id: data(made).routine_id, time: '07:00' }), scope(ALEX), { db: flaky })
    expect(updated.isError, text(updated)).toBeUndefined()
    expect(data(updated)).toMatchObject({ schedule: 'Every day at 07:00' })
  })
})

// What the agent is told when the cap is reached, or when it tries to rewrite a system routine.
describe('refusals the agent can explain (#312 review)', () => {
  it('routine_create past 50 live team routines is refused with routine_limit and what to do', async () => {
    for (let i = 0; i < 50; i++) await create()
    const r = await call('routine_create', { name: NAME, instruction: INSTRUCTION, description: DESCRIPTION, days: 'daily', time: '06:00' }, scope(ALEX))
    expect([r.isError, data(r).error, text(r)]).toEqual([true, 'routine_limit', 'This brand already has 50 routines, the most it can have. Delete one on the Routines page, then try again.'])
  })
  it('routine_update with an instruction for a system routine is refused; a schedule edit still works', async () => {
    const sys = await insertRoutine(routine({ origin: 'system', kind: 'morning_check', prompt_ref: 'morning-check', need: 0, creator_id: 'm_system', checked_until_ms: NOW }))
    const r = await call('routine_update', { routine_id: sys.id, instruction: 'Do something else.' }, scope(ADMIN))
    expect([r.isError, data(r).error, text(r)]).toEqual([true, 'system_instruction', "This routine is built in, so its instructions can't be changed. Its schedule and on/off can."])
    expect(await audit(sys.id)).toEqual([])
    const ok = await call('routine_update', { routine_id: sys.id, time: '07:00' }, scope(ADMIN))
    expect(ok.isError, text(ok)).toBeUndefined()
  })
})

// Up to 6 times a day and "monthly on day N", through the tools.
describe('routine schedules: several times a day and a day of the month (S-44)', () => {
  const columns = (id: string) => db.prepare('SELECT days_mask, hour, minute, more_times, month_day FROM routines WHERE id = ?').bind(id).first()
  /** The routine's next run, as the list gives it. */
  async function nextOf(id: string): Promise<unknown> {
    return (data(await call('routine_list', {}, scope(ALEX))).routines as { routine_id: string; next: string | null }[]).find(x => x.routine_id === id)!.next
  }

  it('create with a list of times stores the earliest in hour and minute and the rest in more_times, in words and in order', async () => {
    const r = await call('routine_create', { name: NAME, instruction: INSTRUCTION, description: DESCRIPTION, days: 'daily', time: ['14:00', '08:00', '11:00'] }, scope(ALEX))
    expect(r.isError, text(r)).toBeUndefined()
    const id = data(r).routine_id as string
    expect(data(r).schedule).toBe('Every day at 08:00, 11:00 and 14:00')
    expect(await columns(id)).toEqual({ days_mask: 127, hour: 8, minute: 0, more_times: '11:00,14:00', month_day: null })
    // 2026-06-01 12:00Z is 08:00 EDT: the 08:00 slot is due now or past, the next is 11:00 EDT (15:00Z).
    expect(await nextOf(id)).toBe('2026-06-01T15:00:00.000Z')
  })

  it('create monthly: day_of_month 5, and "last"; the weekday mask is stored as Monday only and never read', async () => {
    const a = await call('routine_create', { name: NAME, instruction: INSTRUCTION, description: DESCRIPTION, day_of_month: 5, time: '09:00' }, scope(ALEX))
    expect(a.isError, text(a)).toBeUndefined()
    expect(data(a).schedule).toBe('On the 5th of every month at 09:00')
    expect(await columns(data(a).routine_id as string)).toEqual({ days_mask: 1, hour: 9, minute: 0, more_times: null, month_day: 5 })
    expect(await nextOf(data(a).routine_id as string)).toBe('2026-06-05T13:00:00.000Z')
    const b = await call('routine_create', { name: NAME, instruction: INSTRUCTION, description: DESCRIPTION, day_of_month: 'last', time: ['09:00', '17:00'] }, scope(ALEX))
    expect(data(b).schedule).toBe('On the last day of every month at 09:00 and 17:00')
    expect(await columns(data(b).routine_id as string)).toEqual({ days_mask: 1, hour: 9, minute: 0, more_times: '17:00', month_day: -1 })
    expect(await nextOf(data(b).routine_id as string)).toBe('2026-06-30T13:00:00.000Z')
  })

  it('refuses in words the agent can act on: both or neither of days and day_of_month, a repeat, times under an hour apart', async () => {
    const make = (over: Record<string, unknown>) => call('routine_create', { name: NAME, instruction: INSTRUCTION, description: DESCRIPTION, time: '06:00', ...over }, scope(ALEX))
    const refused = async (over: Record<string, unknown>) => { const r = await make(over); return [r.isError, data(r).error, text(r)] }
    expect(await refused({ days: 'daily', day_of_month: 3 })).toEqual([true, 'invalid', 'Give "days" (such as "daily" or ["mon", "thu"]) or "day_of_month" (1 to 28, or "last"), not both.'])
    expect(await refused({})).toEqual([true, 'invalid', 'Say when it runs: "days" (such as "daily" or ["mon", "thu"]) or "day_of_month" (1 to 28, or "last").'])
    expect(await refused({ days: 'daily', time: ['08:00', '08:30'] })).toEqual([true, 'invalid', 'Times need to be at least 60 minutes apart, but 08:00 and 08:30 are not.'])
    expect(await refused({ days: 'daily', time: ['08:00', '08:00'] })).toEqual([true, 'invalid', 'Each time can be listed once.'])
    expect(await db.prepare('SELECT COUNT(*) AS n FROM routines').first('n')).toBe(0)
  })

  it('update: switch a weekday routine to monthly, then back with days; a single time clears the extra ones', async () => {
    const id = await create(ALEX, { days: 'daily', time: ['08:00', '14:00'] })
    expect(await columns(id)).toEqual({ days_mask: 127, hour: 8, minute: 0, more_times: '14:00', month_day: null })
    const m = await call('routine_update', { routine_id: id, day_of_month: 1 }, scope(ALEX))
    expect(m.isError, text(m)).toBeUndefined()
    expect(data(m).schedule).toBe('On the 1st of every month at 08:00 and 14:00')
    expect(await columns(id)).toEqual({ days_mask: 1, hour: 8, minute: 0, more_times: '14:00', month_day: 1 })
    const w = await call('routine_update', { routine_id: id, days: ['mon', 'fri'], time: '10:00' }, scope(ALEX))
    expect(data(w).schedule).toBe('Mondays and Fridays at 10:00')
    expect(await columns(id)).toEqual({ days_mask: 1 | 16, hour: 10, minute: 0, more_times: null, month_day: null })
    const both = await call('routine_update', { routine_id: id, days: 'daily', day_of_month: 2 }, scope(ALEX))
    expect([both.isError, data(both).error]).toEqual([true, 'invalid'])
    expect(await columns(id)).toEqual({ days_mask: 1 | 16, hour: 10, minute: 0, more_times: null, month_day: null })
  })

  it('a change of times is a schedule change: its own audit line, the cursor moves to now, one more rev', async () => {
    const id = await create(ALEX, { days: 'daily', time: '08:00' })
    await call('routine_update', { routine_id: id, time: ['08:00', '16:00'] }, scope(ALEX, { nowMs: NOW + 1000 }))
    expect(await db.prepare('SELECT checked_until_ms, rev FROM routines WHERE id = ?').bind(id).first()).toEqual({ checked_until_ms: NOW + 1000, rev: 2 })
    expect((await audit(id)).map(a => a.args_json)).toEqual([`{"routineId":"${id}"}`, `{"routineId":"${id}","changed":["schedule"]}`])
    // The same times again change nothing: no new rev.
    await call('routine_update', { routine_id: id, time: ['16:00', '08:00'] }, scope(ALEX, { nowMs: NOW + 2000 }))
    expect(await db.prepare('SELECT rev FROM routines WHERE id = ?').bind(id).first('rev')).toBe(2)
  })

  it('routine_list words a monthly and a several-times routine', async () => {
    await create(ALEX, { days: 'weekdays', time: ['06:00', '12:00'] })
    const m = await call('routine_create', { name: NAME, instruction: INSTRUCTION, description: DESCRIPTION, day_of_month: 'last', time: '09:00' }, scope(ALEX))
    expect(m.isError, text(m)).toBeUndefined()
    const listed = await call('routine_list', {}, scope(ALEX))
    expect((data(listed).routines as { schedule: string }[]).map(r => r.schedule).sort()).toEqual(['On the last day of every month at 09:00', 'Weekdays at 06:00 and 12:00'])
  })
})
