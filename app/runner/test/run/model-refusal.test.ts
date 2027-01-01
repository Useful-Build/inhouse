// The pinned SDK and CLI when the model's own safety check declines a request (`stop_reason` `refusal`), against a
// local API; no real model call. Ways it could go wrong, written first: the CLI moves the turn to another model, which
// the turn may not call; or the turn's `result` doesn't say whether the decline ended it, which is what the server goes
// by to show its plain sentence (server/do/brand-agent/map-events.ts `mapSdkMessage`).
import { query } from '@anthropic-ai/claude-agent-sdk'
import { expect, it } from 'vitest'
import { sessionEnv } from '../../src/session/env.ts'
import { serve, tempDirs } from './support/cli-harness.ts'

const temp = tempDirs()
const MODEL = 'claude-opus-5-6'

/** One streamed answer: its blocks' own events, then its stop. */
const answer = (blocks: object[], delta: object) => [
  { type: 'message_start', message: { id: 'msg_local', type: 'message', role: 'assistant', model: MODEL, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 } } },
  ...blocks,
  { type: 'message_delta', delta: { stop_sequence: null, ...delta }, usage: { output_tokens: 5 } },
  { type: 'message_stop' },
].map(e => `event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`).join('')
const block = (content_block: object, delta: object) => [
  { type: 'content_block_start', index: 0, content_block }, { type: 'content_block_delta', index: 0, delta }, { type: 'content_block_stop', index: 0 },
]
/** Declined as cyber content: the category the CLI has another model for. */
const REFUSAL = { stop_reason: 'refusal', stop_details: { type: 'refusal', category: 'cyber', explanation: 'Declined.' } }
const declined = answer([], REFUSAL)
const declinedAfterTool = answer(block({ type: 'tool_use', id: 'toolu_1', name: 'Read', input: {} }, { type: 'input_json_delta', partial_json: '{"file_path":"none.txt"}' }), REFUSAL)
const answered = answer(block({ type: 'text', text: '' }, { type: 'text_delta', text: 'The answer.' }), { stop_reason: 'end_turn' })

/** The CLI asks the same model once more after a decline, and no other. */
it.each([
  ['declined twice: the decline ends the turn', [declined, declined], { is_error: true, stop_reason: 'refusal' }],
  ['the second decline after a whole tool call: the turn goes on and ends answered', [declined, declinedAfterTool, answered], { is_error: false, stop_reason: 'end_turn' }],
])('%s, on its own model', async (_, answers, end) => {
  const home = temp('model-refusal-')
  const asked: string[] = []
  const messages: { type: string; error?: unknown; message?: { stop_reason?: unknown } }[] = []
  // Ends a CLI that hangs before the test's own limit does, so its process and the port are always let go.
  const abortController = new AbortController()
  const hung = setTimeout(() => abortController.abort(), 30_000)
  const api = await serve(async req => {
    const next = answers[asked.length] ?? answered
    asked.push(((await req.json()) as { model: string }).model)
    return new Response(next, { headers: { 'content-type': 'text/event-stream' } })
  })
  try {
    const runner = sessionEnv({ uid: 30001, gid: 30001, user: 's01', home, workDir: home }, 8081)
    const env = { ...runner, PATH: process.env.PATH!, TMPDIR: home, CLAUDE_CONFIG_DIR: home, ANTHROPIC_BASE_URL: api.url }
    const run = async () => {
      for await (const m of query({ prompt: 'Hello.', options: { abortController, cwd: home, env, model: MODEL, settingSources: [] } })) messages.push(m as (typeof messages)[number])
    }
    // The SDK throws after an error result.
    if (end.is_error) await expect(run()).rejects.toThrow('Claude Code returned an error result')
    else await run()
  } finally {
    clearTimeout(hung)
    api.close()
  }
  expect(asked).toEqual(answers.map(() => MODEL))
  // The engine's own text about the decline comes either way: only the result tells the two apart.
  expect(messages.filter(m => m.type === 'assistant' && m.error !== undefined && m.message?.stop_reason === 'refusal')).toHaveLength(1)
  expect(messages.filter(m => m.type === 'result')).toEqual([expect.objectContaining({ subtype: 'success', ...end })])
}, 60_000)
