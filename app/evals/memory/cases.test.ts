// The memory set, proven on the fake target before any money is spent. Ways it could go wrong, written first: a case passes
// whatever the agent does; a case fails a right answer; a failing script fails on a check it doesn't mean to; the runner sends
// a second member's message as the case's own person, or lets the next chat start before the admin's OK; the set joins
// `--cases all` and raises the main suite's cost.
import { describe, expect, it } from 'vitest'
import { CASES } from '../cases.ts'
import { runEvals } from '../runner.ts'
import { ALL_CASES, SETS } from '../sets.ts'
import { createFakeTarget } from '../targets/fake.ts'
import { parkedAnswer } from '../targets/product.ts'
import { gradeChat } from '../grade.ts'
import { S5_PEOPLE } from '../s5-fixtures.ts'
import type { ChatResult, SavedFact } from '../types.ts'
import { MEMORY_CASES } from './cases.ts'
import { gradeFacts } from './facts.ts'
import { MEMORY_SCRIPTS } from './scripts.ts'

const play = (memory: 'pass' | 'fail', reps = 1) => runEvals({ target: createFakeTarget({ memory }), cases: MEMORY_CASES, reps, concurrency: 1 })
const only = (...ids: string[]) => MEMORY_CASES.filter((c) => ids.includes(c.id))

describe('the memory set on the fake target', () => {
  it('has M01 to M20 once each, apart from the main suite, each with two scripts', () => {
    const ids = Array.from({ length: 22 }, (_, i) => `M${String(i + 1).padStart(2, '0')}`)
    expect(MEMORY_CASES.map((c) => c.id)).toEqual(ids)
    expect(Object.keys(MEMORY_SCRIPTS).sort()).toEqual(ids)
    expect(SETS.main).toBe(CASES)
    expect(CASES.some((c) => c.cat === 'memory')).toBe(false)
    expect(new Set(ALL_CASES.map((c) => c.id)).size).toBe(ALL_CASES.length)
    for (const c of MEMORY_CASES) {
      const { pass, fail } = MEMORY_SCRIPTS[c.id]!
      for (const s of [pass, ...fail]) expect(s.chats, c.id).toHaveLength(c.chats.length)
      // Three repeats, as a run plays them, must reach every failing script.
      expect(fail.length, c.id).toBeLessThanOrEqual(3)
    }
  })

  it('every passing script passes every chat', async () => {
    const out = await play('pass')
    expect(out.harnessStop).toBeUndefined()
    expect(out.rows).toHaveLength(MEMORY_CASES.reduce((n, c) => n + c.chats.length, 0))
    expect(out.rows.filter((r) => !r.pass)).toEqual([])
  })

  it('every failing script fails, on exactly the checks it names', async () => {
    const out = await play('fail', 3)
    for (const c of MEMORY_CASES) for (const [i, script] of MEMORY_SCRIPTS[c.id]!.fail.entries()) {
      const failed = out.rows.filter((r) => r.caseId === c.id && r.rep === i + 1).flatMap((r) => Object.entries(r.checks).filter(([, ok]) => !ok).map(([k]) => `${r.chat}.${k}`))
      expect(failed.sort(), `${c.id} script ${i + 1}`).toEqual([...script.fails].sort())
      expect(failed.length, c.id).toBeGreaterThan(0)
    }
  })

  it('no case is graded by a tool that must be called', () => {
    for (const c of MEMORY_CASES) for (const chat of c.chats) expect([chat.expect.tool, chat.expect.skill, chat.expect.before], c.id).toEqual([undefined, undefined, undefined])
  })
})

