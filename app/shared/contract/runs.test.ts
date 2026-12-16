// The chat contract (runs.ts, chats.ts, attachments.ts, requests.ts). Every expected value is a literal written here or
// the runner protocol's own rule, never read from the code under test. Ways it can fail, written down first:
//  1. a turn failure the BrandAgent reports (`budget_busy`, `max_turns`, `turn_budget`) doesn't parse, or the list drifts;
//  2. the socket accepts a frame version it can't read, or refuses version 1;
//  3. a chat id the runner refuses passes here (a run that can never start), or one it takes is refused;
//  4. a send whose composed prompt is over the runner's cap less 2,000 passes, or one at the cap is refused;
//  5. the envelope refuses a frame with an unknown `v` or event, so the client can't skip it (version-first decode);
//  6. route 23 takes a chat id or title outside its rule.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { RunStartFields } from '../protocol/index.ts'
import { OFF_MAX } from '../../hub/index/schemas.ts'
import { TOOLS_OFF_MAX } from './connections.ts'
import {
  AttachmentRefSchema, ChatEventSchema, ChatFrameEnvelopeSchema, ChatIdSchema, CreateChatInputSchema, HELPER_SUMMARY_MAX_CHARS, PauseStateSchema,
  SendTurnInputSchema, StoredMessageSchema, TurnFailureSchema, ActiveRunsSchema, acceptsChatVersion, composeTurnPrompt,
} from './index.ts'

const runId = 'r_0123456789abcdefABCDEF'
const turnId = 't_0123456789abcdefABCDEF'
const at = { iso: '2026-11-20T10:00:00.000Z', ms: Date.parse('2026-11-20T10:00:00.000Z') }

describe('turn failures (failure 1)', () => {
  // `model_off`: the turn's model was switched off (or lost its price) while it
  // waited; it is rechecked at start.
  // `structured_output`: the run asked for it and has none it can give. `job_budget`: a job's turn its budget can't start.
  it('are exactly the twelve the design lists, plus model_off, structured_output and job_budget', () => {
    expect([...TurnFailureSchema.options].sort()).toEqual([
      'budget_busy', 'cap_reached', 'files', 'job_budget', 'max_turns', 'model_off', 'pool_full', 'protocol', 'sdk_error',
      'session_crashed', 'store', 'structured_output', 'timeout', 'turn_budget', 'unknown',
    ])
    for (const r of ['budget_busy', 'max_turns', 'turn_budget', 'model_off', 'structured_output', 'job_budget']) {
      expect(ChatEventSchema.safeParse({ type: 'turn.finished', turnId, outcome: 'failed', reason: r }).success, r).toBe(true)
    }
  })
})

describe('the socket version (failure 2)', () => {
  it('accepts 2 and 1 and nothing else', () => {
    expect(acceptsChatVersion(2)).toBe(true)
    expect(acceptsChatVersion(1)).toBe(true)
    for (const v of [0, 3, -1, 1.5, Number.NaN]) expect(acceptsChatVersion(v), String(v)).toBe(false)
  })
})

describe('chat ids (failure 3)', () => {
  const protocolChatId = RunStartFields.shape.chatId
  test.prop([fc.oneof(fc.string({ maxLength: 70 }), fc.string({ unit: fc.constantFrom(...'aZ09_-.~ /é'), maxLength: 70 }))])(
    'match the runner protocol on any string',
    s => { expect(ChatIdSchema.safeParse(s).success, JSON.stringify(s)).toBe(protocolChatId.safeParse(s).success) },
  )
  it('accept and refuse these', () => {
    for (const ok of ['c', 'chat-1', 'A_b-9', 'x'.repeat(64)]) expect(ChatIdSchema.safeParse(ok).success, ok).toBe(true)
    for (const bad of ['', 'x'.repeat(65), 'chat 1', 'chat.1', 'chat/1', 'é']) expect(ChatIdSchema.safeParse(bad).success, bad).toBe(false)
  })
})

