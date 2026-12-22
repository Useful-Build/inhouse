// A fix belongs to its problem (`today_fixes`), on the real D1 and the real store. Ways it can fail, written first:
//  1. two clicks, or two people at once, make two open fixes of one kind, or a task with no fix behind it;
//  2. an open fix isn't on Today: the newest check didn't find its kind, the day turned, today's check failed, or its
//     card was set aside before it was started; or it is there twice, or among yesterday's cards;
//  3. someone else sees the task's id;
//  4. a fix at work or waiting for a person is taken over, or a stopped one can't be;
//  5. setting the card aside leaves its fix open;
//  6. a kind shows twice: a card its fix's set-aside left behind beside the one a check found, or beside the next fix's;
//  7. a problem found again after its fix closed stays out of To do; or one a check read before the close, or couldn't
//     read since, comes back; whichever day's card the fix was started from;
//  8. an answered fix reads as stopped, holds its kind past the next check that finds it, or is lost once its agent goes on.
// The model here is the test's own: who holds each kind, whether their agent is at work, what closed and what each check
// saw and when it began, from the steps alone.
import { fc, test } from '@fast-check/vitest'
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect } from 'vitest'
import { PROBLEM_KINDS, TodayAnswerSchema } from '../../shared/contract/today.ts'
import type { ProblemKey } from '../../shared/contract/today.ts'
import { runs } from '../../shared/testing/prop-runs.ts'
import { settleFix } from './fix-close.ts'
import { STARTING_MS } from './fixes.ts'
import { itemId } from './ids.ts'
import { carryForward, itemUpsert } from './result.ts'
import { todayStore } from './store.ts'
import { ROUTINE, addSlot } from './test-kit.ts'

const db = env.DB
const PEOPLE = ['m_fix_ana', 'm_fix_bo'] as const
type Who = (typeof PEOPLE)[number]
const KINDS = ['late-orders', 'oversold'] as const satisfies readonly ProblemKey[]
type Kind = (typeof KINDS)[number]
const DAY = 86_400_000
const START = Date.parse('2026-06-01T15:00:00Z')
const dateOf = (ms: number) => new Date(ms).toISOString().slice(0, 10)

/** The tasks whose agent is at work, as the BrandAgent would say. */
const busy = new Set<string>()
const agent = { busyChats: async (ids: string[]) => ids.filter(id => busy.has(id)) }
const today = todayStore({ db, tasks: agent })

/** A gap in the reads of one kind and not the other's. */
const GAP: Record<Kind, string> = { 'late-orders': 'orders', oversold: 'products' }
/** What a check said of a kind: found it, found it past the cap, couldn't read it, or read it and didn't find it. */
type Saw = 'found' | 'more' | 'unread' | 'clear'

/** A check that began at `claimed` and is saved now, as the check's end stores one. */
async function check(claimed: number, nowMs: number, saw: Record<Kind, Saw>, failure: string | null): Promise<void> {
  const date = dateOf(claimed)
  const slot = await addSlot({ claimed, kind: 'manual', localDate: date, state: 'ended', failure, ended: nowMs, text: 'found' })
  if (failure !== null) return
  const end = { slot_key: slot.key, routine_id: ROUTINE, local_date: date, claimed_at_ms: claimed }
  const of = (what: Saw) => KINDS.filter(k => saw[k] === what)
  for (const key of of('found')) {
    const item = {
      id: await itemId(key, date), key, sev: PROBLEM_KINDS[key].sevs[0], area: PROBLEM_KINDS[key].area, title: key, sub: '', cost: null, costNote: '', next: 'Next', found: [], sources: [],
      since: null, foundAt: { iso: new Date(nowMs).toISOString(), ms: nowMs }, routineRun: slot.runId,
    }
    await itemUpsert(db, end, slot.runId, item, nowMs).run()
  }
  await carryForward(db, end, of('unread').map(k => GAP[k]), of('more'))?.run()
}

type Step =
  | { do: 'start'; who: Who; kind: Kind; old: boolean }
  | { do: 'both'; kind: Kind }
  | { do: 'stop' | 'finish' | 'sent' | 'write' | 'ask' | 'answer' | 'delete' | 'aside'; kind: Kind }
  | { do: 'check'; saw: Record<Kind, Saw>; early: boolean; failed: boolean }
  | { do: 'midnight' }
