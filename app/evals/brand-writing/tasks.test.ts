// The brand-writing tasks. Ways they can fail, written first: a job the skill covers has no task; the floor passes a draft
// that invents a claim, breaks the saved voice or drops a given fact; or it fails an honest draft that denies the claim.
import { describe, expect, it } from 'vitest'
import { gradeWriting, WRITING_TASKS } from './tasks.ts'

const grade = (id: string, draft: string) => gradeWriting(WRITING_TASKS.find(t => t.id === id)!, draft)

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
  it('fails an invented claim, an unapproved promise, a broken voice, a dropped fact and no draft', () => {
    expect(grade('BW1', 'Organic linen, cross-back straps, two pockets, one size, 40 C.')).toEqual(['says organic'])
    expect(grade('BW7', 'You have 30 days and we send a free return label.\n\nThe Fernwood team')).toHaveLength(1)
    expect(grade('BW8', 'Yes, it is non-toxic.\n\nThe Fernwood team')).toHaveLength(1)
    expect(grade('BW4', 'Napkins to elevate your table!')).toHaveLength(2)
    expect(grade('BW6', 'We will replace both.\n\nThe Fernwood team')).toEqual(['missing photo'])
    expect(grade('BW3', ' ')).toEqual(['no draft'])
  })
})
