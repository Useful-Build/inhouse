// A fix belongs to its problem (`today_fixes`), on the real D1 and the real store. Ways it can fail, written first:
//  1. two clicks, or two people at once, make two open fixes of one kind, or a task with no fix behind it;
//  2. an open fix isn't on Today: the newest check didn't find its kind, the day turned, today's check failed, or its
//     card was set aside before it was started; or it is there twice, or among yesterday's cards;
//  3. someone else sees the task's id;
//  4. a fix at work or waiting for a person is taken over, or a stopped one can't be;
//  5. setting the card aside leaves its fix open;
//  6. a kind shows twice: a card its fix's set-aside left behind beside the one a check found, or beside the next fix's.
// The model here is the test's own: who holds each kind and whether their agent is at work, from the steps alone.
import { fc, test } from '@fast-check/vitest'
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect } from 'vitest'
import { PROBLEM_KINDS, TodayAnswerSchema } from '../../shared/contract/today.ts'
import type { ProblemKey } from '../../shared/contract/today.ts'
import { runs } from '../../shared/testing/prop-runs.ts'
import { STARTING_MS } from './fixes.ts'
import { itemId } from './ids.ts'
import { todayStore } from './store.ts'
import { addSlot } from './test-kit.ts'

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
const today = todayStore({ db, tasks: { busyChats: async ids => ids.filter(id => busy.has(id)) } })

async function check(nowMs: number, kinds: readonly Kind[], failure: string | null): Promise<void> {
  const date = dateOf(nowMs)
  const slot = await addSlot({ claimed: nowMs, kind: 'manual', localDate: date, state: 'ended', failure, ended: nowMs, text: 'found' })
  if (failure !== null) return
  for (const key of kinds) {
    const id = await itemId(key, date)
    const item = {
      id, key, sev: PROBLEM_KINDS[key].sevs[0], area: PROBLEM_KINDS[key].area, title: key, sub: '', cost: null, costNote: '', next: 'Next', found: [], sources: [],
      since: null, foundAt: { iso: new Date(nowMs).toISOString(), ms: nowMs }, routineRun: slot.runId,
    }
    await db.prepare(
      `INSERT INTO today_items (id, key, local_date, slot_key, claimed_at_ms, run_id, item_json, created_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET slot_key = excluded.slot_key, claimed_at_ms = excluded.claimed_at_ms`,
    ).bind(id, key, date, slot.key, nowMs, slot.runId, JSON.stringify(item), nowMs).run()
  }
}

type Step =
  | { do: 'start'; who: Who; kind: Kind; old: boolean }
  | { do: 'both'; kind: Kind }
  | { do: 'stop' | 'ask' | 'answer' | 'delete' | 'aside'; kind: Kind }
  | { do: 'check'; kinds: Kind[]; failed: boolean }
  | { do: 'midnight' }
const kind = fc.constantFrom(...KINDS)
const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ do: fc.constant('start' as const), who: fc.constantFrom(...PEOPLE), kind, old: fc.boolean() }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant('both' as const), kind }) },
  { weight: 5, arbitrary: fc.record({ do: fc.constantFrom('stop' as const, 'ask' as const, 'answer' as const, 'delete' as const, 'aside' as const), kind }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant('check' as const), kinds: fc.uniqueArray(kind), failed: fc.boolean() }) },
  { weight: 1, arbitrary: fc.constant({ do: 'midnight' as const }) },
)

beforeEach(async () => {
  await db.batch(PEOPLE.map(id => db.prepare("INSERT OR IGNORE INTO members (id, kind, role, status, name, created_at_ms) VALUES (?, 'person', 'member', 'active', ?, 1)").bind(id, id)))
})
async function clean(): Promise<void> {
  busy.clear()
  await db.batch(['today_fixes', 'today_aside', 'today_items', 'tool_calls', 'routine_slots', 'activity_lines', 'questions'].map(t => db.prepare(`DELETE FROM ${t}`)))
  await db.prepare('DELETE FROM chats WHERE owner_id IN (?, ?)').bind(...PEOPLE).run()
}

/** Who holds a kind in the model, their task and what it's doing. */
interface Held { by: Who; chat: string; doing: 'working' | 'waiting' | 'stopped'; gone: boolean }

describe('a problem and its one fix', () => {
  test.prop([fc.array(step, { minLength: 4, maxLength: 14 })], { numRuns: runs('default') })('any order of starts, stops, days and checks', async steps => {
    await clean()
    let now = START
    let q = 0
    await check(now, KINDS, null)
    const first = Object.fromEntries(await Promise.all(KINDS.map(async k => [k, await itemId(k, dateOf(START))] as const))) as Record<Kind, string>
    const held = new Map<Kind, Held>()

    const start = (who: Who, item: string) => today.startFix(item, { actorId: who, requestId: `req_${++q}`, nowMs: now })
    const took = (k: Kind, by: Who, chat: string) => { held.set(k, { by, chat, doing: 'working', gone: false }); busy.add(chat) }
    /** The id of the card Today has for the kind now, or the first day's (a stale tab). */
    const cardOf = async (k: Kind, old: boolean) => {
      const answer = await today.read(now)
      return old ? first[k] : answer.items.find(i => i.title === k)?.id ?? first[k]
    }

    for (const s of steps) {
      now += STARTING_MS
      switch (s.do) {
        case 'start': {
          const h = held.get(s.kind)
          const r = await start(s.who, await cardOf(s.kind, s.old))
          if ('refused' in r) throw new Error('refused')
          if (h === undefined) took(s.kind, s.who, 'fix' in r ? r.fix.chatId : '')
          else if (h.by === s.who && !h.gone) {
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
        case 'stop': case 'ask': case 'answer': case 'delete': case 'aside': {
          const h = held.get(s.kind)
          if (s.do === 'aside') {
            const id = await cardOf(s.kind, false)
            const rev = (await db.prepare('SELECT rev FROM today_aside WHERE item_id = ?').bind(id).first<number>('rev')) ?? 0
            expect(await today.setAside({ id, reason: 'dismissed', ifRev: rev }, { actorId: PEOPLE[1], requestId: `req_${++q}`, nowMs: now })).toHaveProperty('ok')
            if (h) busy.delete(h.chat)
            held.delete(s.kind)
            break
          }
          if (!h || h.gone) break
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
            Object.assign(h, { doing: 'stopped', gone: true })
          } else if (h.doing !== 'waiting') h.doing = 'stopped'
          break
        }
        case 'check': await check(now, s.kinds, s.failed ? 'sdk_error' : null); break
        case 'midnight': now += DAY; break
      }

      // What holds after every step, for each viewer, once the starting moment is over.
      now += STARTING_MS
      const rows = (await db.prepare('SELECT kind, chat_id FROM today_fixes WHERE closed_at_ms IS NULL').all<{ kind: Kind; chat_id: string }>()).results
      expect(rows.map(r => [r.kind, r.chat_id]).sort()).toEqual([...held].map(([k, h]) => [k, h.chat]).sort())
      const tasks = (await db.prepare("SELECT COUNT(*) AS n FROM chats c WHERE NOT EXISTS (SELECT 1 FROM today_fixes f WHERE f.chat_id = c.id) AND c.owner_id IN (?, ?)").bind(...PEOPLE).first<number>('n'))!
      expect(tasks, 'a task with no fix').toBe(0)
      for (const viewer of PEOPLE) {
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
        expect(Object.fromEntries(seen)).toEqual(Object.fromEntries([...held].map(([k, h]) => [k, { state: h.doing, by: h.by, taskId: h.by === viewer && !h.gone ? h.chat : null }])))
      }
    }
  }, 60_000)
})
