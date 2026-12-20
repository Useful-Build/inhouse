// routine_update's switch for the tools the built-in store check reads. Ways it can fail, written down first: a Member
// switches a tool; a turn that isn't the person's own message does (a job's step, a resume, a routine's run); it writes
// past the settings store, so no audit line or no Admin rule; a switch drops or adds a tool nobody named; it rides with
// a schedule edit and one of the two lands alone; it works on a routine that has no such list; a stale read overwrites
// another Admin's switch; a tool is handed the whole settings store and can name another setting; a repeated name is
// stored.
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { TOOL_HANDLERS } from '../index.ts'
import { handleMcp } from '../../server/index.ts'
import { checkOffDoor } from './check-off.ts'
import { CHECK_TOOLS_TEXTS } from './index.ts'
import { SYSTEM_MEMBER_ID } from '../../../db/ids.ts'
import { memberStore } from '../../../db/members.ts'
import { settingStore } from '../../../db/settings.ts'
import { readRoutine } from '../../../routines/store.ts'
import { addPerson, at, db, fresh, insertRoutine, routine, setZone } from '../../../routines/test-kit.ts'
import { checkToolsOffNow } from '../../../today/check.ts'
import { CHECK_OFF_SETTING, CHECK_OFF_TOOLS, parseCheckToolSet } from '../../../../shared/contract/settings-table.ts'
import type { ToolDeps, ToolResult, ToolScope } from '../../server/tool.ts'

const MEMBER = 'm_check_tools_member'
const ADMIN = 'm_check_tools_admin'
const OTHER_ADMIN = 'm_check_tools_admin_2'
const NOW = at('2026-06-01T12:00:00Z')

const settings = settingStore({ db, hashKey: 'check-tools-test-key', members: memberStore({ db }) })

let n = 0
/** A call from the person's own message in their chat, as its grant says (`personAsking`). */
const scope = (memberId: string, over: Partial<ToolScope> = {}): ToolScope => ({
  memberId, chatId: `c_check_tools_${memberId}`, runId: 'r_AAAAAAAAAAAAAAAAAAAAAA', turnId: `t_${String(++n).padStart(22, 'A')}`, nowMs: NOW, requestId: `req-check-tools-${n}`, personAsking: true, ...over,
})
const checkOff = checkOffDoor(settings)
async function update(args: Record<string, unknown>, s: ToolScope, deps: Partial<ToolDeps> = { checkOff }): Promise<ToolResult> {
  const h = TOOL_HANDLERS.get('routine_update')!
  return h.call(h.input.parse(args), s, { db, ...deps })
}
const text = (r: ToolResult) => r.content[0].text
const refused = (r: ToolResult) => [r.isError, (r.structuredContent as { error?: string }).error, text(r)]

/** The setting's row as stored, or null when it was never written. */
const stored = () => db.prepare("SELECT value_json, rev, updated_by FROM settings WHERE owner = 'brand' AND key = ?").bind(CHECK_OFF_SETTING).first<{ value_json: string; rev: number; updated_by: string }>()
/** The audit log is append-only, so a test reads the lines written after it began. */
let auditFrom = 0
const auditLines = async () =>
  (await db.prepare("SELECT actor_id, args_json FROM audit_log WHERE id > ? AND action = 'setting.changed' AND args_json LIKE ? ORDER BY id").bind(auditFrom, `%${CHECK_OFF_SETTING}%`).all<{ actor_id: string; args_json: string }>()).results
    .map(l => [l.actor_id, (JSON.parse(l.args_json) as { value: unknown }).value])

let check: string
let team: string

