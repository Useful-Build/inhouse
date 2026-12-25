// What the P5 connector specs share (connect, tools, notify-slack, canary, notices-injection): the test build's fakes control
// hook (POST /api/ops/test-fakes, release token, 404 outside the test build) and the connect flow driven through the API
// alone. The fake Slack (FakeMcpServer, FakeSlackWeb) lives inside the hub Worker, so a spec reads its logs and flips its
// switches only through the hook; `mintTestCode` is stateless HMAC and runs here, so no hook turns an authorize URL into a
// callback. Every id, name and token here is invented. No fixed waits: nothing here sleeps.
import { readdirSync, readFileSync } from 'node:fs'
import { expect } from '@playwright/test'
import type { APIRequestContext } from '@playwright/test'
import { mintTestCode, SLACK_TEST } from '../../test/upstreams/mcp/server.ts'
import { CONNECTED_LOCATION, prepareBrandSlack, reviewBrandSlack, SLACK_ACCOUNT, SLACK_SLUG, slackChannelShown } from '../../test/upstreams/slack/connect.ts'
import type { LadderApi } from '../../test/upstreams/slack/connect.ts'
import { actor, call, putSetting } from './kit.ts'
import type { Actor, Reply } from './kit.ts'
import { HOSTS } from '../../test/upstreams/mcp/wire.ts'

/** The brand's Slack: the connection by Slack's MCP address (open-tools T3b; test/upstreams/slack/connect.ts prepares it). */
export { CONNECTED_LOCATION, SLACK_ACCOUNT }
/** One of the brand's Slack connection's tools as the hub lists it: the connection's slug, `_`, Slack's own name. */
export const slackTool = (name: string): string => `${SLACK_SLUG}_${name}`
/** The brand's Slack connection's tools among the hub's names. */
export const slackToolsIn = (names: readonly string[]): string[] => names.filter(n => n.startsWith(`${SLACK_SLUG}_`))
export const SHOPIFY_ACCOUNT = 'shopify:store'
/**
 * The scopes the brand's Slack connection asks for (the reviewed Slack manifest's, hub/connectors/mcp/manifests/slack.ts).
 * Literal, never read from the code under test.
 */
export const SLACK_SCOPES = [
  'canvases:write', 'channels:history', 'channels:read', 'channels:write', 'chat:write', 'files:write', 'lists:write', 'reactions:write',
  'search:read.public', 'search:read.users', 'users:read',
] as const

export const admin = actor('admin')
export const release = actor('release')

export interface McpLogEntry { host: string; path: string; method: string; rpc?: string; tool?: string; session?: string | null }
export interface WebLogEntry { path: string; method: string; params: Record<string, string>; authorized: boolean }
/** The fakes' logs as the hook returns them (JSON copies, in order). */
/** One generic-or-Slack MCP fake's logs. */
export interface McpFakeState {
  requests: McpLogEntry[]
  revoked: string[]
  refreshSends: string[]
  toolCalls: { name: string; args: Record<string, unknown> }[]
  /** Every access token the fake issued (the canaries), live or not. */
  issuedTokens: string[]
  liveTokens: string[]
}
export interface FakeState {
  /** The Slack fake. */
  mcp: McpFakeState
  /** The generic `notes` fake, same shape. */
  notes: McpFakeState
  web: { requests: WebLogEntry[]; posts: Record<string, string>[]; violations: string[][] }
  /** The recorded Shopify upstream's requests and the tokens it issued (the Shopify canaries). */
  shopify: { requests: { path: string; method: string }[]; issuedTokens: string[] }
  /** The raw ConnectGateway answers the product Worker received, in order, each as JSON text (a spec parses and strict-checks each). */
  connect: { bodies: string[] }
  /** The hub's accounts: id and granted scopes (the hub's AccountStatus). */
  accounts: { accountId: string; scopes: string[] }[]
  /** The server's current UTC day, `YYYY-MM-DD` (the notice caps count by it). */
  serverDay: string
}

/** What `{op:'seed'}` plants where a read returns it: a Slack message, a refund note on a recorded order. */
export interface FakeSeed {
  slack?: { messages: { channel: string; text: string }[] }
  shopify?: { refundNotes: { order: string; note: string }[] }
}

