// The test-fakes hook, product side (for the API specs; route 76, `POST /api/ops/test-fakes`, server/ops/fakes-hook.ts).
// Import it only as `@test-fakes`: `vite build --mode product-test` resolves that to this file, every other build (the
// deployable product and the eval build included) to test-fakes-off.ts, so this never enters a deployable Worker
// (scripts/check-product-build.mjs part 8 scans for the canary below and for this module). It runs in the Worker
// request (fakes-hook.ts), whose env has DB, FILES and the three hub bindings; it reaches the hub over those bindings only.
//
// CLOSE TO AUTH, on purpose and only here: `notify` runs `notification_send` as a named member (an impersonation of a
// run's person) and `hub` calls the hub's ReadGateway with a run-kind scope no run token stands behind. Both exist so a
// spec can drive those paths without a container. The route is release-token only and 404 outside the test build.
//
// Ops (body `{ op, ... }`):
// - `state`, `reset`, `set`, `alarm`, `var`, `seed`, `authorize` (the fixture login server approves one authorize
//   address and answers its redirect), `place` (a connection's sign-in object made near a region): forwarded as they are to the hub's ConnectGateway.testFakes (the
//   fakes, the alarm, the var override and the seeds live in the hub isolate: hub/testing/fakes.ts). `state` gets
//   `serverDay` added here: the UTC day key the notice day caps count by (notify-slack/store.ts `utcDay`).
// - `hub`: { method: 'listTools' | 'callTool', name?, args?, capture?, system? }: the egress `/hub/` route's own handler
//   (handleHub) with a synthetic run grant, so the scope is built exactly as that route builds it. Answers the
//   ReadGateway's HubResult as it came over the binding (502 `binding_failed` when the binding threw), or, for a
//   callTool the route's read-list check or leak guard refused before the hub,
//   `{ ok: false, error: { code: 'not_listed' | 'leak' | 'leak_overflow' | 'leak_unchecked' | 'script_replay', message }, refusedBy: 'egress' }`.
//   A callTool answer that ran (`ok: true`) also carries `listed`, the names the route's per-call list answered
//   (the egress asks for the one name), and `text`, the route's answer as the model reads it (framed for a connection);
//   `capture` runs the egress's taint capture on the answer (as the real route does, egress/index.ts); `system` makes
//   the grant a system routine's run (the routine engine's member, `m_system`).
//   `script: { memberId, chatId?, turnId?, toolUseId?, replay?, admitted? }` runs a `code_run` call
//   through the route's proposals leg as `script.memberId`'s chat (an active person). CLOSE TO AUTH, as `action`'s: the
//   admission is a stand-in (admits the call as `toolUseId`, `replay` as told; `admitted: false` refuses it), and the
//   stored sets live in this isolate (first write wins, as invocations.ts `keepScriptRun`), since no runner audited the
//   call into BrandAgent. The hub's `propose`, the outbox's `request`, BrandAgent's `ask` part and the report are real.
//   A callTool answer then also carries `texts`, every text part (the proposals' outcomes are the second).
// - `notify`: { as: { memberId, chatId?, runId?, turnId? }, args }: the inhouse MCP server's own handler (handleMcp)
//   calling `notification_send` as `as.memberId`, which must be an active person on the brand; an `as.chatId` must be
//   that member's chat, and an `as.runId` or `as.turnId` given with it one of that chat's (both: a pair of one row).
//   Answers `{ result }`:
//   the tool's CallToolResult (text, structuredContent.recipients, isError on a refusal). A listed
//   channel's post goes through the outbox, so this op wires the tool as the egress does, with `action`'s stand-in
//   admission (CLOSE TO AUTH, the same way: a fresh main-agent call of a turn no runner holds) and the real BrandAgent for
//   the hub's accounts, the `ask` part and the send's task. Without a BrandAgent binding the post is refused.
// - `prompt`: the prompt turnSystemPrompt builds now, for a synthetic turn id. Answers `{ prompt, version }`.
// - `systemNotice`: { notice }: sendSystemNotice(env, notice) with the real env. Answers its SystemNoticeResult.
// - `logs`: { since?: { product?, hub? } }: the captured log lines of this isolate and the hub's. Answers
//   `{ lines: [{ worker: 'product' | 'hub', line }], next: { product, hub } }`: the product's lines, then the hub's.
//   "This isolate" is the Worker request's: the BrandAgent's lines are in it only locally (one isolate for the Worker
//   and the object). On the remote per-PR deploy the object may run in another isolate, so its lines may be missing.
// - `transcripts`: { chatId? }: the R2 session store's objects (`sessions/`, the runner's transcripts) as texts. Answers `{ texts }`.
//   With `chatId`: only that chat's (`sessions/<chatId>/`), every object under it, so a spec that owns its chat reads its own
//   run's transcripts instead of every chat's left behind. Without: all of them. Objects are read a few at a time.
//   Empty in the local test build (no container writes a session); filled on the per-PR remote deploy.
// - `ceiling`: { operation, enabled, perDayMax }: the one way an operation exists in the test build
//   (the test build's direct write, apart from route 151). Optional `unitsMax`, `bulkThreshold` and `batchMax`;
//   left out, 0760's defaults. Answers `{ ok: true }`.
// - `action`: { as: { memberId, chatId? }, operation, args, mode? }: the write tool's call
//   through the egress's own `actions` handler (handleActions; `mode: 'ask_only'` is `approval_request` through the MCP
//   server's handler), as an active person, with a made-up run grant as the `hub` op has. CLOSE TO AUTH: the admission
//   is a stand-in here that admits the call as a fresh main-agent call of a turn no runner holds (no container in the
//   test build); everything after it is the real path: the hub's accounts read and copied into D1, the outbox's
//   `request`, BrandAgent's `ask` part, the send scheduled on BrandAgent, the report (that turn isn't live, so nothing
//   waits). Answers `{ result }`: `{ outcome, reason?, text, action? }` (the outbox's outcome read back from the row)
//   and `tool`, the tool's own answer as the agent reads it. A call that joined a batch is
//   `{ outcome: 'collected', action, item }`, the batch and the call's own item on it.
// - `egress`: { after? }: the web egress record (`egress_fetches`, server/egress/webfetch.ts) after row
//   `after`, oldest first, at most 500: `{ top, rows: [{ n, host, verdict, code }] }`, `top` the newest row's number (0
//   for none). The record holds the host and verdict only, never a path, query or header. On the remote per-PR deploy
//   no spec can read the D1 file, so the forced-fetch leak case (e2e/api/leak-open.spec.ts) reads its rows here.
import { z } from 'zod'
import type { CallerScope, ConnectGateway, HubResult } from '../../hub/index/contract.ts'
import type { RunGrant } from '../do/brand-agent/tokens.ts'
import { handleHub, hubCaptureSource, hubRouteDeps, type ReadGatewayLike } from '../egress/hub.ts'
import type { ScriptRouteDeps } from '../egress/script-proposals.ts'
import type { StoredScriptRun } from '../do/brand-agent/invocations.ts'
import { taintStore } from '../egress/taint.ts'
import { SYSTEM_MEMBER_ID } from '../db/ids.ts'
import { ensureChat } from '../db/chats.ts'
import { handleMcp } from '../mcp/server/index.ts'
import { notifyDeps, notifyWiring } from '../mcp/tools/notifications/deps.ts'
import { sendSystemNotice, type SystemNoticeInput } from '../notify-slack/send.ts'
import { utcDay } from '../notify-slack/store.ts'
import { turnPromptDeps, turnSystemPrompt } from '../prompt/connected.ts'
import { chatSessionsPrefix, R2_PREFIXES, type KeyedBucket } from '../db/r2-keys.ts'
import { isSessionChunkKey } from '../db/session-chunk-key.ts'
import { WriteOperationArgSchema } from '../../shared/contract/audit.ts'
import { CeilingValuesSchema } from '../../shared/contract/ceiling.ts'
import { CEILING_OPERATIONS } from '../../shared/packs/installed.ts'
import { homeObject } from '../../shared/home-region.ts'
import { first, runBatch } from '../db/sql.ts'
import { stmt } from '../db/sql-statement.ts'
import { operationDayInUseSql, useDay as dayOfUse } from '../permissions/uses.ts'
import { brandTimeZone } from '../outbox/facts.ts'
import { setCeilingStmt } from '../permissions/ceiling.ts'
import { OPERATIONS } from '../outbox/operations/index.ts'
import type { OutboxActionRow, OutboxItemRow } from '../outbox/types.ts'
import type { BrandAgent } from '../do/brand-agent/index.ts'
import { approvalsWiring, handleActions } from '../egress/actions.ts'
import type { ActionsRouteDeps } from '../egress/actions.ts'