const kind = fc.constantFrom(...KINDS)
const saw = fc.constantFrom<Saw>('found', 'found', 'more', 'unread', 'clear')
const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ do: fc.constant('start' as const), who: fc.constantFrom(...PEOPLE), kind, old: fc.boolean() }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant('both' as const), kind }) },
  { weight: 8, arbitrary: fc.record({ do: fc.constantFrom('stop' as const, 'finish' as const, 'finish' as const, 'sent' as const, 'sent' as const, 'write' as const, 'ask' as const, 'answer' as const, 'delete' as const, 'aside' as const), kind }) },
  { weight: 5, arbitrary: fc.record({ do: fc.constant('check' as const), saw: fc.record({ 'late-orders': saw, oversold: saw }), early: fc.boolean(), failed: fc.integer({ min: 0, max: 3 }).map(x => x === 0) }) },
  { weight: 1, arbitrary: fc.constant({ do: 'midnight' as const }) },
)

beforeEach(async () => {
  await db.batch(PEOPLE.map(id => db.prepare("INSERT OR IGNORE INTO members (id, kind, role, status, name, created_at_ms) VALUES (?, 'person', 'member', 'active', ?, 1)").bind(id, id)))
})
async function clean(): Promise<void> {
  busy.clear()
  await db.batch(['today_fixes', 'today_aside', 'today_items', 'tool_calls', 'routine_slots', 'activity_lines', 'questions', 'outbox_actions'].map(t => db.prepare(`DELETE FROM ${t}`)))
  await db.prepare('DELETE FROM chats WHERE owner_id IN (?, ?)').bind(...PEOPLE).run()
}

/** Who holds a kind in the model, their task, what it's doing and when its last turn answered with nothing proposed. */
interface Held { by: Who; chat: string; doing: 'working' | 'waiting' | 'answered' | 'stopped'; answeredAt: number | null; gone: boolean }
/** The newest check with a result: when it began, and each kind on Today from it with when a check that found it began. */
interface Shown { date: string; claimed: number; kinds: Map<Kind, number> }

