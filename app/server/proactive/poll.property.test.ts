// One poll of one check on the server (Stage 1 M5-P1b, N60), over a fake hub that records every call. The hub's own side (the
// allowlist inside the script, the day's counts, warm state) is hub/codemode's tests; this is what the server sends and how it
// judges the answer. Ways it can go wrong, written first (N72's P1b plants among them):
//  1. a script changed since it was accepted reaches the hub;
//  2. the attempt isn't stable (a retry sends another requestId, so the hub counts it twice), or the job doesn't name the
//     check, or the call carries anything but the unattended context with the check's tools (a missing allowlist, `propose`);
//  3. an answer that isn't a poll's is read as one: a script error, a bad shape, no `failedCalls`, more than 200 items;
//  4. an item is judged wrongly: the entity lower-cased or cut, a missing or over-long entity kept, a number compared with a
//     string, an item whose field can't be judged counted as not passing (so a poll looks complete);
//  5. a poll is called complete when the script said otherwise, a call threw, or an item was dropped or unjudged;
//  6. Shopify paused or missing isn't `paused` with its reason, or another refusal reads as anything but `failed`;
//  7. a poll calls a model (or anything but the hub).
// The model below is written from N60, never read from the code under test.
import fc from 'fast-check'
import { test } from '@fast-check/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CallerScope, CallToolOptions, CallToolValue, HubErrorCode, HubResult } from '../../hub/index/contract.ts'
import type { WatchOp, WatchRule } from '../../shared/contract/watchlist.ts'
import { judge, passes, POLL_JOB_PREFIX, readAnswer, runPoll, type PollCheck, type PollHub } from './poll.ts'