declare const __INHOUSE_TEST_BUILD__: boolean

/** The bundle-scan canary: it must be in the test build's Worker and never in a deployable one. */
export const TEST_FAKES_CANARY = 'inhouse-test-fakes-canary-6b2f90d4'

export type TestFakesEnv = { DB: D1Database; FILES?: KeyedBucket; HUB?: unknown; HUB_CONNECT?: unknown; HUB_DELIVERY?: unknown; BRAND_AGENT?: unknown; AUDIT_HASH_KEY?: string; INHOUSE_TEST_BUILD?: string }
/** What the route answers: a status and a JSON body. */
export type TestFakesAnswer = { status: number; body: unknown }

/** The ops forwarded to the hub as they are (hub/testing/fakes.ts validates their fields). */
export const HUB_OPS = ['state', 'reset', 'set', 'alarm', 'var', 'seed', 'authorize', 'place'] as const

const id = z.string().min(1).max(200)
const ProductOpSchema = z.discriminatedUnion('op', [
  // `capture` runs the egress's taint capture on the answer as the real route does (index.ts), and
  // `system` makes the grant a system routine's run (the routine engine's member) instead of the hook's own member.
  z.strictObject({
    op: z.literal('hub'), method: z.enum(['listTools', 'callTool']), name: z.string().min(1).max(200).optional(), args: z.record(z.string(), z.unknown()).optional(),
    capture: z.boolean().optional(), system: z.boolean().optional(),
    script: z.strictObject({ memberId: id, chatId: id.optional(), turnId: id.optional(), toolUseId: id.optional(), replay: z.boolean().optional(), admitted: z.boolean().optional() }).optional(),
  }),
  z.strictObject({ op: z.literal('notify'), as: z.strictObject({ memberId: id, chatId: id.optional(), runId: id.optional(), turnId: id.optional() }), args: z.unknown() }),
  z.strictObject({ op: z.literal('prompt') }),
  z.strictObject({ op: z.literal('systemNotice'), notice: z.unknown() }),
  z.strictObject({ op: z.literal('logs'), since: z.strictObject({ product: z.number().int().min(0).optional(), hub: z.number().int().min(0).optional() }).optional() }),
  z.strictObject({ op: z.literal('transcripts'), chatId: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/).optional() }),
  // A batch's items with their failure codes, so a sandbox spec can say why an item didn't go out.
  z.strictObject({ op: z.literal('items'), actionId: z.string().regex(/^ac_[A-Za-z0-9_-]{22}$/) }),
  // The egress record after a row, so a sandbox spec can see each fetch's verdict and code.
  z.strictObject({ op: z.literal('egress'), after: z.number().int().min(0).optional() }),
  z.strictObject({
    op: z.literal('ceiling'), operation: z.enum(CEILING_OPERATIONS), enabled: z.boolean(), perDayMax: z.number().int().min(1).max(10_000),
    // `perDayMax` is the room left today, on top of the units the brand already has in use for the
    // operation today (the day's maximum is the brand's, and earlier specs' sends stay counted).
    room: z.literal(true).optional(),
    unitsMax: CeilingValuesSchema.shape.unitsMax.optional(), bulkThreshold: CeilingValuesSchema.shape.bulkThreshold.optional(),
    batchMax: CeilingValuesSchema.shape.batchMax.optional(),
  }),
  z.strictObject({
    op: z.literal('action'), as: z.strictObject({ memberId: id, chatId: id.optional() }), operation: WriteOperationArgSchema,
    args: z.record(z.string(), z.unknown()), mode: z.enum(['tool', 'ask_only']).optional(),
    // A connected tool's write is called by its listed name (`<slug>_<tool>`), never `mcp.tool.call`'s.
    tool: z.string().regex(/^[a-z][a-z0-9_]{0,49}$/).optional(),
    // The ask comes from a run of a new team routine (made here, `as` its creator), as the routine engine
    // asks for it: a card with its routine, which offers "Always allow for this routine". An ask only.
    routine: z.strictObject({ instruction: z.string().min(1).max(500) }).optional(),
  }).refine(o => (o.operation === 'mcp.tool.call') === (o.tool !== undefined) && !(o.tool !== undefined && o.mode === 'ask_only'), 'tool names a connected write, and only one')
    .refine(o => o.routine === undefined || (o.mode === 'ask_only' && o.as.chatId === undefined), 'a routine ask is ask_only, in the routine run\'s own chat'),
])
type ProductOp = z.infer<typeof ProductOpSchema>