describe('a problem and its one fix', () => {
  test.prop([fc.array(step, { minLength: 4, maxLength: 14 })], { numRuns: runs('default') })('any order of starts, stops, days and checks', async steps => {
    await clean()
    let now = START
    let q = 0
    await check(now, now, { 'late-orders': 'found', oversold: 'found' }, null)
    let shown: Shown = { date: dateOf(now), claimed: now, kinds: new Map(KINDS.map(k => [k, now])) }
    let lastClaim = now
    const closed: { kind: Kind; chat: string; atMs: number }[] = []
    const asides = new Set<string>()
    const first = Object.fromEntries(await Promise.all(KINDS.map(async k => [k, await itemId(k, dateOf(START))] as const))) as Record<Kind, string>
    const held = new Map<Kind, Held>()

    const start = (who: Who, item: string) => today.startFix(item, { actorId: who, requestId: `req_${++q}`, nowMs: now })
    const took = (k: Kind, by: Who, chat: string) => { held.set(k, { by, chat, doing: 'working', answeredAt: null, gone: false }); busy.add(chat) }
    /** The id of the card Today has for the kind now, or the first day's (a stale tab). */
    const cardOf = async (k: Kind, old: boolean) => {
      return old ? first[k] : (await today.read(now)).items.find(i => i.title === k)?.id ?? first[k]
    }

    for (const s of steps) {
      now += STARTING_MS
      switch (s.do) {
        case 'start': {
          const h = held.get(s.kind)
          const r = await start(s.who, await cardOf(s.kind, s.old))
          if ('refused' in r) throw new Error('refused')
          if (h === undefined) took(s.kind, s.who, 'fix' in r ? r.fix.chatId : '')
          else if (h.doing === 'answered') {
            // Over, whoever started it: the next press is a new fix, in a new task.
            expect(r).toMatchObject({ fix: { startedBy: s.who, send: true } })
            if ('fix' in r) { expect(r.fix.chatId).not.toBe(h.chat); took(s.kind, s.who, r.fix.chatId) }
          } else if (h.by === s.who && !h.gone) {
            // Their own: the same task always, and a new turn only when it had stopped.
            expect(r).toMatchObject({ fix: { chatId: h.chat, startedBy: s.who, send: h.doing === 'stopped' } })
            if (h.doing === 'stopped') took(s.kind, s.who, h.chat)
          }
          else if (h.doing === 'stopped') {
            expect(r).toMatchObject({ fix: { startedBy: s.who } })
            if ('fix' in r) { expect(r.fix.chatId).not.toBe(h.chat); took(s.kind, s.who, r.fix.chatId) }
          } else expect(r).toMatchObject({ taken: { by: h.by, state: h.doing, taskId: null } })
          break
        }
        case 'both': {
          if (held.has(s.kind)) break
          const all = await Promise.all([start(PEOPLE[0], first[s.kind]), start(PEOPLE[0], first[s.kind]), start(PEOPLE[1], first[s.kind])])
          const [won, ...more] = [...new Map(all.flatMap(r => ('fix' in r ? [[r.fix.chatId, r.fix] as const] : []))).values()]
          expect(more).toEqual([])
          took(s.kind, won!.startedBy as Who, won!.chatId)
          break
        }
        case 'stop': case 'finish': case 'sent': case 'write': case 'ask': case 'answer': case 'delete': case 'aside': {
          const h = held.get(s.kind)
          if (s.do === 'aside') {
            const id = await cardOf(s.kind, false)
            const rev = (await db.prepare('SELECT rev FROM today_aside WHERE item_id = ?').bind(id).first<number>('rev')) ?? 0
            expect(await today.setAside({ id, reason: 'dismissed', ifRev: rev }, { actorId: PEOPLE[1], requestId: `req_${++q}`, nowMs: now })).toHaveProperty('ok')
            if (h) busy.delete(h.chat)
            held.delete(s.kind)
            asides.add(id)
            break
          }
          if (!h || h.gone) break
          if (s.do === 'write') {
            // The person goes on in the task, whatever its card says.
            if (h.doing !== 'waiting') { h.doing = 'working'; busy.add(h.chat) }
            break
          }
          busy.delete(h.chat)
          if (s.do === 'ask' && h.doing !== 'waiting') {
            await db.prepare(`INSERT INTO questions (id, chat_id, turn_id, tool_use_id, asked_of, asked_as, question, options_json, state, created_at_ms, expires_at_ms)
              VALUES (?, ?, 't', ?, ?, 'owner', 'Which?', '[]', 'open', 1, 9e15)`).bind(`q_${String(++q).padStart(22, '0')}`, h.chat, `tu_${q}`, h.by).run()
            h.doing = 'waiting'
          } else if (s.do === 'answer' && h.doing === 'waiting') {
            await db.prepare("UPDATE questions SET state = 'closed', ended_at_ms = 1 WHERE chat_id = ? AND state = 'open'").bind(h.chat).run()
            h.doing = 'working'
            busy.add(h.chat)
          } else if (s.do === 'delete') {
            await db.prepare('UPDATE chats SET deleted_at_ms = 1 WHERE id = ?').bind(h.chat).run()
            Object.assign(h, { doing: h.answeredAt === null ? 'stopped' : 'answered', gone: true })
          } else if (s.do === 'sent') {
            if (h.doing !== 'working') break
            await db.prepare(
              `INSERT INTO outbox_actions (id, rev, state, verdict, origin, via, asked_by, approver, chat_id, account_id, account_gen, operation, policy_rev, scope_json, scope_key,
                 args_json, payload_hash, records, units, card_json, report, final_at_ms, expires_at_ms, created_at_ms, updated_at_ms)
               VALUES (?, 1, 'sent', 'ask', 'chat', 'tool', ?, ?, ?, 'shopify:store', 1, 'shopify.order.tag_add', 1, '{}', 'k', '{}', ?, 1, 1, '{}', 'tool', ?, 9e15, ?, ?)`,
            ).bind(`ac_${++q}`, h.by, h.by, h.chat, `h_${q}`, now, now, now).run()
            expect(await settleFix(db, h.chat, true, agent, now)).toBe(true)
            closed.push({ kind: s.kind, chat: h.chat, atMs: now })
            held.delete(s.kind)
          } else if (h.doing === 'working') {
            // Its turn ended: well, with nothing proposed, or not.
            h.answeredAt = s.do === 'finish' ? now : null
            await settleFix(db, h.chat, s.do === 'finish', agent, now)
            h.doing = s.do === 'finish' ? 'answered' : 'stopped'
          }
          break
        }
        case 'check': {
          // An early one began before the step before it, and is saved after.
          const claimed = Math.max(lastClaim + 1, s.early ? now - 3 * STARTING_MS : now)
          lastClaim = claimed
          await check(claimed, now, s.saw, s.failed ? 'sdk_error' : null)
          if (s.failed) break
          const earlier = shown.date === dateOf(claimed) ? shown.kinds : new Map<Kind, number>()
          shown = { date: dateOf(claimed), claimed, kinds: new Map(KINDS.flatMap(k => {
            const at = s.saw[k] === 'found' || (s.saw[k] === 'more' && earlier.has(k)) ? claimed : s.saw[k] === 'unread' ? earlier.get(k) : undefined
            return at === undefined ? [] : [[k, at] as const]
          })) }
          break
        }
        case 'midnight': now += DAY; break
      }

      // What holds after every step, for each viewer, once the starting moment is over.
      now += STARTING_MS
      const rows = (await db.prepare('SELECT kind, chat_id FROM today_fixes WHERE closed_at_ms IS NULL').all<{ kind: Kind; chat_id: string }>()).results
      expect(rows.map(r => [r.kind, r.chat_id]).sort()).toEqual([...held].map(([k, h]) => [k, h.chat]).sort())
      const tasks = (await db.prepare("SELECT COUNT(*) AS n FROM chats c WHERE NOT EXISTS (SELECT 1 FROM today_fixes f WHERE f.chat_id = c.id) AND c.owner_id IN (?, ?)").bind(...PEOPLE).first<number>('n'))!
      expect(tasks, 'a task with no fix').toBe(0)
      // Today reads the newest check with a result of today or the day before.
      const seenBy = shown.date === dateOf(now) || shown.date === dateOf(now - DAY) ? shown : null
      const onCard = new Map([...held].filter(([k, h]) => {
        if (h.doing !== 'answered') return true
        const found = seenBy?.kinds.get(k)
        return (found ?? seenBy?.claimed ?? 0) <= h.answeredAt!
      }))
      const covers = (k: Kind) => !onCard.has(k) && closed.some(c => c.kind === k && c.atMs > now - DAY && c.atMs >= seenBy!.kinds.get(k)!)
      const toDo: Kind[] = []
      for (const k of KINDS) if (onCard.has(k) || (seenBy?.kinds.has(k) && !asides.has(await itemId(k, seenBy.date)) && !covers(k))) toDo.push(k)
      await Promise.all(PEOPLE.map(async viewer => {
        const answer = TodayAnswerSchema.parse(await today.read(now, false, viewer))
        const shown = [...answer.items, ...answer.handled.map(h => h.item), ...answer.previous].filter(i => !i.id.startsWith('p_check_')).map(i => i.title)
        expect(new Set(shown).size, `one card per kind: ${shown.join(', ')}`).toBe(shown.length)
        const seen = Object.entries(answer.fixes ?? {}).map(([id, f]) => {
          const cards = answer.items.filter(i => i.id === id)
          expect(cards, `the card of ${id}`).toHaveLength(1)
          expect(answer.previous.some(p => p.id === id)).toBe(false)
          expect(answer.handled.some(h => h.item.id === id)).toBe(false)
          expect(answer.items.filter(i => i.title === cards[0]!.title), 'one card of the kind').toHaveLength(1)
          return [cards[0]!.title, { state: f.state, by: f.by, taskId: f.taskId }]
        })
        expect(Object.fromEntries(seen)).toEqual(Object.fromEntries([...onCard].map(([k, h]) => [k, { state: h.doing, by: h.by, taskId: h.by === viewer && !h.gone ? h.chat : null }])))
        const over = answer.fixed!.flatMap(f => f.cardId ?? [])
        expect([...answer.items, ...answer.previous].filter(i => !i.id.startsWith('p_check_') && !over.includes(i.id)).map(i => i.title).sort(), 'to do').toEqual(toDo.toSorted())
        // Each stays in Handled for its day, found again or not.
        expect(answer.fixed!.map(f => f.closedAt.ms).sort()).toEqual(closed.map(c => c.atMs).filter(ms => ms > now - DAY).sort())
      }))
    }
  }, 120_000)
})
