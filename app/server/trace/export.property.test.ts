// Whatever a turn holds, no Worker secret value leaves in a request body. The turn's facts and a model call are drawn
// at random, with the Worker's secret values (and the parts the exporter derives from them) planted in any string: the
// message, the answer, tool names and errors, approvals, the person's name, ids, the model's request and its answer.
import { fc } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { runs } from '../../shared/testing/prop-runs.ts'
import { exportSpans, knownSecrets } from './export.ts'
import { generationSpan } from './generation.ts'
import { buildTurnSpans } from './turn-spans.ts'
import type { TurnFacts } from './turn-spans.ts'

// Secret values as Workers hold them: long, URL-safe. Never shorter than the scrubber's floor of 8 characters.
const secretValue = fc.stringMatching(/^[A-Za-z0-9_-]{12,40}$/)
const env = fc.record({
  AUDIT_HASH_KEY: secretValue,
  AI_GATEWAY_TOKEN: secretValue,
  shopify: fc.array(secretValue, { minLength: 1, maxLength: 3 }),
  pub: secretValue.map(s => `pk-lf-${s}`),
  sec: secretValue.map(s => `sk-lf-${s}`),
})

/** The secrets as the Worker holds them, and the facts of one turn and one model call with them planted anywhere. */
const scenario = env.chain(e => {
  const workerEnv = {
    AUDIT_HASH_KEY: e.AUDIT_HASH_KEY, AI_GATEWAY_TOKEN: e.AI_GATEWAY_TOKEN,
    SHOPIFY_WEBHOOK_SECRETS: JSON.stringify(e.shopify), TRACE_EXPORT_KEY: btoa(`${e.pub}:${e.sec}`),
  }
  const secrets = [e.AUDIT_HASH_KEY, e.AI_GATEWAY_TOKEN, ...e.shopify, e.sec, workerEnv.TRACE_EXPORT_KEY, workerEnv.SHOPIFY_WEBHOOK_SECRETS]
  // Any text, with any of the secrets dropped in anywhere.
  const text = fc.array(fc.oneof(fc.string({ maxLength: 20 }), fc.constantFrom(...secrets)), { maxLength: 6 }).map(p => p.join(''))
  const id = fc.oneof(fc.stringMatching(/^[a-z0-9_]{1,12}$/), fc.constantFrom(...secrets))
  const step = fc.record({
    atMs: fc.nat(), tool: text, label: text, toolUseId: fc.option(id, { nil: undefined }), parentToolUseId: fc.option(id, { nil: undefined }),
    outcome: fc.option(fc.constantFrom('ok' as const, 'error' as const), { nil: undefined }), errorText: fc.option(text, { nil: undefined }),
  }).map(s => Object.fromEntries(Object.entries(s).filter(([, v]) => v !== undefined)) as unknown as TurnFacts['steps'][number])
  const facts: fc.Arbitrary<TurnFacts> = fc.record({
    turnId: id, runId: id, chatId: id, memberId: id, memberName: text, requestId: id, text, answer: text,
    structuredOutput: fc.jsonValue(), model: text, outcome: fc.constantFrom('done', 'failed', null), failure: fc.option(text, { nil: null }),
    cancelWhy: fc.constant(null), createdAtMs: fc.nat(), startedAtMs: fc.option(fc.nat(), { nil: null }), endedAtMs: fc.option(fc.nat(), { nil: null }),
    promptVersion: fc.constant(9), jobId: fc.option(id, { nil: null }), source: fc.constant('person'),
    ledger: fc.record({ reservedMicro: fc.nat(), settledMicro: fc.nat(), how: fc.constantFrom('settled' as const, 'released' as const, 'dropped' as const) }),
    steps: fc.array(step, { maxLength: 5 }),
    hooks: fc.array(fc.record({ atMs: fc.nat(), tool: text, hook: fc.constant('PreToolUse'), decision: fc.constantFrom('allow', 'deny', 'defer'), toolUseId: id }), { maxLength: 3 }),
    approvals: fc.array(fc.record({ actionId: id, toolUseId: id, verdict: fc.constantFrom('ask', 'exact', 'run'), state: text, createdAtMs: fc.nat(), decidedAtMs: fc.nat(), errorCode: text }), { maxLength: 3 }),
    resumed: fc.option(fc.record({ parkedTurnId: id, step }), { nil: undefined }),
  })
  const call = fc.record({
    input: fc.record({ system: text, messages: fc.array(fc.record({ role: fc.constant('user'), content: text }), { maxLength: 3 }) }),
    output: fc.record({ role: fc.constant('assistant'), content: fc.array(fc.record({ type: fc.constant('text'), text }), { maxLength: 3 }) }),
  })
  return fc.record({ workerEnv: fc.constant(workerEnv), secrets: fc.constant(secrets), facts, call })
})

describe('no secret leaves in an export', () => {
  it('no known secret value appears in any request body built from arbitrary turn data', async () => {
    await fc.assert(fc.asyncProperty(scenario, async ({ workerEnv, secrets, facts, call }) => {
      const spans = [
        ...buildTurnSpans(facts),
        generationSpan({
          turnId: facts.turnId, callId: facts.runId, chatId: facts.chatId, memberId: facts.memberId, requestId: facts.requestId, model: facts.model,
          startMs: 0, endMs: 1, close: 'tally', usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0, webSearches: 0 },
          micro: 10, input: call.input, output: call.output,
        }),
      ]
      const bodies: string[] = []
      const keep = async (_: RequestInfo | URL, init?: RequestInit) => {
        bodies.push(String(init!.body))
        return new Response('{}')
      }
      expect(await exportSpans(spans, { authHeader: 'Basic x', known: knownSecrets(workerEnv) }, keep)).toBe('sent')
      const sent = bodies.join('\n')
      for (const s of secrets) expect(sent).not.toContain(s)
    }), { numRuns: runs('default') })
  })
})
