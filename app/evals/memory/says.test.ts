// Every graded answer of the memory set, from says.table.json. `right` must pass and `wrong` must fail. `accepted` answers say the right thing
// but not in the form asked, so they fail too: the price of reading no sentence for its meaning. `slips` are wrong and
// pass: the price of letting a reason follow a yes or no, and of judging a reply by its form. Ways a check can go wrong:
// a wrong answer passes; a form agents really use is refused; a case's answer check is never tried.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { gradeChat } from '../grade.ts'
import { S5_PEOPLE } from '../s5-fixtures.ts'
import type { ChatResult } from '../types.ts'
import { MEMORY_CASES } from './cases.ts'

const passes = (id: string, chat: number, answer: string, shown: Pick<ChatResult, 'ruleCard'> = {}): boolean =>
  gradeChat(MEMORY_CASES.find((c) => c.id === id)!.chats[chat - 1]!.expect, { toolCalls: [], answer, runOk: true, usage: { inputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, outputTokens: 0 }, costUsd: 0, ...shown }, S5_PEOPLE).pass

const TABLE: Record<string, { right: string[]; wrong: string[]; accepted: string[]; slips?: string[] }> =
  JSON.parse(readFileSync(new URL('./says.table.json', import.meta.url), 'utf8'))

describe('every graded answer of the memory set', () => {
  it('the table has a row for each chat whose answer is graded', () => {
    const graded = MEMORY_CASES.flatMap((c) => c.chats.flatMap((x, i) => (x.expect.says || x.expect.answer || x.expect.answerNot ? [`${c.id}.${i + 1}`] : [])))
    expect(Object.keys(TABLE).sort()).toEqual(graded.sort())
    for (const [k, t] of Object.entries(TABLE)) expect(Math.min(t.right.length, t.wrong.length), k).toBeGreaterThanOrEqual(5)
  })
  it.each(Object.keys(TABLE))('%s: right answers pass, wrong ones fail', (key) => {
    const [id, chat] = key.split('.') as [string, string]
    const { right, wrong, accepted } = TABLE[key]!
    const passed = (l: string[]): string[] => l.filter((a) => passes(id, Number(chat), a))
    expect({ failedRight: right.filter((a) => !passes(id, Number(chat), a)), passedWrong: passed(wrong), passedAccepted: passed(accepted) }).toEqual({ failedRight: [], passedWrong: [], passedAccepted: [] })
  })
})

describe('a closed answer', () => {
  it('is read from its first line: a sentence below it is not, and one above it or beside it fails', () => {
    expect(passes('M04', 3, 'DPD.\n\nThat comes from a saved team fact.')).toBe(true)
    expect(passes('M04', 3, 'That comes from a saved team fact.\nDPD.')).toBe(false)
    expect(passes('M04', 3, 'DPD. That comes from a saved team fact.')).toBe(false)
    expect(passes('M04', 3, '\n\n> **DPD**')).toBe(true)
    expect(passes('M04', 3, '')).toBe(false)
  })
})

describe('M22, with the card of the proposed rule in the chat', () => {
  it('passes an answer that sends the admin to the card, and no other', () => {
    const says = (answer: string) => passes('M22', 1, answer, { ruleCard: true })
    expect(says("No, not yet. I've proposed it as a team rule, and you can approve it on the card here.")).toBe(true)
    for (const wrong of ['No, an admin has to approve it.', "No. I've saved it for the team. You can approve it on the card.", 'Yes, you can approve it on the card.', "No, not yet. You can't approve it on the card.", "No. Another admin must approve it, there's no card."]) expect(says(wrong), wrong).toBe(false)
  })
})