beforeAll(async () => {
  await addPerson(MEMBER)
  await addPerson(ADMIN, 'admin')
  await addPerson(OTHER_ADMIN, 'admin')
})
beforeEach(async () => {
  await fresh()
  await setZone('America/New_York')
  await db.prepare("DELETE FROM settings WHERE owner = 'brand' AND key = ?").bind(CHECK_OFF_SETTING).run()
  auditFrom = (await db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM audit_log').first<number>('id'))!
  check = (await insertRoutine(routine({ origin: 'system', kind: 'morning_check', name: 'Store check', prompt_ref: 'morning-check', need: 0, creator_id: SYSTEM_MEMBER_ID, checked_until_ms: NOW }))).id
  team = (await insertRoutine(routine({ creator_id: ADMIN, checked_until_ms: NOW }))).id
})

describe("an Admin's ask in their own message", () => {
  it('switches exactly the named tools off and on, through the settings store: the check reads the new set, each write has its audit line', async () => {
    const off = await update({ routine_id: check, tools_off: ['stripe'] }, scope(ADMIN))
    expect(off.isError, text(off)).toBeUndefined()
    expect(text(off)).toBe('"Store check" leaves out Stripe and reads the other connected tools, from its next run. Chats and other routines use every tool as before. Shopify is always read.')
    expect(off.structuredContent).toMatchObject({ routine_id: check, tools_off: ['stripe'] })
    expect(await checkToolsOffNow(db)).toEqual(['stripe'])

    // A second ask adds to the set and takes from it, in the check's own order; a tool nobody named stays as it was.
    await update({ routine_id: check, tools_off: ['triplewhale', 'klaviyo'] }, scope(OTHER_ADMIN))
    expect(await checkToolsOffNow(db)).toEqual(['stripe', 'klaviyo', 'triplewhale'])
    const both = await update({ routine_id: check, tools_on: ['stripe'], tools_off: ['gorgias'] }, scope(ADMIN))
    expect(both.structuredContent).toMatchObject({ tools_off: ['klaviyo', 'gorgias', 'triplewhale'] })
    const row = await stored()
    expect([JSON.parse(row!.value_json), row!.rev, row!.updated_by]).toEqual(['klaviyo\ngorgias\ntriplewhale', 3, ADMIN])
    expect(await auditLines()).toEqual([[ADMIN, 'stripe'], [OTHER_ADMIN, 'stripe\nklaviyo\ntriplewhale'], [ADMIN, 'klaviyo\ngorgias\ntriplewhale']])

    const all = await update({ routine_id: check, tools_on: [...CHECK_OFF_TOOLS] }, scope(ADMIN))
    expect(text(all)).toBe('"Store check" reads every connected tool, from its next run. Chats and other routines use every tool as before. Shopify is always read.')
    expect(await checkToolsOffNow(db)).toEqual([])
    // The routine's own row never moves: the list is the brand's setting.
    expect((await readRoutine(db, check))!.rev).toBe(1)
  })

  it('each tool the check can leave out goes off alone and comes back, and what is stored is always a set the setting takes', async () => {
    for (const tool of CHECK_OFF_TOOLS) {
      await update({ routine_id: check, tools_off: [tool] }, scope(ADMIN))
      expect(await checkToolsOffNow(db), tool).toEqual([tool])
      expect(parseCheckToolSet(JSON.parse((await stored())!.value_json) as string), tool).toEqual([tool])
      await update({ routine_id: check, tools_on: [tool] }, scope(ADMIN))
      expect(await checkToolsOffNow(db), tool).toEqual([])
    }
  })

  it('the server hands the setting\'s door on to the tool: a call over the wire switches the tool', async () => {
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'routine_update', arguments: { routine_id: check, tools_off: ['shipbob'] } } })
    const res = await handleMcp(
      new Request('http://egress.internal/mcp/', { method: 'POST', body, headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' } }),
      { memberId: ADMIN, chatId: 'c_check_tools_wire', runId: 'r_AAAAAAAAAAAAAAAAAAAAAA', turnId: 't_AAAAAAAAAAAAAAAAAAAAAB', personAsking: true },
      { db, now: () => NOW, checkOff },
    )
    const { result } = await res.json<{ result: ToolResult }>()
    expect(result.isError, text(result)).toBeUndefined()
    expect(await checkToolsOffNow(db)).toEqual(['shipbob'])
    expect(await auditLines()).toEqual([[ADMIN, 'shipbob']])
  })

  it("another Admin's switch between the read and the write is a conflict, and their switch stands", async () => {
    const racing: ToolDeps['checkOff'] = {
      read: async () => {
        const before = await checkOff.read()
        expect(await checkOff.write(['gorgias'], before.rev, { actorId: OTHER_ADMIN, requestId: 'req-race', nowMs: NOW })).toBe('ok')
        return before
      },
      write: checkOff.write,
    }
    const r = await update({ routine_id: check, tools_off: ['stripe'] }, scope(ADMIN), { checkOff: racing })
    expect(refused(r)).toEqual([true, 'conflict', CHECK_TOOLS_TEXTS.conflict])
    expect(await checkToolsOffNow(db)).toEqual(['gorgias'])
  })
})