const ok = (body: unknown): TestFakesAnswer => ({ status: 200, body })
const refuse = (status: number, code: string, detail?: string): TestFakesAnswer => ({ status, body: { error: { code, ...(detail ? { detail } : {}) } } })

// ---------- the log capture ----------

const LOG_CAP = 5000
const captured: { lines: string[]; dropped: number } = { lines: [], dropped: 0 }
let installed = false

const lineOf = (args: unknown[]): string =>
  args.map(a => {
    if (typeof a === 'string') return a
    try {
      return JSON.stringify(a) ?? String(a)
    } catch {
      return String(a)
    }
  }).join(' ')

/** Wraps this isolate's console once: every line still goes out, and a copy goes to a bounded buffer for `logs`. */
export function installLogCapture(): void {
  if (installed) return
  installed = true
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    const original = console[level].bind(console)
    console[level] = (...args: unknown[]) => {
      captured.lines.push(lineOf(args))
      if (captured.lines.length > LOG_CAP) {
        captured.lines.shift()
        captured.dropped++
      }
      original(...args)
    }
  }
}
// In the test build, from the isolate's start (this module loads with the Worker entry, which the BrandAgent's class is
// exported from, so locally, where the Worker and the object share one isolate, the object's lines land in the same
// buffer). Only locally: on the remote per-PR deploy the BrandAgent may run in another isolate, and `logs` (which runs in
// the Worker request) may then miss its lines. Tests install it themselves.
if (__INHOUSE_TEST_BUILD__) installLogCapture()

export function productLogs(since = 0): { lines: string[]; next: number } {
  return { lines: captured.lines.slice(Math.max(0, since - captured.dropped)), next: captured.dropped + captured.lines.length }
}

// ---------- the ops ----------

const serverScope = (): CallerScope => ({ kind: 'server', job: 'test-fakes', requestId: `test-fakes-${crypto.randomUUID()}` })
type FakesGateway = Required<Pick<ConnectGateway, 'testFakes'>>

/** One op on the hub's ConnectGateway.testFakes, its HubResult turned into an answer. */
async function viaHub(env: TestFakesEnv, op: unknown): Promise<TestFakesAnswer> {
  let r: HubResult<unknown>
  try {
    r = await (env.HUB_CONNECT as FakesGateway).testFakes(serverScope(), op)
  } catch {
    return refuse(502, 'hub_unreachable')
  }
  if (r.ok) return ok(r.value)
  if (r.error.code === 'invalid_args') return refuse(400, 'invalid', r.error.message)
  // The deployable hub answers not_configured: it has no fakes.
  if (r.error.code === 'not_configured') return refuse(502, 'hub_not_test_build')
  return refuse(502, 'hub_error', r.error.code)
}

