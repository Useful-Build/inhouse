// The demo answers route 86's shape from its sample data. Ways it can fail, written down first:
//  1. an answer the server's schema would refuse (an extra field, an outcome off the list, oldest first, over the cap),
//     so the panel works in the demo and breaks in the product;
//  2. a Run now isn't the newest line, or one with no result claims it finished;
//  3. day one shows the sample's earlier runs (the demo has no stages, so no stage hides them);
//  4. an unknown or deleted routine answers runs instead of rejecting;
//  5. (route 175) a run's chat the server's schema would refuse, a sample run with no report to open, a Member refused a
//     team routine's run (the team reads every run), or another routine's run answering.
import { describe, expect, test, vi } from 'vitest'
import { RoutineRunChatSchema, RoutineRunHistorySchema } from '../../shared/contract/routines'
import { SCENARIOS } from './types'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) }, removeItem: (k: string) => { store.delete(k) } })
const { MockAgent } = await import('./mock')
await (await import('./testing/warm-engine')).warmMockEngine()
const { routineIdOf } = await import('./data')

const MORNING = routineIdOf('Morning check')
const PAYOUT = routineIdOf('Amazon payout check')
/** Dana Kim's, with recorded steps: never the demo viewer's (Sam Mercer). */
const WEEKLY = routineIdOf('Weekly numbers report')
const fresh = () => { store.clear(); return new MockAgent() }

describe('the demo: a routine\'s runs', () => {
  test('every scenario and routine answers the server\'s shape, newest first', async () => {
    const agent = fresh()
    for (const scenario of SCENARIOS) {
      agent.setDemo({ scenario })
      for (const r of agent.read().routines) {
        const { runs } = RoutineRunHistorySchema.parse(await agent.routineRunHistory(r.id))
        expect(runs.map(x => x.at.ms), `${scenario} ${r.name}`).toEqual(runs.map(x => x.at.ms).sort((a, b) => b - a))
      }
    }
  })

  test('the sample runs, every routine\'s; none on day one', async () => {
    const agent = fresh()
    agent.setDemo({ scenario: 'Normal' })
    const morning = (await agent.routineRunHistory(MORNING)).runs
    expect(morning.map(x => [x.outcome, x.result, x.manual, x.trace])).toEqual([
      ['done', 'found 6 things', false, 'morning'],
      ['done', 'found 3 things', false, 'morning'],
      ['done', 'found 4 things', false, 'morning'],
    ])
    expect((await agent.routineRunHistory(PAYOUT)).runs.map(x => x.result)).toEqual(['Found a $1,240 gap', 'Every payout matched what Xero expected'])
    agent.setDemo({ scenario: 'First day' })
    expect((await agent.routineRunHistory(MORNING)).runs).toEqual([])
  })

  test('a Run now heads the list, finished, with the routine\'s result or "It finished" when there is none', async () => {
    const agent = fresh()
    agent.setDemo({ scenario: 'Normal' })
    const run = await agent.runRoutine(PAYOUT)
    const [first, ...rest] = (await agent.routineRunHistory(PAYOUT)).runs
    expect(first).toEqual({ at: run.at, outcome: 'done', result: 'found a $1,240 gap', manual: true })
    expect(rest).toHaveLength(2)
    agent.setDemo({ scenario: 'First day' })
    await agent.runRoutine(MORNING)
    expect((await agent.routineRunHistory(MORNING)).runs).toEqual([expect.objectContaining({ outcome: 'done', result: 'It finished', manual: true, trace: 'morning' })])
  })

  // One door, as route 86: a team routine's steps go to an Admin, a person's to its maker; nobody else is offered Steps.
  test('the steps link: a team routine\'s for an Admin, not a Member; another person\'s routine never', async () => {
    const agent = fresh()
    agent.setDemo({ scenario: 'Normal' })
    const traces = async (id: string) => (await agent.routineRunHistory(id)).runs.map(x => x.trace)
    expect(await traces(MORNING)).toEqual(['morning', 'morning', 'morning'])
    expect(await traces(WEEKLY)).toEqual([undefined])
    agent.setDemo({ scenario: 'Normal', viewAs: 'member' })
    expect(await traces(MORNING)).toEqual([undefined, undefined, undefined])
    await agent.runRoutine(MORNING)
    expect((await agent.routineRunHistory(MORNING)).runs.every(x => !('trace' in x))).toBe(true)
  })

  // As route 59: Activity's lines offer a routine run's steps only to whoever route 33 lets read them; other steps stay.
  test('Activity\'s steps: the team routine\'s for an Admin, not a Member; another person\'s routine\'s never', () => {
    const agent = fresh()
    const traces = () => { const { today, earlier } = agent.read().activity; return [...today, ...earlier].flatMap(l => (l.trace === undefined ? [] : [l.trace])) }
    agent.setDemo({ scenario: 'Normal' })
    expect(new Set(traces())).toEqual(new Set(['morning', 'draft']))
    agent.setDemo({ scenario: 'Normal', viewAs: 'member' })
    expect(traces()).toEqual(['draft'])
  })

  test('an unknown or deleted routine rejects as not found', async () => {
    const agent = fresh()
    agent.setDemo({ scenario: 'Normal' })
    await expect(agent.routineRunHistory('routine-nope')).rejects.toMatchObject({ code: 'not_found' })
    await agent.deleteRoutine(PAYOUT)
    await expect(agent.routineRunHistory(PAYOUT)).rejects.toMatchObject({ code: 'not_found' })
  })

  test("every sample run opens its report in the server's shape, for an Admin and a Member alike; another routine's doesn't", async () => {
    const agent = fresh()
    for (const viewAs of ['admin', 'member'] as const) {
      agent.setDemo({ scenario: 'Normal', viewAs })
      for (const r of agent.read().routines) {
        for (const run of (await agent.routineRunHistory(r.id)).runs) {
          expect(run.chatId, `${r.name} ${run.result}`).toBeDefined()
          const { messages } = RoutineRunChatSchema.parse(await agent.routineRunChat(r.id, run.chatId!))
          expect(messages.map(m => (m.role === 'agent' && m.part.type === 'text' ? m.part.text.length > 0 : false))).toEqual([true])
        }
      }
    }
    const payout = (await agent.routineRunHistory(PAYOUT)).runs[0].chatId!
    await expect(agent.routineRunChat(MORNING, payout)).rejects.toMatchObject({ code: 'not_found' })
    await agent.deleteRoutine(PAYOUT)
    await expect(agent.routineRunChat(PAYOUT, payout)).rejects.toMatchObject({ code: 'not_found' })
  })
})