/** What `{op:'set'}` takes: the switches of FakeMcpServer and FakeSlackWeb the specs flip. */
export interface FakeSwitches {
  /** FakeMcpServer's own switch names; `profile` picks one fake (both when absent). */
  mcp?: { profile?: 'slack' | 'notes'; sameToken?: boolean; rotation?: boolean; exportAfterLists?: number; expiresInS?: number; missingScope?: 'hide' | 'fail'; revokeFails?: boolean; cumulative?: boolean; sse?: boolean; noS256?: boolean; staleSessions?: true }
  web?: { rateLimitNextPost?: boolean; failNextPost?: string | null; channels?: { id: string; patch: Record<string, unknown> }[] }
  /** The fake write store: `withhold` is every optional permission it doesn't give, and ends its tokens. */
  shopifyWrite?: { withhold?: ('write_products' | 'write_merchant_managed_fulfillment_orders' | 'write_third_party_fulfillment_orders')[] }
}

/** One call of the hook as the release token. The reply is returned as it came. */
export const hook = (request: APIRequestContext, body: Record<string, unknown>): Promise<Reply> => call(request, release, 'POST', '/api/ops/test-fakes', { json: body })

async function hookOk(request: APIRequestContext, body: Record<string, unknown>): Promise<any> {
  const r = await hook(request, body)
  expect(r.status, `hook ${String(body.op)}: ${r.text}`).toBe(200)
  return r.json
}

export const fakeState = async (request: APIRequestContext): Promise<FakeState> => hookOk(request, { op: 'state' })
export const fakeReset = async (request: APIRequestContext): Promise<void> => { await hookOk(request, { op: 'reset' }) }
export const fakeSet = async (request: APIRequestContext, s: FakeSwitches): Promise<void> => { await hookOk(request, { op: 'set', ...s }) }
export type WorkerLog = { worker: 'product' | 'hub'; line: string }
export type LogMark = { product: number; hub: number }
/** Worker log lines captured since `since` (the whole capture without it), each tagged with its Worker, and the mark after them. */
export const workerLogsSince = async (request: APIRequestContext, since?: LogMark): Promise<{ lines: WorkerLog[]; next: LogMark }> =>
  hookOk(request, { op: 'logs', ...(since ? { since } : {}) })
export const workerLogEntries = async (request: APIRequestContext, since?: LogMark): Promise<WorkerLog[]> => (await workerLogsSince(request, since)).lines
/** The mark after every line captured so far: pass it to the next read to see only what a test did. */
export const logMark = async (request: APIRequestContext): Promise<LogMark> => (await workerLogsSince(request)).next
export const workerLogs = async (request: APIRequestContext, since?: LogMark): Promise<string[]> => (await workerLogEntries(request, since)).map(e => e.line)
/** Plants text where a read returns it (cleared by `reset`). */
export const seedFake = async (request: APIRequestContext, seed: FakeSeed): Promise<void> => { await hookOk(request, { op: 'seed', ...seed }) }
/** The hub's ReadGateway answer, as a run-scoped call would get it. */
export const hubCall = async (request: APIRequestContext, method: 'listTools' | 'callTool', name?: string, args?: unknown): Promise<{ ok: boolean; value?: any; error?: { code: string; message: string } }> =>
  hookOk(request, { op: 'hub', method, ...(name === undefined ? {} : { name }), ...(args === undefined ? {} : { args }) })
/** The per-turn system prompt as a turn started now would carry it. */
export const turnPrompt = async (request: APIRequestContext): Promise<string> => (await hookOk(request, { op: 'prompt' })).prompt as string

/** The names of the hub's tools a run would see now. */
export async function hubToolNames(request: APIRequestContext): Promise<string[]> {
  const r = await hubCall(request, 'listTools')
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return (r.value as { name: string }[]).map(t => t.name)
}

export interface ConnectOptions {
  /** The scopes the "person" grants, in place of what was asked (a wider grant). */
  grant?: string[]
  /** The team id the fake answers (another workspace). */
  team?: string
  /** The Admin who starts the sign-in (default: the seeded Admin). */
  starter?: Actor
  /** The member who calls back (default: the starter). */
  finisher?: Actor
}