const CHECK = 'wc_AAAAAAAAAAAAAAAAAAAAAA'
const hex = async (s: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map(b => b.toString(16).padStart(2, '0')).join('')

type Sent = { scope: CallerScope; name: string; args: unknown; options: CallToolOptions | undefined }
function hub(answer: HubResult<CallToolValue>): PollHub & { sent: Sent[] } {
  const sent: Sent[] = []
  return {
    sent,
    async callTool(scope, name, args, options) {
      sent.push({ scope, name, args, options })
      return structuredClone(answer)
    },
  }
}
async function check(script = 'return { complete: true, items: [] }', o: Partial<PollCheck> = {}): Promise<PollCheck> {
  return { id: CHECK, script, scriptHash: await hex(script), tools: ['inventory_levels_get'], rule: { field: 'days', op: '<', value: 7 }, entity: 'sku', ...o }
}
const answer = (data: unknown): HubResult<CallToolValue> => ({ ok: true, value: { data } })

// ---------- the model (N60) ----------

function modelPasses(rule: WatchRule, v: unknown): boolean | null {
  if (typeof rule.value === 'number' && (typeof v !== 'number' || !Number.isFinite(v))) return null
  if (typeof rule.value === 'string' && typeof v !== 'string') return null
  const a = v as number | string
  const b = rule.value
  return { '<': a < b, '<=': a <= b, '>': a > b, '>=': a >= b, '=': a === b, '!=': a !== b }[rule.op]
}

const OPS: WatchOp[] = ['<', '<=', '>', '>=', '=', '!=']
const ruleArb: fc.Arbitrary<WatchRule> = fc.record({
  field: fc.constantFrom('days', 'name'),
  op: fc.constantFrom(...OPS),
  value: fc.oneof(fc.integer({ min: -3, max: 10 }), fc.constantFrom('a', 'b', 'PS-11', '')),
})
const entityArb = fc.oneof(
  fc.constantFrom('PS-11', 'ps-11', 'gid://shopify/ProductVariant/1', ' padded ', 'x'.repeat(200), 'Ünïcödé'),
  fc.constantFrom('', 'x'.repeat(201)),
  fc.constantFrom(7, null, true),
)
const fieldArb = fc.oneof(fc.integer({ min: -3, max: 10 }), fc.double({ min: -3, max: 10, noNaN: true }), fc.constantFrom('a', 'b', 'PS-11', '', null, true))
const itemArb = fc.record({ sku: entityArb, days: fieldArb, name: fieldArb, other: fc.string() }, { requiredKeys: ['other'] })

describe('judging a script\'s items (failures 4, 5)', () => {
  test.prop([ruleArb, fc.array(itemArb, { maxLength: 30 }), fc.boolean(), fc.nat({ max: 2 })], { numRuns: 300 })(
    'candidates, dropped, unjudged and complete are what N60 says; an entity is kept exactly as given',
    async (rule, items, said, failedCalls) => {
      let dropped = 0
      let unjudged = 0
      const want: { entity: string; item: unknown }[] = []
      for (const item of items) {
        const e = (item as Record<string, unknown>).sku
        if (typeof e !== 'string' || e.length < 1 || e.length > 200) { dropped++; continue }
        const p = modelPasses(rule, (item as Record<string, unknown>)[rule.field])
        if (p === null) unjudged++
        else if (p) want.push({ entity: e, item })
      }
      const complete = said && failedCalls === 0 && dropped === 0 && unjudged === 0
      const got = readAnswer({ rule, entity: 'sku' }, { result: { complete: said, items }, failedCalls, calls: 3, ms: 1 })
      expect(got).toEqual({ status: complete ? 'complete' : 'incomplete', complete, candidates: want, items: items.length, dropped, unjudged, calls: 3, failedCalls })
    },
  )

  it('an entity is never lower-cased, trimmed or cut; a missing one drops the item', () => {
    const rule: WatchRule = { field: 'days', op: '<', value: 7 }
    const items = [{ sku: ' PS-11 ', days: 1 }, { sku: 'PS-11', days: 1 }, { days: 1 }, { sku: 'y'.repeat(200), days: 1 }]
    expect(judge({ rule, entity: 'sku' }, items)).toEqual({ candidates: [{ entity: ' PS-11 ', item: items[0] }, { entity: 'PS-11', item: items[1] }, { entity: 'y'.repeat(200), item: items[3] }], dropped: 1, unjudged: 0 })
  })

  it('a number never compares with a string, either way round; an inherited field is no field', () => {
    expect(passes({ field: 'days', op: '<', value: 7 }, { days: '3' })).toBeNull()
    expect(passes({ field: 'days', op: '=', value: '3' }, { days: 3 })).toBeNull()
    expect(passes({ field: 'days', op: '<', value: 7 }, {})).toBeNull()
    expect(passes({ field: 'toString', op: '!=', value: 'x' }, {})).toBeNull()
    expect(passes({ field: 'days', op: '<', value: 7 }, { days: 6.5 })).toBe(true)
    expect(passes({ field: 'days', op: '<', value: 7 }, { days: 7 })).toBe(false)
  })
})

describe('the answer (failures 3, 5)', () => {
  it('only a poll\'s answer is read: a script error, no failedCalls, no result, a bad shape, over 200 items fail with their reason', () => {
    const c = { rule: { field: 'days', op: '<', value: 7 } as WatchRule, entity: 'sku' }
    const cases: [unknown, string][] = [
      [null, 'bad_answer'],
      ['text', 'bad_answer'],
      [{ error: 'TypeError: x', failedCalls: 0, calls: 0 }, 'script_error'],
      [{ result: { complete: true, items: [] }, calls: 0 }, 'bad_answer'],
      [{ result: { complete: true, items: [] }, failedCalls: -1, calls: 0 }, 'bad_answer'],
      [{ failedCalls: 0, calls: 0 }, 'bad_answer'],
      [{ result: { complete: 'yes', items: [] }, failedCalls: 0, calls: 0 }, 'bad_result'],
      [{ result: { complete: true, items: [1] }, failedCalls: 0, calls: 0 }, 'bad_result'],
      [{ result: { complete: true, items: [], extra: 1 }, failedCalls: 0, calls: 0 }, 'bad_result'],
      [{ result: { complete: true, items: Array.from({ length: 201 }, (_, i) => ({ sku: `s${i}` })) }, failedCalls: 0, calls: 0 }, 'bad_result'],
    ]
    for (const [data, reason] of cases) expect(readAnswer(c, data), JSON.stringify(data)?.slice(0, 80)).toEqual({ status: 'failed', reason, hubAsked: true })
    // The control: 200 items read, and an answer framed as outside data reads like any other.
    const items = Array.from({ length: 200 }, (_, i) => ({ sku: `s${i}`, days: i }))
    expect(readAnswer(c, { result: { complete: true, items }, failedCalls: 0, calls: 1, ms: 1 })).toMatchObject({ status: 'complete', items: 200 })
    expect(readAnswer(c, { outside: true, sources: ['mcp:desk'], note: 'n', result: { complete: true, items }, failedCalls: 1, calls: 2, ms: 1 })).toMatchObject({ status: 'incomplete', complete: false, failedCalls: 1 })
  })
})

describe('what is sent (failures 1, 2)', () => {
  test.prop([fc.string({ minLength: 1, maxLength: 300 }), fc.boolean(), fc.nat({ max: 4_102_444_800_000 }), fc.subarray(['C0PROA0001', 'C0PROA0002', 'C0PROA0004']), fc.subarray(['inventory_levels_get', 'slack_read_channel', 'orders_search', 'desk_notes'], { minLength: 1 })], { numRuns: 150 })(
    'a changed script never reaches the hub; an accepted one is sent once, as the check\'s poll, its attempt stable across retries',
    async (script, changed, dueMs, channels, tools) => {
      const c = await check(script, { tools })
      const accepted = changed ? { ...c, script: `${script} ` } : c
      const h = hub(answer({ result: { complete: true, items: [] }, failedCalls: 0, calls: 0, ms: 1 }))
      const first = await runPoll({ hub: h, slackChannels: channels }, accepted, { dueMs })
      if (changed) {
        expect(first).toEqual({ status: 'failed', reason: 'script_changed', hubAsked: false })
        expect(h.sent).toEqual([])
        return
      }
      expect(first).toMatchObject({ status: 'complete' })
      await runPoll({ hub: h, slackChannels: channels }, accepted, { dueMs })
      expect(h.sent).toHaveLength(2)
      const want: Sent = {
        scope: { kind: 'server', job: `${POLL_JOB_PREFIX}${CHECK}`, requestId: `poll-${dueMs}` },
        name: 'code_run',
        args: { code: script },
        options: { unattended: { slackChannels: channels, tools } },
      }
      // The same attempt twice: the same scope, so the hub counts it once.
      expect(h.sent[0]).toEqual(want)
      expect(h.sent[1]).toEqual(want)
    },
  )

  it('a check with no tools is refused before the hub; the control with one tool is sent', async () => {
    const h = hub(answer({ result: { complete: true, items: [] }, failedCalls: 0, calls: 0, ms: 1 }))
    expect(await runPoll({ hub: h, slackChannels: [] }, await check(undefined, { tools: [] }), { dueMs: 3 })).toEqual({ status: 'failed', reason: 'refused', hubAsked: false })
    expect(h.sent).toEqual([])
    expect(await runPoll({ hub: h, slackChannels: [] }, await check(), { dueMs: 3 })).toMatchObject({ status: 'complete' })
    expect(h.sent).toHaveLength(1)
  })

  it('another due time is another attempt; the job is the hub\'s poll prefix; a bad due time throws before anything is sent', async () => {
    const c = await check()
    const h = hub(answer({ result: { complete: true, items: [] }, failedCalls: 0, calls: 0, ms: 1 }))
    await runPoll({ hub: h, slackChannels: [] }, c, { dueMs: 1 })
    await runPoll({ hub: h, slackChannels: [] }, c, { dueMs: 2 })
    expect(h.sent.map(s => s.scope.requestId)).toEqual(['poll-1', 'poll-2'])
    for (const dueMs of [-1, 1.5, Number.NaN]) await expect(runPoll({ hub: h, slackChannels: [] }, c, { dueMs })).rejects.toThrow(/due time/)
    expect(h.sent).toHaveLength(2)
  })

  it('the job prefix is the hub\'s poll prefix (hub/codemode/poll.test.ts pins the same literal there)', () => {
    expect(POLL_JOB_PREFIX).toBe('proactive:poll:')
  })
})

describe('refusals (failure 6)', () => {
  test.prop([fc.constantFrom<HubErrorCode>('paused', 'not_configured', 'rate_limited', 'unattended_refused', 'internal', 'upstream_unavailable', 'invalid_args')])(
    'Shopify paused or missing is paused with its reason; every other refusal is failed with its reason',
    async code => {
      const h = hub({ ok: false, error: { code, message: code } })
      const want = {
        paused: { status: 'paused', reason: 'shopify_paused' },
        not_configured: { status: 'paused', reason: 'shopify_missing' },
        rate_limited: { status: 'failed', reason: 'quota' },
        unattended_refused: { status: 'failed', reason: 'refused' },
      }[code as string] ?? { status: 'failed', reason: 'hub_error' }
      expect(await runPoll({ hub: h, slackChannels: [] }, await check(), { dueMs: 5 })).toEqual({ ...want, hubAsked: true })
    },
  )

  it('a hub that throws is not caught: the attempt\'s outcome is unknown, and E1 retries it', async () => {
    const h: PollHub = { callTool: async () => { throw new Error('binding gone') } }
    await expect(runPoll({ hub: h, slackChannels: [] }, await check(), { dueMs: 5 })).rejects.toThrow('binding gone')
  })
})

describe('no model call (failure 7)', () => {
  afterEach(() => vi.restoreAllMocks())
  it('a poll asks the hub and nothing else: no fetch, whatever it finds', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const h = hub(answer({ result: { complete: true, items: [{ sku: 'PS-11', days: 5 }, { sku: 'PS-12', days: 40 }] }, failedCalls: 0, calls: 2, ms: 1 }))
    const out = await runPoll({ hub: h, slackChannels: [] }, await check(), { dueMs: 9 })
    expect(out).toMatchObject({ status: 'complete', candidates: [{ entity: 'PS-11', item: { sku: 'PS-11', days: 5 } }] })
    expect(h.sent).toHaveLength(1)
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})
