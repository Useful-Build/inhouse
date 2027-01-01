// The pinned SDK and CLI when the model's own safety check declines a request (`stop_reason` `refusal`), against a
// local API; no real model call. Ways it could go wrong, written first: the CLI moves the turn to another model, which
// the turn may not call; or the declined turn's error message isn't the one the server turns into a plain sentence
// (server/do/brand-agent/map-events.ts `mapSdkMessage`).
import { query } from '@anthropic-ai/claude-agent-sdk'
import { expect, it } from 'vitest'
import { sessionEnv } from '../../src/session/env.ts'
import { serve, tempDirs } from './support/cli-harness.ts'

const temp = tempDirs()
const MODEL = 'claude-opus-5-6'

/** A streamed answer the model declined as cyber content: the category the CLI has another model for. */
const declined = [
  { type: 'message_start', message: { id: 'msg_declined', type: 'message', role: 'assistant', model: MODEL, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 } } },
  { type: 'message_delta', delta: { stop_reason: 'refusal', stop_sequence: null, stop_details: { type: 'refusal', category: 'cyber', explanation: 'Declined.' } }, usage: { output_tokens: 5 } },
  { type: 'message_stop' },
].map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('')

it("a declined request stays on the turn's own model and ends with the message the server words", async () => {
  const asked: string[] = []
  const api = await serve(async req => {
    asked.push(((await req.json()) as { model: string }).model)
    return new Response(declined, { headers: { 'content-type': 'text/event-stream' } })
  })
  const home = temp('model-refusal-')
  const runner = sessionEnv({ uid: 30001, gid: 30001, user: 's01', home, workDir: home }, 8081)
  const env = { ...runner, PATH: process.env.PATH!, TMPDIR: home, CLAUDE_CONFIG_DIR: home, ANTHROPIC_BASE_URL: api.url }
  const messages: unknown[] = []
  try {
    const run = async () => {
      for await (const m of query({ prompt: 'Hello.', options: { cwd: home, env, model: MODEL, settingSources: [] } })) messages.push(m)
    }
    // The SDK throws after an error result.
    await expect(run()).rejects.toThrow('Claude Code returned an error result')
  } finally {
    api.close()
  }
  // The CLI asks the same model once more, and no other.
  expect(asked).toEqual([MODEL, MODEL])
  const of = (type: string) => messages.filter(m => (m as { type: string }).type === type)
  expect(of('assistant')).toEqual([expect.objectContaining({ error: 'invalid_request', message: expect.objectContaining({ stop_reason: 'refusal' }) })])
  expect(of('result')).toEqual([expect.objectContaining({ subtype: 'success', is_error: true, stop_reason: 'refusal' })])
}, 60_000)
