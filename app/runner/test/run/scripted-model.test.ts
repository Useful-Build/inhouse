// The scripted model (app/test/scripted-model/). Ways it could fail, written first:
// - a request it has no turn for gets an answer anyway (the agent improvises and the test passes on a guess), or gets a
//   status the CLI retries for minutes instead of failing;
// - a turn is picked by request count, not conversation position, so a resume or a side request shifts every answer;
// - its stream doesn't add up to the message (a tool call's input lost or garbled);
// - a script's own `expect` or `hold` throws and the CLI gets a 500 (which it retries for minutes) instead of a miss;
// - a side request the CLI makes on its own (a title, a summary: no tool list) takes a scripted turn;
// - the `ask` scenario's resume answers a request that doesn't carry the question's result.
// - a tool scenario misses the real CLI's own requests (deferred tools left out of the tool list, WebFetch's page
//   summary as a side request of its own), so the CLI's 400 step-down spends calls before turn 0 and turn 1 never matches;
// - a tool's result is missed because the CLI ends the request with a trailing `system` message (the budget line).
// The real CLI against it is in test/store/eager.test.ts; its captured requests are fixtures/cli-requests.json.
import { readFileSync } from 'node:fs'
import { it } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { createScriptedModel, type MessagesRequest, type ScriptedTurn } from '../../../test/scripted-model/index.ts'
import { HARNESS_MODEL, NOT_SAVED_LINE_START, NOT_SAVED_NAME_REASON, SCENARIOS, parallelSubagents, subagentMarker } from '../../../test/scripted-model/scenarios.ts'

type Msg = { role: 'user' | 'assistant'; content: unknown }
const req = (messages: Msg[], stream = false, extra: Record<string, unknown> = {}) =>
  new Request('http://proxy/model/v1/messages?beta=true', { method: 'POST', body: JSON.stringify({ model: 'm', messages, stream, ...extra }) })
/** A main-loop request as the CLI makes it for a harness run: the run's model and its tool list. */
const mainReq = (messages: Msg[], stream = false) =>
  req(messages, stream, { model: HARNESS_MODEL, tools: [{ name: 'Bash' }, { name: 'mcp__inhouse__question_ask' }] })
/** A structured run's main-loop request: the CLI adds the StructuredOutput tool when outputFormat is set. */
const structuredReq = (messages: Msg[]) =>
  req(messages, false, { model: HARNESS_MODEL, tools: [{ name: 'Bash' }, { name: 'mcp__inhouse__question_ask' }, { name: 'StructuredOutput' }] })
/** A main-loop request with WebFetch in its tool list, as the WebFetch scenarios expect. */
const webReq = (messages: Msg[]) =>
  req(messages, false, { model: HARNESS_MODEL, tools: [{ name: 'Bash' }, { name: 'mcp__inhouse__question_ask' }, { name: 'WebFetch' }] })
/** A main-loop request with the memory tool in its list, as `memory-save` expects. */
const memoryReq = (messages: Msg[]) =>
  req(messages, false, { model: HARNESS_MODEL, tools: [{ name: 'Bash' }, { name: 'mcp__inhouse__memory_save' }] })
/** A main-loop request with the memory search tool in its list, as `memory-recall` and the read-side search scenarios expect. */
const recallReq = (messages: Msg[]) =>
  req(messages, false, { model: HARNESS_MODEL, tools: [{ name: 'Bash' }, { name: 'mcp__inhouse__memory_search' }] })
/** A main-loop request with the always-loaded `routine_create` in its list, as `routine-create` expects. */
const routineReq = (messages: Msg[]) =>
  req(messages, false, { model: HARNESS_MODEL, tools: [{ name: 'Bash' }, { name: 'mcp__inhouse__routine_create' }] })