const tail = () => crypto.randomUUID().replaceAll('-', '').slice(0, 22)

/** The route's own refusals of a call before the hub is asked: the read-list check and the leak guard. */
const EGRESS_REFUSALS: ReadonlySet<string> = new Set(['not_listed', 'leak', 'leak_overflow', 'leak_unchecked', 'script_replay'])

/** The `hub` op's stored script sets (this isolate's; see the header). */
const scriptSets = new Map<string, StoredScriptRun>()

/** `hub`: the egress route's handler with a synthetic run grant; the binding's raw answer recorded on the way. */
async function hubOp(env: TestFakesEnv, op: Extract<ProductOp, { op: 'hub' }>): Promise<TestFakesAnswer> {
  if (op.method === 'callTool' && op.name === undefined) return refuse(400, 'invalid', 'callTool needs name')
  const hub = env.HUB as ReadGatewayLike
  let result: unknown = null
  let called = false
  // The names the last list answered (a call's per-call list asks for its one name, so a spec can see it did).
  let listedNames: string[] | null = null
  const recorder: ReadGatewayLike = {
    // The route's options (`{ name }`) go through as it sent them.
    listTools: async (scope, options) => {
      result = await (options === undefined ? hub.listTools(scope) : hub.listTools(scope, options))
      const value = (result as { ok?: unknown; value?: unknown }).value
      listedNames = (result as { ok?: unknown }).ok === true && Array.isArray(value) ? value.map(t => String((t as { name?: unknown }).name)) : null
      return result as never
    },
    // The route's options (`propose`) go through as it sent them.
    callTool: async (scope, name, args, options) => {
      called = true
      return (result = await (options === undefined ? hub.callTool(scope, name, args) : hub.callTool(scope, name, args, options))) as never
    },
  }
  const grant: RunGrant = {
    turnId: `t_fakes_${tail()}`, runId: `r_${tail()}`, chatId: `c_fakes_${tail()}`, memberId: 'm_test_fakes', sessionId: `s_fakes_${tail()}`,
    model: 'test-fakes', sideModel: 'test-fakes', expiresAtMs: Date.now() + 60_000,
  }
  // `system`: a system routine's run, as the routine engine's member.
  if (op.system) grant.memberId = SYSTEM_MEMBER_ID
  // The leak guard reads the same taint store the egress's capture writes, as the real route does.
  const taint = taintStore(env.DB, env.AUDIT_HASH_KEY ?? '', () => Date.now())
  // The proposals leg, as a person's chat with the stand-in admission (see the header).
  let scripts: ScriptRouteDeps | undefined
  if (op.script) {
    const member = await env.DB.prepare("SELECT id FROM members WHERE id = ? AND kind = 'person' AND status = 'active'").bind(op.script.memberId).first<{ id: string }>()
    if (!member) return refuse(400, 'unknown_member')
    const agent = env.BRAND_AGENT as DurableObjectNamespace<BrandAgent> | undefined
    if (!agent) return refuse(502, 'no_brand_agent')
    const stub = homeObject(agent, 'brand')
    grant.memberId = member.id
    grant.chatId = op.script.chatId ?? grant.chatId
    grant.turnId = op.script.turnId ?? grant.turnId
    const toolUseId = op.script.toolUseId ?? `toolu_fakes_${tail()}`
    const script = op.script
    scripts = {
      db: env.DB,
      rpc: {
        admitAction: async () => (script.admitted === false ? { refused: 'no_match' as const }
          : { toolUseId, turnId: grant.turnId, runId: grant.runId, chatId: grant.chatId, ownerId: member.id, jobId: null, replay: script.replay === true }),
        scriptRun: async (turnId, use) => scriptSets.get(`${turnId} ${use}`) ?? null,
        keepScriptRun: async (turnId, use, run) => {
          const key = `${turnId} ${use}`
          if (!scriptSets.has(key)) scriptSets.set(key, structuredClone(run))
          return scriptSets.get(key)!
        },
        markScriptPlain: async () => true,
        noteFailedReads: (turnId, sha, reads) => stub.noteFailedReads(turnId, sha, reads),
        askNoted: (turnId, actionId) => stub.askNoted(turnId, actionId),
        beginAskWait: (turnId, actionId) => stub.beginAskWait(turnId, actionId),
        endAskWait: (actionId, delivered) => stub.endAskWait(actionId, delivered),
        // The real object never heard of this made-up turn, so it would say it's over and a change with no card would be refused.
        askTurnLive: async () => true,
        actionChanged: actionId => stub.actionChanged(actionId),
        poke: p => stub.poke(p),
        hubAccounts: () => stub.hubAccounts(),
        cardFacts: req => stub.cardFacts(req), takeQuote: (turnId, key) => stub.takeQuote(turnId, key),
        writeTools: (acting, only) => stub.writeTools(acting, only),
      },
      ...(env.AUDIT_HASH_KEY !== undefined ? { argGuard: taintStore(env.DB, env.AUDIT_HASH_KEY, () => Date.now()) } : {}),
      now: () => Date.now(), sleep: ms => new Promise(r => setTimeout(r, ms)), requestId: () => `test-fakes-${crypto.randomUUID()}`, log: entry => console.log(entry),
    }
  }
  const message = op.method === 'listTools'
    ? { jsonrpc: '2.0', id: 1, method: 'tools/list' }
    : { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: op.name, arguments: op.args ?? {} } }
  let code: string | null = null
  const res = await handleHub(
    new Request('https://egress.invalid/hub/', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(message) }),
    grant,
    // The egress's own read-list check runs here as on the real route: a name the hub doesn't list as read never
    // reaches its callTool.
    {
      ...hubRouteDeps(recorder, entry => {
        code = typeof entry.code === 'string' ? entry.code : null
        console.log(entry)
      }, taint),
      ...(scripts ? { scripts } : {}),
    },
  )
  // `capture`: the egress's taint capture on a 200 answer, with the source the route named (a connection's own tokens).
  const text = await res.text()
  if (op.capture && res.status === 200) {
    const source = hubCaptureSource(res)
    await taint.capture(text, { route: 'hub', tool: source?.tool ?? null, ...(source?.accountId ? { accountId: source.accountId } : {}) })
  }
  // The route's own answer is read so the call completes as the egress would; the spec gets the binding's HubResult, or
  // (a callTool the read-list check or the leak guard refused before the hub) the route's own refusal, marked
  // `refusedBy: 'egress'`. `text` is the route's answer text as the model reads it.
  const answered = JSON.parse(text) as { result?: { content?: { text?: string }[] } }
  const said = answered.result?.content?.[0]?.text ?? ''
  const texts = (answered.result?.content ?? []).map(c => c.text ?? '')
  if (op.method === 'callTool' && !called && result !== null && code !== null && EGRESS_REFUSALS.has(code)) {
    return ok({ ok: false, error: { code, message: said }, refusedBy: 'egress' })
  }
  // A replay answered from its stored set never asked the hub (`fromStore`).
  if (op.script && op.method === 'callTool' && !called && code === 'ok') return ok({ ok: true, text: said, texts, fromStore: true })
  if (result === null) return refuse(502, 'binding_failed')
  const answeredOk = typeof result === 'object' && result !== null && (result as { ok?: unknown }).ok === true
  return ok(op.method === 'callTool' && answeredOk ? { ...(result as object), text: said, texts, listed: listedNames } : result)
}

