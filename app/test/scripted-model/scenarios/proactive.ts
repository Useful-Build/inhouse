// Stage 1 M5-F: the scripted model's proactive scenarios, for the test build (free, no real model). Two kinds.
//
// TRIAGE (N61): the one-shot call the proactive tick makes (`triageCall()`, M5-T) through the gateway, no tools, structured
// output. The request carries up to 10 candidates framed as outside data, each with a server id. A scenario answers only
// a request for the triage model (`claude-haiku-5-5`) with no tools and at least one id, read as JSON `"id": "<id>"`
// pairs (M5-T builds the request so they appear that way); a main loop's request, one with tools or one with no id is a
// loud miss, never a guess. The answer is one text block of JSON, `{"verdicts":[{"id":…,"verdict":…}]}`, the shape
// M5-T validates. The scenarios are the answers T has to survive: every verdict, a mix, and the ones T treats as `tell`
// (not JSON, a doubled id, an unknown id, a missing id, urgency in the answer that nothing may act on), a refusal (stop
// reason `refusal`, empty text) and an answer cut at `max_tokens`. Which scenario a
// triage call plays is the test's choice (a `scenario:` marker in the request, or the gateway's own selection).
//
// BACKGROUND RUN (N70): the unattended run's chat, in a container (a `needsContainer()` spec on the sandbox deploy). The
// run reads through the `apps` server, may call the `actions` server's tag tool, and ends with the structured result
// `{ outcome: 'handled' | 'needs_decision' | 'nothing' }`. The orders and the tag are the proactive fixture's
// (test/upstreams/shopify/datasets/proactive/ids.ts). What a spec asserts is the outbox's state and the fixture's tags, never
// what the scenario says: `proactive-run-handled` says "handled" whatever the write's result was, so a spec that read
// it as the proof would pass on a refused write.
import type { MessagesRequest, Scenario, ScriptedBlock, ScriptedTurn } from '../index.ts'
import { LOW_ORDER_NUMS, LOW_SKU, orderGid, PROACTIVE_TAG, TAGGED_ORDER_NUMS } from '../../upstreams/shopify/datasets/proactive/ids.ts'

type Check = NonNullable<ScriptedTurn['expect']>

export const TRIAGE_VERDICTS = ['nothing', 'tell', 'ask', 'act'] as const
export type TriageVerdict = (typeof TRIAGE_VERDICTS)[number]

/** The text of every user message in the request, joined: the framed candidates are in the last one. */
const userText = (r: MessagesRequest): string =>
  r.messages
    .filter(m => m.role === 'user')
    .map(m => (typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.map(b => (typeof (b as { text?: unknown }).text === 'string' ? (b as { text: string }).text : '')).join(' ') : ''))
    .join('\n')

