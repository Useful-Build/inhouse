// The server's stages are retired, so ReadGateway's own write refusal is the barrier that stands
// between a run (or the server) and an outside write. These tests pin that it never depended on a stage. Ways it can
// fail, written first:
//  1. a hub source file reads a stage (a setting, a parameter, the server's stage module), so the refusal could open
//     with one;
//  2. a known Slack write (Slack connected by its address, every write confirmed On), called through ReadGateway by a
//     run or by the server with any arguments, answers anything but a refusal, or reaches the upstream.
// `callReadyTool` is what `ReadGateway.callTool` runs (index.ts); the write list below is a literal copy, never read
// from the module under test.
import { fc, test } from '@fast-check/vitest'
import { globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CallerScope } from './contract'
import { buildRegistry, callReadyTool, type HubConnector, type ReadyGatewayDeps } from '../registry/registry'
import { connectors } from '../connectors/index'
import { connectionReads } from '../connections/read'
import type { ConnectionRecord } from '../connections/record'
import { firstAdmin } from '../connections/testing/kit'
import { connectSlack, must, SLACK, SLACK_SLUG, slackWorld, type SlackWorld } from '../connectors/slack/testing/kit'
import { ok } from './errors'

const SERVER: CallerScope = { kind: 'server', job: 'test', requestId: 'req-no-stage' }
const RUN: CallerScope = { kind: 'run', runId: 'run-1', principalId: 'p-1', requestId: 'req-1' }
const codeOf = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? 'ok' : r.error!.code)

/** Slack connected by its address, with every write it lists confirmed On (the widest an Admin can set). */
async function slackAllOn(): Promise<SlackWorld> {
  const s = slackWorld()
  await connectSlack(s)
  const r = s.w.raw(SLACK) as ConnectionRecord
  const writes = r.tools.filter(t => t.hidden === null && t.mode !== 'read').map(t => ({ name: t.name, defHash: t.defHash, mode: 'write' as const }))
  must(await s.w.deps().hooks.confirmConnectionTools({ deps: s.w.deps() }, { actor: firstAdmin, accountId: SLACK, generation: r.generation, ifRev: r.policyRev, tools: writes }))
  return s
}

function readyDeps(s: SlackWorld): ReadyGatewayDeps {
  return {
    registry: buildRegistry(connectors as readonly HubConnector[]),
    isConfigured: () => true,
    isReady: async () => ({ ready: true }),
    shopifyFor: () => ({ graphql: async () => ok({ data: null }) }),
    nowMs: () => s.w.clock.ms,
    connections: connectionReads(s.w.deps(), undefined),
  }
}

beforeEach(() => void vi.spyOn(console, 'log').mockImplementation(() => {}))
afterEach(() => vi.restoreAllMocks())

const SLACK_WRITES = [
  'slack_send_message', 'slack_schedule_message', 'slack_send_message_draft', 'slack_add_reaction', 'slack_create_conversation',
  'slack_create_canvas', 'slack_update_canvas', 'slack_create_list', 'slack_update_list', 'slack_add_list_record',
  'slack_update_list_record', 'slack_get_file_upload_url', 'slack_complete_file_upload',
]

describe('ReadGateway refuses writes with no stage anywhere (M2-F)', () => {
  // One world for every run (the default run count): a refused call changes nothing, and each run counts its own requests.
  let allOn: Promise<SlackWorld> | undefined
  it('no hub source file reads a stage', () => {
    const root = fileURLToPath(new URL('..', import.meta.url).href)
    const files = globSync('**/*.ts', { cwd: root, exclude: f => f === 'node_modules' || f.endsWith('.test.ts') || f === 'worker-configuration.d.ts' })
    expect(files.length).toBeGreaterThan(20)
    // The plan's name "Stage 1" in a comment is not a stage read.
    const hits = files.filter(f => /\bstages?\b(?!\s*\d)|brandStage|server\/stage\//i.test(readFileSync(join(root, f), 'utf8')))
    expect(hits).toEqual([])
  })

  test.prop([fc.constantFrom(...SLACK_WRITES), fc.boolean(), fc.constantFrom(RUN, SERVER), fc.dictionary(fc.string(), fc.jsonValue())])(
    'a known Slack write is refused through ReadGateway for a run and for the server, with no upstream request',
    async (tool, prefixed, scope, args) => {
      const s = await (allOn ??= slackAllOn())
      const before = [s.mcp.requests.length, s.web.requests.length]
      const name = prefixed ? `${SLACK_SLUG}_${tool}` : tool
      expect(['write_refused', 'unknown_tool']).toContain(codeOf(await callReadyTool(readyDeps(s), scope, name, args)))
      expect([s.mcp.requests.length, s.web.requests.length]).toEqual(before)
    },
  )
})