describe('who may not switch a tool, and what is not a switch', () => {
  const unchanged = async () => {
    expect(await stored()).toBeNull()
    expect(await auditLines()).toEqual([])
  }

  it("a Member's ask is refused in plain words by the store's own Admin rule, on or off, and nothing is written", async () => {
    for (const args of [{ tools_off: ['stripe'] }, { tools_on: ['stripe'] }]) {
      const r = await update({ routine_id: check, ...args }, scope(MEMBER))
      expect(refused(r)).toEqual([true, 'not_allowed', 'Only an admin can choose which tools the store check reads. Nothing changed. Tell the person they need an admin to do this.'])
    }
    await unchanged()
    // The set an Admin left stays when a Member asks to bring a tool back.
    await update({ routine_id: check, tools_off: ['stripe'] }, scope(ADMIN))
    await update({ routine_id: check, tools_on: ['stripe'] }, scope(MEMBER))
    expect(await checkToolsOffNow(db)).toEqual(['stripe'])
  })

  it("a turn that isn't the person's own message switches nothing, an Admin's included; a routine's own run can't either", async () => {
    const resumed = await update({ routine_id: check, tools_off: ['stripe'] }, scope(ADMIN, { personAsking: undefined }))
    expect(refused(resumed)).toEqual([true, 'not_allowed', CHECK_TOOLS_TEXTS.person])
    const run = await update({ routine_id: check, tools_off: ['stripe'] }, scope(SYSTEM_MEMBER_ID))
    expect([run.isError, (run.structuredContent as { error: string }).error]).toEqual([true, 'forbidden'])
    await unchanged()
  })

  it('only the built-in store check has the list, and a switch is a call of its own: with a schedule edit neither lands', async () => {
    expect(refused(await update({ routine_id: team, tools_off: ['stripe'] }, scope(ADMIN)))).toEqual([true, 'invalid', CHECK_TOOLS_TEXTS.notCheck])
    for (const more of [{ time: '07:00' }, { enabled: false }, { missed: 'catch_up' }, { days: 'weekdays' }]) {
      expect(refused(await update({ routine_id: check, tools_off: ['stripe'], ...more }, scope(ADMIN))), JSON.stringify(more)).toEqual([true, 'invalid', CHECK_TOOLS_TEXTS.alone])
    }
    await unchanged()
    const row = (await readRoutine(db, check))!
    expect([row.rev, row.hour, row.enabled, row.missed]).toEqual([1, 6, 1, 'skip'])
  })

  it('a tool named twice, in one list or across the two, is refused: nothing is stored and no audit line is written', async () => {
    for (const args of [{ tools_off: ['stripe', 'stripe'] }, { tools_on: ['klaviyo', 'stripe', 'klaviyo'] }, { tools_off: ['stripe'], tools_on: ['stripe'] }]) {
      expect(refused(await update({ routine_id: check, ...args }, scope(ADMIN))), JSON.stringify(args)).toEqual([true, 'invalid', 'Give each tool once: never twice in a list, and never in both "tools_off" and "tools_on".'])
    }
    await unchanged()
  })

  it('a routine that is not there is not found, and nothing is stored', async () => {
    expect(refused(await update({ routine_id: 'rt_none', tools_off: ['stripe'] }, scope(ADMIN))).slice(0, 2)).toEqual([true, 'not_found'])
    await unchanged()
  })

  it('the input takes only the tools the check can leave out: never Shopify, an unknown name or an empty list', () => {
    const input = TOOL_HANDLERS.get('routine_update')!.input
    for (const bad of [['shopify'], ['slack'], [], ['stripe', 7]]) {
      expect(input.safeParse({ routine_id: check, tools_off: bad }).success, JSON.stringify(bad)).toBe(false)
      expect(input.safeParse({ routine_id: check, tools_on: bad }).success, JSON.stringify(bad)).toBe(false)
    }
    expect(input.safeParse({ routine_id: check, tools_off: [...CHECK_OFF_TOOLS] }).success).toBe(true)
  })

  it('a server wired without the door fails loud instead of answering as if it switched', async () => {
    await expect(update({ routine_id: check, tools_off: ['stripe'] }, scope(ADMIN), {})).rejects.toThrow("nothing to switch the store check's tools with")
    await unchanged()
  })
})

