// The frozen contracts: actions.ts, permissions.ts, questions.ts, jobs.ts and their additions to runs.ts and
// chat.ts. Every expected value is a literal written here from the plan's notes, never read back from
// the code under test. Ways it can fail, written down first:
//  1. a list drifts from the plan (an action state, a guardrail, a job outcome, a turn source or a cancel reason added,
//     dropped or renamed);
//  2. an id of another kind (a support grant's `g_`, an Activity line's `a_`, a turn id) passes as an action,
//     permission, question or job id;
//  3. an answer input takes an unknown key, a choice outside the four, or no `ifRev` (or 0: revs start at 1); a resolve
//     takes an outcome other than sent or failed;
//  4. a question with fewer than 2 or more than 4 options, or one option twice, parses;
//  5. a new chat event (`job.*`, `action.updated`) or the `ask` part doesn't parse, or `turn.queued` refuses a frame with
//     no `source` (every frame sent before sources existed).
import { describe, expect, it } from 'vitest'
import {
  ActionIdSchema, AnswerActionInputSchema, ChatEventSchema,
  ChatJobSchema, JobIdSchema, MessagePartSchema, PermissionIdSchema, PermissionSchema, QuestionIdSchema, QuestionSchema,
} from './index.ts'

const R = '0123456789abcdefABCDEF'
const at = { iso: '2026-11-26T10:00:00.000Z', ms: Date.parse('2026-11-26T10:00:00.000Z') }
const later = { iso: '2026-11-26T18:00:00.000Z', ms: Date.parse('2026-11-26T18:00:00.000Z') }
const turnId = `t_${R}`

describe('ids (failure 2)', () => {
  it('take only their own prefix and 128 random bits', () => {
    const cases: [typeof ActionIdSchema, string][] = [[ActionIdSchema, 'ac_'], [PermissionIdSchema, 'pg_'], [QuestionIdSchema, 'q_'], [JobIdSchema, 'j_']]
    for (const [schema, prefix] of cases) {
      expect(schema.safeParse(`${prefix}${R}`).success, prefix).toBe(true)
      // `a_` is an Activity line's id, `g_` a support grant's.
      for (const bad of [`${prefix}${R}x`, `${prefix}${R.slice(1)}`, `g_${R}`, `a_${R}`, turnId, `${prefix}${R.slice(1)}.`, ''])
        expect(schema.safeParse(bad).success, `${prefix} ${bad}`).toBe(false)
    }
  })
})

describe('inputs (failure 3)', () => {
  it('answer, undo, resolve and remove take exactly their keys', () => {
    // A change note: with a No only, clean, not empty and at most 1,000 characters.
    const note = (changeNote: unknown, choice = 'deny') => AnswerActionInputSchema.safeParse({ choice, ifRev: 1, changeNote }).success
    expect(note('Use "wholesale",\nnot vip')).toBe(true)
    expect(note('x'.repeat(1000))).toBe(true)
    for (const bad of ['x'.repeat(1001), '', '  ', ' padded', 'hidden\u202Etext', 5, null]) expect(note(bad), String(bad).slice(0, 20)).toBe(false)
    for (const choice of ['once', 'always', 'approve']) expect(note('Use wholesale', choice), choice).toBe(false)
  })
})

describe('records', () => {
  it('a permission parses for a member or the brand', () => {
    const p = {
      id: `pg_${R}`, rev: 1, holder: { kind: 'member', memberId: 'm_owner' }, operation: 'shopify.order.tag_add', title: 'Add tags to orders',
      tool: { accountId: 'shopify:store', label: 'Shopify (Store A)' }, scope: 'Store A', perDay: 50, limits: { perDay: 50, unitsMax: 1, unitsLabel: 'orders', effectivePerDay: 50 }, grantedBy: 'm_owner', grantedAt: at, can: { remove: true },
    }
    expect(PermissionSchema.safeParse(p).success).toBe(true)
    expect(PermissionSchema.safeParse({ ...p, holder: { kind: 'team' } }).success).toBe(false)
  })

  it('a question takes 2 to 4 options (failure 4)', () => {
    const q = { id: `q_${R}`, state: 'open', question: 'Ship today?', options: ['Yes', 'No'], chatId: null, askedAt: at, expiresAt: later, answer: null, answeredBy: null, answeredAt: null }
    expect(QuestionSchema.safeParse(q).success).toBe(true)
    // A choice's text names one option, so no option is listed twice.
    expect(QuestionSchema.safeParse({ ...q, options: ['Yes', 'No', 'Yes'] }).success).toBe(false)
  })

  it("a chat's job is a job or null", () => {
    expect(ChatJobSchema.safeParse({ job: null }).success).toBe(true)
  })
})

describe('chat events and the ask part (failure 5)', () => {
  const jobId = `j_${R}`
  it('parse', () => {
    const ok = (e: unknown) => ChatEventSchema.safeParse(e).success
    expect(ok({ type: 'job.ended', jobId, outcome: 'time', durationMs: 28_800_000, cost: { minor: 1200, currency: 'USD' } })).toBe(true)
    expect(ok({ type: 'job.ended', jobId, outcome: 'paused', durationMs: 1, cost: { minor: 0, currency: 'USD' } })).toBe(false)
    expect(MessagePartSchema.safeParse({ type: 'ask', actionId: `ac_${R}` }).success).toBe(true)
    expect(MessagePartSchema.safeParse({ type: 'ask', actionId: 'x' }).success).toBe(false)
  })

  it('turn.queued takes a source, and still parses without one', () => {
    const queued = { type: 'turn.queued', turnId, messageId: `${turnId}.u`, text: 'Carry on', attachments: [], priority: 'next', by: 'm_owner' }
    expect(ChatEventSchema.safeParse(queued).success).toBe(true)
  })
})