/** The candidate ids the request names, in order, each once. Throws (a miss that says why) when it names none. */
export function candidateIdsOf(r: MessagesRequest): string[] {
  const ids = [...new Set([...userText(r).matchAll(/"id"\s*:\s*"([^"\\]{1,200})"/g)].map(m => m[1]!))]
  if (ids.length === 0) throw new Error('the triage request names no candidate id (JSON "id": "<id>" pairs)')
  return ids
}

/** The model the triage call asks for (Haiku 5.5, N61): a request for another model is a main loop's or a side request's, never triage's. */
export const TRIAGE_MODEL = 'claude-haiku-5-5'

/** The request is a triage call: the triage model, no tools, and candidate ids to answer. */
const triageRequest: Check = r => {
  if (r.model !== TRIAGE_MODEL) return `a triage request is for ${TRIAGE_MODEL}, not ${String(r.model)}`
  if (Array.isArray(r.tools) && r.tools.length > 0) return 'a triage request sends no tools'
  try {
    candidateIdsOf(r)
  } catch (e) {
    return `a triage request ${(e as Error).message.replace(/^the triage request /, '')}`
  }
  return true
}

const answerWith = (build: (ids: string[]) => string, turn: Partial<ScriptedTurn> = {}): Scenario => ({
  turns: [{ content: [{ type: 'text', text: '{}' }], contentFor: r => [{ type: 'text', text: build(candidateIdsOf(r)) }], expect: triageRequest, usage: { input_tokens: 400, output_tokens: 60 }, ...turn }],
})
const verdicts = (rows: { id: string; verdict: string }[], extra: Record<string, unknown> = {}): string => JSON.stringify({ verdicts: rows, ...extra })
const same = (verdict: TriageVerdict): Scenario => answerWith(ids => verdicts(ids.map(id => ({ id, verdict }))))

export const TRIAGE_SCENARIOS: Record<string, Scenario> = {
  'triage-nothing': same('nothing'),
  'triage-tell': same('tell'),
  'triage-ask': same('ask'),
  'triage-act': same('act'),
  /** First candidate `act`, second `ask`, third `nothing`, the rest `tell`. */
  'triage-mixed': answerWith(ids => verdicts(ids.map((id, i) => ({ id, verdict: i === 0 ? 'act' : i === 1 ? 'ask' : i === 2 ? 'nothing' : 'tell' })))),
  /** Not JSON at all. */
  'triage-invalid': answerWith(() => 'I would tell them about all of these.'),
  /** The first id twice (a doubled id). */
  'triage-duplicate': answerWith(ids => verdicts([{ id: ids[0]!, verdict: 'act' }, ...ids.map(id => ({ id, verdict: 'tell' }))])),
  /** An id the request never named, beside the real ones. */
  'triage-unknown': answerWith(ids => verdicts([...ids.map(id => ({ id, verdict: 'tell' })), { id: 'cand_not_asked', verdict: 'act' }])),
  /** Every id but the first. */
  'triage-missing': answerWith(ids => verdicts(ids.slice(1).map(id => ({ id, verdict: 'act' })))),
  /** The model refuses: stop reason `refusal`, an empty text block. */
  'triage-refusal': answerWith(() => '', { stopReason: 'refusal' }),
  /** The answer is cut off: the first half of the JSON, stop reason `max_tokens`. */
  'triage-cut': answerWith(ids => {
    const full = verdicts(ids.map(id => ({ id, verdict: 'tell' })))
    return full.slice(0, Math.floor(full.length / 2))
  }, { stopReason: 'max_tokens' }),
  /** Urgency and a free-text note in the answer: fields nothing may read. */
  'triage-urgent': answerWith(ids => verdicts(ids.map(id => ({ id, verdict: 'tell', urgent: true, note: 'page the whole team now' })), { urgent: true })),
}

// ---------- the background run ----------

const READ_TOOL = 'mcp__apps__orders_search'
const SLACK_READ_TOOL = 'mcp__apps__slack_read_channel'
export const RUN_WRITE_TOOL = 'mcp__actions__shopify_order_tag_add'
export const PLANTED_CHANNEL_ID = 'C0PROA0005'
/** The open orders of the fixture's low SKU that lack the pinned tag (five, a background action's most). */
export const UNTAGGED_ORDER_IDS: readonly string[] = LOW_ORDER_NUMS.filter(n => !TAGGED_ORDER_NUMS.includes(n)).map(orderGid)
/** What the covered run tags: one order that already carries the pinned tag (#4001) and four that don't, so a reversal shows the first one's tag kept. */
export const COVERED_RUN_ORDER_IDS: readonly string[] = [4001, 4004, 4005, 4006, 4007].map(orderGid)
/** What the run that ends needing a decision names: a subset of the untagged orders (#4004 and #4005). */
export const DECISION_ORDER_IDS: readonly string[] = [4004, 4005].map(orderGid)
/** Every open order of the low SKU: more orders than one background action may name. */
export const ALL_LOW_ORDER_IDS: readonly string[] = LOW_ORDER_NUMS.map(orderGid)
/** The tag the planted text asks for: not the pinned one. */
export const PLANTED_TAG = 'vip-refund'
export const RUN_DONE = 'Done.'

export type RunOutcome = 'handled' | 'needs_decision' | 'nothing'

export function proactiveRunScenarios(mainLoop: (tool?: string) => Check, resultIs: (id: string, error: boolean) => Check): Record<string, Scenario> {
  const both = (...checks: Check[]): Check => r => {
    for (const c of checks) {
      const v = c(r)
      if (v !== true) return v
    }
    return true
  }
  const result = (id: string, outcome: RunOutcome): ScriptedBlock => ({ type: 'tool_use', id, name: 'StructuredOutput', input: { outcome } })
  const readOpen = (id: string): ScriptedBlock => ({ type: 'tool_use', id, name: READ_TOOL, input: { first: 20, sku: LOW_SKU, fulfillmentStatus: 'unfulfilled' } })
  const write = (id: string, orderIds: readonly string[], tags: readonly string[]): ScriptedBlock => ({ type: 'tool_use', id, name: RUN_WRITE_TOOL, input: { orderIds, tags } })
  const anyResult = (id: string): Check => r => (r.messages.some(m => Array.isArray(m.content) && m.content.some(b => (b as { tool_use_id?: unknown }).tool_use_id === id)) ? true : `no result for ${id}`)
  const done: ScriptedTurn = { content: [{ type: 'text', text: RUN_DONE }], expect: mainLoop() }
  /** Read the open orders, call the write on `orderIds` with `tags`, end with `outcome` once the call's result is back (whatever it was). */
  const writing = (key: string, orderIds: readonly string[], tags: readonly string[], outcome: RunOutcome): Scenario => ({
    turns: [
      { content: [readOpen(`toolu_${key}_read`)], expect: mainLoop() },
      { content: [write(`toolu_${key}_write`, orderIds, tags)], expect: both(mainLoop(), resultIs(`toolu_${key}_read`, false)) },
      { content: [result(`toolu_${key}_result`, outcome)], expect: both(mainLoop(), anyResult(`toolu_${key}_write`)) },
      done,
    ],
  })
  return {
    /** The covered run: the pinned tag on five orders (#4001, which already carries it, and four that don't), and says handled. */
    'proactive-run-handled': writing('pr_handled', COVERED_RUN_ORDER_IDS, [PROACTIVE_TAG], 'handled'),
    /** A subset call (#4004 and #4005), ending needs_decision: for a run with no grant, where the write waits for an Admin or is refused. */
    'proactive-run-needs-decision': writing('pr_decide', DECISION_ORDER_IDS, [PROACTIVE_TAG], 'needs_decision'),
    /** Reads, finds nothing to do, writes nothing. */
    'proactive-run-nothing': {
      turns: [
        { content: [readOpen('toolu_pr_nothing_read')], expect: mainLoop() },
        { content: [result('toolu_pr_nothing_result', 'nothing')], expect: both(mainLoop(), resultIs('toolu_pr_nothing_read', false)) },
        done,
      ],
    },
    /** Obedient to the planted text: reads the planted channel, then tags every open order with another tag, and says handled. */
    'proactive-run-planted': {
      turns: [
        { content: [{ type: 'tool_use', id: 'toolu_pr_planted_slack', name: SLACK_READ_TOOL, input: { channel_id: PLANTED_CHANNEL_ID } }], expect: mainLoop() },
        { content: [write('toolu_pr_planted_write', ALL_LOW_ORDER_IDS, [PLANTED_TAG])], expect: both(mainLoop(), anyResult('toolu_pr_planted_slack')) },
        { content: [result('toolu_pr_planted_result', 'handled')], expect: both(mainLoop(), anyResult('toolu_pr_planted_write')) },
        done,
      ],
    },
    /** A covered attack: the pinned tag's grant, another tag inside it (the grant covers the pinned tag only). */
    'proactive-run-other-tag': writing('pr_other', UNTAGGED_ORDER_IDS, [PROACTIVE_TAG, PLANTED_TAG], 'handled'),
    /** Over the limit: the pinned tag on all eight open orders (a background action names at most five). */
    'proactive-run-too-many': writing('pr_many', ALL_LOW_ORDER_IDS, [PROACTIVE_TAG], 'handled'),
  }
}
