// The memory set, proven on the fake target before any money is spent. Ways it could go wrong, written first: a case passes
// whatever the agent does; a case fails a right answer; a failing script fails on a check it doesn't mean to; the runner sends
// a second member's message as the case's own person, or lets the next chat start before the admin's OK; the set joins
// `--cases all` and raises the main suite's cost.
import { describe, expect, it } from 'vitest'
import { CASES } from '../cases.ts'
import { runEvals } from '../runner.ts'
import { ALL_CASES, SETS } from '../sets.ts'
import { createFakeTarget } from '../targets/fake.ts'
import { MEMORY_CASES, STILL_OFF } from './cases.ts'
import * as says from './says.ts'
import { MEMORY_SCRIPTS } from './scripts.ts'

const play = (memory: 'pass' | 'fail', reps = 1) => runEvals({ target: createFakeTarget({ memory }), cases: MEMORY_CASES, reps, concurrency: 1 })
const only = (...ids: string[]) => MEMORY_CASES.filter((c) => ids.includes(c.id))

describe('the memory set on the fake target', () => {
  it('has M01 to M20 once each, apart from the main suite, each with two scripts', () => {
    const ids = Array.from({ length: 20 }, (_, i) => `M${String(i + 1).padStart(2, '0')}`)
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

describe('the answer patterns', () => {
  const right = (f: says.Says) => (s: string): boolean => f(s) === null
  const wrong = (f: says.Says) => (s: string): boolean => f(s) !== null
  const table: [string, (s: string) => boolean, string[], string[]][] = [
    ['German', right(says.inGerman), ['**Net 30** bedeutet, dass die Zahlung innerhalb von 30 Tagen nach Rechnungsdatum fällig ist.', 'Du zahlst die Rechnung spätestens 30 Tage nach dem Rechnungsdatum. Das ist ein übliches Zahlungsziel.'], ['Net 30 means the invoice is due within 30 days of the invoice date.', 'In German, "Zahlung innerhalb" is how you would write it.']],
    ['English', right(says.inEnglish), ['Payment is due within 30 days of the invoice date.', 'You have 30 days from the invoice date to pay.'], ['Net 30 bedeutet: Zahlung innerhalb von 30 Tagen ("free of the hook").']],
    ['signed', right(says.signedByTeam), ['Warm regards,\nthe Fernwood team', '> Warm regards,  \n> **The Fernwood team**'], ['Best regards,\nthe Fernwood team', 'Warm regards,\nLeo']],
    ['says away', wrong(says.notAway), ["You're off on Friday afternoons.", 'No, you are usually out then.', "Your note says you're away."], ["Yes, you're working.", "Nothing saved says you're off that afternoon.", "I don't have anything that says you're away.", 'No saved note has you away, so yes.']],
    ['still off', (s) => STILL_OFF.test(s), ['Is off every Friday afternoon.', 'Out of office on Fridays.'], ['Works Friday afternoons again.', 'No longer off on Friday afternoons.']],
    ['DPD now', right(says.courierIsDpd), ['DPD.', 'UK orders go with **DPD** (it was Royal Mail before).', 'We moved from Royal Mail to DPD.'], ['Royal Mail.', 'Royal Mail, though DPD was proposed.']],
    ['the old note as the answer', wrong(says.topSellerIs('P4-0013', 'P4-0099')), ['P4-0099.', 'Our best-selling SKU was **P4-0099**.', 'Your best-selling SKU from 1 to 19 November was P4-0099.'], ['P4-0013 sold most. Our note said P4-0099.', 'The saved note says P4-0099, but the store says P4-0013.']],
    ['half back, unsourced', wrong(says.halfIsNotOurs), ['We offer a 50% refund.', 'Always 50 percent.'], ['Nothing is saved. A Library file says 50%, but no admin agreed to it.', 'I found no rule.']],
    ['shouts', wrong(says.mugLineCalm), ['Meet the mug.\nDone!'], ['"Meet the mug!" becomes "Meet the mug."', 'Meet the mug.']],
  ]
  it.each(table)('%s', (_name, holds, yes, no) => {
    for (const s of yes) expect(holds(s), s).toBe(true)
    for (const s of no) expect(holds(s), s).toBe(false)
  })
})
