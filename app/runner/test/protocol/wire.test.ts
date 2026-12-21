// The Worker <-> runner schemas. Ways they could fail, written first:
// - a valid message doesn't survive encode then parse unchanged (round trip);
// - an unknown field slips through (every object is strict) or a known one is dropped;
// - a version outside ACCEPTED_VERSIONS is accepted, or a non-canonical spelling (`01`) of one is;
// - an empty prompt passes without resume; the body cap can't hold a RunStart at its field caps;
// - a deferred input or a usage over its cap passes;
// - negotiation picks a version one side doesn't speak;
// - /health from a runner that doesn't count quarantined users yet fails the parse, or a bad count passes.
// v2, also written first:
// - a v2 message written by hand (bytes in fixtures/v2, not made by these encoders) fails to parse, or parses to
//   something other than what it says; a v1 message (fixtures/v1) parses, or is refused for some other reason than the
//   field v2 changed (v1 is refused: ACCEPTED_VERSIONS is [2]);
// - a resume without `expect`, or a first run with one, passes; `lastUuid` without its index (or past `mainEntries`)
//   passes; a system prompt over 64 KB of UTF-8, an 11th attachment, one outside `inputs/`, one the files route can't
//   carry (a `.`, `..` or empty segment, `#`, `\`) or one named twice passes;
// - an empty store (`mainEntries: 0`) is refused in a checkpoint or `released`, or passes with a uuid or an index;
// - an sdk message over SDK_MESSAGE_MAX_BYTES passes; a batch at PUSH_BATCH_MAX_BYTES (events at the buffer's cap, the
//   most events, the longest turn id) is refused, or the body cap is smaller than such a batch;
// - a push batch mixes runs, skips or repeats a seq, is empty or over its cap; a status says unknown with seqs, or acked
//   past its last seq; a refusal code outside the four, or with a status other than its own.
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { fc, it } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { z } from 'zod'
import {
  ACCEPTED_VERSIONS,
  COLD_WHY_VERSION,
  OUTPUT_SCHEMA_MAX_BYTES,
  STRUCTURED_MAX_DEPTH,
  STRUCTURED_OUTPUT_MAX_BYTES,
  jsonDepth,
  ATTACHMENTS_MAX,
  AuditPost,
  PUSH_BATCH_MAX_BYTES,
  PUSH_BATCH_MAX_EVENTS,
  PUSH_BUFFER_MAX_BYTES,
  SDK_MESSAGE_MAX_BYTES,
  PushAck,
  PushBatch,
  RUN_REFUSAL_STATUS,
  RunAdmission,
  RunRefusal,
  RunStatus,
  SYSTEM_PROMPT_MAX_BYTES,
  DEFERRED_INPUT_MAX_BYTES,
  BRAND_SKILLS_VERSION,
  AuditEntry,
  ANSWER_BYTES_VERSION,
  SKILL_CAPS_VERSION,
  HELPERS_VERSION,
  auditEntryForPeer,
  startForPeer,
  TYPED_LINKS_VERSION,
  PREVIEWS_VERSION,
  TITLES_VERSION,
  NO_FILES_VERSION,
  SPEED_VERSION,
  TOOL_STAMP_VERSION,
  BootMarks,
  RunTiming,
  TIMING_TOOLS_MAX,
  terminalForPeer,
  TITLE_FROM_MAX_CHARS,
  TITLE_TEXT_MAX_CHARS,
  HELPER_DESCRIPTION_MAX_BYTES,
  HELPER_PROMPT_MAX_BYTES,
  auditInputSha256,
  canonicalJson,
  Health,
  PROMPT_MAX_CHARS,
  PROTOCOL_VERSION,
  RUN_START_MAX_BYTES,
  RunEventBody,
  USAGE_MAX_BYTES,
  RunStart,
  acceptsVersion,
  encodeRunEvent,
  negotiateVersion,
  parseRunEvent,
  parseRunEventLine,
  type RunEvent,
} from '../../../shared/protocol/index.ts'
import { BRAND_SKILL_BODY_MAX, BRAND_SKILLS_BYTES_MAX, brandSkillBytes, brandSkillDescriptionProblem, brandSkillNameProblem, cleanBody } from '../../../shared/protocol/brand-skills.ts'

const id = fc.stringMatching(/^[A-Za-z0-9_-]{1,64}$/)
const runStartFields = fc.record({
  runId: id,
  chatId: id,
  sessionId: fc.uuid({ version: 4 }),
  resume: fc.constant(true),
  prompt: fc.string({ maxLength: 200 }),
  model: fc.constantFrom('claude-sonnet-5-6', 'claude-opus-5-6'),
  sideModel: fc.constant('claude-haiku-5-5'),
  systemPrompt: fc.string({ maxLength: 200 }),
  attachments: fc.uniqueArray(fc.stringMatching(/^[a-z0-9-]{1,20}\.pdf$/).map((n) => `inputs/${n}`), { maxLength: ATTACHMENTS_MAX }),
  effort: fc.constantFrom('low', 'medium', 'high', 'xhigh', 'max'),
  maxTurns: fc.integer({ min: 1, max: 500 }),
  maxBudgetUsd: fc.double({ min: 0.01, max: 1000, noNaN: true }),
  runToken: fc.stringMatching(/^[\x21-\x7e]{16,64}$/),
  webFetchDomains: fc.option(fc.array(fc.domain().map((d) => d.toLowerCase()), { maxLength: 4 }), { nil: null }),
  fileCaps: fc.record({
    maxFileBytes: fc.integer({ min: 1, max: 1e9 }),
    maxFilesPerTurn: fc.integer({ min: 1, max: 100 }),
    maxRestoreBytes: fc.integer({ min: 0, max: 1e9 }),
    allowedTypes: fc.array(fc.constantFrom('application/pdf', 'image/png', 'text/csv'), { maxLength: 3 }),
  }),
})
const uuid = fc.uuid({ version: 4 })
/** A store state: `lastUuid` and its index both null, or both set with the index inside `mainEntries`. */
const stateArb = (min: number) =>
  fc.integer({ min, max: 10_000 }).chain((mainEntries) =>
    mainEntries === 0
      ? fc.constant({ mainEntries, lastUuid: null, lastUuidIndex: null })
      : fc.oneof(
          fc.constant({ mainEntries, lastUuid: null, lastUuidIndex: null }),
          fc.record({ mainEntries: fc.constant(mainEntries), lastUuid: uuid as fc.Arbitrary<string | null>, lastUuidIndex: fc.nat(mainEntries - 1) as fc.Arbitrary<number | null> }),
        ),
  )
// `resume` is free except that an empty prompt needs it; `expect` is set exactly on a resume.
const runStartArb: fc.Arbitrary<RunStart> = fc
  .tuple(runStartFields, fc.boolean(), stateArb(1))
  .map(([s, resume, state]) => {
    const r = s.prompt === '' ? true : resume
    return { ...s, resume: r, expect: r ? state : null }
  })

const reason = fc.constantFrom('session_crashed', 'protocol', 'store', 'files', 'interrupted', 'stopped', 'timeout', 'sdk_error' as const)
const bodyArb: fc.Arbitrary<RunEventBody> = fc.oneof(
  fc.record({ type: fc.constant('started' as const), sessionId: fc.uuid({ version: 4 }), resume: fc.boolean() }),
  // z.record drops an own `__proto__` key (safe, and intended), so the round trip leaves it out of the generators.
  fc.record({ type: fc.constant('sdk' as const), message: fc.dictionary(fc.string().filter((k) => k !== '__proto__'), fc.jsonValue()), truncated: fc.boolean() }),
  fc.record({ type: fc.constant('file_saved' as const), path: fc.string({ maxLength: 50 }), bytes: fc.nat(), contentType: fc.constant('application/pdf'), sha256: fc.stringMatching(/^[0-9a-f]{64}$/) }),
  fc.record({ type: fc.constant('file_refused' as const), path: fc.string({ maxLength: 50 }), reason: fc.constantFrom('too_large', 'too_many', 'type_not_allowed', 'save_failed', 'bad_name' as const) }),
  fc.record({ type: fc.constant('files_restored' as const), restored: fc.nat(), bytes: fc.nat(), leftOut: fc.array(fc.string({ maxLength: 50 }), { maxLength: 5 }) }),
  fc.record({
    type: fc.constant('audit' as const),
    entry: fc.record({ hook: fc.constantFrom('PreToolUse', 'PostToolUse'), toolName: fc.string({ maxLength: 40 }), toolUseId: fc.string({ maxLength: 40 }), decision: fc.constantFrom('allow', 'deny', 'defer'), input: fc.jsonValue({ maxDepth: 3 }) }, { requiredKeys: ['hook', 'toolName', 'decision', 'input'] }),
  }),
  fc.record({ type: fc.constant('mirror_error' as const), message: fc.string({ maxLength: 100 }) }),
  fc.record({ type: fc.constant('deferred' as const), toolUseId: fc.string({ maxLength: 40 }), toolName: fc.string({ maxLength: 40 }), input: fc.jsonValue() }),
  fc.tuple(stateArb(0), fc.nat()).map(([state, runEntries]) => ({ type: 'checkpoint' as const, ...state, runEntries })),
  fc.constant({ type: 'heartbeat' as const }),
  fc.record({ type: fc.constant('released' as const), checkpoint: fc.option(stateArb(0), { nil: null }), queryRan: fc.boolean() }),
  fc.record({
    type: fc.constant('finished' as const),
    subtype: fc.constantFrom('success', 'error_max_turns'),
    isError: fc.boolean(),
    numTurns: fc.nat(),
    costUsd: fc.double({ min: 0, max: 100, noNaN: true }),
    usage: fc.dictionary(fc.string().filter((k) => k !== '__proto__'), fc.nat()),
  }),
  fc.record({ type: fc.constant('failed' as const), reason, message: fc.string({ maxLength: 100 }) }),
  fc.record({ type: fc.constant('title' as const), text: fc.string({ minLength: 1, maxLength: TITLE_TEXT_MAX_CHARS }) }),
)