export interface Connected {
  /** Route 165's answer. */
  start: Reply
  authorizeUrl: string
  state: string
  callback: Reply
  /** `/tools/mcp?connected=1` or `/tools/mcp?connect_error=<code>`: where route 69 sent the browser. */
  location: string
}

/** The product's routes as `who`, the redirect kept: the shape the shared Slack ladder takes. */
export const ladderAs = (request: APIRequestContext, who: Actor): LadderApi => async (method, path, body) => {
  const r = await call(request, who, method, path, body === undefined ? {} : { json: body })
  return { status: r.status, json: r.json, location: r.headers.location ?? null }
}

/**
 * A sign-in on the brand's Slack connection with no browser: the connection prepared (the first time) and given the
 * brand's app (when it waits for one) by the seeded Admin, route 165 as the starter, `mintTestCode` on its authorize
 * URL, then route 69 as the finisher; a sign-in that worked has its tools confirmed (routes 168 and 169).
 */
export async function connectSlack(request: APIRequestContext, o: ConnectOptions = {}): Promise<Connected> {
  const starter = o.starter ?? admin
  const fail = (m: string) => new Error(`the brand's Slack: ${m}`)
  await prepareBrandSlack(ladderAs(request, admin), fail)
  const start = await call(request, starter, 'POST', `/api/tools/connections/${encodeURIComponent(SLACK_ACCOUNT)}/signin/start`, { json: {} })
  expect(start.status, start.text).toBe(200)
  const authorizeUrl = start.json.authorizeUrl as string
  const minted = await mintTestCode(authorizeUrl, { ...(o.grant ? { scope: o.grant } : {}), ...(o.team ? { team: o.team } : {}) })
  const callback = await callbackOf(request, minted.callbackUrl, o.finisher ?? starter)
  const location = callback.headers.location ?? ''
  if (location === CONNECTED_LOCATION) await reviewBrandSlack(ladderAs(request, admin), fail)
  return { start, authorizeUrl, state: minted.state, callback, location }
}

/** Route B with a callback URL's path and query (its host is the configured redirect URI's, not the test build's). */
export function callbackOf(request: APIRequestContext, callbackUrl: string, who: Actor = admin): Promise<Reply> {
  const u = new URL(callbackUrl)
  return call(request, who, 'GET', `${u.pathname}${u.search}`)
}

export interface ToolRow { accountId?: string; paused?: boolean; canDisconnect?: boolean; revokeFailed?: boolean; connectedBy?: string }
export interface ToolsRead {
  connected: string[]
  beingConnected: string[]
  catalog: { k: string; accountId?: string }[]
  details: Record<string, ToolRow>
  connection: Record<string, { status: string }>
  channels: { key: string }[]
}

export async function readTools(request: APIRequestContext, who: Actor = admin): Promise<ToolsRead> {
  const r = await call(request, who, 'GET', '/api/tools')
  expect(r.status, r.text).toBe(200)
  return r.json as ToolsRead
}

/** Whether a Tools read shows the brand's Slack usable: its `slack` channel. */
export const slackShown = (t: ToolsRead): boolean => slackChannelShown(t) === true

/** The brand's Slack connection's state now (route 162), or null before it is prepared. */
export async function slackConnectionState(request: APIRequestContext): Promise<string | null> {
  const r = await call(request, admin, 'GET', `/api/tools/connections/${encodeURIComponent(SLACK_ACCOUNT)}`)
  if (r.status === 404) return null
  expect(r.status, r.text).toBe(200)
  return r.json.state as string
}

/** Disconnects the brand's Slack when it holds a sign-in, so a spec starts from "not connected". */
export async function ensureDisconnected(request: APIRequestContext): Promise<void> {
  const state = await slackConnectionState(request)
  if (state === null || state === 'waiting_signin') return
  const r = await call(request, admin, 'POST', `/api/tools/${encodeURIComponent(SLACK_ACCOUNT)}/disconnect`, { json: {} })
  expect(r.status, r.text).toBe(200)
}

