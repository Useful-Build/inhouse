// Whose personal connections a run may use, on the migrated test D1 through the real routine store. Ways it can fail,
// written down first:
//  1. Admin B rewrites A's routine and it still runs with A's personal connections (A's tools under B's words);
//  2. after B's rewrite it runs with B's (B never chose to lend them to a schedule);
//  3. a run claimed before B's edit (the old rev) keeps A's after the edit lands;
//  4. a schedule-only edit by B, or A's own edit, takes A's away for no reason;
//  5. a system routine, a deleted routine, or a creator no longer active gets one;
//  6. a chat or job uses anyone but its own active owner;
//  7. someone else's Run now (a Member, or another Admin) runs it with the creator's personal connections;
//  8. someone made a Member still reads or writes, in a chat or a routine of theirs, through a connection of their own;
//     or loses a team one, or an Admin loses their own.
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { SYSTEM_MEMBER_ID } from '../db/ids.ts'
import { actingFor, actingMemberFor } from './acting.ts'
import { createRoutine, deleteRoutine, readRoutine, runNow, updateRoutine } from './store.ts'
import { addPerson, at, db, fresh, insertRoutine, insertSlot, routine, setZone } from './test-kit.ts'

const A = 'm_t4_acting_a'
const B = 'm_t4_acting_b'
const M = 'm_t4_acting_member'
const NOW = at('2026-06-01T12:00:00Z')
let n = 0
const by = (actorId: string) => ({ actorId, requestId: `req-acting-${++n}`, nowMs: NOW })
const NEW = { name: 'Stock', instruction: 'Check stock.', description: 'Checks the stock.', days_mask: 31, hour: 6, minute: 0, more_times: null, month_day: null, missed: 'skip' as const, enabled: true }

/** A run of the routine on its current rev (or `rev`), as the tick claims one: the slot owns the run's chat. */
async function runOf(routineId: string, rev?: number): Promise<{ ownerId: string; chatId: string }> {
  const r = (await readRoutine(db, routineId))!
  const s = await insertSlot({ routine_id: routineId, local_date: `2026-06-0${++n % 9 + 1}`, claimed_at_ms: NOW + n, routine_rev: rev ?? r.rev, creator_id: r.creator_id })
  return { ownerId: SYSTEM_MEMBER_ID, chatId: s.chat_id }
}
async function made(): Promise<string> {
  const m = await createRoutine(db, NEW, by(A), null)
  if (!('ok' in m)) throw new Error('create refused')
  return m.ok.id
}

beforeAll(async () => {
  await addPerson(A, 'admin')
  await addPerson(B, 'admin')
})
beforeEach(async () => {
  await fresh()
  await addPerson(A, 'admin')
  await addPerson(B, 'admin')
  await addPerson(M, 'member')
  await setZone('America/New_York')
})