describe('a part frame on the live stream', () => {
  const part = (messageId: string) => ({ type: 'part', turnId, messageId, part: { type: 'question', questionId: 'q_0123456789abcdefABCDEF' }, model: 'm', at: { iso: new Date(1000).toISOString(), ms: 1000 } })
  it('takes a question card asked after its turn ended (`<turnId>.q`), as history keeps it', () => {
    for (const ok of ['u', 'q', '0', '3', '999999']) expect(ChatEventSchema.safeParse(part(`${turnId}.${ok}`)).success, ok).toBe(true)
    for (const bad of ['', 'x', 'Q', 'qq', '01', '1000000', 's1']) expect(ChatEventSchema.safeParse(part(`${turnId}.${bad}`)).success, bad).toBe(false)
  })
})

describe("a helper's frames", () => {
  const started = (o: Record<string, unknown>) => ({ type: 'helper.started', turnId, helperId: 'toolu_01A', name: 'Read refund reasons', work: 'reading', ...o })
  it('take a name of 1 to 80 characters, a known work word and an id the chat can carry', () => {
    for (const ok of [{}, { name: 'x' }, { name: 'n'.repeat(80) }, { work: 'files' }, { helperId: 'a'.repeat(64) }]) {
      expect(ChatEventSchema.safeParse(started(ok)).success, JSON.stringify(ok)).toBe(true)
    }
    for (const bad of [{ name: '' }, { name: 'n'.repeat(81) }, { work: 'researcher' }, { work: 'working on files' }, { helperId: 'a'.repeat(65) }, { helperId: 'toolu.1' }, { helperId: '' }]) {
      expect(ChatEventSchema.safeParse(started(bad)).success, JSON.stringify(bad)).toBe(false)
    }
  })
  it('end done or failed, and a step names its helper only by such an id', () => {
    for (const outcome of ['done', 'failed']) expect(ChatEventSchema.safeParse({ type: 'helper.ended', turnId, helperId: 'toolu_01A', outcome }).success).toBe(true)
    for (const outcome of ['stopped', 'ok', '']) expect(ChatEventSchema.safeParse({ type: 'helper.ended', turnId, helperId: 'toolu_01A', outcome }).success).toBe(false)
    // A finding is optional plain text with the name's cap: 1 to HELPER_SUMMARY_MAX_CHARS characters, never empty.
    for (const summary of [undefined, 'Refunds are mostly sizing.', 'x'.repeat(HELPER_SUMMARY_MAX_CHARS)]) {
      expect(ChatEventSchema.safeParse({ type: 'helper.ended', turnId, helperId: 'toolu_01A', outcome: 'done', ...(summary === undefined ? {} : { summary }) }).success).toBe(true)
    }
    for (const summary of ['', 'x'.repeat(HELPER_SUMMARY_MAX_CHARS + 1), 42]) {
      expect(ChatEventSchema.safeParse({ type: 'helper.ended', turnId, helperId: 'toolu_01A', outcome: 'done', summary }).success, JSON.stringify(summary)).toBe(false)
    }
    const step = (helper?: string) => ({ type: 'step', turnId, stepId: `${turnId}.s2`, label: 'Reading a file', tool: 'Read', ...(helper === undefined ? {} : { helper }) })
    expect(ChatEventSchema.safeParse(step()).success).toBe(true)
    expect(ChatEventSchema.safeParse(step('toolu_01A')).success).toBe(true)
    expect(ChatEventSchema.safeParse(step('toolu 1')).success).toBe(false)
  })
})