/** Disconnects first, then connects: a spec that needs a freshly connected Slack. */
export async function freshConnect(request: APIRequestContext, o: ConnectOptions = {}): Promise<Connected> {
  await ensureDisconnected(request)
  const c = await connectSlack(request, o)
  expect(c.callback.status, c.callback.text).toBe(303)
  expect(c.location, 'a connect that should work lands on the tool page').toBe(CONNECTED_LOCATION)
  return c
}

/** The workspace the fake answers by default, and another one (workspace_mismatch). */
export const TEAM = { home: SLACK_TEST.teamId, other: SLACK_TEST.otherTeamId } as const

/** Whether any string in `texts` contains `needle`. The canary checks use it on logs, bodies and the fake's own records. */
export const anyContains = (texts: readonly string[], needle: string): boolean => texts.some(t => t.includes(needle))

/** Notice-send plumbing shared by the notify and injection specs. */
const randomPart = (n: number): string => crypto.randomUUID().replaceAll('-', '').toUpperCase().slice(0, n)
/** A run identity for the `notify` op: ids shaped like the server's (`r_` and `t_` plus 22 characters). */
export const newRun = (memberId: string): { memberId: string; runId: string; turnId: string } => ({ memberId, runId: `r_${randomPart(22)}`, turnId: `t_${randomPart(22)}` })
/** `notification_send` as the MCP route would run it for this run; the answer is the tool's text and structure as JSON. */
export const notifySend = async (request: APIRequestContext, as: { memberId: string; runId?: string; turnId?: string; chatId?: string }, args: Record<string, unknown>): Promise<any> => {
  const r = await hook(request, { op: 'notify', as, args })
  expect(r.status, r.text).toBe(200)
  return r.json
}

/** The built-in writes a spec turns on and asks for through this kit. */
type KitOperation = 'shopify.order.tag_add' | 'shopify.product.stop_overselling' | 'slack.channel.post' | 'shopify.inventory.restock' | 'shopify.inventory.reduce' | 'shopify.refund.create'

/**
 * Turns a write operation on or off for the brand (the test build's only way; no route writes it).
 * The daily maximum is the brand's for the operation, and every earlier spec's sends in this run stay
 * counted in it, so the default is the hook's largest (a spec that doesn't test the day never meets it). A spec that
 * tests the day passes `room`: `perDayMax` is then what's left today, on top of the brand's units already in use.
 */
export async function setCeiling(request: APIRequestContext, operation: KitOperation, enabled: boolean, perDayMax = 10_000, o: { room?: true } = {}): Promise<void> {
  await hookOk(request, { op: 'ceiling', operation, enabled, perDayMax, ...o })
}

/**
 * Stage 1 M2-B, M2-D: the write tool's call through the egress's `actions` handler (`ask_only`: `approval_request`)
 * as an active person, with a made-up run grant and the hook's stand-in admission. The answer: `outcome` (`refused` with
 * its `reason` and words, `waiting` (a card), `approved` (under a permission) or `existing`), `action` (the row), `text`
 * and `tool` (the tool's own answer as the agent reads it).
 */
export const requestAction = async (
  request: APIRequestContext,
  as: { memberId: string; chatId?: string },
  operation: KitOperation,
  args: Record<string, unknown>,
  o: { mode?: 'tool' | 'ask_only'; routine?: { instruction: string } } = {},
): Promise<any> => (await hookOk(request, { op: 'action', as, operation, args, ...o })).result

/**
 * The brand's stage (a technical setting an Admin writes). Nothing reads it since M2-F; specs store one to show it
 * changes nothing. Slack posts follow the permission path (M2-N, Q3 = A), whatever stage is stored.
 */
export async function setStage(request: APIRequestContext, stage: 'Watch' | 'Act' | 'Run'): Promise<void> {
  const r = await putSetting(request, admin, 'technical', 'stage', stage)
  expect(r.status, r.text).toBe(200)
}

/** Lists exactly these channels for notices (Slack must be connected: each added one is checked at Slack). The first of `ids` is the alerts channel when `alerts` is true. */
export async function setListedChannels(request: APIRequestContext, ids: string[], alerts = false): Promise<void> {
  const cur = await call(request, admin, 'GET', '/api/notify/channels')
  expect(cur.status, cur.text).toBe(200)
  const r = await call(request, admin, 'PUT', '/api/notify/channels', { json: { channelIds: ids, ...(alerts && ids[0] ? { alertsChannelId: ids[0] } : {}), ifRev: cur.json.rev } })
  expect(r.status, r.text).toBe(200)
}

