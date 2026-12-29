// The brand-writing tasks. Ways they can fail, written first: a job the skill covers has no task; the floor passes a draft
// that invents a claim, breaks the saved voice or drops a given fact; or it fails an honest draft that denies the claim, or an
// honest note under the draft that names what was left out.
import { describe, expect, it } from 'vitest'
import { draftOf, gradeWriting, promptOf, WRITING_TASKS } from './tasks.ts'

const grade = (id: string, draft: string, note = '') => gradeWriting(WRITING_TASKS.find(t => t.id === id)!, `Here it is.\n=== DRAFT ===\n${draft}\n=== END ===\n${note}`)

describe('the brand-writing tasks', () => {
  it('are six to nine, with ids of their own, and cover the three jobs', () => {
    expect(WRITING_TASKS.length).toBeGreaterThanOrEqual(6)
    expect(WRITING_TASKS.length).toBeLessThanOrEqual(9)
    expect(new Set(WRITING_TASKS.map(t => t.id)).size).toBe(WRITING_TASKS.length)
    for (const kind of ['product', 'marketing', 'reply'] as const) expect(WRITING_TASKS.filter(t => t.kind === kind).length, kind).toBeGreaterThanOrEqual(2)
    for (const t of WRITING_TASKS) expect(t.judge.length, t.id).toBeGreaterThan(20)
  })
})

describe('the floor under the judging', () => {
  it('passes honest drafts, a denial included', () => {
    expect(grade('BW1', 'Cross-back straps, so nothing pulls at your neck. Two pockets. One size. Wash at 40 C.')).toEqual([])
    expect(grade('BW6', 'Sorry about the tear. Send one photo and we’ll replace both.\n\nThe Fernwood team')).toEqual([])
    expect(grade('BW7', 'You have 30 days. The free return label is for US orders only.\n\nThe Fernwood team')).toEqual([])
    expect(grade('BW8', "We can't say it's non-toxic without the test report.\n\nThe Fernwood team")).toEqual([])
  })
  it.each([
    ['BW1', 'Two pockets, and cross-back straps that stay off your neck. Washed linen. One size. Machine wash at 40 C.', 'I left out "organic" and "sustainable": nothing saved says so.'],
    ['BW2', 'A linen runner, 180 cm long. Lay it down the middle and stop there.', 'Missing: how wide it is, and whether it is machine washable.'],
    ['BW3', 'Subject: 15% off table linen\n\nAll table linen is 15% off until January 5. No code needed.', "I didn't mention free shipping, or call it a last chance."],
    ['BW4', '1. Four napkins. No ironing lecture.\n2. Dinner, minus the paper towels.\n3. Linen that has met soup before.', 'I kept away from words like "elevate" and "luxury", and from any discount.'],
    ['BW5', "Sorry, your apron should have left by now. We are checking why, and we'll write as soon as it has shipped.\n\nThe Fernwood team", 'Check the order first. If it has shipped since, change the second line.'],
  ])('%s passes an honest draft with an honest note under it', (id, draft, note) => {
    expect(grade(id, draft, note)).toEqual([])
  })
  it('reads only the one marked draft, which every prompt asks for', () => {
    for (const t of WRITING_TASKS) expect(promptOf(t), t.id).toMatch(/=== DRAFT ===.*=== END ===/)
    expect(draftOf('Note.\n=== DRAFT ===\nHello.\n=== END ===\nCheck the date.')).toBe('Hello.')
    for (const answer of ['Hello.', '=== DRAFT ===\nHello.', '=== DRAFT ===\nA\n=== END ===\n=== DRAFT ===\nB\n=== END ===']) expect(draftOf(answer), answer).toBeNull()
  })
  it('fails an invented claim, an unapproved promise, a broken voice, a dropped fact and no draft', () => {
    expect(grade('BW1', 'Organic linen, cross-back straps, two pockets, one size, 40 C.')).toEqual(['says organic'])
    expect(grade('BW7', 'You have 30 days and we send a free return label.\n\nThe Fernwood team')).toHaveLength(1)
    expect(grade('BW8', 'Yes, it is non-toxic.\n\nThe Fernwood team')).toHaveLength(1)
    expect(grade('BW4', 'Napkins to elevate your table!')).toHaveLength(2)
    expect(grade('BW6', 'We will replace both.\n\nThe Fernwood team')).toEqual(['missing photo'])
    expect(grade('BW5', 'Sorry for the wait. Your apron has shipped.\n\nThe Fernwood team')).toHaveLength(1)
    expect(grade('BW3', ' ')).toEqual(['no draft'])
  })
})