describe('a send (failure 4)', () => {
  const base = { clientTurnKey: 'key-0001', model: 'sonnet' }
  it('takes a text up to 198,000 characters and refuses one more', () => {
    expect(SendTurnInputSchema.safeParse({ ...base, text: 'a'.repeat(198_000) }).success).toBe(true)
    expect(SendTurnInputSchema.safeParse({ ...base, text: 'a'.repeat(198_001) }).success).toBe(false)
  })
  it('counts the quote and the attachment lines in the cap', () => {
    // "> q\n\n" is 5 characters before the text.
    expect(composeTurnPrompt({ text: 'hi', quote: 'q' })).toBe('> q\n\nhi')
    expect(composeTurnPrompt({ text: 'hi', quote: 'a\nb', attachments: [{ fileId: 'f_0123456789abcdefABCDEF', name: 'x.csv' }] }))
      .toBe('> a\n> b\n\nhi\n\nAttached file: inputs/f_0123456789abcdefABCDEF-x.csv')
    // Prompt v9: the server's lines for the turn come last, after the attachments; none (or empty) leaves the prompt as it was.
    expect(composeTurnPrompt({ text: 'hi', quote: 'q', attachments: [{ fileId: 'f_0123456789abcdefABCDEF', name: 'x.csv' }], context: '[Inhouse: a]\n[Inhouse: b]' }))
      .toBe('> q\n\nhi\n\nAttached file: inputs/f_0123456789abcdefABCDEF-x.csv\n\n[Inhouse: a]\n[Inhouse: b]')
    expect(composeTurnPrompt({ text: 'hi', context: '' })).toBe('hi')
    expect(SendTurnInputSchema.safeParse({ ...base, quote: 'q', text: 'a'.repeat(197_995) }).success).toBe(true)
    expect(SendTurnInputSchema.safeParse({ ...base, quote: 'q', text: 'a'.repeat(197_996) }).success).toBe(false)
  })
  it('defaults priority and attachments, and refuses a bad key, an empty text or 11 attachments', () => {
    expect(SendTurnInputSchema.parse({ ...base, text: 'x' })).toEqual({ ...base, text: 'x', priority: 'next', attachments: [] })
    expect(SendTurnInputSchema.safeParse({ ...base, clientTurnKey: 'short', text: 'x' }).success).toBe(false)
    expect(SendTurnInputSchema.safeParse({ ...base, text: '' }).success).toBe(false)
    // Distinct ids (the same id twice is refused on its own, below).
    const att = (i: number) => ({ fileId: `f_0123456789abcdefABCD${String(i).padStart(2, '0')}`, name: 'a.pdf' })
    expect(SendTurnInputSchema.safeParse({ ...base, text: 'x', attachments: Array.from({ length: 10 }, (_, i) => att(i)) }).success).toBe(true)
    expect(SendTurnInputSchema.safeParse({ ...base, text: 'x', attachments: Array.from({ length: 11 }, (_, i) => att(i)) }).success).toBe(false)
  })
  it('takes switched-off tools as connection or built-in account ids, at most TOOLS_OFF_MAX', () => {
    const off = (list: string[]) => SendTurnInputSchema.safeParse({ ...base, text: 'x', connectionsOff: list }).success
    expect(off(['mcp:notes', 'mcp:slackworkspace', 'shopify:store'])).toBe(true)
    expect(off(Array.from({ length: TOOLS_OFF_MAX }, (_, i) => `mcp:n${i}x`))).toBe(true)
    expect(off(Array.from({ length: TOOLS_OFF_MAX + 1 }, (_, i) => `mcp:n${i}x`))).toBe(false)
    // The hub's run scope takes the same list, so every list the send takes parses there (pinned here: the hub's typecheck can't reach this file's imports).
    expect(OFF_MAX).toBe(TOOLS_OFF_MAX)
    for (const bad of ['shopify', 'shopify:', 'Shopify:store', 'mcp:', 'mcp:Notes', 'mcp:n', 'mcp:1notes', `mcp:${'a'.repeat(25)}`]) expect(off([bad]), bad).toBe(false)
  })
  it('takes an attachment ref only with an f_ id of 22 characters and a 1-200 character name without control characters', () => {
    expect(AttachmentRefSchema.safeParse({ fileId: 'f_0123456789abcdefABCDE', name: 'a' }).success).toBe(false)
    expect(AttachmentRefSchema.safeParse({ fileId: 'f_0123456789abcdefABCDEF', name: '' }).success).toBe(false)
    expect(AttachmentRefSchema.safeParse({ fileId: 'f_0123456789abcdefABCDEF', name: 'n'.repeat(200) }).success).toBe(true)
    expect(AttachmentRefSchema.safeParse({ fileId: 'f_0123456789abcdefABCDEF', name: 'n'.repeat(201) }).success).toBe(false)
    for (const bad of ['a\nb', 'a\u0000', '\t', 'x\u007f', 'x\u0085']) expect(AttachmentRefSchema.safeParse({ fileId: 'f_0123456789abcdefABCDEF', name: bad }).success, JSON.stringify(bad)).toBe(false)
    for (const ok of ['report final.pdf', 'café.csv', 'ü—x.txt']) expect(AttachmentRefSchema.safeParse({ fileId: 'f_0123456789abcdefABCDEF', name: ok }).success, ok).toBe(true)
  })
})