describe('a routine run', () => {
  it('uses its creator\'s personal connections while the creator wrote it; Admin B\'s rewrite stops that at once, and A\'s own rewrite brings it back', async () => {
    const id = await made()
    expect((await readRoutine(db, id))!.instruction_by).toBe(A)
    const before = await runOf(id)
    expect(await actingMemberFor(db, before)).toBe(A)

    const edited = await updateRoutine(db, id, 1, { instruction: 'Check stock and email the supplier.' }, by(B))
    expect(edited).toMatchObject({ ok: { rev: 2, instruction_by: B, creator_id: A } })
    // The new run is neither A's nor B's.
    expect(await actingMemberFor(db, await runOf(id))).toBeNull()
    // The run claimed before the edit stops too: it is on the old rev.
    expect(await actingMemberFor(db, before)).toBeNull()
    const duringB = await runOf(id)

    expect(await updateRoutine(db, id, 2, { instruction: 'Check stock.' }, by(A))).toMatchObject({ ok: { rev: 3, instruction_by: A } })
    expect(await actingMemberFor(db, await runOf(id))).toBe(A)
    // A run claimed on B's words, still going when A writes again, never gets A's.
    expect(await actingMemberFor(db, duringB)).toBeNull()
  })

  it('keeps them through B\'s schedule-only edit', async () => {
    const id = await made()
    expect(await updateRoutine(db, id, 1, { hour: 7, missed: 'catch_up' }, by(B))).toMatchObject({ ok: { rev: 2, instruction_by: A } })
    expect(await actingMemberFor(db, await runOf(id))).toBe(A)
  })

  it('a system routine, a deleted routine and a creator no longer active get none', async () => {
    // Even one whose row names a person as creator and writer: only a team routine lends its creator's.
    const system = await insertRoutine(routine({ origin: 'system', kind: 'morning_check', prompt_ref: 'morning-check', need: 0, creator_id: A, checked_until_ms: NOW }))
    expect(system.instruction_by).toBe(A)
    expect(await actingMemberFor(db, await runOf(system.id))).toBeNull()

    const gone = await made()
    const run = await runOf(gone)
    expect(await deleteRoutine(db, gone, 1, by(A))).toMatchObject({ ok: {} })
    expect(await actingMemberFor(db, { ...run, chatId: (await runOf(gone, 2)).chatId })).toBeNull()

    const id = await made()
    await db.prepare("UPDATE members SET status = 'removed' WHERE id = ?").bind(A).run()
    expect(await actingMemberFor(db, await runOf(id))).toBeNull()
  })

  it('someone else\'s Run now, a Member\'s or another Admin\'s, gets none; the creator\'s own press keeps them', async () => {
    const id = await made()
    const pressed = async (actorId: string) => {
      const r = await runNow(db, id, `now_${actorId}_${++n}`, by(actorId))
      if (!('ok' in r)) throw new Error(`run now refused: ${JSON.stringify(r)}`)
      expect(r.ok.requested_by).toBe(actorId)
      const run = { ownerId: SYSTEM_MEMBER_ID, chatId: r.ok.chat_id }
      // The slot ends so the next press isn't an open run's conflict.
      await db.prepare("UPDATE routine_slots SET state = 'ended' WHERE slot_key = ?").bind(r.ok.slot_key).run()
      return run
    }
    expect(await actingMemberFor(db, await pressed(M))).toBeNull()
    expect(await actingMemberFor(db, await pressed(B))).toBeNull()
    expect(await actingMemberFor(db, await pressed(A))).toBe(A)
    // The schedule's own run (no one asked) keeps them.
    expect(await actingMemberFor(db, await runOf(id))).toBe(A)
  })

  it('a row the 0904 fill left empty gets none; a chat with no routine slot gets none', async () => {
    const r = await insertRoutine(routine({ creator_id: A, checked_until_ms: NOW, instruction_by: null }))
    expect(await actingMemberFor(db, await runOf(r.id))).toBeNull()
    expect(await actingMemberFor(db, { ownerId: SYSTEM_MEMBER_ID, chatId: 'c_no_slot' })).toBeNull()
  })
})

describe('someone made a Member', () => {
  it('uses no connection of their own from then on, in a chat and in their routine; an Admin does, and a team one stays', async () => {
    await db.prepare('DELETE FROM tool_connections').run()
    for (const [slug, owner, known, removed] of [['own', A, 1, null], ['gone', A, 1, 'absent'], ['done', A, 1, 'removed'], ['unknown', null, 0, null], ['unlisted', null, 0, 'absent'], ['team', null, 1, null], ['theirs', B, 1, null]] as const) {
      await db.prepare(
        `INSERT INTO tool_connections (account_id, slug, name, about, transport, path, state, trusted, admin_may_sign_in, paused, generation, policy_rev, synced_at_ms, owner, owner_known, removed, removed_at_ms, req_id)
         VALUES (?, ?, 'T', '', 'https', 'none', 'live', 0, 0, 0, 1, 1, 1, ?, ?, ?, ?, 'req')`).bind(`mcp:${slug}`, slug, owner, known, removed, removed === null ? null : 1).run()
    }
    const chat = { ownerId: A, chatId: 'c_any' }
    const run = await runOf(await made())
    for (const of of [chat, run]) expect(await actingFor(db, of)).toEqual({ reads: A, writes: A, off: [] })
    await db.prepare("UPDATE members SET role = 'member' WHERE id = ?").bind(A).run()
    for (const of of [chat, run]) expect(await actingFor(db, of)).toEqual({ reads: A, writes: null, off: ['mcp:gone', 'mcp:own', 'mcp:unknown'] })
  })
})

describe('a chat or a job', () => {
  it('uses its own owner while an active person, and no one otherwise', async () => {
    expect(await actingMemberFor(db, { ownerId: B, chatId: 'c_any' })).toBe(B)
    expect(await actingMemberFor(db, { ownerId: 'm_t4_nobody', chatId: 'c_any' })).toBeNull()
    await db.prepare("UPDATE members SET status = 'removed' WHERE id = ?").bind(B).run()
    expect(await actingMemberFor(db, { ownerId: B, chatId: 'c_any' })).toBeNull()
  })
})
