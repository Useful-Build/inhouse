// The per-session process limit, and the CLI taking the guards' settings. Ways it could fail, written first:
// - the guards stop pointing the SDK at the wrapper (a base can't set it, but the guards could drop it), so the CLI
//   runs with no limit;
// - the wrapper's number drifts from SESSION_PROCESS_LIMIT, or sets only the soft limit (Bash could raise it again);
// - the wrapper runs something other than the SDK's CLI, or drops the CLI's arguments.
// - a pin bump (or a typo) leaves one settings key the CLI rejects: it drops the whole object, deny rules included,
//   says so only on stderr, and runs the turn anyway.
// The limit itself (a fork bomb stops at it, and the uid's release still passes) is the container probe's.
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { query, type Options } from '@anthropic-ai/claude-agent-sdk'
import { fc, it } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { createQueryGuards } from '../../src/guards/options.ts'
import { CLI_WRAPPER, SESSION_PROCESS_LIMIT, sessionPaths, userPaths } from '../../src/guards/paths.ts'
import { baseOptions, cliEnv } from '../../src/session/core.ts'
import { sessionEnv } from '../../src/session/env.ts'
import { RunConfig } from '../../src/protocol/local.ts'

const wrapper = new URL('../../image/bin/claude', import.meta.url)
const text = readFileSync(wrapper, 'utf8')

/** The options a session starts its CLI with: the base ones, the guards applied. */
function guarded(id: string): Options {
  const c = RunConfig.parse({
    runId: 'r1', chatId: id, sessionId: '00000000-0000-4000-8000-000000000000', resume: false, prompt: 'hi', model: 'm', sideModel: 'm', systemPrompt: '', attachments: [], expect: null, effort: 'low',
    maxTurns: 1, maxBudgetUsd: 1, webFetchDomains: [],
    fileCaps: { maxFileBytes: 1, maxFilesPerTurn: 1, maxRestoreBytes: 1, allowedTypes: [] },
  })
  const p = sessionPaths(id)
  const env = sessionEnv({ uid: 30001, gid: 30001, user: 's01', home: userPaths('s01').home, workDir: p.workDir }, 8081)
  return createQueryGuards({ hostAddresses: () => [] }).apply(baseOptions(c, p.workDir, cliEnv(env), new AbortController()), c, { loneToolCall: async () => false, audit: async () => {} })
}

/** What the pinned CLI (the SDK's own binary) says on stderr while it starts with these settings. No model is called. */
async function startupStderr(settings: Options['settings'], sandbox: Options['sandbox']): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'runner-cli-settings-'))
  let stderr = ''
  let end = () => {}
  const ended = new Promise<void>((r) => (end = r))
  const q = query({
    // Held open with nothing to say: the CLI starts and reads its settings, and takes no turn.
    prompt: (async function* () { await ended })(),
    options: {
      cwd: dir,
      settingSources: [],
      settings,
      sandbox,
      env: { PATH: process.env.PATH, HOME: dir, CLAUDE_CONFIG_DIR: dir, ANTHROPIC_BASE_URL: 'http://127.0.0.1:9', ANTHROPIC_API_KEY: 'test', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' },
      stderr: (d) => (stderr += d),
    },
  })
  try {
    await q.initializationResult()
  } finally {
    end()
    for await (const _ of q) void _
    rmSync(dir, { recursive: true, force: true })
  }
  return stderr
}

// With a sandbox set the CLI words it "failed validation"; without, "did not load"; a dropped entry is "skipped".
const REJECTED = /did not load|failed validation|skipped/i

describe('the CLI and the guards\' settings', () => {
  // A host without the sandbox's tools must still start the CLI; every key is otherwise the guards' own.
  const { settings, sandbox } = guarded('chat-settings')
  const here = { ...sandbox, failIfUnavailable: false }

  it('the pinned CLI loads every one of them', async () => {
    expect(await startupStderr(settings, here)).not.toMatch(REJECTED)
  }, 60_000)

  it('a rejected key is seen (so the check above can fail)', async () => {
    const bad = { ...(settings as object), permissions: { deny: 'not a list' } } as unknown as Options['settings']
    expect(await startupStderr(bad, here)).toMatch(REJECTED)
  }, 60_000)
})

describe('the CLI wrapper', () => {
  it('sets the soft and hard process limit to SESSION_PROCESS_LIMIT, then execs the linked CLI with every argument', () => {
    const lines = text.split('\n').filter((l) => l.trim() !== '' && !l.startsWith('#'))
    expect(text.startsWith('#!/bin/sh\n')).toBe(true)
    expect(lines).toEqual([`exec /usr/bin/prlimit --nproc=${SESSION_PROCESS_LIMIT}:${SESSION_PROCESS_LIMIT} -- /opt/inhouse/bin/claude-cli "$@"`])
    expect(statSync(wrapper).mode & 0o111).toBe(0o111)
    expect(CLI_WRAPPER).toBe('/opt/inhouse/bin/claude')
  })

  const chatId = fc.stringMatching(/^[A-Za-z0-9_-]{1,64}$/)
  it.prop([chatId])('the guards always start the CLI through it', (id) => {
    const o = guarded(id)
    expect(o.pathToClaudeCodeExecutable).toBe(CLI_WRAPPER)
  })
})