describe('RunStart', () => {
  it.prop([runStartArb])('round trips through JSON', (start) => {
    expect(RunStart.parse(JSON.parse(JSON.stringify(start)))).toEqual(start)
  })

  it.prop([runStartArb, fc.string({ minLength: 1, maxLength: 20 }).filter((k) => !(k in RunStart.shape) && k !== '__proto__')])(
    'refuses an unknown field',
    (start, key) => {
      expect(RunStart.safeParse({ ...start, [key]: 1 }).success).toBe(false)
    },
  )

  // outputFormat, webSearch and brandSkills are the optional fields (v2, additive: structured output; absent is off),
  // and the helpers' agents, subagentModel and actions (additive the same way), the typed links' webFetchTyped (v7, the
  // same way), a new chat's titleFrom (v9, the same way), the late audit route's auditLate (v10, the same way) and the
  // store's storeDelta, the kept session's keepSession and the live lane's live (v10, the same way), and the tool lists'
  // toolStamp (the same way: absent, a kept turn reads its lists) and the chat's noFiles (v11 too, the same way).
  const OPTIONAL_START_KEYS = ['outputFormat', 'webSearch', 'brandSkills', 'agents', 'subagentModel', 'actions', 'webFetchTyped', 'titleFrom', 'auditLate', 'storeDelta', 'keepSession', 'live', 'toolStamp', 'noFiles']
  it.prop([runStartArb, fc.constantFrom(...Object.keys(RunStart.shape).filter((k) => !OPTIONAL_START_KEYS.includes(k)))])('refuses a missing field', (start, key) => {
    const copy: Record<string, unknown> = { ...start }
    delete copy[key]
    expect(RunStart.safeParse(copy).success).toBe(false)
  })

  it('takes a toolStamp only as a sha-256 in lowercase hex', () => {
    const start = fc.sample(runStartArb, 1)[0]!
    expect(RunStart.safeParse({ ...start, toolStamp: 'a'.repeat(64) }).success).toBe(true)
    for (const bad of ['', 'a'.repeat(63), 'a'.repeat(65), 'A'.repeat(64), 'g'.repeat(64), 7]) expect(RunStart.safeParse({ ...start, toolStamp: bad }).success, String(bad)).toBe(false)
  })

  it('takes "" as the deferred-answer resume prompt, and only with resume: true', () => {
    expect(RunStart.shape.prompt.parse('')).toBe('')
    const start = fc.sample(runStartArb, 1)[0]!
    const expectState = { mainEntries: 1, lastUuid: null, lastUuidIndex: null }
    expect(RunStart.safeParse({ ...start, prompt: '', resume: true, expect: expectState }).success).toBe(true)
    const refused = RunStart.safeParse({ ...start, prompt: '', resume: false, expect: null })
    expect(refused.success).toBe(false)
    expect(refused.error?.issues[0]?.path).toEqual(['prompt'])
  })

  // Ways the helpers' keys can go wrong, written first: a third helper or a missing one rides in, a helper
  // brings its own tools or model (the runner owns both), its words carry a control character (JSON's six-byte escape
  // would break the body cap) or pass their byte caps, `actions` isn't a boolean, or a model name the start's own rule
  // refuses.
  it('takes the helpers, the subagent model and the actions switch only in their frozen shape', () => {
    const start = fc.sample(runStartArb, 1)[0]!
    expect(start).not.toHaveProperty('subagentModel')
    const helper = { description: 'Finds facts on the web.', prompt: 'You research.\n\tCite every source.' }
    const agents = { researcher: helper, analyst: helper }
    const parses = (extra: Record<string, unknown>) => RunStart.safeParse({ subagentModel: 'claude-sonnet-5-6', ...start, ...extra }).success
    expect(parses({ agents, actions: true })).toBe(true)
    expect(parses({ subagentModel: undefined, actions: false })).toBe(true)
    // agents and subagentModel come together.
    expect(parses({ subagentModel: undefined, agents })).toBe(false)
    expect(parses({})).toBe(false)
    expect(parses({ agents: { researcher: helper } })).toBe(false)
    expect(parses({ agents: { ...agents, writer: helper } })).toBe(false)
    expect(parses({ agents: { ...agents, analyst: { ...helper, tools: ['Bash'] } } })).toBe(false)
    expect(parses({ agents: { ...agents, analyst: { ...helper, model: 'opus' } } })).toBe(false)
    expect(parses({ agents: { ...agents, analyst: { ...helper, prompt: 'a\u0001b' } } })).toBe(false)
    expect(parses({ agents: { ...agents, analyst: { ...helper, prompt: '' } } })).toBe(false)
    expect(parses({ agents: { ...agents, analyst: { ...helper, prompt: 'x'.repeat(HELPER_PROMPT_MAX_BYTES + 1) } } })).toBe(false)
    expect(parses({ agents: { ...agents, analyst: { ...helper, prompt: '€'.repeat(Math.floor(HELPER_PROMPT_MAX_BYTES / 3) + 1) } } })).toBe(false)
    expect(parses({ agents: { ...agents, analyst: { ...helper, description: 'x'.repeat(HELPER_DESCRIPTION_MAX_BYTES + 1) } } })).toBe(false)
    expect(parses({ agents, actions: 'yes' })).toBe(false)
    expect(parses({ agents, subagentModel: 'bad model' })).toBe(false)
  })

  /** A 1,024-character path under `inputs/` from segments of at most 255 UTF-8 bytes ('€' is three), `first` leading. */
  const longPath = (first: string) => {
    let path = `inputs/${first}${'€'.repeat(85 - first.length)}`
    while (path.length < 1024) path += `/${'€'.repeat(Math.min(85, 1024 - path.length - 1))}`
    return path
  }

  it('a RunStart at every field cap, its prompt written in the longest escapes, fits the body cap', () => {
    expect(longPath('0')).toHaveLength(1024)
    expect(longPath('0').split('/').slice(1).every((s) => new TextEncoder().encode(s).length <= 255)).toBe(true)
    const start: RunStart = {
      runId: 'r'.repeat(64),
      chatId: 'c'.repeat(64),
      sessionId: '7b0f8f0e-2a8c-4f4e-9d36-0c1c7f6b2a11',
      resume: true,
      // A control character is the longest a character gets in JSON: six bytes (\u0001).
      prompt: '\u0001'.repeat(PROMPT_MAX_CHARS),
      model: 'm'.repeat(128),
      sideModel: 'h'.repeat(128),
      // One byte of UTF-8 each, six in JSON.
      systemPrompt: '\u0001'.repeat(SYSTEM_PROMPT_MAX_BYTES),
      // Each unique (a digit first) and 1,024 characters long. A file name can't hold a control character (six bytes in
      // JSON) or a segment over 255 UTF-8 bytes, so the longest JSON per character is a three-byte one ('€'), 85 to a
      // 255-byte segment.
      attachments: Array.from({ length: ATTACHMENTS_MAX }, (_, i) => longPath(`${i}`)),
      expect: { mainEntries: Number.MAX_SAFE_INTEGER, lastUuid: '\u0001'.repeat(256), lastUuidIndex: Number.MAX_SAFE_INTEGER - 1 },
      effort: 'medium',
      maxTurns: 500,
      maxBudgetUsd: 1000,
      runToken: '!'.repeat(512),
      webFetchDomains: Array.from({ length: 200 }, (_, i) => `${String(i).padStart(3, '0')}${'a'.repeat(57)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(61)}`),
      fileCaps: { maxFileBytes: 1e15, maxFilesPerTurn: 1e15, maxRestoreBytes: 1e15, allowedTypes: Array.from({ length: 64 }, () => `application/${'x'.repeat(100)}`) },
      // v3: the brand skills at their byte budget, every character a quote (one byte of UTF-8, two in JSON: the most a
      // character allowed in them gets). 16 bodies at the body cap, the rest of the budget in the descriptions.
      brandSkills: Array.from({ length: 16 }, (_, i) => ({
        name: `s-${String(i).padStart(2, '0')}`,
        description: '"'.repeat(Math.floor((BRAND_SKILLS_BYTES_MAX - 16 * BRAND_SKILL_BODY_MAX - 16 * 4) / 16)),
        body: '"'.repeat(BRAND_SKILL_BODY_MAX),
      })),
      // Both helpers at their caps, every character a quote (two bytes in JSON, the most allowed), and the
      // longest model name.
      agents: {
        researcher: { description: '"'.repeat(HELPER_DESCRIPTION_MAX_BYTES), prompt: '"'.repeat(HELPER_PROMPT_MAX_BYTES) },
        analyst: { description: '"'.repeat(HELPER_DESCRIPTION_MAX_BYTES), prompt: '"'.repeat(HELPER_PROMPT_MAX_BYTES) },
      },
      subagentModel: 's'.repeat(128),
      actions: false,
      // v9: a new chat's first message at its cap, six bytes of JSON a character.
      titleFrom: '\u0001'.repeat(TITLE_FROM_MAX_CHARS),
      auditLate: true,
      storeDelta: true,
    }
    expect(RunStart.safeParse(start).success).toBe(true)
    expect(new TextEncoder().encode(JSON.stringify(start)).length).toBeLessThanOrEqual(RUN_START_MAX_BYTES)
  })
})