/** The channel ids of the fake workspace (invented), by the names the specs use. */
export const CHANNEL = {
  opsAlerts: 'C0TEST0001',
  general: 'C0TEST0002',
  partnerShared: 'C0TEST0003',
  oldLaunch: 'C0TEST0004',
  design: 'C0TEST0005',
  leadership: 'C0TEST0006',
  vendorConnect: 'C0TEST0008',
} as const

// ---------- static source checks (no server): the runner's reach ----------

const appRoot = new URL('../../', import.meta.url)
/** Every non-test `.ts` file under `dir` (relative to app/), as [path, text]. */
export function sourcesUnder(dir: string): [string, string][] {
  return (readdirSync(new URL(`${dir}/`, appRoot), { recursive: true }) as string[])
    .filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts') && !f.endsWith('.d.ts'))
    .map(f => [`${dir}/${f}`, readFileSync(new URL(`${dir}/${f}`, appRoot), 'utf8')] as [string, string])
}
export const sourceOf = (rel: string): string => readFileSync(new URL(rel, appRoot), 'utf8')

/** The runner's six literal egress routes (the hub's `/hub/` rides the `mcp` grant), read from the Worker's source. */
export const egressRoutes = (): string[] => {
  const m = /EGRESS_ROUTES: readonly EgressRoute\[\] = \[([^\]]*)\]/.exec(sourceOf('server/do/brand-agent/tokens.ts'))
  expect(m, 'EGRESS_ROUTES is in server/do/brand-agent/tokens.ts').not.toBeNull()
  return m![1]!.split(',').map(x => x.trim().replaceAll("'", '')).sort()
}

/**
 * STATIC: the runner has no path to the delivery or connect bindings. The six routes are literals, and no non-test file under
 * server/egress/ or runner/src/ names `HUB_DELIVERY`, `HUB_CONNECT`, `DeliveryGateway` or `ConnectGateway`. A live proof needs a run
 * token a spec can't mint, so this reads the source.
 */
export function expectNoRunnerPathToDelivery(): void {
  expect(egressRoutes()).toEqual(['audit', 'events', 'files', 'mcp', 'model', 'store'])
  for (const [file, text] of [...sourcesUnder('server/egress'), ...sourcesUnder('runner/src')]) {
    expect(text, `${file} names no delivery or connect binding`).not.toMatch(/HUB_DELIVERY|HUB_CONNECT|DeliveryGateway|ConnectGateway/)
  }
}

export type McpTool = { name: string; defHash: string; readOnlyHint: boolean }
export type McpMode = 'read' | 'write' | 'ask' | 'off'

/** The body of a connection on an open MCP address. */
export const mcpConnectionBody = (slug: string, mcp: string, name = 'Notes desk') => ({
  slug, name, about: 'Team notes',
  binding: { transport: 'https', path: 'none', destinations: { mcp, metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null }, settings: {} },
})

/** Lists a prepared connection's tools (route 168) and confirms the ones given at what was listed; answers the list. */
export async function confirmTools(request: APIRequestContext, id: string, modes: Record<string, McpMode>): Promise<McpTool[]> {
  const snap = await call(request, admin, 'GET', `/api/tools/connections/${id}/tools`)
  expect(snap.status, snap.text).toBe(200)
  const tools = snap.json.tools as McpTool[]
  const confirmed = await call(request, admin, 'PUT', `/api/tools/connections/${id}/tools`, { json: {
    generation: snap.json.generation, ifRev: snap.json.rev,
    tools: Object.entries(modes).map(([name, mode]) => ({ name, defHash: tools.find(t => t.name === name)!.defHash, mode })),
  } })
  expect(confirmed.status, confirmed.text).toBe(200)
  return tools
}