/** `notify`: notification_send through the MCP server's handler, as an active person on the brand. */
async function notifyOp(env: TestFakesEnv, op: Extract<ProductOp, { op: 'notify' }>): Promise<TestFakesAnswer> {
  const member = await env.DB.prepare("SELECT id FROM members WHERE id = ? AND kind = 'person' AND status = 'active'").bind(op.as.memberId).first<{ id: string }>()
  if (!member) return refuse(400, 'unknown_member')
  // A chat named here must be the member's own, and a run or turn named with it must be one of that chat's (its rows
  // in chat_messages). Without a chat the run and turn ids are synthetic and unchecked on purpose: the run caps count by
  // run id, and a spec needs fresh runs without a turn (a real run lives in the BrandAgent, not in a table this hook
  // could read). The chat itself is made, owned by the member, as a real run's always is: whose bell a notice reaches
  // is read from the chat's owner, and a chat with no row has no one.
  if (op.as.chatId !== undefined) {
    const chat = await env.DB.prepare('SELECT id FROM chats WHERE id = ? AND owner_id = ? AND deleted_at_ms IS NULL').bind(op.as.chatId, member.id).first<{ id: string }>()
    if (!chat) return refuse(400, 'chat_not_members')
    for (const [column, value] of [['run_id', op.as.runId], ['turn_id', op.as.turnId]] as const) {
      if (value === undefined) continue
      const row = await env.DB.prepare(`SELECT 1 AS one FROM chat_messages WHERE chat_id = ? AND ${column} = ? LIMIT 1`).bind(chat.id, value).first()
      if (!row) return refuse(400, column === 'run_id' ? 'run_not_chats' : 'turn_not_chats')
    }
    // Both given: the turn must be that run's, not just any turn of the chat.
    if (op.as.runId !== undefined && op.as.turnId !== undefined) {
      const pair = await env.DB.prepare('SELECT 1 AS one FROM chat_messages WHERE chat_id = ? AND run_id = ? AND turn_id = ? LIMIT 1').bind(chat.id, op.as.runId, op.as.turnId).first()
      if (!pair) return refuse(400, 'turn_not_runs')
    }
  }
  const chatId = op.as.chatId ?? `c_fakes_${tail()}`
  if (op.as.chatId === undefined) await ensureChat(env.DB, { id: chatId, ownerId: member.id, title: 'Fakes run' })
  const scope = {
    memberId: member.id,
    chatId,
    runId: op.as.runId ?? `r_${tail()}`,
    turnId: op.as.turnId ?? `t_fakes_${tail()}`,
  }
  const message = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'notification_send', arguments: op.args } }
  const agent = env.BRAND_AGENT as DurableObjectNamespace<BrandAgent> | undefined
  const stub = agent ? homeObject(agent, 'brand') : undefined
  const wiring = stub
    ? notifyWiring(
      {
        hubAccounts: () => stub.hubAccounts(),
        routineAsker: async () => null,
        noted: (s, actionId) => stub.askNoted(s.turnId, actionId),
      },
      {
        rpc: {
          // The stand-in admission (as `action`'s): a fresh main-agent call of this made-up turn.
          admitAction: async () => ({ toolUseId: `toolu_fakes_${tail()}`, turnId: scope.turnId, runId: scope.runId, chatId: scope.chatId, ownerId: member.id, jobId: null, replay: false }),
          // As `action`'s: the real object never heard of this turn.
          askTurnLive: async () => true,
          poke: p => stub.poke(p),
        },
        log: entry => console.log(entry),
      },
    )
    : null
  const res = await handleMcp(
    new Request('https://egress.invalid/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(message) }),
    scope,
    { db: env.DB, notify: notifyDeps(wiring) },
  )
  const body = (await res.json()) as { result?: unknown; error?: { message?: string } }
  if (body.result === undefined) return refuse(400, 'invalid', body.error?.message ?? 'no result')
  return ok({ result: body.result })
}