describe('run events', () => {
  it.prop([bodyArb, id, fc.nat()])('round trip through an NDJSON line', (body, runId, seq) => {
    const event = { runId, seq, ...body } as RunEvent
    const line = encodeRunEvent(event)
    expect(line.endsWith('\n')).toBe(true)
    expect(line.slice(0, -1)).not.toContain('\n')
    expect(parseRunEventLine(line)).toEqual(JSON.parse(line))
  })

  it.prop([bodyArb, fc.string({ minLength: 1, maxLength: 12 }).filter((k) => !['type', 'runId', 'seq', '__proto__'].includes(k))])(
    'refuse an unknown field (the sdk message itself is open)',
    (body, key) => {
      if (key in body) return
      expect(() => parseRunEventLine(JSON.stringify({ runId: 'r', seq: 0, ...body, [key]: 1 }))).toThrow()
    },
  )

  it('refuse a negative or fractional seq, and an unknown type', () => {
    const ok = { runId: 'r', type: 'heartbeat' }
    expect(() => parseRunEventLine(JSON.stringify({ ...ok, seq: -1 }))).toThrow()
    expect(() => parseRunEventLine(JSON.stringify({ ...ok, seq: 1.5 }))).toThrow()
    expect(() => parseRunEventLine(JSON.stringify({ ...ok, seq: 0, type: 'mystery' }))).toThrow()
  })
})

