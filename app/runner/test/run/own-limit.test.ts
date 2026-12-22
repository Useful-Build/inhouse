// The pinned SDK and CLI against an API that refuses as our spend gate does at its own limits (server/egress/http.ts
// `ownLimitError`), with no real model call. How the run's end could blame the model service for our limit, written
// first: the CLI drops the error's code, or keeps it on a 400 but not on a 503 whose retries ran out.
import { mkdtempSync, rmSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { query } from '@anthropic-ai/claude-agent-sdk'
import { expect, it } from 'vitest'
import { SessionTiming } from '../../src/session/timing.ts'

/** How a run whose every model call is refused so ends, as its timing records it. */
async function endOf(status: number, type: string, code?: string) {
  const body = JSON.stringify({ type: 'error', error: { type, message: 'Refused.', ...(code === undefined ? {} : { details: { error_code: code } }) } })
  const api = http.createServer((req, res) => {
    req.resume().on('end', () => res.writeHead(status, { 'content-type': 'application/json' }).end(body))
  })
  await new Promise<void>((r) => api.listen(0, '127.0.0.1', r))
  const home = mkdtempSync(join(tmpdir(), 'own-limit-'))
  const timing = new SessionTiming(0)
  const env = {
    PATH: process.env.PATH, HOME: home, CLAUDE_CONFIG_DIR: home, ANTHROPIC_BASE_URL: `http://127.0.0.1:${(api.address() as AddressInfo).port}`, ANTHROPIC_API_KEY: 'no-key',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_MAX_RETRIES: '1',
  }
  try {
    const run = async () => {
      for await (const m of query({ prompt: 'Hello.', options: { cwd: home, env, model: 'claude-sonnet-5-6', settingSources: [] } })) timing.see(m)
    }
    // The SDK throws after an error result.
    await expect(run()).rejects.toThrow('Claude Code returned an error result')
    return timing.record().sdk_end
  } finally {
    api.closeAllConnections()
    api.close()
    rmSync(home, { recursive: true, force: true })
  }
}

it("the CLI carries the gate's own limit to the run's end, on a refusal and on a call whose retries ran out", async () => {
  expect(await endOf(400, 'invalid_request_error', 'input_too_long')).toMatchObject({ api_status: 400, own_limit: 'input_too_long' })
  expect(await endOf(503, 'api_error', 'budget_wait')).toMatchObject({ api_status: 503, own_limit: 'budget_wait', retries_n: 1 })
  const service = await endOf(400, 'invalid_request_error')
  expect(service).toMatchObject({ api_status: 400 })
  expect(service).not.toHaveProperty('own_limit')
}, 60_000)