async function logsOp(env: TestFakesEnv, op: Extract<ProductOp, { op: 'logs' }>): Promise<TestFakesAnswer> {
  const hub = await viaHub(env, { op: 'logs', ...(op.since?.hub !== undefined ? { since: op.since.hub } : {}) })
  if (hub.status !== 200) return hub
  const product = productLogs(op.since?.product)
  const hubLogs = hub.body as { lines: string[]; next: number }
  return ok({
    lines: [...product.lines.map(line => ({ worker: 'product', line })), ...hubLogs.lines.map(line => ({ worker: 'hub', line }))],
    next: { product: product.next, hub: hubLogs.next },
  })
}

/** The most the `transcripts` op reads: objects, and bytes in all. */
const TRANSCRIPT_MAX_OBJECTS = 500
const TRANSCRIPT_MAX_BYTES = 8 * 1024 * 1024
/** The session store's prefix, as the registry lists it (r2-keys.ts). Read only here. */
const SESSIONS_PREFIX = R2_PREFIXES.find(p => p === 'sessions/')!

/** How many objects the `transcripts` op reads at once. */
const TRANSCRIPT_READ_CONCURRENCY = 16

async function transcriptsOp(env: TestFakesEnv, op: Extract<ProductOp, { op: 'transcripts' }>): Promise<TestFakesAnswer> {
  if (!env.FILES) return refuse(502, 'no_session_store')
  const prefix = op.chatId === undefined ? SESSIONS_PREFIX : chatSessionsPrefix(op.chatId)
  // List first (keys and sizes: cheap), so the caps hold before any body is read and none is skipped silently.
  const objects: { key: string; size: number }[] = []
  let bytes = 0
  let cursor: string | undefined
  do {
    const page = await env.FILES.list({ prefix, ...(cursor ? { cursor } : {}) })
    for (const o of page.objects) {
      // A chunk is a copy of parts already listed: each transcript entry is answered once.
      if (isSessionChunkKey(o.key)) continue
      if (objects.length >= TRANSCRIPT_MAX_OBJECTS || bytes + o.size > TRANSCRIPT_MAX_BYTES) return refuse(502, 'too_many_transcripts')
      objects.push({ key: o.key, size: o.size })
      bytes += o.size
    }
    cursor = page.truncated ? page.cursor : undefined
  } while (cursor)
  // Read a bounded number at a time, answers in listing order. An object listed but gone by now (deleted since) is the only one left out.
  const texts: (string | undefined)[] = new Array(objects.length)
  let next = 0
  const worker = async (): Promise<void> => {
    for (let i = next++; i < objects.length; i = next++) {
      const body = await env.FILES!.get(objects[i]!.key)
      if (body) texts[i] = await body.text()
    }
  }
  await Promise.all(Array.from({ length: Math.min(TRANSCRIPT_READ_CONCURRENCY, objects.length) }, worker))
  return ok({ texts: texts.filter((t): t is string => t !== undefined) })
}

/** `ceiling`: turns an operation on or off for the brand (the test build only, apart from route 151's checked write). */
async function ceilingOp(env: TestFakesEnv, op: Extract<ProductOp, { op: 'ceiling' }>): Promise<TestFakesAnswer> {
  const nowMs = Date.now()
  const used = op.room ? (await first<{ n: number }>(env.DB, operationDayInUseSql(op.operation, dayOfUse(nowMs, await brandTimeZone(env.DB)))))?.n ?? 0 : 0
  await runBatch(env.DB, [setCeilingStmt({
    operation: op.operation, enabled: op.enabled, perDayMax: used + op.perDayMax, unitsMax: op.unitsMax, bulkThreshold: op.bulkThreshold, batchMax: op.batchMax,
    actorId: 'm_system', nowMs,
  })])
  return ok({ ok: true })
}

/**
 * `action`: the write tool's call through the egress's `actions` handler (or `approval_request` through the MCP server's),
 * as an active person, with a made-up run grant and a stand-in admission. The rest is the real path.
 */