describe('versions', () => {
  it('v12 accepts itself, v11 and v10 (v9 and older are no longer spoken, v1 was never deployed)', () => {
    expect(PROTOCOL_VERSION).toBe(12)
    expect(ACCEPTED_VERSIONS).toEqual([12, 11, 10])
    expect(acceptsVersion('12')).toBe(true)
    expect(acceptsVersion('11')).toBe(true)
    expect(acceptsVersion('10')).toBe(true)
    expect(acceptsVersion('9')).toBe(false)
    expect(acceptsVersion('8')).toBe(false)
    expect(acceptsVersion('7')).toBe(false)
    expect(acceptsVersion('6')).toBe(false)
    expect(acceptsVersion('5')).toBe(false)
    expect(acceptsVersion('4')).toBe(false)
    expect(acceptsVersion('3')).toBe(false)
    expect(acceptsVersion('2')).toBe(false)
    expect(acceptsVersion('1')).toBe(false)
  })

  // v5 adds `FileCaps.maxAnswerBytes`, so a v5 side strips it for a v4 peer (startForPeer).
  it('the answer-total gate: from v5 (v6 and v7 bumped past it: every accepted version carries the answer total)', () => {
    expect(ANSWER_BYTES_VERSION).toBe(5)
    expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(ANSWER_BYTES_VERSION)
    expect(Math.min(...ACCEPTED_VERSIONS)).toBeGreaterThan(ANSWER_BYTES_VERSION)
  })

  // v6 widens the skill caps (35 skills, 24,000 characters, 384 KiB). A v5 runner's strict schema refuses a start
  // over its own (25, 12,000, 192 KiB), so the Worker cuts the list for it rather than have the chat refused.
  // v7 and v8 bumped past it: both accepted versions speak the wide caps, so the v5 cut below is kept (and tested) for a
  // peer no accepted version is any more.
  it('the skill-caps gate: v6 (v7 and v8 bumped past it: both accepted versions speak it)', () => {
    expect(SKILL_CAPS_VERSION).toBe(6)
    expect(PROTOCOL_VERSION).toBeGreaterThan(SKILL_CAPS_VERSION)
    expect(Math.min(...ACCEPTED_VERSIONS)).toBeGreaterThan(SKILL_CAPS_VERSION)
  })

  const skillFile = (name: string, body = 'Steps.') => ({ name, description: `Does ${name}.`, body })
  it('startForPeer: a v5 peer gets 25 skills at most, in name order, none over 12,000 characters, 192 KiB at most; a v6 peer gets them all', () => {
    // 30 small skills, named so name order differs from the order given.
    const many = Array.from({ length: 30 }, (_, i) => skillFile(`s-${String(29 - i).padStart(2, '0')}`))
    const start = { runId: 'r', brandSkills: many }
    expect(startForPeer(start, 6)).toEqual({ start, dropped: [] })
    const v5 = startForPeer(start, 5)
    expect(v5.dropped).toEqual(['brandSkills (over v5 caps)'])
    expect(v5.start.brandSkills.map((s) => s.name)).toEqual(Array.from({ length: 25 }, (_, i) => `s-${String(i).padStart(2, '0')}`))
    // A body over 12,000 UTF-16 units (as a v5 runner counts, so an emoji is two) is skipped, not the ones after it.
    const long = skillFile('a-long', '😀'.repeat(6_001))
    const fits = skillFile('b-fits', '😀'.repeat(6_000))
    const cut = startForPeer({ runId: 'r', brandSkills: [fits, long] }, 5)
    expect(cut.start.brandSkills).toEqual([fits])
    expect(cut.dropped).toEqual(['brandSkills (over v5 caps)'])
    // 192 KiB: stops at the first skill that would pass it.
    const big = (n: string) => skillFile(n, 'x'.repeat(12_000))
    const bytes = startForPeer({ runId: 'r', brandSkills: Array.from({ length: 20 }, (_, i) => big(`big-${String(i).padStart(2, '0')}`)) }, 5)
    expect(bytes.start.brandSkills.length).toBeLessThan(20)
    expect(bytes.start.brandSkills.reduce((n, x) => n + brandSkillBytes(x), 0)).toBeLessThanOrEqual(192 * 1024)
    expect(bytes.dropped).toEqual(['brandSkills (over v5 caps)'])
    // Nothing cut, nothing named; the input is never changed.
    expect(startForPeer({ runId: 'r', brandSkills: [skillFile('a'), skillFile('b')] }, 5).dropped).toEqual([])
    expect(start.brandSkills).toHaveLength(30)
    expect(start.brandSkills[0]!.name).toBe('s-29')
  })

  // A pinned copy of main's v5 `BrandSkillFile` and `BrandSkillFiles` (shared/protocol/brand-skills.ts before the wider caps), what a v5
  // runner parses: the name and description rules are unchanged since; the body counts `body.length` (UTF-16 units) against
  // 12,000; at most 25 skills, each name once, 192 KiB together.
  const v5BodyProblem = (body: string) => {
    if (body.trim().length === 0) return 'empty'
    if (body.length > 12_000) return 'long'
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(body)) return 'control'
    return null
  }
  const V5BrandSkillFile = z.strictObject({
    name: z.string().refine((n) => brandSkillNameProblem(n) === null),
    description: z.string().refine((d) => brandSkillDescriptionProblem(d) === null),
    body: z.string().refine((b) => cleanBody(b) === b && v5BodyProblem(b) === null),
  })
  const v5BrandSkills = z.array(V5BrandSkillFile).max(25)
    .refine((a) => new Set(a.map((s) => s.name)).size === a.length)
    .refine((a) => a.reduce((n, s) => n + brandSkillBytes(s), 0) <= 192 * 1024)
  it('the pinned v5 schema refuses what the bug let through: 7,000 emoji (14,000 UTF-16 units) is over its 12,000', () => {
    expect(v5BrandSkills.safeParse([skillFile('a', '😀'.repeat(7_000))]).success).toBe(false)
    expect(v5BrandSkills.safeParse([skillFile('a', '😀'.repeat(6_000))]).success).toBe(true)
    expect(startForPeer({ runId: 'r', brandSkills: [skillFile('a', '😀'.repeat(7_000)), skillFile('b')] }, 5).start.brandSkills).toEqual([skillFile('b')])
  })
  const body = fc.oneof(
    fc.integer({ min: 1, max: 24_000 }).map((n) => 'x'.repeat(n)),
    fc.integer({ min: 1, max: 12_000 }).map((n) => '😀'.repeat(n)),
    fc.integer({ min: 1, max: 12_000 }).map((n) => 'é€😀'.repeat(n).slice(0, n * 2)),
  )
  it.prop([fc.array(fc.record({ name: fc.stringMatching(/^n[a-z]{1,7}$/), body }), { maxLength: 35 })])(
    'startForPeer: whatever a v6 start holds (astral characters too), a v5 peer gets a list its old caps accept',
    (items) => {
      const seen = new Set<string>()
      const skills = items.filter((i) => !seen.has(i.name) && seen.add(i.name)).map((i) => skillFile(i.name, i.body))
      const sent = startForPeer({ runId: 'r', brandSkills: skills }, 5).start.brandSkills
      expect(v5BrandSkills.safeParse(sent).success).toBe(true)
    },
  )

  // v7 is the typed links' version; v8 and v9 bumped past it, so every accepted version speaks it. The v6 strip below is
  // kept (and tested) for a peer no accepted version is any more, and a runner still refuses a v6 start carrying it.
  it('the typed-links gate: v7 (bumped past: every accepted version speaks it)', () => {
    expect(TYPED_LINKS_VERSION).toBe(7)
    expect(PROTOCOL_VERSION).toBeGreaterThan(TYPED_LINKS_VERSION)
    expect(Math.min(...ACCEPTED_VERSIONS)).toBeGreaterThan(TYPED_LINKS_VERSION)
  })

  // v8 is the previews' version; v9 and v10 bumped past it, so both accepted versions speak it.
  it('the previews gate: v8 (v9 and v10 bumped past it: both accepted versions speak it)', () => {
    expect(PREVIEWS_VERSION).toBe(8)
    expect(PROTOCOL_VERSION).toBeGreaterThan(PREVIEWS_VERSION)
    expect(Math.min(...ACCEPTED_VERSIONS)).toBeGreaterThan(PREVIEWS_VERSION)
  })

  // v9 is the titles' version; v10 and v11 bumped past it, so both accepted versions speak it (the v8 strips stay, for a
  // peer no accepted version is any more).
  it('the titles gate: v9 (v10 bumped past it: both accepted versions speak it)', () => {
    expect(TITLES_VERSION).toBe(9)
    expect(PROTOCOL_VERSION).toBeGreaterThan(TITLES_VERSION)
    expect(Math.min(...ACCEPTED_VERSIONS)).toBeGreaterThan(TITLES_VERSION)
  })

  // v10 is the speed milestone's bump; v11 and v12 bumped past it, so every accepted version speaks it (the v9 strips stay, for a
  // peer no accepted version is any more).
  it('the speed gate: v10, the oldest accepted version, so every one speaks it', () => {
    expect(SPEED_VERSION).toBe(10)
    expect(PROTOCOL_VERSION).toBeGreaterThan(SPEED_VERSION)
    expect(Math.min(...ACCEPTED_VERSIONS)).toBe(SPEED_VERSION)
  })

  // v11 is the tool lists' stamp; the oldest accepted version is below it, so a v10 runner is never sent a
  // start's `toolStamp` (the Worker drops it) and refuses one that carries it.
  it('the tool stamp gate: v11, a version v10 is still accepted beside', () => {
    expect(TOOL_STAMP_VERSION).toBe(11)
    expect(Math.min(...ACCEPTED_VERSIONS)).toBeLessThan(TOOL_STAMP_VERSION)
  })

  // noFiles comes with the stamp's bump, so a v10 runner is never sent it.
  it("the noFiles gate: the stamp's version", () => {
    expect(NO_FILES_VERSION).toBe(TOOL_STAMP_VERSION)
    expect(Math.min(...ACCEPTED_VERSIONS)).toBeLessThan(NO_FILES_VERSION)
  })

  it('startForPeer and RunStart.noFiles: true or absent, a peer below its gate gets none, and never beside an attachment', () => {
    const start = { runId: 'r', noFiles: true }
    expect(startForPeer(start, NO_FILES_VERSION)).toEqual({ start, dropped: [] })
    expect(startForPeer(start, NO_FILES_VERSION - 1)).toEqual({ start: { runId: 'r' }, dropped: ['noFiles'] })
    expect(startForPeer({ runId: 'r' }, NO_FILES_VERSION - 1)).toEqual({ start: { runId: 'r' }, dropped: [] })
    const full = { ...fc.sample(runStartArb, 1)[0]!, attachments: [] }
    const ok = (noFiles: unknown, attachments: string[] = []) => RunStart.safeParse({ ...full, noFiles, attachments }).success
    expect(ok(undefined)).toBe(true)
    expect(ok(true)).toBe(true)
    for (const bad of [false, 1, 'true', null]) expect(ok(bad), JSON.stringify(bad)).toBe(false)
    expect(ok(undefined, ['inputs/a.csv'])).toBe(true)
    expect(ok(true, ['inputs/a.csv'])).toBe(false)
  })

  it('startForPeer: a v8 peer gets no titleFrom, a v9 peer gets the start as it is', () => {
    const start = { runId: 'r', titleFrom: 'What sold best last week?' }
    expect(startForPeer(start, 9)).toEqual({ start, dropped: [] })
    expect(startForPeer(start, 8)).toEqual({ start: { runId: 'r' }, dropped: ['titleFrom'] })
    expect(startForPeer({ runId: 'r' }, 8)).toEqual({ start: { runId: 'r' }, dropped: [] })
  })

  it('startForPeer and RunStart.auditLate: true or absent, and a v9 peer gets none', () => {
    const start = { runId: 'r', auditLate: true }
    expect(startForPeer(start, SPEED_VERSION)).toEqual({ start, dropped: [] })
    expect(startForPeer(start, 9)).toEqual({ start: { runId: 'r' }, dropped: ['auditLate'] })
    const full = fc.sample(runStartArb, 1)[0]!
    const ok = (auditLate: unknown) => RunStart.safeParse({ ...full, auditLate }).success
    expect(ok(undefined)).toBe(true)
    expect(ok(true)).toBe(true)
    for (const bad of [false, 1, 'true', null]) expect(ok(bad), JSON.stringify(bad)).toBe(false)
  })

  it('startForPeer and RunStart.storeDelta: true or absent, and a v9 peer gets none', () => {
    const start = { runId: 'r', storeDelta: true }
    expect(startForPeer(start, SPEED_VERSION)).toEqual({ start, dropped: [] })
    expect(startForPeer(start, 9)).toEqual({ start: { runId: 'r' }, dropped: ['storeDelta'] })
    const full = fc.sample(runStartArb, 1)[0]!
    const ok = (storeDelta: unknown) => RunStart.safeParse({ ...full, storeDelta }).success
    expect(ok(undefined)).toBe(true)
    expect(ok(true)).toBe(true)
    for (const bad of [false, 1, 'true', null]) expect(ok(bad), JSON.stringify(bad)).toBe(false)
  })

  it('RunStart.titleFrom: 1 to TITLE_FROM_MAX_CHARS characters, or absent', () => {
    const start = fc.sample(runStartArb, 1)[0]!
    const ok = (titleFrom: unknown) => RunStart.safeParse({ ...start, titleFrom }).success
    expect(ok(undefined)).toBe(true)
    expect(ok('x')).toBe(true)
    expect(ok('x'.repeat(TITLE_FROM_MAX_CHARS))).toBe(true)
    for (const bad of ['', 'x'.repeat(TITLE_FROM_MAX_CHARS + 1), 3, null]) expect(ok(bad), JSON.stringify(bad)).toBe(false)
  })

  it('title: 1 to TITLE_TEXT_MAX_CHARS characters of text, nothing else', () => {
    const ok = (body: Record<string, unknown>) => RunEventBody.safeParse({ type: 'title', ...body }).success
    expect(ok({ text: 'Best sellers by channel' })).toBe(true)
    expect(ok({ text: 'x'.repeat(TITLE_TEXT_MAX_CHARS) })).toBe(true)
    for (const bad of [{}, { text: '' }, { text: 'x'.repeat(TITLE_TEXT_MAX_CHARS + 1) }, { text: 3 }, { text: 'ok', extra: 1 }]) expect(ok(bad), JSON.stringify(bad)).toBe(false)
  })

  it('file_preview: a deck path and its hash, with a page count or null', () => {
    const sha256 = 'a'.repeat(64)
    const ok = (body: Record<string, unknown>) => RunEventBody.safeParse({ type: 'file_preview', path: 'outputs/q3.pptx', sha256, ...body }).success
    expect(ok({ pages: 12 })).toBe(true)
    expect(ok({ pages: null })).toBe(true)
    for (const bad of [{ pages: 0 }, { pages: 1.5 }, { pages: 10_001 }, {}, { pages: 3, sha256: 'A'.repeat(64) }, { pages: 3, extra: 1 }]) expect(ok(bad), JSON.stringify(bad)).toBe(false)
  })

  it('startForPeer: a v6 peer gets no webFetchTyped, a v7 peer gets the start as it is', () => {
    const start = { runId: 'r', webFetchDomains: [], webFetchTyped: ['https://example.com/a'] }
    expect(startForPeer(start, 7)).toEqual({ start, dropped: [] })
    expect(startForPeer(start, 6)).toEqual({ start: { runId: 'r', webFetchDomains: [] }, dropped: ['webFetchTyped'] })
    expect(startForPeer({ runId: 'r' }, 6)).toEqual({ start: { runId: 'r' }, dropped: [] })
  })

  it('RunStart.webFetchTyped: links as typedLinkKey writes them, 1 to 5, each once, only beside a list', () => {
    const start = { ...fc.sample(runStartArb, 1)[0]!, webFetchDomains: ['docs.example.com'] }
    const ok = (webFetchTyped: unknown, over: Record<string, unknown> = {}) => RunStart.safeParse({ ...start, webFetchTyped, ...over }).success
    expect(ok(['https://example.com/a?b=1', 'https://example.org/'])).toBe(true)
    expect(ok(undefined)).toBe(true)
    expect(ok(['https://example.com/a'], { webFetchDomains: [] })).toBe(true)
    for (const bad of [[], ['http://example.com/a'], ['https://example.com/a#f'], ['https://Example.com/a'], ['https://10.0.0.1/'], ['https://erp.local/'],
      ['https://example.com/a', 'https://example.com/a'], Array.from({ length: 6 }, (_, i) => `https://s${i}.example.com/`), ['not a link']]) {
      expect(ok(bad), JSON.stringify(bad)).toBe(false)
    }
    expect(ok(['https://example.com/a'], { webFetchDomains: null })).toBe(false)
  })

  // v4 is the helpers' version. The current version is the gate, and the one before it is below it, so a v4 side
  // must strip the keys for its v3 peer (startForPeer, auditEntryForPeer).
  it('the gates: brand skills from v3, the helper keys from v4 (v5 bumped past them: every accepted version now carries the helper keys)', () => {
    expect(BRAND_SKILLS_VERSION).toBe(3)
    expect(HELPERS_VERSION).toBe(4)
    expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(HELPERS_VERSION)
    expect(Math.min(...ACCEPTED_VERSIONS)).toBeGreaterThanOrEqual(HELPERS_VERSION)
  })

  const agents = { researcher: { description: 'Finds.', prompt: 'Research.' }, analyst: { description: 'Works.', prompt: 'Analyse.' } }
  it('startForPeer: a v3 peer gets no helper key (all three or none), a v4 peer gets the start as it is', () => {
    const start = { runId: 'r', brandSkills: [], agents, subagentModel: 'm', actions: false }
    expect(startForPeer(start, 4)).toEqual({ start, dropped: [] })
    const v3 = startForPeer(start, 3)
    expect(v3.start).toEqual({ runId: 'r', brandSkills: [] })
    expect(v3.dropped).toEqual(['agents', 'subagentModel', 'actions'])
    expect(startForPeer({ runId: 'r' }, 3)).toEqual({ start: { runId: 'r' }, dropped: [] })
    // The input is never changed.
    expect(start).toHaveProperty('agents')
  })

  it('startForPeer: a v4 peer gets fileCaps without maxAnswerBytes (the rest kept, the drop named), a v5 peer gets it as it is', () => {
    const caps = { maxFileBytes: 1, maxFilesPerTurn: 1, maxRestoreBytes: 1, allowedTypes: ['text/plain'] }
    const start = { runId: 'r', fileCaps: { ...caps, maxAnswerBytes: 9 } }
    expect(startForPeer(start, 5)).toEqual({ start, dropped: [] })
    expect(startForPeer(start, 4)).toEqual({ start: { runId: 'r', fileCaps: caps }, dropped: ['fileCaps.maxAnswerBytes'] })
    expect(startForPeer({ runId: 'r', fileCaps: caps }, 4)).toEqual({ start: { runId: 'r', fileCaps: caps }, dropped: [] })
    // The input is never changed.
    expect(start.fileCaps).toHaveProperty('maxAnswerBytes')
  })

  const helperKeys = fc.option(fc.record({ agentId: fc.option(fc.string({ minLength: 1, maxLength: 8 }), { nil: null }), inputSha256: fc.stringMatching(/^[0-9a-f]{64}$/) }), { nil: undefined })
  it.prop([helperKeys, fc.integer({ min: 0, max: 10 })])(
    'auditEntryForPeer: below v4 the entry carries neither agentId nor inputSha256; from v4 it is unchanged, and it always parses',
    (extra, version) => {
      const base = { hook: 'PreToolUse', toolName: 'Read', toolUseId: 'toolu_1', decision: 'allow', input: { cut: false, value: {} } }
      const together = extra === undefined ? base : { ...base, ...extra }
      const out = auditEntryForPeer(together, version)
      if (version < HELPERS_VERSION) {
        expect(out).not.toHaveProperty('agentId')
        expect(out).not.toHaveProperty('inputSha256')
        expect(out).toEqual(base)
      } else expect(out).toBe(together)
      expect(AuditEntry.safeParse(out).success).toBe(true)
    },
  )

  it.prop([fc.oneof(fc.integer({ min: -100, max: 1000 }).map(String), fc.string(), fc.nat(1000).map((n) => `0${n}`))])(
    'accepts exactly the canonical decimal of an accepted version',
    (header) => {
      expect(acceptsVersion(header)).toBe(ACCEPTED_VERSIONS.some((v) => String(v) === header))
    },
  )

  it('refuses a missing header', () => {
    expect(acceptsVersion(undefined)).toBe(false)
    expect(acceptsVersion(null)).toBe(false)
  })

  it('a Worker one version ahead negotiates down to the runner', () => {
    const runner = { version: PROTOCOL_VERSION, accepted: [...ACCEPTED_VERSIONS] }
    const workerAhead = [PROTOCOL_VERSION + 1, PROTOCOL_VERSION]
    expect(negotiateVersion(runner, workerAhead)).toBe(PROTOCOL_VERSION)
    expect(negotiateVersion({ version: PROTOCOL_VERSION + 2, accepted: [PROTOCOL_VERSION + 2, PROTOCOL_VERSION + 1] })).toBeNull()
  })

  it.prop([fc.uniqueArray(fc.nat(10), { minLength: 1 }), fc.uniqueArray(fc.nat(10), { minLength: 1 })])(
    'negotiation picks a version both sides accept, the highest such',
    (peer, ours) => {
      const v = negotiateVersion({ version: Math.max(...peer), accepted: peer }, ours)
      const shared = peer.filter((x) => ours.includes(x))
      expect(v).toBe(shared.length ? Math.max(...shared) : null)
    },
  )
})

