// A session process that runs the real session core (src/session/core.ts) under the root, for the kept-process tests
// (`SESSION_KEEP`) and the spares' (`SESSION_PRESTART`): a fake query that takes every message the run gives it, a streaming input's included, and a store
// kept in a file in the chat's folder, so a fresh process of the same chat resumes what an earlier one stored, as the
// Worker's store would serve it. Each message is one turn: the user's entry and the answer's go to the store, then an
// answer naming this process's pid, the turn and the run's `toolLists`, then a result whose cost adds `COST_PER_TURN` to the query's total.
// The message picks the case:
//   fail        the turn ends with an error result
//   audit:<n>   the turn makes n tool calls' audit entries first (each waits for the root's ack)
//   refused     the turn makes one call's audit entry; when the root doesn't ack it in time (`AUDIT_MS`) the call is
//               refused and the turn goes on, as the SDK goes on after a refused hook
//   speak       after the turn's result the query says one more thing (as a kept CLI never should while idle)
//   hold        the turn waits until the query is interrupted (a stop or an interrupt), then ends as the SDK ends an
//               interrupted turn
//   ""          a deferred call's resume: no message comes in (the SDK runs the call from the transcript); one turn
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { flushCompileCache, registerHooks } from 'node:module'
import type { SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import type { QueryFn } from '../../../src/session/core.ts'
import type { QueryGuards, RunContext } from '../../../src/session/seam.ts'
import type { StartupFn } from '../../../src/session/spare.ts'

const zod = new URL('../../../node_modules/zod/index.js', import.meta.url).href
// In this thread: `register` would start a second one and have every import wait on it, a large part of this process's
// start, and the tests that start several then run out of their time on a loaded machine.
registerHooks({ resolve: (specifier, context, next) => next(specifier === 'zod' ? zod : specifier, context) })
const { openRootChannel } = await import('../../../src/session/channel.ts')
const { runSession } = await import('../../../src/session/core.ts')
const { PROXY_URL, fakeEgress } = await import('../support/fake-egress.ts')

// Written now: the root ends a session by killing its group, and a killed process writes no cache.
flushCompileCache()

const COST_PER_TURN = 0.1
/** How long the session's hook waits for the root's ack (`refused`). */
const AUDIT_MS = 1000
const STORE_FILE = 'store.json'
const egress = fakeEgress()
// The chat's store, as the last process of the chat left it.
if (existsSync(STORE_FILE)) {
  for (const [key, parts] of JSON.parse(readFileSync(STORE_FILE, 'utf8')) as [string, [string, unknown[]][]][]) egress.parts.set(key, new Map(parts))
}
const fetchStore = egress.fetch
egress.fetch = async (url, init) => {
  const res = await fetchStore(url, init)
  // Written beside the file, then moved over it: the root ends a session by killing it, at any moment, and a file cut
  // short by that would crash the chat's next process as it starts.
  writeFileSync(`${STORE_FILE}.new`, JSON.stringify([...egress.parts].map(([k, parts]) => [k, [...parts]])))
  renameSync(`${STORE_FILE}.new`, STORE_FILE)
  return res
}

// `FIXTURE_CLI_TOOLS` (a test's): the session has its tool servers, and its CLI holds these tools, connected; without
// it the session has none.
const cliTools = process.env.FIXTURE_CLI_TOOLS === undefined ? null : (JSON.parse(process.env.FIXTURE_CLI_TOOLS) as Record<string, string[]>)

/** The run context the guards were given: its `audit` is the session's own transport to the root. */
let run: RunContext | null = null
const guards: QueryGuards = { kind: 'test', apply: (options, _config, r) => ((run = r), options) }

const textOf = (m: SDKUserMessage) => {
  const c = m.message.content
  return typeof c === 'string' ? c : (c as { text?: string }[]).map((b) => b.text ?? '').join('')
}

let interrupted: () => void = () => {}

const query: QueryFn = (params) => {
  const o = params.options
  const sessionId = (o.resume ?? o.sessionId)!
  const key = { projectKey: 'k', sessionId }
  async function* gen(): AsyncGenerator<SDKMessage, void> {
    const main = { parent_tool_use_id: null, session_id: sessionId }
    // A resume reads the transcript first (the store adapter checks it against the run's `expect` then).
    let entries = o.resume !== undefined ? ((await o.sessionStore!.load(key)) ?? []).length : 0
    let total = 0
    let turn = 0
    const messages: AsyncIterable<string> =
      typeof params.prompt === 'string' || runPrompt === ''
        ? (async function* () {
            yield typeof params.prompt === 'string' ? params.prompt : ''
          })()
        : (async function* () {
            for await (const m of params.prompt as AsyncIterable<SDKUserMessage>) yield textOf(m)
          })()
    for await (const text of messages) {
      const audits = /^audit:(\d+)$/.exec(text)
      if (text === 'refused') await run!.audit({ hook: 'PreToolUse', toolName: 'Read', toolUseId: `toolu_${turn}_r`, decision: 'allow', input: {} }).catch(() => undefined)
      for (let i = 0; audits !== null && i < Number(audits[1]); i++) {
        await run!.audit({ hook: 'PreToolUse', toolName: 'Read', toolUseId: `toolu_${turn}_${i}`, decision: 'allow', input: { i } })
      }
      const user = { type: 'user', uuid: `u${entries + 1}`, parentUuid: entries === 0 ? null : `u${entries}`, message: { role: 'user', content: [{ type: 'text', text }] } }
      const answer = { type: 'assistant', uuid: `u${entries + 2}`, parentUuid: `u${entries + 1}`, message: { role: 'assistant', content: [{ type: 'text', text: `pid ${process.pid} turn ${turn} lists ${toolLists}` }] } }
      await o.sessionStore!.append(key, [user, answer])
      entries += 2
      total += COST_PER_TURN
      yield { type: 'assistant', message: { id: `m${turn}`, content: answer.message.content }, ...main } as unknown as SDKMessage
      if (text === 'hold') await new Promise<void>((r) => (interrupted = r))
      const failed = text === 'fail' || text === 'hold'
      yield { type: 'result', subtype: failed ? 'error_during_execution' : 'success', is_error: failed, num_turns: 1, total_cost_usd: total, usage: {}, ...main } as unknown as SDKMessage
      if (text === 'speak') yield { type: 'system', subtype: 'task_notification', ...main } as unknown as SDKMessage
      turn++
    }
  }
  return Object.assign(gen(), {
    interrupt: async () => void interrupted(),
    initializationResult: async () => ({}),
    mcpServerStatus: async () => Object.entries(cliTools ?? {}).map(([name, tools]) => ({ name, status: 'connected', tools: tools.map((n) => ({ name: n })) })),
    reconnectMcpServer: async () => undefined,
  }) as unknown as ReturnType<QueryFn>
}

// The first run's message, read on its way in: a `""` resume's prompt stream never yields one.
let runPrompt: string | null = null
// The last run message's `toolLists` (the root's word on a kept turn's tool servers), told back in the answer.
let toolLists = 'none'
const raw = openRootChannel()
const channel: typeof raw = {
  ...raw,
  onMessage: (h) =>
    raw.onMessage((line) => {
      const m = line.ok ? (line.value as { type?: string; config?: { prompt: string }; toolLists?: unknown }) : null
      if (m?.type === 'run') toolLists = m.toolLists === undefined ? 'none' : JSON.stringify(m.toolLists)
      if (m?.type === 'run' && runPrompt === null) runPrompt = String(m.config!.prompt)
      h(line)
    }),
}
// A spare's start-up (`SESSION_PRESTART`): the warm query is this fixture's own query on the spare's options, made when
// the first run comes. A new chat's touches nothing before then; a resumed one loads its transcript at start-up, as the
// SDK does before it starts the CLI.
const startup: StartupFn = async ({ options }) => {
  if (options.resume !== undefined) await options.sessionStore!.load({ projectKey: 'k', sessionId: options.resume })
  return { query: (prompt) => query({ prompt, options }), close: () => {} }
}
await runSession({ channel, query, startup, guards, cwd: process.cwd(), env: { PATH: '/bin', ...(cliTools === null ? {} : { INHOUSE_PROXY_URL: PROXY_URL }) }, io: { fetch: egress.fetch, proxyUrl: PROXY_URL }, log: () => {}, auditTimeoutMs: AUDIT_MS })
await raw.close()
process.exit(0)