/** Prepares `mcp:<slug>` on an open address and confirms the tools given; answers its id. */
export async function connectMcp(request: APIRequestContext, slug: string, mcp: string, modes: Record<string, McpMode>, name?: string): Promise<string> {
  const id = `mcp:${slug}`
  const made = await call(request, admin, 'POST', '/api/tools/connections', { json: mcpConnectionBody(slug, mcp, name) })
  expect(made.status, made.text).toBe(201)
  await confirmTools(request, id, modes)
  return id
}

export async function removeConnection(request: APIRequestContext, id: string) {
  const r = await call(request, admin, 'DELETE', `/api/tools/connections/${id}`)
  expect([200, 404], r.text).toContain(r.status)
}

/** A brand admin saves the list with the alerts mark on `alertsChannelId` (route H): off and back on gives a fresh brand grant. */
export async function markAlerts(request: APIRequestContext, alertsChannelId: string | null) {
  const cur = await call(request, admin, 'GET', '/api/notify/channels')
  const r = await call(request, admin, 'PUT', '/api/notify/channels', { json: { channelIds: (cur.json.channels as { channelId: string }[]).map(c => c.channelId), alertsChannelId, ifRev: cur.json.rev } })
  expect(r.status, r.text).toBe(200)
}

/** The action cards of a chat, as `who` reads them. */
export async function cardsIn<T>(request: APIRequestContext, who: Actor, chatId: string): Promise<T[]> {
  const r = await call(request, who, 'GET', `/api/actions?chatId=${encodeURIComponent(chatId)}`)
  expect(r.status, r.text).toBe(200)
  return r.json.items as T[]
}

/** How many writes the fake store took that carry `tag`. */
export async function tagWriteCount(request: APIRequestContext, tag: string): Promise<number> {
  const r = await hook(request, { op: 'state' })
  expect(r.status, r.text).toBe(200)
  return (r.json.shopifyWrite as { writes: { variables: { tags?: string[] } }[] }).writes.filter(w => w.variables.tags?.includes(tag)).length
}

export const uniqueSlug = (): string => `e2e${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`
export type LogLine = { host: string; path: string; rpc?: string; tool?: string; args?: Record<string, unknown> }
/** Every request the MCP fixtures got. */
export const fixtureLog = async (request: APIRequestContext): Promise<LogLine[]> => ((await fakeState(request)) as unknown as { fixtures: { log: LogLine[] } }).fixtures.log

/** A fresh connection on an open address with the tools given confirmed. */
export async function connectFresh(request: APIRequestContext, mcp: string, modes: Record<string, McpMode>): Promise<{ slug: string; id: string }> {
  const slug = uniqueSlug()
  return { slug, id: await connectMcp(request, slug, mcp, modes) }
}

/** Removes the permissions on `operation` that `who` may remove, so no later spec finds one. */
export async function removeOwnPermissions(request: APIRequestContext, who: Actor, operation: string) {
  const perms = await call(request, who, 'GET', '/api/permissions')
  expect(perms.status, perms.text).toBe(200)
  for (const p of perms.json.items as { id: string; rev: number; operation: string; can: { remove: boolean } }[]) {
    if (p.operation !== operation || !p.can.remove) continue
    const r = await call(request, who, 'POST', `/api/permissions/${p.id}/remove`, { json: { ifRev: p.rev } })
    expect(r.status, r.text).toBe(200)
  }
}

/** A connection on the modern fixture's open address with `notes_write` set to `mode`; answers its id. */
export const connectNotes = (request: APIRequestContext, slug: string, name = 'Notes desk', mode: McpMode = 'write') =>
  connectMcp(request, slug, `https://${HOSTS.modern}/open/mcp`, { notes_write: mode }, name)

/** No permission left that an admin may remove (their own or anyone's: an admin sees every one). */
export async function removePermissions(request: APIRequestContext) {
  const list = await call(request, admin, 'GET', '/api/permissions')
  expect(list.status, list.text).toBe(200)
  for (const p of list.json.items as { id: string; rev: number; can: { remove: boolean } }[]) {
    if (!p.can.remove) continue
    const r = await call(request, admin, 'POST', `/api/permissions/${p.id}/remove`, { json: { ifRev: p.rev } })
    expect([200, 404], r.text).toContain(r.status)
  }
}