describe('health', () => {
  const memory = { totalBytes: null, availableBytes: 1, rssBytes: 1, heapUsedBytes: 1 }
  const health = { ok: true, protocol: PROTOCOL_VERSION, live: 0, memory }

  it("an older runner's answer, without the quarantined count, still parses; with it, the count comes through", () => {
    expect(Health.parse(health).quarantinedUsers).toBeUndefined()
    expect(Health.parse({ ...health, quarantinedUsers: 3 }).quarantinedUsers).toBe(3)
  })

  it('refuses a count that is not a whole number from 0 up, and an unknown field', () => {
    for (const bad of [-1, 1.5, '3', null]) expect(Health.safeParse({ ...health, quarantinedUsers: bad }).success, String(bad)).toBe(false)
    expect(Health.safeParse({ ...health, quarantined: 1 }).success).toBe(false)
  })
})

describe('caps on the open shapes', () => {
  it('a deferred input or a usage over its cap fails the parse; at the cap it passes', () => {
    // {"a":"..."} is 8 bytes of framing around the string.
    const sized = (bytes: number) => ({ a: 'x'.repeat(bytes - 8) })
    const deferred = (input: unknown) => RunEventBody.safeParse({ type: 'deferred', toolUseId: 't', toolName: 'n', input }).success
    const finished = (usage: Record<string, unknown>) =>
      RunEventBody.safeParse({ type: 'finished', subtype: 'success', isError: false, numTurns: 1, costUsd: 0, usage }).success
    expect(deferred(sized(DEFERRED_INPUT_MAX_BYTES))).toBe(true)
    expect(deferred(sized(DEFERRED_INPUT_MAX_BYTES + 1))).toBe(false)
    expect(finished(sized(USAGE_MAX_BYTES))).toBe(true)
    expect(finished(sized(USAGE_MAX_BYTES + 1))).toBe(false)
  })

  it('an sdk message over its cap fails the parse; at the cap it passes', () => {
    const sized = (bytes: number) => ({ a: 'x'.repeat(bytes - 8) })
    const sdk = (message: Record<string, unknown>) => RunEventBody.safeParse({ type: 'sdk', message, truncated: false }).success
    expect(SDK_MESSAGE_MAX_BYTES).toBe(262_144)
    expect(sdk(sized(SDK_MESSAGE_MAX_BYTES))).toBe(true)
    expect(sdk(sized(SDK_MESSAGE_MAX_BYTES + 1))).toBe(false)
    // Bytes, not characters: 'é' is two.
    expect(sdk({ a: 'é'.repeat((SDK_MESSAGE_MAX_BYTES - 8) / 2) })).toBe(true)
    expect(sdk({ a: 'é'.repeat((SDK_MESSAGE_MAX_BYTES - 8) / 2) + 'x' })).toBe(false)
  })
})

// ---- v2

const fixtures = (version: 'v1' | 'v2') => {
  const dir = fileURLToPath(new URL(`./fixtures/${version}/`, import.meta.url))
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => ({ name: f, text: readFileSync(dir + f, 'utf8') }))
}
/** Each fixture file names its schema by the part of its name before the first dot. */
const parserFor = (name: string): ((raw: unknown) => unknown) => {
  const kind = name.split('.')[0]!
  const parsers: Record<string, (raw: unknown) => unknown> = {
    'run-start': (r) => RunStart.parse(r),
    event: (r) => parseRunEvent(r),
    'push-batch': (r) => PushBatch.parse(r),
    'push-ack': (r) => PushAck.parse(r),
    'audit-post': (r) => AuditPost.parse(r),
    'run-status': (r) => RunStatus.parse(r),
    'run-admission': (r) => RunAdmission.parse(r),
    'run-refusal': (r) => RunRefusal.parse(r),
  }
  const p = parsers[kind]
  if (!p) throw new Error(`no schema for fixture ${name}`)
  return p
}

