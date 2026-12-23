// The eval's fix start on a real D1 (evals/targets/fix-door.ts). Ways it can fail, written first:
//  1. the planted card starts no fix, starts one of another kind, or its task isn't a fix's (so `propose_fix` is missing);
//  2. the planted card shows on Today, or breaks the page while its fix is open;
//  3. the card, its slot or its fix outlives the repeat, or a killed run's stops the next one;
//  4. the door takes away something it didn't make;
//  5. the low stock card's plan isn't the one its task grades, or it outlives the repeat.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { DoorRefusal } from '../../evals/targets/sql.ts'
import type { RunSql } from '../../evals/targets/sql.ts'
import { createFixDoor, EVAL_FIX_ITEM, PLANTED_STOCK } from '../../evals/targets/fix-door.ts'
import { TodayItemIdSchema } from '../../shared/contract/audit.ts'
import { lineOf } from '../../shared/reorder.ts'
import { KIND_KEYS } from '../../shared/contract/today-kinds.ts'
import { newestStockRead } from '../stock/plan.ts'
import { isFixTask } from './fixes.ts'
import { brandZone } from './result.ts'
import { todayStore } from './store.ts'
import { addSlot } from './test-kit.ts'

const db = env.DB
const ANA = 'm_fixdoor_ana'
const NOW = Date.parse('2026-06-01T15:00:00Z')
const run: RunSql = async sql => (await db.prepare(sql).all<Record<string, unknown>>()).results
const door = createFixDoor(run)
const today = todayStore({ db, tasks: { busyChats: async () => [] } })
const count = async (table: string) => Number((await run(`SELECT COUNT(*) AS n FROM ${table}`))[0]!.n)
const start = async () => {
  const r = await today.startFix(EVAL_FIX_ITEM, { actorId: ANA, requestId: 'req_door', nowMs: NOW })
  if (!('fix' in r)) throw new Error(`not started: ${JSON.stringify(r)}`)
  return r.fix
}

beforeEach(async () => {
  await db.batch(['today_fixes', 'today_aside', 'today_items', 'tool_calls', 'routine_slots'].map(t => db.prepare(`DELETE FROM ${t}`)))
  await db.prepare("INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES (?, 'person', 'member', 'active', 'Ana', 1) ON CONFLICT (id) DO NOTHING").bind(ANA).run()
})

describe('the planted card', () => {
  it.each(KIND_KEYS)('starts the fix of %s, in a task of the person\'s own', async kind => {
    expect(TodayItemIdSchema.safeParse(await door.plant(kind)).success).toBe(true)
    const fix = await start()
    expect(fix).toMatchObject({ kind, startedBy: ANA, send: true })
    expect(await isFixTask(db, fix.chatId)).toBe(true)
  })

  it('is no card of Today\'s until its fix is open, and Today still reads then', async () => {
    await addSlot({ claimed: NOW - 1000, kind: 'manual', state: 'ended', ended: NOW - 500, text: 'found' })
    await door.plant('open-returns')
    expect((await today.read(NOW, false, ANA)).items.map(i => i.id)).not.toContain(EVAL_FIX_ITEM)
    await start()
    expect((await today.read(NOW, false, ANA)).items.map(i => i.id)).toContain(EVAL_FIX_ITEM)
  })

  it('goes with its slot and its fix, a killed run\'s too, and nothing else does', async () => {
    const other = await addSlot({ claimed: NOW - 1000, kind: 'manual', state: 'ended', ended: NOW - 500, text: 'found' })
    await door.plant('open-returns')
    await start()
    // No clear: the next plant starts from an open fix of a killed run.
    await door.plant('unpaid-orders')
    expect([await count('today_fixes'), await count('today_items')]).toEqual([0, 1])
    expect((await start()).kind).toBe('unpaid-orders')
    await door.clear()
    expect([await count('today_fixes'), await count('today_items')]).toEqual([0, 0])
    expect((await run('SELECT slot_key FROM routine_slots')).map(r => r.slot_key)).toEqual([other.key])
  })

  it('a clear that leaves something is loud, and a kind that isn\'t one is refused', async () => {
    const leaky = createFixDoor(async sql => (sql.startsWith('DELETE FROM today_fixes') ? [] : run(sql)))
    await door.plant('open-returns')
    await start()
    await expect(leaky.clear()).rejects.toThrow(DoorRefusal)
    await expect(door.plant('toString' as never)).rejects.toThrow(DoorRefusal)
  })

  it('of low stock brings the plan its task grades, and takes it away with the card (failure 5)', async () => {
    const plan = async () => {
      const read = await newestStockRead(db, await brandZone(db))
      return read && read.variants.map(v => lineOf(read.today, v)).filter(l => l.due).map(l => [l.line.title, l.line.quantity, l.line.supplier, l.line.missing]).sort()
    }
    await run("INSERT INTO product_supply (variant_id, fact, value_json, set_by, set_at_ms) VALUES ('gid://shopify/ProductVariant/99', 'pack_size', '6', 'm_system', 1)")
    await door.plant('low-stock')
    expect(await plan()).toEqual([['Lite Fleece', 100, PLANTED_STOCK.supplier, []], ['Lite Gaiters', 84, PLANTED_STOCK.supplier, []]])
    // A killed run's plan goes with the next card.
    await door.plant('open-returns')
    expect(await plan()).toBeNull()
    expect((await run('SELECT variant_id FROM product_supply')).map(r => r.variant_id)).toEqual(['gid://shopify/ProductVariant/99'])
  })
})