async function actionOp(env: TestFakesEnv, op: Extract<ProductOp, { op: 'action' }>): Promise<TestFakesAnswer> {
  const member = await env.DB.prepare("SELECT id, role FROM members WHERE id = ? AND kind = 'person' AND status = 'active'").bind(op.as.memberId).first<{ id: string; role: 'member' | 'admin' }>()
  if (!member) return refuse(400, 'unknown_member')
  if (op.as.chatId !== undefined) {
    const chat = await env.DB.prepare('SELECT id FROM chats WHERE id = ? AND owner_id = ? AND deleted_at_ms IS NULL').bind(op.as.chatId, member.id).first()
    if (!chat) return refuse(400, 'chat_not_members')
  }
  const agent = env.BRAND_AGENT as DurableObjectNamespace<BrandAgent> | undefined
  if (!agent) return refuse(502, 'no_brand_agent')
  const stub = homeObject(agent, 'brand')
  const chatId = op.as.chatId ?? `c_fakes_${tail()}`
  const routineId = op.routine ? `rt_${tail()}` : undefined
  if (op.routine && routineId !== undefined) {
    // A team routine of the person's (switched off: the tick must never run it) and the run that asked: the ended slot owns the run's chat (`askerFor` reads the
    // routine from it), and the run is the routine engine's member, as a real routine run is.
    const nowMs = Date.now()
    await runBatch(env.DB, [
      stmt(
        `INSERT INTO routines (id, origin, kind, name, instruction, days_mask, hour, minute, missed, need, enabled, creator_id, instruction_by, checked_until_ms,
           created_at_ms, updated_at_ms, rev, deleted_at_ms)
         VALUES (?, 'team', 'agent', 'Tag big orders', ?, 127, 6, 0, 'skip', 1, 0, ?, ?, ?, ?, ?, 1, NULL)`,
        routineId, op.routine.instruction, member.id, member.id, nowMs, nowMs, nowMs),
      stmt(
        `INSERT INTO routine_slots (slot_key, routine_id, kind, local_date, local_time, tz, due_at_ms, deadline_ms, state, chat_id, client_key,
           prompt_text, submit_json, routine_rev, creator_id, claimed_at_ms, started_at_ms, ended_at_ms)
         VALUES (?, ?, 'manual', ?, NULL, 'UTC', ?, ?, 'ended', ?, 'rs_fakes', 'x', '{}', 1, ?, ?, ?, ?)`,
        `${routineId}|fakes`, routineId, utcDay(nowMs), nowMs, nowMs, chatId, member.id, nowMs, nowMs, nowMs),
    ])
  }
  const grant: RunGrant = {
    turnId: `t_fakes_${tail()}`, runId: `r_${tail()}`, chatId, memberId: op.routine ? SYSTEM_MEMBER_ID : member.id, sessionId: `s_fakes_${tail()}`,
    model: 'test-fakes', sideModel: 'test-fakes', expiresAtMs: Date.now() + 60_000,
  }
  const deps: ActionsRouteDeps = {
    db: env.DB,
    rpc: {
      // The stand-in admission: a fresh main-agent call of this made-up turn (the real one needs a runner's audited call).
      admitAction: async () => ({ toolUseId: `toolu_fakes_${tail()}`, turnId: grant.turnId, runId: grant.runId, chatId: grant.chatId, ownerId: member.id, jobId: null, replay: false }),
      askNoted: (turnId, actionId) => stub.askNoted(turnId, actionId),
      beginAskWait: (turnId, actionId) => stub.beginAskWait(turnId, actionId),
      endAskWait: (actionId, delivered) => stub.endAskWait(actionId, delivered),
      // The real object never heard of this made-up turn, so it would say it's over and a change with no card would be refused.
      askTurnLive: async () => true,
      actionChanged: actionId => stub.actionChanged(actionId),
      poke: p => stub.poke(p),
      hubAccounts: () => stub.hubAccounts(),
      // The store's facts for the card, as a real request reads them.
      cardFacts: req => stub.cardFacts(req), takeQuote: (turnId, key) => stub.takeQuote(turnId, key),
      // The hub's confirmed write tools now, as a real call reads them.
      writeTools: (acting, only) => stub.writeTools(acting, only),
    },
    // As the egress wires it (index.ts `egressDeps`).
    ...(env.AUDIT_HASH_KEY !== undefined ? { argGuard: taintStore(env.DB, env.AUDIT_HASH_KEY, () => Date.now()) } : {}),
    now: () => Date.now(), sleep: ms => new Promise(r => setTimeout(r, ms)), requestId: () => `test-fakes-${crypto.randomUUID()}`, log: entry => console.log(entry),
  }
  const call = (path: string, message: unknown) =>
    new Request(`https://egress.invalid${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(message) })
  const res = op.mode === 'ask_only'
    ? await handleMcp(call('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'approval_request', arguments: { operation: OPERATIONS[op.operation].tool, args: op.args } } }),
      { memberId: grant.memberId, chatId: grant.chatId, runId: grant.runId, turnId: grant.turnId }, { db: env.DB, approvals: approvalsWiring(deps) })
    : await handleActions(call('/actions/', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: op.tool ?? OPERATIONS[op.operation].tool, arguments: op.args } }), grant, deps)
  const body = (await res.json()) as { result?: { content: { text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean }; error?: { message?: string } }
  const tool = body.result
  if (!tool) return refuse(400, 'invalid', body.error?.message ?? 'no result')
  const text = tool.content[0]?.text ?? ''
  if (tool.isError) return ok({ result: { outcome: 'refused', reason: tool.structuredContent?.error, text, tool } })
  const actionId = tool.structuredContent?.approval_id
  const action = typeof actionId === 'string' ? await env.DB.prepare('SELECT * FROM outbox_actions WHERE id = ?').bind(actionId).first<OutboxActionRow>() : null
  if (!action) return refuse(502, 'no_action', 'the tool answered no action')
  // A call that joined a batch names its item on that batch.
  const n = tool.structuredContent?.item
  if (typeof n === 'number') {
    const item = await env.DB.prepare('SELECT * FROM outbox_items WHERE action_id = ? AND n = ?').bind(action.id, n).first<OutboxItemRow>()
    if (!item) return refuse(502, 'no_item', 'the tool answered no item')
    return ok({ result: { outcome: 'collected', text, action, item, tool } })
  }
  const outcome = action.state === 'approved' && action.verdict === 'run' ? 'approved' : action.state === 'waiting' ? 'waiting' : 'existing'
  return ok({ result: { outcome, text, action, tool, ...(routineId !== undefined ? { routineId } : {}) } })
}

/** One op of the hook. Validates the body first: a malformed body or an unknown op is 400 and does nothing. */
export async function runTestFakes(body: unknown, env: TestFakesEnv): Promise<TestFakesAnswer> {
  console.log({ event: 'test_fakes', op: typeof (body as { op?: unknown } | null)?.op === 'string' ? (body as { op: string }).op : 'none', canary: TEST_FAKES_CANARY })
  if (typeof body !== 'object' || body === null || Array.isArray(body) || typeof (body as { op?: unknown }).op !== 'string') {
    return refuse(400, 'invalid', 'the body is { op, ... }')
  }
  const name = (body as { op: string }).op
  if (name === 'state') {
    const state = await viaHub(env, body)
    return state.status === 200 ? ok({ ...(state.body as object), serverDay: utcDay(Date.now()) }) : state
  }
  if ((HUB_OPS as readonly string[]).includes(name)) return viaHub(env, body)
  const parsed = ProductOpSchema.safeParse(body)
  if (!parsed.success) return refuse(400, 'invalid', parsed.error.issues[0]?.path.join('.') || 'op')
  const op = parsed.data
  switch (op.op) {
    case 'hub':
      return hubOp(env, op)
    case 'notify':
      return notifyOp(env, op)
    case 'prompt':
      const built = await turnSystemPrompt(turnPromptDeps(env, null), `t_fakes_${tail()}`)
      return ok({ prompt: built.text, version: built.version })
    case 'systemNotice':
      return ok(await sendSystemNotice(env, op.notice as SystemNoticeInput))
    case 'logs':
      return logsOp(env, op)
    case 'transcripts':
      return transcriptsOp(env, op)
    case 'items': {
      // The test build only: the items route shows a failed item's words, never its code.
      const rows = await env.DB.prepare('SELECT n, state, error_code, attempt, throttles FROM outbox_items WHERE action_id = ? ORDER BY n')
        .bind(op.actionId).all<{ n: number; state: string; error_code: string | null; attempt: number; throttles: number }>()
      return ok({ items: rows.results.map(r => ({ n: r.n, state: r.state, errorCode: r.error_code, attempt: r.attempt, throttles: r.throttles })) })
    }
    case 'egress': {
      const top = await env.DB.prepare('SELECT coalesce(max(n), 0) AS top FROM egress_fetches').first<{ top: number }>()
      const rows = await env.DB.prepare('SELECT n, host, verdict, code FROM egress_fetches WHERE n > ? ORDER BY n LIMIT 500')
        .bind(op.after ?? 0).all<{ n: number; host: string; verdict: string; code: string | null }>()
      return ok({ top: top?.top ?? 0, rows: rows.results })
    }
    case 'ceiling':
      return ceilingOp(env, op)
    case 'action':
      return actionOp(env, op)
  }
}

/**
 * Route 76's entry (fakes-hook.ts): one op in the Worker request. A handler's env has no `DB` or `FILES` (api.ts
 * `handlerEnv`: D1 and R2 only through stores), and the ops need both raw, so they come from the Worker's own env here,
 * in this test-build-only module, never in the handler (which every build bundles). The rest is the handler's env.
 */
export async function runTestFakesInWorker(body: unknown, handlerEnv: Omit<TestFakesEnv, 'DB' | 'FILES'>): Promise<TestFakesAnswer> {
  // Imported here, not at the top: scripts/check-product-build.test.mjs loads this module in Node for its canary.
  const { env } = await import('cloudflare:workers')
  const { DB, FILES, AUDIT_HASH_KEY } = env as unknown as Pick<TestFakesEnv, 'DB' | 'FILES' | 'AUDIT_HASH_KEY'>
  return runTestFakes(body, { ...handlerEnv, DB, FILES, AUDIT_HASH_KEY })
}