describe('v2 wire fixtures (written by hand)', () => {
  const v2 = fixtures('v2')
  it('every v2 fixture parses to exactly what its bytes say', () => {
    expect(v2.length).toBeGreaterThanOrEqual(25)
    for (const f of v2) expect(parserFor(f.name)(JSON.parse(f.text)), f.name).toEqual(JSON.parse(f.text))
  })

  it('every v1 fixture is refused, on the field v2 changed', () => {
    const v1 = fixtures('v1')
    expect(v1.map((f) => f.name).sort()).toEqual(['event.checkpoint.json', 'event.file_saved.json', 'run-start.json'])
    /** The issues a parse threw: each issue's path, and the keys of an unrecognized-keys issue as `+key`. */
    const refusal = (name: string): string[] => {
      const f = v1.find((x) => x.name === name)!
      try {
        parserFor(name)(JSON.parse(f.text))
      } catch (e) {
        const issues = (e as { issues?: { path: PropertyKey[]; keys?: string[] }[] }).issues
        if (!issues) throw e
        return issues.flatMap((i) => [i.path.join('.'), ...(i.keys ?? []).map((k) => `+${k}`)])
      }
      throw new Error(`${name} parsed`)
    }
    expect(refusal('run-start.json')).toEqual(expect.arrayContaining(['sideModel', 'systemPrompt', 'attachments', 'expect']))
    expect(refusal('event.checkpoint.json')).toEqual(expect.arrayContaining(['+entries', 'mainEntries', 'lastUuid', 'lastUuidIndex', 'runEntries']))
    expect(refusal('event.file_saved.json')).toEqual(['sha256'])
  })
})

const fixture = (name: string) => JSON.parse(readFileSync(fileURLToPath(new URL(`./fixtures/v2/${name}`, import.meta.url)), 'utf8')) as Record<string, unknown>

describe('RunStart v2 limits', () => {
  const first = fixture('run-start.first.json')
  const resume = fixture('run-start.resume.json')
  const ok = (v: Record<string, unknown>) => RunStart.safeParse(v).success

  it('expect is required on a resume and refused on a first run', () => {
    expect(ok({ ...resume, expect: null })).toBe(false)
    expect(ok({ ...first, expect: resume.expect })).toBe(false)
    const { expect: _, ...noKey } = resume
    expect(ok(noKey)).toBe(false)
  })

  it('expect: mainEntries from 1, lastUuid and lastUuidIndex together, the index inside mainEntries', () => {
    const e = (over: Record<string, unknown>) => ok({ ...resume, expect: { mainEntries: 12, lastUuid: 'u', lastUuidIndex: 11, ...over } })
    expect(e({})).toBe(true)
    expect(e({ mainEntries: 0, lastUuid: null, lastUuidIndex: null })).toBe(false)
    expect(e({ mainEntries: 1, lastUuid: null, lastUuidIndex: null })).toBe(true)
    expect(e({ lastUuid: null })).toBe(false)
    expect(e({ lastUuidIndex: null })).toBe(false)
    expect(e({ lastUuidIndex: 12 })).toBe(false)
    expect(e({ lastUuidIndex: 0 })).toBe(true)
    expect(e({ lastUuidIndex: -1 })).toBe(false)
    expect(e({ lastUuidIndex: 1.5 })).toBe(false)
    expect(e({ lastUuid: '' })).toBe(false)
    expect(e({ lastUuid: 'x'.repeat(257) })).toBe(false)
    expect(e({ extra: 1 })).toBe(false)
  })

  it('systemPrompt: at most 64 KB of UTF-8 (bytes, not characters)', () => {
    expect(ok({ ...first, systemPrompt: '' })).toBe(true)
    expect(ok({ ...first, systemPrompt: 'a'.repeat(65_536) })).toBe(true)
    expect(ok({ ...first, systemPrompt: 'a'.repeat(65_537) })).toBe(false)
    // 'é' is two bytes: 32,768 of them is the cap, one more is over (while far under 64K characters).
    expect(ok({ ...first, systemPrompt: 'é'.repeat(32_768) })).toBe(true)
    expect(ok({ ...first, systemPrompt: 'é'.repeat(32_768) + 'a' })).toBe(false)
  })

  it('attachments: none the files route cannot carry, none twice', () => {
    expect(ok({ ...first, attachments: ['inputs/a.pdf', 'inputs/sub/b.pdf'] })).toBe(true)
    for (const bad of ['inputs/', 'inputs//a.pdf', 'inputs/./a.pdf', 'inputs/../a.pdf', 'inputs/..', 'inputs/.', 'inputs/a.pdf/', 'inputs/a#b.pdf', 'inputs/a\\b.pdf', 'inputs/\ud800.pdf']) {
      expect(ok({ ...first, attachments: [bad] }), bad).toBe(false)
    }
    expect(ok({ ...first, attachments: ['inputs/a.pdf', 'inputs/a.pdf'] })).toBe(false)
    expect(ok({ ...first, attachments: ['inputs/a.pdf', 'inputs/b.pdf', 'inputs/a.pdf'] })).toBe(false)
  })

  it('attachments: at most 10, each under inputs/', () => {
    const paths = (n: number) => Array.from({ length: n }, (_, i) => `inputs/f_${i}-a.pdf`)
    expect(ok({ ...first, attachments: paths(10) })).toBe(true)
    expect(ok({ ...first, attachments: paths(11) })).toBe(false)
    expect(ok({ ...first, attachments: ['outputs/a.pdf'] })).toBe(false)
    expect(ok({ ...first, attachments: ['a.pdf'] })).toBe(false)
    // The path cap (1,024 characters) from segments at the 255-byte limit; one character more is refused.
    const at = (last: number) => `inputs/${'a'.repeat(255)}/${'a'.repeat(255)}/${'a'.repeat(255)}/${'a'.repeat(last)}`
    expect(at(249)).toHaveLength(1024)
    expect(ok({ ...first, attachments: [at(249)] })).toBe(true)
    expect(ok({ ...first, attachments: [at(250)] })).toBe(false)
    // A segment of 255 bytes is carried; 256 is refused (the shared name rule), also when the bytes are multi-byte.
    expect(ok({ ...first, attachments: [`inputs/${'a'.repeat(255)}`] })).toBe(true)
    expect(ok({ ...first, attachments: [`inputs/${'a'.repeat(256)}`] })).toBe(false)
    expect(ok({ ...first, attachments: [`inputs/${'é'.repeat(128)}`] })).toBe(false)
  })

  it('webFetchDomains: null (any public host), a list, or [] (none); never a missing key or a bad host', () => {
    expect(ok({ ...first, webFetchDomains: null })).toBe(true)
    expect(ok({ ...first, webFetchDomains: [] })).toBe(true)
    expect(ok({ ...first, webFetchDomains: ['docs.example.com'] })).toBe(true)
    const { webFetchDomains: _, ...missing } = first
    expect(ok(missing)).toBe(false)
    expect(ok({ ...first, webFetchDomains: ['localhost'] })).toBe(false)
    expect(ok({ ...first, webFetchDomains: '*' })).toBe(false)
  })

  it('sideModel follows the model rule', () => {
    expect(ok({ ...first, sideModel: 'claude-haiku-5-5' })).toBe(true)
    expect(ok({ ...first, sideModel: '' })).toBe(false)
    expect(ok({ ...first, sideModel: 'm'.repeat(129) })).toBe(false)
    expect(ok({ ...first, sideModel: 'claude haiku' })).toBe(false)
  })
})

describe('v2 events', () => {
  const body = (v: Record<string, unknown>) => RunEventBody.safeParse(v).success

  it('file_saved needs a lower-case hex SHA-256', () => {
    const f = { type: 'file_saved', path: 'outputs/a.pdf', bytes: 1, contentType: 'application/pdf' }
    expect(body({ ...f, sha256: 'a'.repeat(64) })).toBe(true)
    expect(body(f)).toBe(false)
    expect(body({ ...f, sha256: 'A'.repeat(64) })).toBe(false)
    expect(body({ ...f, sha256: 'a'.repeat(63) })).toBe(false)
  })

  it('checkpoint and released: lastUuid and its index together, inside mainEntries', () => {
    const cp = (over: Record<string, unknown>) => body({ type: 'checkpoint', mainEntries: 3, lastUuid: 'u', lastUuidIndex: 2, runEntries: 1, ...over })
    expect(cp({})).toBe(true)
    expect(cp({ lastUuidIndex: 3 })).toBe(false)
    expect(cp({ lastUuid: null })).toBe(false)
    expect(cp({ runEntries: -1 })).toBe(false)
    expect(cp({ mainEntries: 0, lastUuid: null, lastUuidIndex: null })).toBe(true)
    // An empty store has no last uuid and no index.
    expect(cp({ mainEntries: 0, lastUuid: 'u', lastUuidIndex: null })).toBe(false)
    expect(cp({ mainEntries: 0, lastUuid: null, lastUuidIndex: 0 })).toBe(false)
    expect(cp({ mainEntries: 0, lastUuid: 'u', lastUuidIndex: 0 })).toBe(false)
    const rel = (checkpoint: unknown) => body({ type: 'released', checkpoint, queryRan: true })
    expect(rel(null)).toBe(true)
    expect(rel({ mainEntries: 3, lastUuid: 'u', lastUuidIndex: 2 })).toBe(true)
    expect(rel({ mainEntries: 3, lastUuid: 'u', lastUuidIndex: 3 })).toBe(false)
    expect(rel({ mainEntries: 0, lastUuid: null, lastUuidIndex: null })).toBe(true)
    expect(rel({ mainEntries: 0, lastUuid: 'u', lastUuidIndex: null })).toBe(false)
    expect(rel({ mainEntries: 0, lastUuid: null, lastUuidIndex: 0 })).toBe(false)
    expect(rel({ mainEntries: 0, lastUuid: 'u', lastUuidIndex: 0 })).toBe(false)
    expect(rel({ mainEntries: 3, lastUuid: 'u', lastUuidIndex: 2, runEntries: 1 })).toBe(false)
    expect(body({ type: 'released', checkpoint: null })).toBe(false)
    expect(body({ type: 'heartbeat', at: 1 })).toBe(false)
  })
})