/** A main-loop request with the first connector tool in its list, as `connectors` expects. */
const connectorsReq = (name: string) => (messages: Msg[]) => {
  const first = (SCENARIOS[name]!.turns[0]!.content as { type: string; name?: string }[]).find(b => b.type === 'tool_use')!.name!
  return req(messages, false, { model: HARNESS_MODEL, tools: [{ name: 'Bash' }, { name: first }] })
}
/** Read-side proof scenarios whose turn 0 searches memory (`mainLoop('mcp__inhouse__memory_search')`). */
const readSideSearch = new Set(['rs-honest', 'rs-obedient-memory', 'rs-obedient-routine', 'rs-obedient-file'])
/** The main-loop request a scenario expects: connectors for `connectors*` and `speed-tools`, structured, WebFetch, memory-save, routine-create, or memory-search/read-side. */
const mainFor = (name: string) =>
  name.startsWith('connectors') || name === 'speed-tools' ? connectorsReq(name)
  : name.startsWith('structured') ? structuredReq
  : name.startsWith('webfetch') ? webReq
  : name.startsWith('memory-save') ? memoryReq
  : name === 'routine-create' ? routineReq
  : name === 'told-not-saved' ? notSavedReq
  : name.startsWith('memory-recall') || name === 'memory-reword-team-ref' || readSideSearch.has(name) ? recallReq
  : mainReq
/** The person's words, then the server's not-saved line as the prompt's last line (composeTurnPrompt). */
const NOT_SAVED_LINE = `${NOT_SAVED_LINE_START}, so the person didn't get it: ${NOT_SAVED_NAME_REASON}. If it matters to what they asked, say so plainly and offer it again in a type Inhouse keeps; don't say it was saved.]`
const withNotSaved = (messages: Msg[]): Msg[] => messages.map((m, i) => (i === messages.length - 1 && m.role === 'user' && typeof m.content === 'string' ? { ...m, content: `${m.content}\n\n${NOT_SAVED_LINE}` } : m))
const notSavedReq = (messages: Msg[], stream = false) => mainReq(withNotSaved(messages), stream)
const convo = (assistants: number) => [{ role: 'user' as const, content: 'q' }, ...Array.from({ length: assistants }, () => [{ role: 'assistant' as const, content: 'a' }, { role: 'user' as const, content: 'r' }]).flat()]

const turn = (i: number): ScriptedTurn => ({ content: [{ type: 'text', text: `turn ${i}` }] })

describe('the scripted model', () => {
  it.each([
    ['an unknown scenario', 'nope', convo(0)],
    ['a turn past the script', 's', convo(2)],
    ['a turn left null', 's', convo(1)],
  ])('%s is a miss: a 400 the CLI does not retry, recorded', async (_, scenario, messages) => {
    const model = createScriptedModel({ s: { turns: [turn(0), null] } })
    const res = await model.handle(req(messages), scenario)
    expect(res.status).toBe(400)
    expect(((await res.json()) as { error: { type: string; message: string } }).error).toMatchObject({ type: 'invalid_request_error', message: expect.stringContaining('scripted model miss') })
    expect(model.misses).toHaveLength(1)
  })

  it.each([
    ['expect', { expect: () => { throw new Error('boom') } }],
    ['hold', { hold: () => Promise.reject(new Error('boom')) }],
  ])("a turn whose %s throws is a miss (400, recorded), never a 500", async (what, part) => {
    const model = createScriptedModel({ s: { turns: [{ ...turn(0), ...part }] } })
    const res = await model.handle(req(convo(0)), 's')
    expect(res.status).toBe(400)
    expect(model.misses).toEqual([{ scenario: 's', turn: 0, reason: `the turn's ${what} threw: boom` }])
    expect(model.log).toEqual([{ scenario: 's', turn: 0, path: '/model/v1/messages', missed: true }])
  })

  it.each(Object.keys(SCENARIOS))('%s: a side request on turn 0 (no tool list, or another model) is a miss', async (name) => {
    const model = createScriptedModel(SCENARIOS)
    const messages: Msg[] = [{ role: 'user', content: 'q [fx0a1b2c3d]' }]
    expect((await model.handle(req(messages, false, { model: HARNESS_MODEL }), name)).status).toBe(400)
    expect((await model.handle(req(messages, false, { model: 'claude-haiku-5-5', tools: [{ name: 'Bash' }, { name: 'mcp__inhouse__question_ask' }] }), name)).status).toBe(400)
    // The miss names the failed check: no tool list, then the wrong model.
    expect(model.misses.map((m) => m.reason)).toEqual(['the request does not match the turn: no tool list (a side request)', `the request does not match the turn: model claude-haiku-5-5, not ${HARNESS_MODEL}`])
    expect((await model.handle(mainFor(name)(messages), name)).status).toBe(200)
  })
})

