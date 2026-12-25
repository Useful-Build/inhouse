// What the pinned SDK and CLI do with an answer cut at `max_tokens` (the gate clamps `max_tokens` to the
// room left under the cap), with the real SDK and CLI against the scripted model; no real model call. Ways the server's
// mapping (server/do/brand-agent/core.ts `terminal`, map-events.ts `outcomeOf`) could be wrong about it, written first:
// - a cut answer reaches the runner as a clean `success` (is_error false), so the chat shows it as a finished answer;
// - the CLI asks for no continuation, so one cut call is the whole answer;
// - when every continuation is cut too, the result isn't the error the server maps (subtype `success`, is_error true).
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { createScriptedModel, type MessagesRequest, type ScriptedTurn } from '../../../test/scripted-model/index.ts'
import { printed, serve, tempDirs } from './support/cli-harness.ts'

const sessionFile = fileURLToPath(new URL('./fixtures/max-tokens-session.ts', import.meta.url))
const temp = tempDirs()

/** The CLI's continuation after an answer cut at `max_tokens` (CLI 2.1.328's output-limit recovery). */
const CONTINUE = 'Output token limit hit.'
const lastUserText = (r: MessagesRequest) => JSON.stringify(r.messages.at(-1)?.content ?? null)
const cut = (text: string, continuation: boolean): ScriptedTurn => ({
  content: [{ type: 'text', text }], stopReason: 'max_tokens',
  expect: (r) => lastUserText(r).includes(CONTINUE) === continuation || `continuation expected: ${continuation}`,
})

async function session(turns: ScriptedTurn[]): Promise<{ lines: Record<string, unknown>[]; asked: number }> {
  const model = createScriptedModel({ cut: { turns } })
  const srv = await serve((req) => model.handle(req, 'cut'))
  try {
    const work = temp('max-tokens-work-')
    const child = spawn(process.execPath, [sessionFile], {
      cwd: work, stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: process.env.PATH!, HOME: work, CLAUDE_CONFIG_DIR: temp('max-tokens-config-'), ANTHROPIC_BASE_URL: `${srv.url}/model`,
        ANTHROPIC_API_KEY: 'scripted-model-takes-no-key', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
        DISABLE_AUTOUPDATER: '1', WORK_DIR: work,
      },
    })
    const out = await printed(child)
    expect(model.misses).toEqual([])
    return { lines: out.trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>), asked: model.log.filter((e) => e.path.endsWith('/v1/messages')).length }
  } finally {
    srv.close()
  }
}

describe('an answer cut at max_tokens, as the pinned CLI handles it (S-45 round 1)', () => {
  it('cut once: the CLI asks the model to continue, and the answer ends whole (a clean success, not a cut one)', async () => {
    const { lines, asked } = await session([cut('Part one', false), { content: [{ type: 'text', text: ' and the rest.' }], stopReason: 'end_turn', expect: (r) => lastUserText(r).includes(CONTINUE) || 'no continuation' }])
    expect(asked).toBe(2)
    expect(lines.at(-1)).toEqual({ result: { subtype: 'success', is_error: false, terminal_reason: 'completed' } })
  }, 120_000)

  it('cut every time: three continuations, then an error result (subtype success, is_error true) the SDK throws on', async () => {
    const { lines, asked } = await session([cut('Part one', false), cut('two', true), cut('three', true), cut('four', true)])
    expect(asked).toBe(4)
    expect(lines.filter((l) => l.error !== undefined).map((l) => l.error)).toEqual(['max_output_tokens'])
    const result = lines.find((l) => l.result !== undefined)
    // The runner's `finished` (src/session/core.ts `finishedEvent`) carries these as `subtype` and `isError`: the server
    // maps `success` + isError to sdk_error, and to cap_reached when the gate clamped a cut call (core.ts `terminal`).
    expect(result).toEqual({ result: { subtype: 'success', is_error: true, terminal_reason: 'api_error' } })
    expect(lines.at(-1)).toMatchObject({ threw: expect.stringContaining('Claude Code returned an error result') })
  }, 120_000)
})