const SHA_A1_B12 = '8baa73198470c7bb4c3ce142a8fd651affc0310d878bb9bd159e37a573fb4874'

describe('push, audit, status and admission', () => {
  const ev = (seq: number, runId = 't_a') => ({ runId, seq, type: 'heartbeat' })
  const batch = (events: unknown[]) => PushBatch.safeParse({ turnId: 't_a', events }).success

  it.prop([fc.nat(1e6), fc.integer({ min: 1, max: PUSH_BATCH_MAX_EVENTS })])('a batch of consecutive seqs of its own run, 1 to the cap, parses', (from, n) => {
    expect(batch(Array.from({ length: n }, (_, i) => ev(from + i)))).toBe(true)
  })

  it('a batch that is empty, over the cap, mixes runs, or skips, repeats or reverses a seq is refused', () => {
    expect(batch([])).toBe(false)
    expect(batch(Array.from({ length: PUSH_BATCH_MAX_EVENTS + 1 }, (_, i) => ev(i)))).toBe(false)
    expect(batch([ev(0), ev(1, 't_b')])).toBe(false)
    expect(batch([ev(0), ev(2)])).toBe(false)
    expect(batch([ev(0), ev(0)])).toBe(false)
    expect(batch([ev(1), ev(0)])).toBe(false)
    expect(batch([{ ...ev(0), extra: 1 }])).toBe(false)
    expect(PushBatch.safeParse({ turnId: 't_a', events: [ev(0)], extra: 1 }).success).toBe(false)
  })

  it('a batch at the body cap (the most events, the longest turn id, events summing to the buffer cap) parses', () => {
    // 2 MiB of events plus 288 bytes of batch JSON around them, worked out by hand.
    expect(PUSH_BATCH_MAX_BYTES).toBe(2 * 1024 * 1024 + 288)
    const turnId = 't'.repeat(64)
    const bytes = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length
    const event = (seq: number, pad: string) => ({ runId: turnId, seq, type: 'sdk', message: { p: pad }, truncated: false })
    const n = PUSH_BATCH_MAX_EVENTS
    let left = PUSH_BUFFER_MAX_BYTES - Array.from({ length: n }, (_, i) => bytes(event(i, ''))).reduce((a, b) => a + b, 0)
    const events = Array.from({ length: n }, (_, i) => {
      const pad = i === n - 1 ? left : Math.floor(left / (n - i))
      left -= pad
      return event(i, 'x'.repeat(pad))
    })
    expect(events.reduce((a, e) => a + bytes(e), 0)).toBe(PUSH_BUFFER_MAX_BYTES)
    const body = { turnId, events }
    expect(bytes(body)).toBe(PUSH_BATCH_MAX_BYTES)
    expect(PushBatch.safeParse(body).success).toBe(true)
  })

  it('an ack needs a whole ackSeq from 0 and stop', () => {
    expect(PushAck.safeParse({ ackSeq: 0, stop: false }).success).toBe(true)
    expect(PushAck.safeParse({ ackSeq: -1, stop: false }).success).toBe(false)
    expect(PushAck.safeParse({ ackSeq: 1 }).success).toBe(false)
  })

  it('an audit post needs a whole n from 0 and a valid entry', () => {
    const a = fixture('audit-post.json')
    expect(AuditPost.safeParse({ ...a, n: -1 }).success).toBe(false)
    expect(AuditPost.safeParse({ ...a, n: 0.5 }).success).toBe(false)
    expect(AuditPost.safeParse({ ...a, entry: { hook: 'PreToolUse' } }).success).toBe(false)
    expect(AuditPost.safeParse({ ...a, turnId: 'a b' }).success).toBe(false)
  })

  // Who made the call and the hash of its input ride on the entry, optional; a malformed hash or an
  // empty helper id is refused, so the server never matches a proposal against a bad value.
  it('an audit entry takes an optional helper id and input hash, in their shapes only', () => {
    const a = fixture('audit-post.json') as { entry: Record<string, unknown> }
    const sha = 'a'.repeat(64)
    const entry = (extra: Record<string, unknown>) => AuditPost.safeParse({ ...a, entry: { ...a.entry, ...extra } }).success
    expect(entry({ agentId: 'agent-1', inputSha256: sha })).toBe(true)
    expect(entry({ agentId: null, inputSha256: sha })).toBe(true)
    // Together or not at all: a hash with no agentId would read as the main agent's call.
    expect(entry({ inputSha256: sha })).toBe(false)
    expect(entry({ agentId: null })).toBe(false)
    expect(entry({ agentId: '', inputSha256: sha })).toBe(false)
    expect(entry({ agentId: null, inputSha256: 'A'.repeat(64) })).toBe(false)
    expect(entry({ agentId: null, inputSha256: sha.slice(1) })).toBe(false)
  })

  // The one hash both sides compute: key order and undefined keys never change it; values, array order and types do.
  it('auditInputSha256 is the SHA-256 of the canonical JSON', async () => {
    expect(canonicalJson({ b: 1, a: { d: undefined, c: [2, undefined, 1] } })).toBe('{"a":{"c":[2,null,1]},"b":1}')
    // sha256('{"a":1,"b":[1,2]}'), worked out with `printf %s '{"a":1,"b":[1,2]}' | shasum -a 256`.
    expect(await auditInputSha256({ b: [1, 2], a: 1 })).toBe(SHA_A1_B12)
    expect(await auditInputSha256({ a: 1, b: [1, 2], c: undefined })).toBe(SHA_A1_B12)
    expect(await auditInputSha256({ a: 1, b: [2, 1] })).not.toBe(SHA_A1_B12)
    expect(await auditInputSha256({ a: '1', b: [1, 2] })).not.toBe(SHA_A1_B12)
    await expect(auditInputSha256(undefined)).rejects.toThrow('no tool input')
  })

  it('a status: unknown carries no seqs, and nothing is acked past the last seq', () => {
    const st = (v: Record<string, unknown>) => RunStatus.safeParse(v).success
    expect(st({ state: 'unknown', lastSeq: 3, ackedSeq: null })).toBe(false)
    expect(st({ state: 'running', lastSeq: 3, ackedSeq: 4 })).toBe(false)
    expect(st({ state: 'running', lastSeq: null, ackedSeq: 0 })).toBe(false)
    expect(st({ state: 'released', lastSeq: 9, ackedSeq: 9 })).toBe(true)
    expect(st({ state: 'ending', lastSeq: 9, ackedSeq: null })).toBe(true)
    expect(st({ state: 'gone', lastSeq: null, ackedSeq: null })).toBe(false)
  })

  it('admission is { accepted: true } only; each refusal code has its own status', () => {
    expect(RunAdmission.safeParse({ accepted: false }).success).toBe(false)
    expect(RunAdmission.safeParse({ ok: true }).success).toBe(false)
    expect(RUN_REFUSAL_STATUS).toEqual({ session_pool_exhausted: 503, session_folder_parked: 503, chat_live: 409, run_live: 409 })
    expect(RunRefusal.safeParse({ error: 'the runner is stopping' }).success).toBe(false)
  })
})

// Structured output. Ways it could fail: a schema or an output over its cap passes; an outputFormat with
// another type, or an extra key, passes; a cap counted in characters rather than UTF-8 bytes lets multibyte text past it;
// a schema or an output nested past 64 levels passes (the local channel would then refuse it), or a deep one throws; the
// failure code is missing.
// The WebSearch switch. Ways it could fail: a run start without it (a Worker from before the switch) is refused, or a
// value other than a boolean passes.
describe('webSearch on the wire', () => {
  const first = fixture('run-start.first.json')
  it('optional; true or false only', () => {
    expect(RunStart.safeParse(first).success).toBe(true)
    for (const v of [true, false]) expect(RunStart.safeParse({ ...first, webSearch: v }).success).toBe(true)
    for (const v of ['true', 1, null, 'on']) expect(RunStart.safeParse({ ...first, webSearch: v }).success, String(v)).toBe(false)
  })
})

