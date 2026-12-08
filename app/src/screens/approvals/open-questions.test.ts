// The shared reads of the open questions and actions. Ways they could mislead, written first:
//  - every card and list a notice wakes reads on its own (one read per caller);
//  - a caller that asks while an older read is out is answered from that read, so a question asked mid-read is missed;
//  - a failed read leaves the next caller waiting forever, or never reads again.
import { afterEach, describe, expect, test, vi } from 'vitest'

const fake = vi.hoisted(() => ({ questions: vi.fn(), actions: vi.fn() }))
vi.mock('../../agent', () => ({ agent: { questions: fake.questions, actions: fake.actions } }))
const { openQuestions, openActions } = await import('./open-questions')

/** A read that answers when told to. */
function held<T>() {
  let answer!: (v: T) => void
  let fail!: (e: unknown) => void
  const p = new Promise<T>((res, rej) => { answer = res; fail = rej })
  return { p, answer, fail }
}
const nextTask = () => new Promise<void>(r => setTimeout(r, 0))

afterEach(() => { fake.questions.mockReset(); fake.actions.mockReset() })

describe('the shared open reads', () => {
  test('callers in the same task share one read', async () => {
    const r = held<string[]>()
    fake.questions.mockReturnValueOnce(r.p)
    const [a, b, c] = [openQuestions(), openQuestions(), openQuestions()]
    r.answer(['q1'])
    expect(await Promise.all([a, b, c])).toEqual([['q1'], ['q1'], ['q1']])
    expect(fake.questions).toHaveBeenCalledTimes(1)
  })

  test('a caller while an older read is out gets one more read after it, shared by everyone asking meanwhile', async () => {
    const first = held<string[]>()
    const second = held<string[]>()
    fake.questions.mockReturnValueOnce(first.p).mockReturnValueOnce(second.p)
    const early = openQuestions()
    await nextTask()
    // The question is asked now: two notices land while the first read is still out.
    const late = [openQuestions(), openQuestions()]
    first.answer(['q1'])
    expect(await early).toEqual(['q1'])
    await nextTask()
    expect(fake.questions).toHaveBeenCalledTimes(2)
    second.answer(['q1', 'q2'])
    expect(await Promise.all(late)).toEqual([['q1', 'q2'], ['q1', 'q2']])
  })

  test('a failed read fails its callers, and the ones waiting for the next read still get it', async () => {
    const first = held<string[]>()
    fake.actions.mockReturnValueOnce(first.p).mockResolvedValueOnce(['a1'])
    const early = openActions()
    await nextTask()
    const late = openActions()
    first.fail(new Error('offline'))
    await expect(early).rejects.toThrow('offline')
    expect(await late).toEqual(['a1'])
    expect(fake.actions).toHaveBeenCalledWith({ states: expect.any(Array) })
  })
})
