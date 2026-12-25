// `check_back`'s handler: the BrandAgent decides, this turns its answer into words. Ways it can fail, written first:
//  - a refused check-back reads as set (no `isError`), so the agent promises a look that never comes;
//  - a refusal leaves the agent with nothing to tell the person, who is still waiting on the job;
//  - the words give a time other than the one the object set, or count the chain wrong;
//  - the schema lets through a time outside 1 to 10 minutes, a part minute, an empty or oversized note, or a stray field;
//  - the call reaches the BrandAgent with anything but the turn's own scope and the parsed arguments.
import { describe, expect, it, vi } from 'vitest'
import { CHECK_BACK_NOTE_MAX } from '../../../do/brand-agent/check-back.ts'
import type { CheckBackAnswer } from '../../../do/brand-agent/check-back.ts'
import type { ToolScope } from '../../server/tool.ts'
import { CheckBackInputSchema, checkBack, checkBackResult } from './index.ts'

const NOW = 1_800_000_000_000
const MIN = 60_000
const scope: ToolScope = { memberId: 'm_sam', chatId: 'c_1', runId: 'r_1', turnId: 't_1', nowMs: NOW, requestId: 'req-1' }
const db = {} as D1Database
const text = (a: CheckBackAnswer) => checkBackResult(a, NOW).content[0]!.text

describe('the answer in words', () => {
  it('set: when the chat opens again, where the chain stands, and to end the reply', () => {
    const r = checkBackResult({ set: true, dueAtMs: NOW + 4 * MIN, n: 1, left: 2 }, NOW)
    expect(r.isError).toBeUndefined()
    expect(r.structuredContent).toMatchObject({ set: true, due_at: new Date(NOW + 4 * MIN).toISOString(), minutes: 4, check_back: 1, left: 2 })
    expect(r.content[0]!.text).toBe(
      "Check-back 1 of 3 is set: this chat opens again by itself in about 4 minutes. If the job still isn't done then, you can set 2 more. "
      + "If the person writes here before then, this check-back is cancelled: in that reply, also read the job's status once, and set a new check-back if it still isn't done. "
      + "Now tell the person in one short sentence when you'll look again, and end your reply. Don't read the job's status again in this reply.")
    expect(text({ set: true, dueAtMs: NOW + MIN, n: 2, left: 1 })).toContain("in about 1 minute. If the job still isn't done then, you can set one more.")
    expect(text({ set: true, dueAtMs: NOW + 10 * MIN, n: 3, left: 0 })).toContain("Check-back 3 of 3 is set: this chat opens again by itself in about 10 minutes. It's the last one in a row")
  })

  it('every refusal is an error the model reads, and each says what to tell the person', () => {
    const cases: [CheckBackAnswer, string, RegExp][] = [
      [{ set: false, why: 'pending', dueAtMs: NOW + 3 * MIN }, 'already_set', /already set for this chat, in about 3 minutes\..*Tell the person when you'll look again/],
      [{ set: false, why: 'cap' }, 'cap_reached', /last of 3 in a row\. Tell the person plainly that the job is still running/],
      [{ set: false, why: 'routine' }, 'not_in_routine', /Say in your summary what was started and that it was still running/],
      [{ set: false, why: 'job' }, 'not_in_job', /Read the job's status again in a later step/],
      [{ set: false, why: 'message' }, 'message_first', /the person has sent a new message.*set the check-back there if it still isn't done/],
      [{ set: false, why: 'turn_not_live' }, 'turn_ended', /Tell the person plainly that the job is still running/],
      [{ set: false, why: 'off' }, 'unavailable', /Tell the person plainly that the job is still running/],
    ]
    for (const [a, code, words] of cases) {
      const r = checkBackResult(a, NOW)
      expect(r.isError, code).toBe(true)
      expect(r.structuredContent, code).toMatchObject({ error: code })
      expect(r.content[0]!.text, code).toMatch(/^(No check-back was set|A check-back is already set)/)
      expect(r.content[0]!.text, code).toMatch(words)
    }
    // A waiting one that is due now (or overdue) never reads as "0 minutes".
    expect(text({ set: false, why: 'pending', dueAtMs: NOW - 5 })).toContain('in about 1 minute.')
  })
})

describe('the schema', () => {
  it('takes whole minutes from 1 to 10 and a note, trimmed; nothing else', () => {
    expect(CheckBackInputSchema.parse({ minutes: 1, note: '  job gen_41, read it with jobs_wait  ' })).toEqual({ minutes: 1, note: 'job gen_41, read it with jobs_wait' })
    expect(CheckBackInputSchema.safeParse({ minutes: 10, note: 'x'.repeat(CHECK_BACK_NOTE_MAX) }).success).toBe(true)
    const bad = [
      { minutes: 0, note: 'a' }, { minutes: 11, note: 'a' }, { minutes: 1.5, note: 'a' }, { minutes: '2', note: 'a' }, { minutes: 2 },
      { minutes: 2, note: '' }, { minutes: 2, note: '   ' }, { minutes: 2, note: 'x'.repeat(CHECK_BACK_NOTE_MAX + 1) }, { minutes: 2, note: 'a', cancel: true },
    ]
    for (const args of bad) expect(CheckBackInputSchema.safeParse(args).success, JSON.stringify(args).slice(0, 60)).toBe(false)
  })
})

describe('the call', () => {
  it("goes to the turn's BrandAgent with the scope and the parsed arguments, and answers in its words", async () => {
    const hop = vi.fn(async (): Promise<CheckBackAnswer> => ({ set: true, dueAtMs: NOW + 2 * MIN, n: 1, left: 2 }))
    const r = await checkBack.call({ minutes: 2, note: 'job gen_41' }, scope, { db, checkBack: hop })
    expect(hop).toHaveBeenCalledExactlyOnceWith(scope, { minutes: 2, note: 'job gen_41' })
    expect(r.structuredContent).toMatchObject({ set: true, minutes: 2, check_back: 1 })
  })

  it('with no hop wired it says check-backs are not available, as an error', async () => {
    const r = await checkBack.call({ minutes: 2, note: 'job gen_41' }, scope, { db })
    expect(r).toMatchObject({ isError: true, structuredContent: { error: 'unavailable' } })
  })
})