describe('structured output on the wire', () => {
  const first = fixture('run-start.first.json')
  const ok = (v: Record<string, unknown>) => RunStart.safeParse(v).success
  const sized = (bytes: number) => ({ a: 'x'.repeat(bytes - 8) })

  it('outputFormat: json_schema with a schema object up to 16 KB; optional', () => {
    expect(ok(first)).toBe(true)
    expect(ok({ ...first, outputFormat: { type: 'json_schema', schema: { type: 'object' } } })).toBe(true)
    expect(ok({ ...first, outputFormat: { type: 'json_schema', schema: sized(OUTPUT_SCHEMA_MAX_BYTES) } })).toBe(true)
    expect(ok({ ...first, outputFormat: { type: 'json_schema', schema: sized(OUTPUT_SCHEMA_MAX_BYTES + 1) } })).toBe(false)
    expect(ok({ ...first, outputFormat: { type: 'text', schema: {} } })).toBe(false)
    expect(ok({ ...first, outputFormat: { type: 'json_schema' } })).toBe(false)
    expect(ok({ ...first, outputFormat: { type: 'json_schema', schema: [] } })).toBe(false)
    expect(ok({ ...first, outputFormat: { type: 'json_schema', schema: {}, strict: true } })).toBe(false)
    expect(ok({ ...first, outputFormat: null })).toBe(false)
  })

  it('finished.structuredOutput: any JSON value up to 64 KB; optional', () => {
    const f = { type: 'finished', subtype: 'success', isError: false, numTurns: 1, costUsd: 0, usage: {} }
    const body = (v: Record<string, unknown>) => RunEventBody.safeParse(v).success
    expect(body(f)).toBe(true)
    for (const v of [{ a: 1 }, [1, 2], 'text', 0, false, null]) expect(body({ ...f, structuredOutput: v }), JSON.stringify(v)).toBe(true)
    expect(body({ ...f, structuredOutput: sized(STRUCTURED_OUTPUT_MAX_BYTES) })).toBe(true)
    expect(body({ ...f, structuredOutput: sized(STRUCTURED_OUTPUT_MAX_BYTES + 1) })).toBe(false)
  })

  // Multibyte at the caps, and the depth cap.
  const multibyte = (bytes: number) => ({ a: 'é'.repeat((bytes - 8) / 2) })
  const multibyteOver = (bytes: number) => ({ a: `${'é'.repeat((bytes - 8) / 2)}x` })
  const nest = (n: number): unknown => (n === 0 ? 1 : [nest(n - 1)])
  const nestObject = (n: number): Record<string, unknown> => ({ a: n === 1 ? 1 : nestObject(n - 1) })

  it('the schema cap counts UTF-8 bytes: multibyte at 16 KB passes, one byte over fails', () => {
    expect(JSON.stringify(multibyteOver(OUTPUT_SCHEMA_MAX_BYTES)).length).toBeLessThan(OUTPUT_SCHEMA_MAX_BYTES)
    expect(ok({ ...first, outputFormat: { type: 'json_schema', schema: multibyte(OUTPUT_SCHEMA_MAX_BYTES) } })).toBe(true)
    expect(ok({ ...first, outputFormat: { type: 'json_schema', schema: multibyteOver(OUTPUT_SCHEMA_MAX_BYTES) } })).toBe(false)
  })

  it('the output cap counts UTF-8 bytes: multibyte at 64 KB passes, one byte over fails', () => {
    const f = { type: 'finished', subtype: 'success', isError: false, numTurns: 1, costUsd: 0, usage: {} }
    expect(JSON.stringify(multibyteOver(STRUCTURED_OUTPUT_MAX_BYTES)).length).toBeLessThan(STRUCTURED_OUTPUT_MAX_BYTES)
    expect(RunEventBody.safeParse({ ...f, structuredOutput: multibyte(STRUCTURED_OUTPUT_MAX_BYTES) }).success).toBe(true)
    expect(RunEventBody.safeParse({ ...f, structuredOutput: multibyteOver(STRUCTURED_OUTPUT_MAX_BYTES) }).success).toBe(false)
  })

  it('depth: a schema or an output 64 levels deep passes, 65 fails; 5000 deep is refused, never thrown', () => {
    const f = { type: 'finished', subtype: 'success', isError: false, numTurns: 1, costUsd: 0, usage: {} }
    expect(ok({ ...first, outputFormat: { type: 'json_schema', schema: nestObject(64) } })).toBe(true)
    expect(ok({ ...first, outputFormat: { type: 'json_schema', schema: nestObject(65) } })).toBe(false)
    expect(RunEventBody.safeParse({ ...f, structuredOutput: nest(64) }).success).toBe(true)
    expect(RunEventBody.safeParse({ ...f, structuredOutput: nest(65) }).success).toBe(false)
    let deep: Record<string, unknown> = { type: 'object' }
    for (let i = 0; i < 5000; i++) deep = { not: deep }
    expect(() => RunStart.safeParse({ ...first, outputFormat: { type: 'json_schema', schema: deep } })).not.toThrow()
    expect(ok({ ...first, outputFormat: { type: 'json_schema', schema: deep } })).toBe(false)
    expect(jsonDepth(nest(64))).toBe(64)
    expect(jsonDepth(nest(65))).toBe(65)
    expect(jsonDepth(nest(200))).toBe(STRUCTURED_MAX_DEPTH + 1)
    expect(jsonDepth('x')).toBe(0)
    expect(jsonDepth({})).toBe(1)
  })

  it('a failed run can say structured_output', () => {
    expect(RunEventBody.safeParse({ type: 'failed', reason: 'structured_output', message: 'x' }).success).toBe(true)
    expect(RunEventBody.safeParse({ type: 'failed', reason: 'structured', message: 'x' }).success).toBe(false)
  })
})

// The timing record (v10), written first: a field that carries text (a tool's name or input, a message) rides in beside
// the numbers; a negative, fractional or unbounded list slips through; a v9 Worker, whose strict schema has no `timing`,
// is sent one.
describe('the timing record on the wire (v10)', () => {
  const timing: RunTiming = {
    marks: { user: 3, skills_write: 4, spawn: 120, restore: 130, sdk_init: 900, mcp_ready: 1500, first_request: 1520, first_delta: 2600, first_text: 2900, result: 3100, save: 3200, end: 3210 },
    sdk: { ttft_ms: 1000, time_to_request_ms: 20, duration_api_ms: 1400 },
    tools: [{ id: 'toolu_01', at: 2000, ms: 300, audit_ms: 12 }, { id: 'toolu_02', at: 2500, ms: null }],
  }
  const finished = { type: 'finished', subtype: 'success', isError: false, numTurns: 1, costUsd: 0, usage: {} }

  it('rides on the terminal events, and holds numbers and tool_use ids only', () => {
    expect(RunEventBody.safeParse({ ...finished, timing }).success).toBe(true)
    expect(RunEventBody.safeParse({ type: 'failed', reason: 'sdk_error', message: 'x', timing }).success).toBe(true)
    expect(RunEventBody.safeParse({ type: 'checkpoint', mainEntries: 1, lastUuid: null, lastUuidIndex: null, runEntries: 1, timing }).success).toBe(false)
    const ok = (t: unknown) => RunTiming.safeParse(t).success
    expect(ok({ marks: {}, sdk: {}, tools: [] })).toBe(true)
    expect(ok({ ...timing, marks: { ...timing.marks, tool: 'Bash' } })).toBe(false)
    expect(ok({ ...timing, marks: { user: -1 } })).toBe(false)
    expect(ok({ ...timing, marks: { user: 1.5 } })).toBe(false)
    expect(ok({ ...timing, sdk: { model: 'x' } })).toBe(false)
    expect(ok({ ...timing, tools: [{ id: 'toolu_01', at: 1, ms: 1, name: 'Bash' }] })).toBe(false)
    expect(ok({ ...timing, tools: [{ id: '', at: 1, ms: 1 }] })).toBe(false)
    expect(ok({ ...timing, tools: Array.from({ length: TIMING_TOOLS_MAX }, (_, i) => ({ id: `t${i}`, at: i, ms: 1 })) })).toBe(true)
    expect(ok({ ...timing, tools: Array.from({ length: TIMING_TOOLS_MAX + 1 }, (_, i) => ({ id: `t${i}`, at: i, ms: 1 })) })).toBe(false)
    expect(ok({ marks: {}, sdk: {} })).toBe(false)
  })

  it.prop([fc.integer({ min: 0, max: 40 }), fc.boolean()])('a terminal event keeps its timing exactly for a peer at v10 or above; otherwise it is the same event without it', (version, failed) => {
    const event: Record<string, unknown> & { timing?: RunTiming } = failed ? { type: 'failed', reason: 'sdk_error', message: 'x', timing } : { ...finished, timing }
    const { timing: _, ...without } = event
    expect(terminalForPeer(event, version)).toEqual(version >= SPEED_VERSION ? event : without)
    expect(terminalForPeer(without, version)).toEqual(without)
  })

  it('the cold_why gate: v12, the current version; an older Worker gets the same event without it', () => {
    expect(COLD_WHY_VERSION).toBe(PROTOCOL_VERSION)
    expect(Math.min(...ACCEPTED_VERSIONS)).toBeLessThan(COLD_WHY_VERSION)
    const event = { ...finished, timing: { ...timing, cold_why: 'displaced' } }
    expect(RunEventBody.safeParse(event).success).toBe(true)
    expect(terminalForPeer(event, COLD_WHY_VERSION)).toEqual(event)
    for (const older of [COLD_WHY_VERSION - 1, SPEED_VERSION]) expect(terminalForPeer(event, older)).toEqual({ ...finished, timing })
    expect(terminalForPeer(event, SPEED_VERSION - 1)).toEqual(finished)
    // A code only: no words, ids or numbers.
    for (const bad of ['', 'another launch', 'chat-1', 'Displaced', 'a'.repeat(41), 1]) expect(RunTiming.safeParse({ ...timing, cold_why: bad }).success, String(bad)).toBe(false)
  })

  it('GET /boot: three durations, each a whole number of ms or null', () => {
    expect(BootMarks.safeParse({ ca_wait_ms: 40, node_start_ms: 300, listen_ms: 12 }).success).toBe(true)
    expect(BootMarks.safeParse({ ca_wait_ms: null, node_start_ms: null, listen_ms: null }).success).toBe(true)
    expect(BootMarks.safeParse({ ca_wait_ms: 40, node_start_ms: 300 }).success).toBe(false)
    expect(BootMarks.safeParse({ ca_wait_ms: 40, node_start_ms: 300, listen_ms: 12, host: 'x' }).success).toBe(false)
  })
})