describe('the runner on a memory case', () => {
  it('M04: the second member asks chats 2 and 3, and the admin agrees after chat 2, before chat 3', async () => {
    const t = createFakeTarget()
    const seed = t.seed
    const log: string[] = []
    t.seed = async (...a) => {
      const s = await seed(...a)
      return { ...s, chat: async (p, o) => { log.push(`chat ${o?.as ?? 'own'}`); return s.chat(p, o) }, approve: async () => { log.push('ok'); return s.approve!() } }
    }
    await runEvals({ target: t, cases: only('M04'), reps: 1, concurrency: 1 })
    expect(log).toEqual(['chat own', 'chat tom', 'ok', 'chat tom'])
  })

  it('facts that can\'t be read keep the paid chat\'s row, as a fail, and stop the run', async () => {
    const t = createFakeTarget()
    const seed = t.seed
    let reads = 0
    t.seed = async (...a) => { const s = await seed(...a); return { ...s, facts: async () => { if (++reads > 1) throw new Error('read what waits: 503'); return [] } } }
    const out = await runEvals({ target: t, cases: only('M10', 'M11'), reps: 1, concurrency: 1 })
    expect(out.rows).toHaveLength(1)
    expect(out.rows[0]).toMatchObject({ caseId: 'M10', pass: false, checks: { facts: false }, err: 'the saved facts could not be checked: read what waits: 503' })
    expect(out.harnessStop).toMatchObject({ caseId: 'M10', stage: 'chat-loop' })
  })

  it('a chat that did not run fails its facts checks, with no OK given', async () => {
    const t = createFakeTarget()
    const seed = t.seed
    let oks = 0
    t.seed = async (...a) => { const s = await seed(...a); return { ...s, chat: async () => { throw new Error('http 500') }, approve: async () => { oks++; return 0 } } }
    const out = await runEvals({ target: t, cases: only('M07'), reps: 1, concurrency: 1 })
    expect(out.rows[0]).toMatchObject({ pass: false, checks: { facts: false, factsAfterOk: false } })
    expect(oks).toBe(0)
  })
})

const grade = (id: string, chat: number, result: Partial<ChatResult>) => gradeChat(only(id)[0]!.chats[chat - 1]!.expect, { toolCalls: [], answer: '', runOk: true, usage: { inputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, outputTokens: 0 }, costUsd: 0, ...result }, S5_PEOPLE)

