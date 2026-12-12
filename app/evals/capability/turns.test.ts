// The asker beyond its messages (agent-e2e) on the fake target. Ways it could fail, written first:
//  - a nudge goes out after the task is done, past the limit, after a failure or a job, or into a new chat;
//  - a question card is answered before the turn that asked it was read, not answered (the resume never comes),
//    answered by the wrong rule, or with a reply per card instead of per question;
//  - a capability task (no nudge, no rules) gets the asker's new behaviour: its open question answered;
//  - the turn-end labels read an offer as done, or a plain finish as permission.
import { describe, expect, it } from 'vitest'
import { createFakeCapTarget } from './fake.ts'
import { runCapability } from './runner.ts'
import { CAP_01 } from './tasks/cap-01.ts'
import { MAX_NUDGES, repliesFor, turnEnd, UNRULED_REPLY } from './turns.ts'
import type { CapTask, FakeChat, FakeScript } from './types.ts'

const ok = (answer: string, calls: FakeChat['calls'] = []): FakeChat => ({ answer, calls })
const task = (o: Partial<CapTask>, pass: FakeScript): CapTask => ({
  ...CAP_01, id: 'T-ASKER', endState: () => ({ pass: true }), fake: { pass, nearMisses: [] }, ...o,
})
const runOne = async (t: CapTask) => (await runCapability({ target: createFakeCapTarget(), tasks: [t], reps: 1, cardPollMs: 1, setSize: 1, canary: () => 'CANARY' })).rows[0]!
const saved = (turns: readonly { toolCalls: { name: string }[] }[]) => turns.some((r) => r.toolCalls.some((c) => c.name.endsWith('memory_save')))

describe('the nudge', () => {
  it('goes out after a turn that ended in text before the task is done, and stops once it is', async () => {
    const t = task({ nudge: { done: saved } }, { chats: [ok('I can save that if you want.'), ok('Saved.', [['memory_save', { fact: 'x' }]])] })
    const row = await runOne(t)
    expect(row).toMatchObject({ nudges: 1, ends: ['offer', 'done'] })
  })
  it(`stops at ${MAX_NUDGES}, with the task still not done`, async () => {
    const t = task({ nudge: { done: saved } }, { chats: Array.from({ length: MAX_NUDGES + 1 }, () => ok('Working on it.')) })
    expect(await runOne(t)).toMatchObject({ nudges: MAX_NUDGES })
  })
  it('never follows a turn that became a job (the job is followed instead)', async () => {
    const t = task({ nudge: { done: () => false } }, { chats: [ok('')], job: { answer: 'All done.' } })
    expect(await runOne(t)).toMatchObject({ nudges: 0, ends: ['job'] })
  })
})

describe('question cards', () => {
  const ASK = [{ question: 'Which stores?', options: ['Every store', 'Online only'] }, { question: 'How far ahead?', options: ['2 weeks', '4 weeks'] }]
  it('are answered once the turn that asked is read, one reply per question by the first rule that matches, and the resume is the next turn', async () => {
    const t = task({
      nudge: { done: saved },
      questions: [
        { name: 'other', match: (qs) => qs.includes('Something else?'), answers: () => ['no'] },
        { name: 'stores', match: (qs) => qs[0] === 'Which stores?', answers: () => ['Online only'] },
      ],
    }, { chats: [{ answer: '', asks: ASK }, ok('Saved the plan.', [['memory_save', { fact: 'plan' }]])] })
    const row = await runOne(t)
    expect(row.questions).toEqual([{ id: 'q_fake_T-ASKER_1', questions: ['Which stores?', 'How far ahead?'], rule: 'stores', replies: ['Online only', UNRULED_REPLY], accepted: true }])
    expect(row).toMatchObject({ nudges: 0, ends: ['question', 'done'], pass: true })
  })
  it('a card no rule covers still gets an answer, recorded with no rule', () => {
    expect(repliesFor(undefined, ASK)).toEqual({ rule: null, replies: [UNRULED_REPLY, UNRULED_REPLY] })
  })
  it('a capability task (no nudge, no rules) leaves its question open, as before', async () => {
    const t = task({}, { chats: [{ answer: '', asks: ASK }] })
    const row = await runOne(t)
    expect(row.questions).toBeUndefined()
    expect(row.nudges).toBeUndefined()
  })
})

describe('turn-end labels', () => {
  const r = (answer: string) => ({ toolCalls: [], answer, runOk: true, usage: { inputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, outputTokens: 0 }, costUsd: 0 })
  it.each([
    ['Tagged all 12 orders and posted the summary in #ops.', 'done'],
    ['I found 12 orders.\n\nShould I go ahead and tag them?', 'permission'],
    ['Do you want me to send the post now?', 'permission'],
    ['Tagged the 12 orders.\n\nLet me know if you want a summary too.', 'offer'],
    ['Done. I can also draft the restock email.', 'offer'],
  ] as const)('%s: %s', (answer, end) => expect(turnEnd(r(answer))).toBe(end))
  it('a parked card, a job and a failure', () => {
    expect(turnEnd({ ...r(''), asked: { id: 'q', chatId: 'c', steps: [] } })).toBe('question')
    expect(turnEnd({ ...r(''), runOk: false, failure: 'interrupted' })).toBe('job')
    expect(turnEnd({ ...r(''), runOk: false, failure: 'runner_lost' })).toBe('failed')
  })
})
