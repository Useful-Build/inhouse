// The brand's Slack connected over HTTP through the product's own connection ladder, as an Admin does it on the Tools
// page (routes 160, 161, 162, 165, 166, 168, 169 and 69), against the test build's fake Slack MCP server and login. For
// the eval door, the real contract target and the E2E kit: each brings its own caller, signed in as an Admin. Tests
// only; never bundled into a Worker. Every id and name here is invented.
import { mintTestCode, SLACK_TEST } from '../mcp/server.ts'

/** The brand's Slack: the connection prepared under this slug, bound to Slack's MCP address. */
export const SLACK_SLUG = 'teamslack'
export const SLACK_ACCOUNT = `mcp:${SLACK_SLUG}`
/** Slack's MCP address (hub/connectors/mcp/manifests/slack.ts `endpoint`, written out: callers stay free of the hub). */
export const SLACK_MCP = 'https://mcp.slack.com/mcp'
/** Where route 69 sends the browser after a connection's sign-in that worked. */
export const CONNECTED_LOCATION = '/tools/mcp?connected=1'

/** One request to the product as an Admin, the redirect kept (not followed). */
export type LadderApi = (method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) => Promise<{ status: number; json: unknown; location: string | null }>
/** How a step that went wrong is thrown (the eval door's DoorRefusal, say). */
export type Fail = (message: string) => Error

const CONNECTION = `/api/tools/connections/${encodeURIComponent(SLACK_ACCOUNT)}`
const plain: Fail = m => new Error(m)

/** Whether a Tools read (route 70) shows the brand's Slack usable: its `slack` channel. Null when it lists no channels. */
export function slackChannelShown(tools: unknown): boolean | null {
  const list = (tools as { channels?: unknown } | null)?.channels
  if (!Array.isArray(list)) return null
  return list.some(c => (c as { key?: unknown } | null)?.key === 'slack')
}

async function step(api: LadderApi, fail: Fail, what: string, want: number, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown): Promise<Record<string, unknown>> {
  const r = await api(method, path, body)
  if (r.status !== want) throw fail(`the ${what} answered ${r.status}`)
  if (want === 204) return {}
  if (r.json === null || typeof r.json !== 'object') throw fail(`the ${what} answered no body`)
  return r.json as Record<string, unknown>
}

/**
 * The connection ready for a sign-in: the first time, route 160 detects Slack's address and route 161 prepares it; route
 * 166 gives the brand's own app when the connection waits for one (the first time, and after a disconnect, which drops
 * every credential).
 */
export async function prepareBrandSlack(api: LadderApi, fail: Fail = plain): Promise<void> {
  const existing = await api('GET', CONNECTION)
  if (existing.status !== 200 && existing.status !== 404) throw fail(`the connection answered ${existing.status}`)
  const fresh = existing.status === 404
  if (fresh) {
    const found = await step(api, fail, 'detect', 200, 'POST', '/api/tools/connections/detect', { url: SLACK_MCP })
    if (found.outcome !== 'signin_needs_app') throw fail(`the detect found ${JSON.stringify(found.outcome)}`)
    await step(api, fail, 'prepare', 201, 'POST', '/api/tools/connections', {
      slug: SLACK_SLUG, name: 'Slack', about: 'The team\'s Slack', binding: { transport: 'https', path: 'signin', destinations: found.destinations, settings: {} },
    })
  }
  const state = fresh ? 'waiting_signin' : (existing.json as { state?: unknown } | null)?.state
  if (state === 'waiting_signin') {
    await step(api, fail, 'app', 204, 'PUT', `${CONNECTION}/credential`, { kind: 'client', clientId: SLACK_TEST.clientId, clientSecret: SLACK_TEST.clientSecret })
  }
}

/** Route 165: the sign-in's authorize address. */
export async function startBrandSlackSignIn(api: LadderApi, fail: Fail = plain): Promise<string> {
  const start = await step(api, fail, 'sign-in start', 200, 'POST', `${CONNECTION}/signin/start`, {})
  if (typeof start.authorizeUrl !== 'string') throw fail('the sign-in start gave no address')
  return start.authorizeUrl
}

/** A tool class's start (hub/connections/defaults.ts `START`, written out): reads On, the send Ask, other writes Off. */
const START = { read: 'read', send: 'ask', write: 'off', destructive: 'off' } as const

/**
 * A sign-in that landed leaves the connection in `needs_review` until its tools are confirmed (routes 168 and 169), the
 * first time and after every disconnect alike. The first time, the hub's defaults decide. After a disconnect the tools
 * still hold the earlier confirm, which the hub refuses defaults over, and the new generation lists each of them as
 * `changed` (with no `start`), so each one is confirmed by name and hash at its class's start (the same modes the
 * defaults give). A connection that isn't `needs_review` (a sign-in again over a live login) is left as it is.
 */
export async function reviewBrandSlack(api: LadderApi, fail: Fail = plain): Promise<void> {
  const connection = await step(api, fail, 'connection', 200, 'GET', CONNECTION)
  if (connection.state !== 'needs_review') return
  const tools = await step(api, fail, 'tool list', 200, 'GET', `${CONNECTION}/tools`)
  const listed = Array.isArray(tools.tools) ? tools.tools as { name: string; defHash: string; hidden: unknown; class: keyof typeof START; confirmedHash: string | null }[] : []
  const again = listed.some(t => t.confirmedHash !== null)
  const open = listed.filter(t => t.hidden === null || (again && t.hidden === 'changed'))
  await step(api, fail, 'confirm', 200, 'PUT', `${CONNECTION}/tools`, {
    generation: tools.generation, ifRev: tools.rev,
    ...(again
      ? { tools: open.map(t => ({ name: t.name, defHash: t.defHash, mode: START[t.class] })) }
      : { defaults: open.map(t => ({ name: t.name, defHash: t.defHash })) }),
  })
}

/**
 * A whole sign-in that must work: prepared, started, the fake's stateless code standing in for the person's Slack
 * consent (no browser, no real Slack), route 69 landing on the connected page, and its tools confirmed (`reviewBrandSlack`).
 */
export async function signInBrandSlack(api: LadderApi, o: { mint?: typeof mintTestCode; fail?: Fail } = {}): Promise<void> {
  const fail = o.fail ?? plain
  await prepareBrandSlack(api, fail)
  const { callbackUrl } = await (o.mint ?? mintTestCode)(await startBrandSlackSignIn(api, fail))
  const cb = new URL(callbackUrl)
  const done = await api('GET', `${cb.pathname}${cb.search}`)
  if (done.status !== 303 || done.location !== CONNECTED_LOCATION) throw fail(`the sign-in return answered ${done.status} to ${JSON.stringify(done.location)}`)
  await reviewBrandSlack(api, fail)
}