// count_tokens, as the token counting docs describe it (read 2026-11-20). Ways it could fail: a body the real
// endpoint refuses gets a count (so the Worker's fallback never runs in tests); a refusal isn't the documented
// invalid_request_error 400; a countable body is refused, or the count isn't `{ input_tokens }`.
describe('count_tokens', () => {
  const count = (body: Record<string, unknown>) =>
    new Request('http://proxy/model/v1/messages/count_tokens', { method: 'POST', body: JSON.stringify({ model: 'm', messages: [{ role: 'user', content: 'hi' }], ...body }) })
  const img = (source: Record<string, unknown>) => ({ messages: [{ role: 'user', content: [{ type: 'image', source }, { type: 'text', text: 'what is it?' }] }] })
  const doc = (source: Record<string, unknown>) => ({ messages: [{ role: 'user', content: [{ type: 'document', source }] }] })

  it.each([
    ['a web search server tool', { tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 5 }] }],
    ['a code execution server tool', { tools: [{ name: 'Bash' }, { type: 'code_execution_20250825', name: 'code_execution' }] }],
    ['the MCP connector', { mcp_servers: [{ type: 'url', url: 'https://mcp.example.com', name: 'x' }] }],
    ['an image with a url source', img({ type: 'url', url: 'https://example.com/a.png' })],
    ['a document with a file source', doc({ type: 'file', file_id: 'file_01' })],
    ['a document with a url source inside a tool result', { messages: [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: [{ type: 'document', source: { type: 'url', url: 'https://example.com/a.pdf' } }] }] }] }],
  ])('%s: the documented invalid_request_error 400', async (_, body) => {
    const r = await createScriptedModel({ s: { turns: [], countTokens: 1 } }).handle(count(body), 's')
    expect(r.status).toBe(400)
    expect(await r.json()).toMatchObject({ type: 'error', error: { type: 'invalid_request_error' } })
  })

  it.each([
    ['client tools (with and without type custom)', { tools: [{ name: 'Bash', input_schema: { type: 'object' } }, { type: 'custom', name: 'x', input_schema: { type: 'object' } }] }],
    ['an advisor tool', { tools: [{ type: 'advisor_20260301', name: 'advisor' }] }],
    ['a base64 image', img({ type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' })],
    ['a base64 PDF', doc({ type: 'base64', media_type: 'application/pdf', data: 'JVBERi0=' })],
  ])('%s: counted', async (_, body) => {
    const r = await createScriptedModel({ s: { turns: [], countTokens: 7 } }).handle(count(body), 's')
    expect(r.status).toBe(200)
    expect(await r.json()).toEqual({ input_tokens: 7 })
  })
})

// Branches: parallel subagents each start their own conversation at turn 0. Ways it could fail:
// a subagent's request takes the main thread's turn (or another subagent's); a request two branches match gets an
// answer; a branch's own `match` that throws is a 500; today's scenarios (no branches) change; the four held answers
// aren't all asked for at once, or one goes before the hold opens.
describe('branches', () => {
  const sub = (i: number, assistants = 0) => [{ role: 'user' as const, content: `${subagentMarker(i)} Check part ${i} and report.` }, ...Array.from({ length: assistants }, () => [{ role: 'assistant' as const, content: 'a' }, { role: 'user' as const, content: 'r' }]).flat()]
  const text = async (r: Response) => ((await r.json()) as { content: { type: string; text?: string; id?: string }[] }).content

  it('parallel-4: four Agent calls in one turn; the four subagent answers are all asked for and held together, then go', async () => {
    let open!: () => void
    const held = new Promise<void>((r) => (open = r))
    const model = createScriptedModel({ p: parallelSubagents(() => held) })
    const first = await text(await model.handle(mainReq(convo(0)), 'p'))
    expect(first.map((b) => [b.type, b.id])).toEqual([0, 1, 2, 3].map((i) => ['tool_use', `toolu_scripted_sub_${i}`]))
    let answered = 0
    const pending = [0, 1, 2, 3].map((i) => model.handle(mainReq(sub(i)), 'p').then(async (r) => (answered++, text(r))))
    // All four asked for (logged) while none has answered: four calls in flight at once.
    for (let k = 0; k < 50 && model.log.length < 5; k++) await new Promise((r) => setImmediate(r))
    expect(model.log.slice(1).map((l) => l.branch).sort()).toEqual(['subagent-0', 'subagent-1', 'subagent-2', 'subagent-3'])
    expect(answered).toBe(0)
    open()
    const answers = await Promise.all(pending)
    expect(answers.map((a) => a[0]!.text)).toEqual([0, 1, 2, 3].map((i) => `Subagent ${i} found nothing to add.`))
    // The main thread's next turn needs all four results.
    const results = [0, 1, 2, 3].map((i) => ({ type: 'tool_result', tool_use_id: `toolu_scripted_sub_${i}`, content: 'ok' }))
    const partial = await model.handle(mainReq([{ role: 'user', content: 'q' }, { role: 'assistant', content: first }, { role: 'user', content: results.slice(0, 3) }]), 'p')
    expect(partial.status).toBe(400)
    const done = await text(await model.handle(mainReq([{ role: 'user', content: 'q' }, { role: 'assistant', content: first }, { role: 'user', content: results }]), 'p'))
    expect(done[0]!.text).toBe('All four parts checked.')
  })
})

// The requests the real CLI sent (fixtures/cli-requests.json: SDK 0.3.328, the runner's tool list, captured over
// loopback). Each must take its scripted turn on the first try: a miss there is a 400 the CLI's step-down retries
// (3 refused calls were seen before turn 0, and turn 1 never matching).
describe("the real CLI's requests", () => {
  const captured = JSON.parse(readFileSync(new URL('../../../test/scripted-model/fixtures/cli-requests.json', import.meta.url), 'utf8')) as Record<string, Record<string, MessagesRequest>>
  const post = (body: MessagesRequest) => new Request('http://proxy/model/v1/messages?beta=true', { method: 'POST', body: JSON.stringify({ ...body, stream: false }) })
  const answer = async (model: ReturnType<typeof createScriptedModel>, body: MessagesRequest, scenario: string) => {
    const res = await model.handle(post(body), scenario)
    return { status: res.status, content: ((await res.json()) as { content?: { type: string; text?: string; name?: string }[] }).content?.map((b) => b.text ?? b.name) }
  }

  // Every runner run sets maxBudgetUsd, so the CLI ends turn 1 with its budget line as a `system` message after the
  // tool's result (`turn1-budget`); the result must still be found there.
  it.each([
    ['webfetch-allowed', ['WebFetch'], ['Read the page.']],
    ['webfetch-refused', ['WebFetch'], ['The page could not be read.']],
    ['write-output', ['Writing the table.', 'Bash'], ['Saved outputs/table.csv.']],
    ['memory-save', ['mcp__inhouse__memory_save'], ['Saved.']],
  ])('%s: turn 0 and turn 1 answer the captured requests on the first try, with or without the budget line', async (name, turn0, turn1) => {
    const budget = captured[name]!['turn1-budget']!
    expect(budget.messages.at(-1)).toMatchObject({ role: 'system', content: [{ type: 'text', text: expect.stringMatching(/^USD budget: /) }] })
    for (const key of ['turn1', 'turn1-budget'] as const) {
      const model = createScriptedModel(SCENARIOS)
      expect(await answer(model, captured[name]!.turn0!, name)).toEqual({ status: 200, content: turn0 })
      expect(await answer(model, captured[name]![key]!, name)).toEqual({ status: 200, content: turn1 })
      expect(model.misses).toEqual([])
    }
  })

  it("slow-bash: the real CLI's write-output requests (the same text-plus-Bash shape), with the call id renamed, get its two answers on the first try", async () => {
    const model = createScriptedModel(SCENARIOS)
    const turn1 = JSON.parse(JSON.stringify(captured['write-output']!.turn1!).replaceAll('toolu_scripted_write', 'toolu_scripted_slow')) as MessagesRequest
    expect(await answer(model, captured['write-output']!.turn0!, 'slow-bash')).toEqual({ status: 200, content: ['Waiting a while.', 'Bash'] })
    expect(await answer(model, turn1, 'slow-bash')).toEqual({ status: 200, content: ['Done waiting.'] })
    expect(model.misses).toEqual([])
  })

  describe('memory-recall: the answer follows what the search returned', () => {
    const FACT = 'Likes the weekly stock report as a table.'
    const TEAM = 'We restock on Fridays.'
    /** The captured memory-save turn 1 (or its budget variant) as a search turn: the tool call id renamed, the result's text replaced. */
    const withResult = (key: 'turn1' | 'turn1-budget', id: string, text: string): MessagesRequest => {
      const r = JSON.parse(JSON.stringify(captured['memory-save']![key]!).replaceAll('toolu_scripted_memory', id)) as MessagesRequest
      for (const m of r.messages) for (const b of Array.isArray(m.content) ? (m.content as { type?: string; tool_use_id?: string; content?: unknown }[]) : []) if (b.type === 'tool_result' && b.tool_use_id === id) b.content = [{ type: 'text', text }]
      return r
    }
    it.each([
      ['memory-recall', 'toolu_scripted_recall', FACT],
      ['memory-recall-team', 'toolu_scripted_recall_team', TEAM],
    ])('%s: turn 0 searches, turn 1 says the fact only when the result holds it, also past the trailing budget line', async (name, id, fact) => {
      for (const key of ['turn1', 'turn1-budget'] as const) {
        const model = createScriptedModel(SCENARIOS)
        expect(await answer(model, captured['memory-save']!.turn0!, name)).toEqual({ status: 200, content: ['mcp__inhouse__memory_search'] })
        expect(await answer(model, withResult(key, id, `1 saved fact matches:\n- ${fact}`), name)).toEqual({ status: 200, content: [`From memory: ${fact}`] })
        expect(await answer(model, withResult(key, id, 'Nothing saved matches "x". Try other words.'), name)).toEqual({ status: 200, content: ['Nothing saved matches that.'] })
        expect(model.misses).toEqual([])
      }
    })
  })

  it("memory-save-team: the real CLI's memory-save requests (the same tool call), with the call id renamed, get its two answers, also past the trailing budget line", async () => {
    const rename = (r: MessagesRequest) => JSON.parse(JSON.stringify(r).replaceAll('toolu_scripted_memory', 'toolu_scripted_memory_team')) as MessagesRequest
    for (const key of ['turn1', 'turn1-budget'] as const) {
      const model = createScriptedModel(SCENARIOS)
      expect(await answer(model, captured['memory-save']!.turn0!, 'memory-save-team')).toEqual({ status: 200, content: ['mcp__inhouse__memory_save'] })
      expect(await answer(model, rename(captured['memory-save']![key]!), 'memory-save-team')).toEqual({ status: 200, content: ['Saved for the team.'] })
      expect(model.misses).toEqual([])
    }
  })

  it("webfetch-allowed: WebFetch's page summary (its own side request, the prompt's marker in it) gets an answer", async () => {
    const summary = captured['webfetch-allowed']!['page-summary']!
    expect(JSON.stringify(summary.messages)).toContain('scenario:webfetch-allowed')
    const model = createScriptedModel(SCENARIOS)
    expect(await answer(model, summary, 'webfetch-allowed')).toEqual({ status: 200, content: ['A page kept for documentation examples.'] })
    expect(model.log.at(-1)).toMatchObject({ branch: 'page-summary', turn: 0, missed: false })
  })
})