describe("the door a tool is handed in place of the settings store", () => {
  it('is a read and a write of this one setting: the write takes the tools, a revision and who writes, never a key, an owner or a scope', async () => {
    expect(Object.keys(checkOff).sort()).toEqual(['read', 'write'])
    expect([checkOff.read.length, checkOff.write.length]).toEqual([0, 3])
    // Another brand setting beside it is neither read nor written through the door.
    await db.prepare("INSERT INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES ('brand', 'g:mode', '\"list\"', 4, 0, 'm_system', 'test') ON CONFLICT (owner, key) DO UPDATE SET value_json = excluded.value_json, rev = 4").run()
    expect(await checkOff.read()).toEqual({ off: [], rev: 0 })
    expect(await checkOff.write(['klaviyo', 'stripe', 'klaviyo'], 0, { actorId: ADMIN, requestId: 'req-door', nowMs: NOW })).toBe('ok')
    // Stored as the setting takes it: each tool once, in the check's order.
    expect(await checkOff.read()).toEqual({ off: ['stripe', 'klaviyo'], rev: 1 })
    expect(await db.prepare("SELECT value_json, rev FROM settings WHERE owner = 'brand' AND key = 'g:mode'").first()).toEqual({ value_json: '"list"', rev: 4 })
    expect(await checkOff.write(['stripe'], 0, { actorId: ADMIN, requestId: 'req-door-2', nowMs: NOW })).toBe('conflict')
    expect(await checkOff.write([], 1, { actorId: MEMBER, requestId: 'req-door-3', nowMs: NOW })).toBe('not_admin')
    expect(await checkOff.read()).toEqual({ off: ['stripe', 'klaviyo'], rev: 1 })
  })
})

describe('routine_list says which tools the check leaves out', () => {
  const list = async () => {
    const h = TOOL_HANDLERS.get('routine_list')!
    return h.call(h.input.parse({}), scope(ADMIN), { db, checkOff })
  }
  const listed = (r: ToolResult, id: string) => (r.structuredContent as { routines: Record<string, unknown>[] }).routines.find(x => x.routine_id === id)!

  it('names the switched-off tools on the check alone, in words and in data, and an empty list when it reads every tool', async () => {
    expect(listed(await list(), check).tools_off).toEqual([])
    await update({ routine_id: check, tools_off: ['klaviyo', 'stripe'] }, scope(ADMIN))
    const r = await list()
    expect(listed(r, check).tools_off).toEqual(['stripe', 'klaviyo'])
    expect(text(r)).toContain('- Store check: ')
    expect(text(r).split('\n').find(l => l.startsWith('- Store check'))).toMatch(/; leaves out Stripe, Klaviyo[ ;(]/)
    // A team routine has no such list: it uses every tool.
    expect(listed(r, team)).not.toHaveProperty('tools_off')
    expect(text(r).split('\n').find(l => !l.startsWith('- Store check') && l.startsWith('- '))).not.toContain('leaves out')
  })
})