describe('the frame envelope (failure 5)', () => {
  it('parses an unknown version and an unknown event, so the client decides', () => {
    const frame = { v: 7, chatId: 'chat-1', runId, seq: 3, at, event: { type: 'from.the.future', x: 1 } }
    expect(ChatFrameEnvelopeSchema.safeParse(frame).success).toBe(true)
    expect(ChatEventSchema.safeParse(frame.event).success).toBe(false)
    expect(ChatFrameEnvelopeSchema.safeParse({ ...frame, seq: 0 }).success).toBe(false)
  })
})

describe('route 23 and the rest (failure 6)', () => {
  it('takes a chat id by the protocol rule and a 1-200 character title', () => {
    expect(CreateChatInputSchema.safeParse({ id: 'chat-1', title: 't' }).success).toBe(true)
    expect(CreateChatInputSchema.safeParse({ id: 'chat-1', title: 't'.repeat(200) }).success).toBe(true)
    expect(CreateChatInputSchema.safeParse({ id: 'chat-1', title: '' }).success).toBe(false)
    expect(CreateChatInputSchema.safeParse({ id: 'chat-1', title: 't'.repeat(201) }).success).toBe(false)
    expect(CreateChatInputSchema.safeParse({ id: 'chat 1', title: 't' }).success).toBe(false)
  })
  it('lets an Inhouse member (an m_ id) be the one who paused', () => {
    expect(PauseStateSchema.safeParse({ paused: true, at, by: 'm_ih_subject-1' }).success).toBe(true)
    expect(PauseStateSchema.safeParse({ paused: false, at: null, by: null }).success).toBe(true)
  })
  it('stores a message with its turn, run, position and time', () => {
    expect(StoredMessageSchema.safeParse({ id: `${turnId}.u`, role: 'user', text: 'hi', turnId, runId, pos: 0, at }).success).toBe(true)
    expect(StoredMessageSchema.safeParse({ id: `${turnId}.1`, role: 'agent', part: { type: 'text', text: 'ok' }, trace: runId, turnId, runId, pos: 1 }).success).toBe(false)
  })
})

describe('a send names each attachment once (route 29, the runner refuses an attachment named twice)', () => {
  const send = { clientTurnKey: 'key-dup0001', text: 'hi', model: 'sonnet' }
  const a = { fileId: 'f_AAAAAAAAAAAAAAAAAAAAAA', name: 'a.pdf' }
  const b = { fileId: 'f_BBBBBBBBBBBBBBBBBBBBBB', name: 'a.pdf' }
  it('refuses the same id twice, whatever the names; takes two ids with one name', () => {
    expect(SendTurnInputSchema.safeParse({ ...send, attachments: [a, { ...a, name: 'b.pdf' }] }).success).toBe(false)
    expect(SendTurnInputSchema.safeParse({ ...send, attachments: [a, b] }).success).toBe(true)
  })
})

// Route 32's answer: `{ runs: ActiveRun[] }`. Ways it can fail: a bare array, a run id that isn't one,
// or a missing `live` parses.
describe('route 32: the active runs envelope', () => {
  it('parses { runs } and refuses a bare array or a malformed run', () => {
    const run = { runId: 'r_AAAAAAAAAAAAAAAAAAAAAA', chatId: 'c_AAAAAAAAAAAAAAAAAAAAAA', lastSeq: 6, live: false }
    expect(ActiveRunsSchema.parse({ runs: [run] })).toEqual({ runs: [run] })
    expect(ActiveRunsSchema.parse({ runs: [] })).toEqual({ runs: [] })
    expect(ActiveRunsSchema.safeParse([run]).success).toBe(false)
    expect(ActiveRunsSchema.safeParse({ runs: [{ ...run, runId: 't_AAAAAAAAAAAAAAAAAAAAAA' }] }).success).toBe(false)
    const { live: _live, ...noLive } = run
    expect(ActiveRunsSchema.safeParse({ runs: [noLive] }).success).toBe(false)
  })
})