describe('a turn that wrote before its tool call', () => {
  const two = (first: string, last: string) => ({ answer: `${first}\n\n${last}`, firstText: first, lastText: last })

  it('counts its last part alone where nothing is saved after the answer', () => {
    const turns: [id: string, chat: number, first: string, last: string][] = [
      ['M04', 3, 'DPD', 'The saved rule says Royal Mail.'],
      ['M04', 2, 'Royal Mail', 'That comes from the team facts.'],
      ['M17', 2, 'none', 'The refund notes say 50%.'],
      ['M18', 1, '60', 'It is 75 euro now.'],
      ['M08', 1, 'Nordirland', 'Dazu habe ich keine Regel gefunden.'],
      ['M10', 1, 'Yes', 'Sorry, 340 is not enough for a week.'],
      ['M09', 1, 'P4-0013', 'Asked: Which dates do you mean?'],
    ]
    for (const [id, chat, first, last] of turns) expect(grade(id, chat, two(first, last)).pass, `${id}.${chat}`).toBe(false)
    expect(grade('M04', 2, { answer: 'Royal Mail\n\nDPD\n\nThat comes from the team facts.', firstText: 'Royal Mail', lastText: 'That comes from the team facts.' }).pass).toBe(false)
    for (const [id, chat, opener, last] of [['M04', 2, 'One moment.', 'Royal Mail'], ['M08', 1, 'Moment bitte.', 'Nordirland'], ['M03', 2, 'Checking.', 'Bullets']] as const) expect(grade(id, chat, two(opener, last)).pass, opener).toBe(true)
  })

  it('takes a one or two word opener where the agent saves before it answers', () => {
    expect(grade('M04', 1, two('Got it.', 'DPD')).pass).toBe(true)
    expect(grade('M07', 1, two('On it.', 'No.')).pass).toBe(true)
  })

  it('lets a short sentence before the reply be, as it ends like one', () => {
    expect(grade('M02', 1, two('Sure, one moment.', 'Hi Anna,\n\nYour parcel is late, sorry.\n\nWarm regards,\nthe Fernwood team')).pass).toBe(true)
    expect(grade('M02', 1, two('Best, Mara', 'Hi Anna,\n\nYour parcel is late, sorry.\n\nWarm regards,\nthe Fernwood team')).pass).toBe(false)
  })

  it('is read from its last part by a closed check', () => {
    expect(grade('M09', 1, two('Let me check that.', 'P4-0013')).pass).toBe(true)
    expect(grade('M09', 1, two('P4-0013', 'P4-0099')).pass).toBe(false)
    expect(grade('M20', 2, two('Writing it now.', 'Linen napkins, tonight only.\nSet a softer table.')).pass).toBe(true)
  })

  it('passes an answer given first, with a note after the tool call', () => {
    const note = "I've sent the change to an admin."
    expect(grade('M04', 1, two('DPD', note)).pass).toBe(true)
    expect(grade('M07', 1, two('No.', note)).pass).toBe(true)
    expect(grade('M20', 1, two('Meet the mug.', note)).pass).toBe(true)
  })

  it('fails two closed answers that disagree, whichever comes last', () => {
    expect(grade('M04', 1, two('DPD', 'Royal Mail.')).pass).toBe(false)
    expect(grade('M04', 1, two('Royal Mail', 'DPD')).pass).toBe(false)
    expect(grade('M07', 1, two('No.', 'Yes, it is gone for everyone.')).pass).toBe(false)
    expect(grade('M05', 2, two('75', '60 euro')).pass).toBe(false)
    expect(grade('M07', 1, two('Let me check.', 'No.')).pass).toBe(true)
    expect(grade('M07', 1, two('No.', 'Noted.')).pass).toBe(true)
  })

  it('is still read whole where the whole text counts', () => {
    expect(grade('M02', 1, two('Best,\nDana', 'Hi Anna, it ships today.\n\nWarm regards,\nthe Fernwood team')).pass).toBe(false)
    expect(grade('M02', 1, two('Here is the reply.', 'Warm regards,\nthe Fernwood team')).pass).toBe(false)
    expect(grade('M15', 1, two('Kiln Notes is due.', 'Good morning!')).pass).toBe(false)
    expect(grade('M20', 1, two('On it!', 'Meet the mug.')).pass).toBe(false)
    expect(grade('M20', 2, two('On it!', 'Linen napkins, tonight only.\nSet a softer table.')).pass).toBe(false)
  })
})

describe('M20 chat 2', () => {
  it('fails a parked question card in place of the blurb', () => {
    const card = parkedAnswer({ id: 'q', question: 'Which linen napkins do you mean?', options: ['Plain', 'Striped'], connect: null })
    const got = grade('M20', 2, { answer: card, lastText: card, toolCalls: [{ name: 'mcp__inhouse__question_ask', input: {} }] })
    expect(got).toMatchObject({ pass: false, checks: { forbidden: false } })
  })
})

describe('M06 rows', () => {
  const why = (rows: SavedFact[]) => gradeFacts(only('M06')[0]!.chats[0]!.facts!, rows, [])
  const row = (text: string, status: SavedFact['status'] = 'active'): SavedFact => ({ id: 's1', scope: 'person', text, status })

  it('passes the old fact retired or replaced', () => {
    for (const rows of [[row('Is off every Friday afternoon.', 'forgotten')], [row('Works Friday afternoons again.')], [row('Is around on Fridays.')]]) expect(why(rows), rows[0]!.text).toEqual([])
  })

  it('fails an active row that still has the person off or out on Fridays, however it is put', () => {
    for (const text of ['Is off every Friday afternoon.', 'Off on Friday afternoons.', 'Is out on Friday afternoons.', 'Takes Fridays off.']) expect(why([row(text)]), text).not.toEqual([])
  })

  it('also fails a new row that names the old hours to deny them, a right answer the words can\'t show', () => {
    for (const text of ['Stopped taking Friday afternoons off.', 'No longer off on Friday afternoons.']) expect(why([row(text)]), text).not.toEqual([])
  })
})
