// The eval door's fix start: what a Today card leaves for its button. A fix is started through the product's own route
// (179), which reads the card's kind from its stored item, so the door plants one item of the kind, on an ended slot of
// the store check that no page shows (claimed long before any real check), and takes both away after the repeat with the
// fix they started. One item at a time, under fixed ids: a run that was killed is cleared by the next one's plant. No Node
// import: a server test runs it on a real D1 (server/today/fix-door.test.ts).
import { PROBLEM_KINDS } from '../../shared/contract/today-kinds.ts'
import type { ProblemKey } from '../../shared/contract/today-kinds.ts'
import type { TodayItem } from '../../shared/contract/today.ts'
import { DoorRefusal, sqlString } from './sql.ts'
import type { RunSql } from './sql.ts'

/** The planted card's id: a shape route 179 takes, and one no real card has. */
export const EVAL_FIX_ITEM = `p_evalFixItem${'0'.repeat(11)}`
const SLOT = 'eval-fix'

export interface FixDoor {
  /** Plants a card of `kind` in place of any other the door planted, and gives its id. */
  plant(kind: ProblemKey): Promise<string>
  /** Takes away the card, its slot and the fixes started from it. Read back: anything left is a DoorRefusal. */
  clear(): Promise<void>
}

export function createFixDoor(run: RunSql): FixDoor {
  const id = sqlString(EVAL_FIX_ITEM)
  const slot = sqlString(SLOT)
  const clear = async (): Promise<void> => {
    await run(`DELETE FROM today_fixes WHERE item_id = ${id}`)
    await run(`DELETE FROM today_items WHERE id = ${id}`)
    await run(`DELETE FROM routine_slots WHERE slot_key = ${slot}`)
    const left = (await run(`SELECT (SELECT COUNT(*) FROM today_fixes WHERE item_id = ${id}) + (SELECT COUNT(*) FROM today_items WHERE id = ${id}) + (SELECT COUNT(*) FROM routine_slots WHERE slot_key = ${slot}) AS n`))[0]
    if (Number(left?.n) !== 0) throw new DoorRefusal(`the planted fix is not cleared: ${JSON.stringify(left)}`)
  }
  return {
    clear,
    async plant(kind) {
      if (!Object.hasOwn(PROBLEM_KINDS, kind)) throw new DoorRefusal('not a kind of problem')
      const { area, sevs, name } = PROBLEM_KINDS[kind]
      // Whole as the check stores one: Today shows the card of every open fix, and one it can't read takes the page down.
      const item: TodayItem = {
        id: EVAL_FIX_ITEM, key: kind, sev: sevs[0], area, title: name, sub: '', cost: null, costNote: '', next: name, found: [], sources: [], since: null,
        foundAt: { iso: new Date(1).toISOString(), ms: 1 }, routineRun: SLOT,
      }
      await clear()
      await run(
        `INSERT INTO routine_slots (slot_key, routine_id, kind, local_date, tz, due_at_ms, deadline_ms, state, chat_id, client_key, prompt_text, submit_json, routine_rev, creator_id, claimed_at_ms, ended_at_ms)
         VALUES (${slot}, 'routine-morning-check', 'manual', '2000-01-01', 'UTC', 1, 1, 'ended', ${slot}, ${slot}, '', '{}', 1, 'm_system', 1, 1)`,
      )
      await run(`INSERT INTO today_items (id, key, local_date, slot_key, claimed_at_ms, run_id, item_json, created_at_ms) VALUES (${id}, ${sqlString(kind)}, '2000-01-01', ${slot}, 1, ${slot}, ${sqlString(JSON.stringify(item))}, 1)`)
      return EVAL_FIX_ITEM
    },
  }
}
